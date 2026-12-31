import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";
import {
  seedAdminShipping,
  saveFixtureQuote,
  readContext,
  fixtureAddress,
} from "./fixtures/admin-shipping.mjs";
const mode = process.env.CHECKOUT_LEDGER_MODE ?? "fresh";
const evidence = {
  transactionId: "review-transaction",
  rateId: "fixture-rate",
  providerStatus: "SUCCESS",
  trackingNumber: "review-tracking",
  trackingUrl: "https://example.invalid/tracking",
  labelUrl: "https://example.invalid/label",
  carrier: "USPS",
  costCents: 450,
  issues: [],
};
async function reserve(db, id, actor) {
  const q = await saveFixtureQuote(db, id, actor);
  return (
    await db.query(
      "select public.begin_admin_shipping_label_purchase($1,$2,'fixture-rate',$3) result",
      [actor, q.id, q.context.revision],
    )
  ).rows[0].result;
}
test("same-transaction evidence and finalization retain known receipt fields", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const db = fixture.admin,
      {
        actorId,
        orderIds: [id],
      } = await seedAdminShipping(fixture);
    const a = await reserve(db, id, actorId);
    await db.query(
      "select public.record_admin_shipping_label_evidence($1,'purchased',$2)",
      [a.attemptId, { ...evidence, trackingNumber: null }],
    );
    const partial = {
      ...evidence,
      carrier: null,
      costCents: null,
      labelUrl: null,
      trackingUrl: null,
    };
    const saved = (
      await db.query(
        "select public.record_admin_shipping_label_evidence($1,'purchased',$2) result",
        [a.attemptId, partial],
      )
    ).rows[0].result;
    assert.equal(saved.evidence.costCents, 450);
    assert.equal(saved.evidence.carrier, "USPS");
    await db.query("select public.finalize_admin_shipping_label_purchase($1,$2)", [
      a.attemptId,
      partial,
    ]);
    const order = (await db.query("select * from public.orders where id=$1", [id]))
      .rows[0];
    assert.equal(order.actual_shipping_cost_cents, 450);
    assert.equal(order.shipping_carrier, "USPS");
    assert.equal(order.label_url, evidence.labelUrl);
  });
});
test("carrier configuration used before rating must remain bound to quote persistence", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const db = fixture.admin,
      {
        actorId,
        orderIds: [id],
      } = await seedAdminShipping(fixture);
    await db.query(
      "update public.shipping_carriers set enabled_carriers=array['USPS'] where true",
    );
    const context = await readContext(db, id, actorId);
    await db.query(
      "update public.shipping_carriers set enabled_carriers=array['UPS'] where true",
    );
    await assert.rejects(
      db.query("select public.save_admin_shipping_quote($1,$2,$3,$4,$5)", [
        actorId,
        context,
        { weight: 16, length: 12, width: 12, height: 12 },
        "fixture-shipment",
        ["fixture-rate"],
      ]),
      { code: "PT409" },
    );
    const reviewed = await readContext(db, id, actorId);
    await db.query(
      "update public.order_shipping set line1='Changed during validation' where order_id=$1",
      [id],
    );
    await fixture.withPostgrest(
      async (api) => {
        const result = await api.rpc("save_admin_shipping_address", {
          p_order_id: id,
          p_actor_id: actorId,
          p_expected_revision: reviewed.revision,
          p_address: fixtureAddress,
          p_affected_order_ids: [id],
          p_reviewed_context: reviewed,
        });
        assert.equal(result.status, 409);
        assert.equal(result.error?.message, "shipping_context_changed");
      },
      { safeUpdates: true },
    );
  });
});
test("unknown and conflicting carriers never split a managed package or enter legacy routing", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const db = fixture.admin,
      {
        actorId,
        orderIds: [a, b, c, d],
      } = await seedAdminShipping(fixture, { orders: 4 });
    for (const [root, child, carrier, tracking] of [
      [a, b, null, "missing-carrier"],
      [c, d, "UPS", "conflicting-carrier"],
    ]) {
      await db.query("select public.attach_admin_shipping_companion($1,$2,$3,0)", [
        child,
        root,
        actorId,
      ]);
      const attempt = await reserve(db, root, actorId);
      await db.query("select public.finalize_admin_shipping_label_purchase($1,$2)", [
        attempt.attemptId,
        { ...evidence, transactionId: tracking, trackingNumber: tracking, carrier },
      ]);
      if (carrier === null)
        await db.query(
          "select public.write_staff_order_fulfillment($1,'fulfill',$2,'USPS',$3)",
          [child, actorId, tracking],
        );
      const result = (
        await db.query(
          "select public.record_shippo_tracking_update($1,'shipped','USPS',null) result",
          [tracking],
        )
      ).rows[0].result;
      assert.equal(result.matched, carrier === null);
      const rows = (
        await db.query("select fulfillment_status from public.orders where id=any($1)", [
          [root, child],
        ])
      ).rows;
      assert.deepEqual(
        rows.map((x) => x.fulfillment_status),
        [
          carrier === null ? "shipped" : "ready_to_ship",
          carrier === null ? "shipped" : "ready_to_ship",
        ],
      );
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from public.checkout_notification_outbox where order_id=any($1) and kind='shipping_update'",
            [[root, child]],
          )
        ).rows[0].n,
        carrier === null ? 1 : 0,
      );
    }
  });
});
test("a callback overlapping finalization stays unmatched until the full package can advance", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const db = fixture.admin,
      {
        actorId,
        orderIds: [a, b],
      } = await seedAdminShipping(fixture, { orders: 2 });
    await db.query("select public.attach_admin_shipping_companion($1,$2,$3,0)", [
      b,
      a,
      actorId,
    ]);
    const attempt = await reserve(db, a, actorId);
    await db.query(`alter function admin_shipping_private.record_shippo_tracking_update(text,text,text,text) rename to review_original_tracking;
 create function admin_shipping_private.record_shippo_tracking_update(text,text,text,text) returns jsonb language plpgsql security invoker set search_path='' as $$begin perform pg_advisory_xact_lock(73849323); return admin_shipping_private.review_original_tracking($1,$2,$3,$4);end;$$;`);
    const blocker = await fixture.connect("postgres"),
      callback = await fixture.connect("service_role");
    await blocker.query("begin");
    await blocker.query("select pg_advisory_xact_lock(73849323)");
    let completed = false;
    const pid = (await callback.query("select pg_backend_pid() pid")).rows[0].pid;
    const pending = callback
      .query(
        "select public.record_shippo_tracking_update('overlap-tracking','shipped','USPS',null) result",
      )
      .finally(() => {
        completed = true;
      });
    try {
      for (let n = 0; n < 100 && !completed; n++) {
        const state = (
          await db.query("select wait_event_type from pg_stat_activity where pid=$1", [
            pid,
          ])
        ).rows[0];
        if (state?.wait_event_type === "Lock") break;
        await delay(5);
      }
      await db.query("select public.finalize_admin_shipping_label_purchase($1,$2)", [
        attempt.attemptId,
        {
          ...evidence,
          transactionId: "overlap-transaction",
          trackingNumber: "overlap-tracking",
        },
      ]);
    } finally {
      await blocker.query("rollback");
    }
    assert.equal((await pending).rows[0].result.matched, false);
    await db.query(
      "select public.record_shippo_tracking_update('overlap-tracking','shipped','USPS',null)",
    );
    const rows = (
      await db.query("select fulfillment_status from public.orders where id=any($1)", [
        [a, b],
      ])
    ).rows;
    assert.equal(
      rows.every((row) => row.fulfillment_status === "shipped"),
      true,
    );
    assert.equal(
      (
        await db.query(
          "select count(*)::int n from public.checkout_notification_outbox where order_id=any($1) and kind='shipping_update'",
          [[a, b]],
        )
      ).rows[0].n,
      1,
    );
  });
});
