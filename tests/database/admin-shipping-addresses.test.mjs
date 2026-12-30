import assert from "node:assert/strict";
import test from "node:test";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";
import { seedActor } from "./fixtures/specialty-claims.mjs";
import {
  fixtureAddress,
  readContext,
  seedAdminShipping,
  saveFixtureQuote,
} from "./fixtures/admin-shipping.mjs";

test("effective correction preserves original data and survives Square resynchronization", async () => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_LEDGER_MODE ?? "fresh",
    async (fixture) => {
      const { admin: db } = fixture;
      const {
        actorId,
        orderIds: [orderId],
      } = await seedAdminShipping(fixture);
      const context = await readContext(db, orderId, actorId);
      assert.equal(context.recipient.line1, "10 Fixture Road");
      await db.query(
        "update public.order_shipping set phone='919ABC5550123' where order_id=$1",
        [orderId],
      );
      assert.equal(
        (await readContext(db, orderId, actorId)).recipient.phone,
        "919ABC5550123",
      );
      const corrected = { ...fixtureAddress, line1: "12 Fixture Road" };
      await db.query("select public.save_admin_shipping_address($1,$2,$3,$4,$5)", [
        orderId,
        actorId,
        context.revision,
        corrected,
        [orderId],
      ]);
      assert.equal(
        (
          await db.query("select line1 from public.order_shipping where order_id=$1", [
            orderId,
          ])
        ).rows[0].line1,
        "10 Fixture Road",
      );
      await db.query(
        "update public.order_shipping set line1='14 Fixture Road', square_synced_at=now() where order_id=$1",
        [orderId],
      );
      const updated = await readContext(db, orderId, actorId);
      assert.equal(updated.recipient.line1, "12 Fixture Road");
      assert.equal(updated.original.line1, "14 Fixture Road");
      const { actor: foreignActor } = await seedActor(db);
      await assert.rejects(readContext(db, orderId, foreignActor), { code: "42501" });
      await fixture.withPostgrest(
        async (api) => {
          const response = await api.rpc("read_admin_shipping_context", {
            p_order_id: orderId,
            p_actor_id: actorId,
          });
          assert.equal(response.error, null);
          assert.equal(response.data.recipient.line1, "12 Fixture Road");
          const saved = await api.rpc("save_admin_shipping_address", {
            p_order_id: orderId,
            p_actor_id: actorId,
            p_expected_revision: updated.revision,
            p_address: { ...fixtureAddress, line1: "16 Fixture Road" },
            p_affected_order_ids: [orderId],
          });
          assert.equal(saved.error, null);
          assert.equal(saved.data.recipient.line1, "16 Fixture Road");
          const denied = await api.rpc("read_admin_shipping_context", {
            p_order_id: orderId,
            p_actor_id: foreignActor,
          });
          assert.equal(denied.error?.code, "42501");
        },
        { safeUpdates: true },
      );
    },
  );
});

test("quotes survive unchanged Square resync but reject changed destination or origin", async () => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_LEDGER_MODE ?? "fresh",
    async (fixture) => {
      const { admin: db } = fixture;
      const {
        actorId,
        orderIds: [orderId],
      } = await seedAdminShipping(fixture);
      const quote = await saveFixtureQuote(db, orderId, actorId);
      await db.query(
        "update public.order_shipping set square_synced_at=now() where order_id=$1",
        [orderId],
      );
      assert.deepEqual(await readContext(db, orderId, actorId), quote.context);
      await db.query(
        "update public.order_shipping set line1='12 Fixture Road' where order_id=$1",
        [orderId],
      );
      await assert.rejects(
        db.query("select public.begin_admin_shipping_label_purchase($1,$2,$3,$4)", [
          actorId,
          quote.id,
          "fixture-rate",
          quote.context.revision,
        ]),
        { code: "40001" },
      );
      const updated = await saveFixtureQuote(db, orderId, actorId);
      await db.query(
        "update public.shipping_origins set line1='24 Fixture Road' where id=(select id from public.shipping_origins order by created_at,id limit 1)",
      );
      await assert.rejects(
        db.query("select public.begin_admin_shipping_label_purchase($1,$2,$3,$4)", [
          actorId,
          updated.id,
          "fixture-rate",
          updated.context.revision,
        ]),
        { code: "40001" },
      );
      assert.equal(
        (
          await db.query(
            "select count(*)::int n from public.admin_shipping_label_attempts where order_id=$1",
            [orderId],
          )
        ).rows[0].n,
        0,
      );
    },
  );
});
