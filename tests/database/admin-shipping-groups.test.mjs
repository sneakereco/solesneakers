import assert from "node:assert/strict";
import test from "node:test";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";
import { seedActor } from "./fixtures/specialty-claims.mjs";
import {
  seedAdminShipping,
  readContext,
  saveFixtureQuote,
  fixtureAddress,
} from "./fixtures/admin-shipping.mjs";
const mode = process.env.CHECKOUT_LEDGER_MODE ?? "fresh";
test("matching normalized emails do not merge authenticated customer authority", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const { admin: db } = fixture,
      {
        actorId,
        tenantId,
        orderIds: [a, b],
      } = await seedAdminShipping(fixture, { orders: 2 });
    const first = await seedActor(db),
      second = await seedActor(db);
    await db.query(
      "insert into public.profiles(id,email,role,tenant_id) values($1,'Buyer@example.invalid','customer',$3),($2,'buyer@example.invalid','customer',$3)",
      [first.actor, second.actor, tenantId],
    );
    await db.query("update public.orders set user_id=$1,guest_email=null where id=$2", [
      first.actor,
      a,
    ]);
    await db.query("update public.orders set user_id=$1,guest_email=null where id=$2", [
      second.actor,
      b,
    ]);
    await db.query("select public.attach_admin_shipping_companion($1,$2,$3,0)", [
      b,
      a,
      actorId,
    ]);
    const customer = await fixture.connect("authenticated");
    await customer.query(
      "select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claims',$2,false)",
      [first.actor, JSON.stringify({ sub: first.actor, role: "authenticated" })],
    );
    assert.deepEqual(
      (
        await customer.query("select id from public.orders where id=any($1)", [[a, b]])
      ).rows.map((row) => row.id),
      [a],
    );
    await assert.rejects(
      customer.query("select public.read_admin_shipping_context($1,$2)", [
        b,
        first.actor,
      ]),
      { code: "42501" },
    );
  });
});
const attach = async (db, actor, child, parent, revision) =>
  (
    await db.query("select public.attach_admin_shipping_companion($1,$2,$3,$4) result", [
      child,
      parent,
      actor,
      revision,
    ])
  ).rows[0].result;
test("three orders share one queue task and restore preserves every shipping charge", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const { admin: db } = fixture,
      {
        actorId,
        orderIds: [a, b, c],
      } = await seedAdminShipping(fixture, { orders: 3 });
    const mailBefore = (
      await db.query(
        "select count(*)::int n from public.checkout_notification_outbox where order_id=any($1)",
        [[a, b, c]],
      )
    ).rows[0].n;
    const candidates = (
      await db.query("select public.list_admin_shipping_candidates($1,$2,$3,1) result", [
        b,
        actorId,
        a.slice(0, 8),
      ])
    ).rows[0].result;
    assert.equal(candidates.orders.length, 1);
    assert.equal(candidates.orders[0].orderId, a);
    assert.equal(candidates.ambiguous, false);
    await attach(db, actorId, b, a, 0);
    await attach(db, actorId, c, a, 0);
    let context = await readContext(db, a, actorId);
    assert.deepEqual(new Set(context.orderIds), new Set([a, b, c]));
    assert.equal(
      (
        await db.query(
          "select count(*)::int n from public.orders where id=any($1) and ships_with_order_id is null",
          [[a, b, c]],
        )
      ).rows[0].n,
      1,
    );
    assert.equal(
      (
        await db.query(
          "select count(*)::int n from public.checkout_notification_outbox where order_id=any($1)",
          [[a, b, c]],
        )
      ).rows[0].n,
      mailBefore,
    );
    await assert.rejects(attach(db, actorId, a, b, context.revision), { code: "PT409" });
    await fixture.withPostgrest(
      async (api) => {
        const child = await readContext(db, b, actorId);
        const result = await api.rpc("restore_admin_shipping_companion", {
          p_order_id: b,
          p_actor_id: actorId,
          p_expected_revision: child.revision,
        });
        assert.equal(result.error, null);
      },
      { safeUpdates: true },
    );
    assert.equal(
      (
        await db.query(
          "select count(*)::int n from public.orders where id=any($1) and ships_with_order_id is null",
          [[a, b, c]],
        )
      ).rows[0].n,
      2,
    );
    assert.equal(
      Number(
        (
          await db.query(
            "select sum(shipping)::numeric value from public.orders where id=any($1)",
            [[a, b, c]],
          )
        ).rows[0].value,
      ),
      30,
    );
    context = await readContext(db, a, actorId);
    const quote = await saveFixtureQuote(db, a, actorId);
    await db.query(
      "update public.order_shipping set line1='14 Fixture Road' where order_id=$1",
      [c],
    );
    await assert.rejects(
      db.query("select public.begin_admin_shipping_label_purchase($1,$2,$3,$4)", [
        actorId,
        quote.id,
        "fixture-rate",
        context.revision,
      ]),
      { code: "PT409" },
    );
    const changed = await readContext(db, a, actorId);
    await assert.rejects(
      db.query("select public.save_admin_shipping_address($1,$2,$3,$4,$5)", [
        a,
        actorId,
        changed.revision,
        fixtureAddress,
        [a],
      ]),
      { code: "PT409" },
    );
    await db.query("select public.save_admin_shipping_address($1,$2,$3,$4,$5)", [
      a,
      actorId,
      changed.revision,
      { ...fixtureAddress, line1: "18 Fixture Road" },
      changed.orderIds,
    ]);
    const corrected = await readContext(db, a, actorId);
    assert.equal(corrected.recipient.line1, "18 Fixture Road");
    assert.equal(
      corrected.members.find((member) => member.orderId === c).original.line1,
      "14 Fixture Road",
    );
    assert.equal(
      corrected.members.every((member) => member.recipient.line1 === "18 Fixture Road"),
      true,
    );
  });
});
test("different unit or email is ineligible and refunded companion may detach before purchase", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const { admin: db } = fixture,
      {
        actorId,
        orderIds: [a, b, c],
      } = await seedAdminShipping(fixture, { orders: 3 });
    await db.query("update public.order_shipping set line2='Apt 3' where order_id=$1", [
      b,
    ]);
    await assert.rejects(attach(db, actorId, b, a, 0), { code: "PT409" });
    await db.query(
      "update public.orders set guest_email='other@example.invalid' where id=$1",
      [c],
    );
    await assert.rejects(attach(db, actorId, c, a, 0), { code: "PT409" });
    await db.query("update public.order_shipping set line2='Apt 2' where order_id=$1", [
      b,
    ]);
    await attach(db, actorId, b, a, 0);
    await db.query("update public.orders set status='refunded' where id=$1", [b]);
    await assert.rejects(saveFixtureQuote(db, a, actorId), { code: "PT409" });
    const context = await readContext(db, b, actorId);
    await db.query("select public.restore_admin_shipping_companion($1,$2,$3)", [
      b,
      actorId,
      context.revision,
    ]);
    assert.equal(
      (await db.query("select status from public.orders where id=$1", [b])).rows[0]
        .status,
      "refunded",
    );
    const customer = await fixture.connect("authenticated");
    await assert.rejects(
      customer.query("update public.orders set ships_with_order_id=$1 where id=$2", [
        a,
        b,
      ]),
      { code: "42501" },
    );
  });
});
test("purchase and restore have one winner and unknown purchase freezes membership", async () => {
  await withCheckoutDatabase(mode, async (fixture) => {
    const { admin: db } = fixture,
      {
        actorId,
        orderIds: [a, b],
      } = await seedAdminShipping(fixture, { orders: 2 });
    await attach(db, actorId, b, a, 0);
    const quote = await saveFixtureQuote(db, a, actorId),
      context = await readContext(db, b, actorId);
    const first = await fixture.connect("service_role"),
      second = await fixture.connect("service_role");
    const outcomes = await Promise.allSettled([
      first.query(
        "select public.begin_admin_shipping_label_purchase($1,$2,$3,$4) result",
        [actorId, quote.id, "fixture-rate", quote.context.revision],
      ),
      second.query("select public.restore_admin_shipping_companion($1,$2,$3) result", [
        b,
        actorId,
        context.revision,
      ]),
    ]);
    assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
    let attempt = (
      await db.query(
        "select id from public.admin_shipping_label_attempts where order_id=$1",
        [a],
      )
    ).rows[0];
    if (!attempt) {
      const restored = await readContext(db, b, actorId);
      await attach(db, actorId, b, a, restored.revision);
      const freshQuote = await saveFixtureQuote(db, a, actorId);
      const created = (
        await db.query(
          "select public.begin_admin_shipping_label_purchase($1,$2,$3,$4) result",
          [actorId, freshQuote.id, "fixture-rate", freshQuote.context.revision],
        )
      ).rows[0].result;
      attempt = { id: created.attemptId };
    }
    if (attempt) {
      await db.query(
        "select public.record_admin_shipping_label_evidence($1,'unknown',$2)",
        [
          attempt.id,
          {
            transactionId: null,
            rateId: "fixture-rate",
            providerStatus: "UNKNOWN",
            trackingNumber: null,
            trackingUrl: null,
            labelUrl: null,
            carrier: null,
            costCents: null,
            issues: [],
          },
        ],
      );
      const current = await readContext(db, b, actorId);
      await assert.rejects(
        db.query("select public.restore_admin_shipping_companion($1,$2,$3)", [
          b,
          actorId,
          current.revision,
        ]),
        { code: "PT409" },
      );
    }
  });
});
