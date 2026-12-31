import assert from "node:assert/strict";
import test from "node:test";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";
import { seedAdminShipping, saveFixtureQuote } from "./fixtures/admin-shipping.mjs";
test("retention preserves purchase receipts and unresolved attempts", async () => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_LEDGER_MODE ?? "fresh",
    async (fixture) => {
      const { admin: db } = fixture;
      const { actorId, orderIds } = await seedAdminShipping(fixture, { orders: 5 });
      for (let index = 0; index < 5; index++) {
        const quote = await saveFixtureQuote(db, orderIds[index], actorId);
        const attempt = (
          await db.query(
            "select public.begin_admin_shipping_label_purchase($1,$2,$3,$4) result",
            [actorId, quote.id, "fixture-rate", 0],
          )
        ).rows[0].result;
        const state = ["failed", "submitting", "unknown", "purchased", "succeeded"][
          index
        ];
        if (state !== "submitting") {
          const evidence = {
            transactionId: "retention-txn-" + index,
            rateId: "fixture-rate",
            providerStatus:
              state === "failed" ? "ERROR" : state === "unknown" ? "UNKNOWN" : "SUCCESS",
            trackingNumber: null,
            trackingUrl: null,
            labelUrl: null,
            carrier: "USPS",
            costCents: null,
            issues: [],
          };
          if (state === "succeeded") {
            evidence.trackingNumber = "retention-track";
            evidence.labelUrl = "https://example.invalid/label";
            await db.query(
              "select public.finalize_admin_shipping_label_purchase($1,$2)",
              [attempt.attemptId, evidence],
            );
          } else
            await db.query(
              "select public.record_admin_shipping_label_evidence($1,$2,$3)",
              [attempt.attemptId, state, evidence],
            );
        }
        await db.query(
          "update public.admin_shipping_label_attempts set created_at=now()-interval '40 days',updated_at=now()-interval '40 days' where id=$1",
          [attempt.attemptId],
        );
      }
      await db.query(
        "insert into public.admin_shipping_diagnostics(order_id,actor_id,stage,details,created_at) values($1,$2,'rates','{}',now()-interval '40 days')",
        [orderIds[0], actorId],
      );
      await fixture.withPostgrest(
        async (api) => {
          const result = await api.rpc("prune_admin_shipping_diagnostics", {
            p_limit: 500,
          });
          assert.equal(result.error, null);
          assert.equal(result.data.failedAttempts, 1);
          assert.equal(result.data.diagnostics, 1);
        },
        { safeUpdates: true },
      );
      assert.deepEqual(
        (
          await db.query(
            "select state from public.admin_shipping_label_attempts where order_id=any($1) order by state",
            [orderIds],
          )
        ).rows.map((row) => row.state),
        ["purchased", "submitting", "succeeded", "unknown"],
      );
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from public.admin_shipping_quotes where order_id=any($1)",
            [orderIds],
          )
        ).rows[0].n,
        5,
      );
    },
  );
});
