import assert from "node:assert/strict";
import test from "node:test";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";
import {
  seedAdminShipping,
  saveFixtureQuote,
  readContext,
} from "./fixtures/admin-shipping.mjs";
test("one purchase projects all members and shared milestones preserve financial state", async () => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_LEDGER_MODE ?? "fresh",
    async (fixture) => {
      const { admin: db } = fixture,
        {
          actorId,
          orderIds: [a, b, c],
        } = await seedAdminShipping(fixture, { orders: 3 });
      for (const child of [b, c])
        await db.query("select public.attach_admin_shipping_companion($1,$2,$3,0)", [
          child,
          a,
          actorId,
        ]);
      await assert.rejects(
        db.query(
          "select public.write_staff_order_fulfillment($1,'fulfill',$2,'USPS','fixture-tracking')",
          [b, actorId],
        ),
        { code: "40001" },
      );
      const quote = await saveFixtureQuote(db, a, actorId);
      const attempt = (
        await db.query(
          "select public.begin_admin_shipping_label_purchase($1,$2,'fixture-rate',$3) result",
          [actorId, quote.id, quote.context.revision],
        )
      ).rows[0].result;
      const before = (
        await db.query(
          "select public.record_shippo_tracking_update('fixture-tracking','shipped','USPS',null) result",
        )
      ).rows[0].result;
      assert.equal(before.matched, false);
      await db.query("update public.orders set status='refunded' where id=$1", [c]);
      const evidence = {
        transactionId: "fixture-group-transaction",
        rateId: "fixture-rate",
        providerStatus: "SUCCESS",
        trackingNumber: "fixture-tracking",
        trackingUrl: "https://example.invalid/tracking",
        labelUrl: "https://example.invalid/label",
        carrier: "USPS",
        costCents: 450,
        issues: [],
      };
      await fixture.withPostgrest(
        async (api) => {
          const result = await api.rpc("finalize_admin_shipping_label_purchase", {
            p_attempt_id: attempt.attemptId,
            p_evidence: evidence,
          });
          assert.equal(result.error, null);
        },
        { safeUpdates: true },
      );
      const rows = (
        await db.query("select * from public.orders where id=any($1)", [[a, b, c]])
      ).rows;
      assert.equal(
        rows.every(
          (row) =>
            row.fulfillment_status === "ready_to_ship" &&
            row.tracking_number === "fixture-tracking",
        ),
        true,
      );
      assert.equal(rows.filter((row) => row.label_url !== null).length, 1);
      assert.equal(
        rows.filter((row) => row.actual_shipping_cost_cents !== null).length,
        1,
      );
      assert.equal(rows.find((row) => row.id === c).status, "refunded");
      assert.equal(
        rows.every((row) => Number(row.shipping) === 10 && Number(row.total) === 110),
        true,
      );
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from public.checkout_notification_outbox where order_id=any($1) and kind='label_created'",
            [[a, b, c]],
          )
        ).rows[0].n,
        1,
      );
      const attention = await readContext(db, a, actorId);
      assert.equal(attention.attention.includes("companion_requires_review"), true);
      await db.query(
        "select public.write_staff_order_fulfillment($1,'fulfill',$2,'USPS','fixture-tracking')",
        [b, actorId],
      );
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from public.orders where id=any($1) and fulfillment_status='shipped'",
            [[a, b, c]],
          )
        ).rows[0].n,
        3,
      );
      for (const status of ["shipped", "delivered", "delivered", "shipped"])
        await db.query(
          "select public.record_shippo_tracking_update('fixture-tracking',$1,'USPS',null)",
          [status],
        );
      const final = (
        await db.query("select * from public.orders where id=any($1)", [[a, b, c]])
      ).rows;
      assert.equal(
        final.every((row) => row.fulfillment_status === "delivered"),
        true,
      );
      assert.equal(final.find((row) => row.id === c).status, "refunded");
      for (const kind of ["label_created", "shipping_update", "delivery_confirmation"])
        assert.equal(
          (
            await db.query(
              "select count(*)::int n from public.checkout_notification_outbox where order_id=any($1) and kind=$2",
              [[a, b, c], kind],
            )
          ).rows[0].n,
          1,
        );
      const memberships = (
        await db.query(
          "select n.order_id,count(*)::int n from public.admin_shipping_notification_orders n join public.checkout_notification_outbox o on o.id=n.notification_id where n.order_id=any($1) group by n.order_id",
          [[a, b, c]],
        )
      ).rows;
      assert.equal(memberships.length, 3);
      assert.equal(
        memberships.every((row) => row.n === 3),
        true,
      );
      const captured = (
        await db.query(
          "select payload from public.checkout_notification_outbox where order_id=$1 and kind='label_created'",
          [a],
        )
      ).rows[0].payload.shippingTogether;
      await db.query(
        "update public.orders set guest_email='changed@example.invalid' where id=$1",
        [a],
      );
      assert.equal(captured.recipientEmail, "buyer@example.invalid");
      const retained = (
        await db.query(
          "select payload from public.checkout_notification_outbox where order_id=$1 and kind='label_created'",
          [a],
        )
      ).rows[0].payload.shippingTogether;
      assert.deepEqual(retained, captured);
      const service = await fixture.connect("service_role");
      await assert.rejects(
        service.query(
          "delete from public.admin_shipping_notification_orders where order_id=$1",
          [b],
        ),
        { code: "42501" },
      );
      await fixture.withPostgrest(
        async (api) => {
          const refused = await api.rpc("insert_admin_shipping_guest_token", {
            p_order_id: a,
            p_recipient_email: captured.recipientEmail,
            p_token_hash: "a".repeat(64),
            p_expires_at: new Date(Date.now() + 86400000).toISOString(),
          });
          assert.equal(refused.error, null);
          assert.equal(refused.data, false);
          const accepted = await api.rpc("insert_admin_shipping_guest_token", {
            p_order_id: b,
            p_recipient_email: captured.recipientEmail,
            p_token_hash: "b".repeat(64),
            p_expires_at: new Date(Date.now() + 86400000).toISOString(),
          });
          assert.equal(accepted.error, null);
          assert.equal(accepted.data, true);
        },
        { safeUpdates: true },
      );
    },
  );
});
