import assert from "node:assert/strict";
import test from "node:test";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";
import {
  readContext,
  saveFixtureQuote,
  seedAdminShipping,
} from "./fixtures/admin-shipping.mjs";

test("concurrent label reservations have one winner and unknown purchases never reopen", async () => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_LEDGER_MODE ?? "fresh",
    async (fixture) => {
      const { admin: db, connect } = fixture;
      const {
        actorId,
        orderIds: [orderId],
      } = await seedAdminShipping(fixture);
      const quote = await saveFixtureQuote(db, orderId, actorId);
      const first = await connect("service_role"),
        second = await connect("service_role");
      const args = [actorId, quote.id, "fixture-rate", quote.context.revision];
      const outcomes = await Promise.allSettled([
        first.query(
          "select public.begin_admin_shipping_label_purchase($1,$2,$3,$4) result",
          args,
        ),
        second.query(
          "select public.begin_admin_shipping_label_purchase($1,$2,$3,$4) result",
          args,
        ),
      ]);
      assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
      const attempt = outcomes.find((result) => result.status === "fulfilled").value
        .rows[0].result;
      await db.query(
        "select public.record_admin_shipping_label_evidence($1,'unknown',$2)",
        [
          attempt.attemptId,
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
      await db.query(
        "update public.admin_shipping_label_attempts set created_at=now()-interval '40 days' where id=$1",
        [attempt.attemptId],
      );
      await assert.rejects(
        db.query("select public.begin_admin_shipping_label_purchase($1,$2,$3,$4)", args),
        { code: "PT409" },
      );
      const context = await readContext(db, orderId, actorId);
      assert.equal(context.attention.includes("label_purchase_requires_review"), true);
      const customer = await connect("authenticated");
      await assert.rejects(
        customer.query(
          "update public.admin_shipping_label_attempts set state='failed' where id=$1",
          [attempt.attemptId],
        ),
        { code: "42501" },
      );
    },
  );
});

test("finalization atomically saves the label receipt and queues one notification", async () => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_LEDGER_MODE ?? "fresh",
    async (fixture) => {
      const { admin: db } = fixture;
      const {
        actorId,
        orderIds: [orderId],
      } = await seedAdminShipping(fixture);
      const quote = await saveFixtureQuote(db, orderId, actorId);
      const { attemptId } = (
        await db.query(
          "select public.begin_admin_shipping_label_purchase($1,$2,$3,$4) result",
          [actorId, quote.id, "fixture-rate", 0],
        )
      ).rows[0].result;
      const evidence = {
        transactionId: "fixture-transaction",
        rateId: "fixture-rate",
        providerStatus: "SUCCESS",
        trackingNumber: "fixture-tracking",
        trackingUrl: "https://example.invalid/tracking",
        labelUrl: "https://example.invalid/label",
        carrier: "USPS",
        costCents: 450,
        issues: [],
      };
      await db.query(
        "select public.record_admin_shipping_label_evidence($1,'purchased',$2)",
        [attemptId, evidence],
      );
      await db.query(
        "create function public.fail_fixture_label() returns trigger language plpgsql as $$ begin raise exception 'fixture persistence failure'; end $$",
      );
      await db.query(
        "create trigger fail_fixture_label before update of label_url on public.orders for each row execute function public.fail_fixture_label()",
      );
      await assert.rejects(
        db.query("select public.finalize_admin_shipping_label_purchase($1,$2)", [
          attemptId,
          evidence,
        ]),
        { code: "P0001" },
      );
      assert.equal(
        (
          await db.query(
            "select state from public.admin_shipping_label_attempts where id=$1",
            [attemptId],
          )
        ).rows[0].state,
        "purchased",
      );
      assert.equal(
        (await db.query("select label_url from public.orders where id=$1", [orderId]))
          .rows[0].label_url,
        null,
      );
      await db.query("drop trigger fail_fixture_label on public.orders");
      await db.query("drop function public.fail_fixture_label()");
      await fixture.withPostgrest(
        async (api) => {
          const result = await api.rpc("finalize_admin_shipping_label_purchase", {
            p_attempt_id: attemptId,
            p_evidence: evidence,
          });
          assert.equal(result.error, null);
          assert.equal(result.data.state, "succeeded");
        },
        { safeUpdates: true },
      );
      await db.query("select public.finalize_admin_shipping_label_purchase($1,$2)", [
        attemptId,
        evidence,
      ]);
      const order = (await db.query("select * from public.orders where id=$1", [orderId]))
        .rows[0];
      assert.equal(order.fulfillment_status, "ready_to_ship");
      assert.equal(order.actual_shipping_cost_cents, 450);
      assert.equal(order.status, "paid");
      assert.equal(Number(order.shipping), 10);
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from public.checkout_notification_outbox where order_id=$1 and kind='label_created'",
            [orderId],
          )
        ).rows[0].n,
        1,
      );
      const client = await fixture.connect("authenticated");
      await assert.rejects(
        client.query("select public.finalize_admin_shipping_label_purchase($1,$2)", [
          attemptId,
          evidence,
        ]),
        { code: "42501" },
      );
    },
  );
});
