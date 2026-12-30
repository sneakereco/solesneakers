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
        { code: "40001" },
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
