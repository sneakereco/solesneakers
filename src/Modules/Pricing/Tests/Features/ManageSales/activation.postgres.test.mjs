import assert from "node:assert/strict";
import test from "node:test";
import { withCheckoutDatabase } from "../../../../../../tests/database/fixtures/checkout-hardening.mjs";

test("only one service request can activate an observed pricing revision", async () => {
  const mode = process.env.CHECKOUT_HARDENING_SELF_TEST_MODE ?? "fresh";
  await withCheckoutDatabase(mode, async ({ admin, connect }) => {
    const state = async () =>
      (
        await admin.query(
          "select sales_enabled, revision::text from pricing_private.pricing_state",
        )
      ).rows[0];
    const initial = await state();
    assert.equal(initial.sales_enabled, false);
    const set = async (client, enabled, revision) =>
      (
        await client.query("select public.set_inventory_sales_enabled($1,$2) result", [
          enabled,
          revision,
        ])
      ).rows[0].result;
    for (const role of ["anon", "authenticated"]) {
      const client = await connect(role);
      await assert.rejects(set(client, true, initial.revision), { code: "42501" });
    }
    const clients = await Promise.all([connect("service_role"), connect("service_role")]);
    await assert.rejects(set(clients[0], null, initial.revision), { code: "22023" });
    await assert.rejects(set(clients[0], true, null), { code: "22023" });
    const results = await Promise.allSettled(
      clients.map((client) => set(client, true, initial.revision)),
    );
    const won = results.filter((result) => result.status === "fulfilled");
    const lost = results.filter((result) => result.status === "rejected");
    const next = String(BigInt(initial.revision) + 1n);
    assert.deepEqual(won, [
      { status: "fulfilled", value: { salesEnabled: true, pricingRevision: next } },
    ]);
    assert.equal(lost.length, 1);
    assert.equal(lost[0].reason.code, "PT409");
    assert.deepEqual(await state(), { sales_enabled: true, revision: next });
    await assert.rejects(set(clients[0], false, initial.revision), { code: "PT409" });
    assert.deepEqual(await set(clients[0], false, next), {
      salesEnabled: false,
      pricingRevision: String(BigInt(next) + 1n),
    });
    assert.equal((await state()).sales_enabled, false);
  });
});
