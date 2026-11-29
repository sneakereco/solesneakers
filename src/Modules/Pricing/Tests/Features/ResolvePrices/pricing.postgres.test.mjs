import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { withCheckoutDatabase } from "../../../../../../tests/database/fixtures/checkout-hardening.mjs";

import { seedPrize } from "../../../../../../tests/database/fixtures/specialty-claims.mjs";

const start = "2032-02-01T05:00:00Z";
const end = "2032-02-02T05:00:00Z";
const mode = process.env.CHECKOUT_HARDENING_SELF_TEST_MODE ?? "fresh";

test("canonical sale pricing", async (t) => {
  await withCheckoutDatabase(mode, async ({ admin, seedCatalog, connect }) => {
    // Each case rolls back its catalog, rules, and activation independently.
    const scenario = (name, run) =>
      t.test(name, async () => {
        await admin.query("begin");
        try {
          await run();
        } finally {
          await admin.query("rollback");
        }
      });
    async function catalog(cents = 1000) {
      const item = await seedCatalog({ stock: 3 });
      await admin.query(
        "update public.product_variants set sale_price_cents=$2 where id=$1",
        [item.variantId, cents],
      );
      return item;
    }
    const enable = () =>
      admin.query("update pricing_private.pricing_state set sales_enabled=true");
    async function sale({
      productId,
      category,
      percentage,
      startsAt = start,
      endsAt = null,
      createdAt = start,
      id = randomUUID(),
    }) {
      await admin.query(
        `insert into pricing_private.sale_rules
        (owner_id,id,name,product_id,category,percentage,starts_at,ends_at,created_at,created_by,updated_by)
        values(public._single_store_compat_owner(),$1,'Fixture sale',$2,$3,$4,$5,$6,$7,$8,$8)`,
        [
          id,
          productId ?? null,
          category ?? null,
          percentage,
          startsAt,
          endsAt,
          createdAt,
          randomUUID(),
        ],
      );
      return { id };
    }
    async function batch(ids, when = start) {
      return (
        await admin.query(
          "select pricing_private.resolve_prices(public._single_store_compat_owner(),$1,$2) price",
          [ids, when],
        )
      ).rows[0].price;
    }
    async function at(item, when = start) {
      return (await batch([item.variantId], when)).prices[0];
    }
    for (const [cents, percentage, expected] of [
      [20000, 20, 16000],
      [25000, 20, 20000],
      [101, 50, 51],
      [2147483647, 20, 1717986918],
    ]) {
      await scenario(
        `${cents} cents at ${percentage}% costs ${expected} cents`,
        async () => {
          const item = await catalog(cents);
          await enable();
          const rule = await sale({ productId: item.productId, percentage });
          const price = await at(item);
          assert.equal(price.unitPriceCents, expected);
          assert.equal(price.appliedSale.id, rule.id);
          assert.equal(price.regularUnitCents, cents);
          assert.equal(price.savingsUnitCents, cents - expected);
        },
      );
    }
    for (const cents of [0, 1]) {
      await scenario(`no savings for ${cents} cents at 99%`, async () => {
        const item = await catalog(cents);
        await enable();
        await sale({ productId: item.productId, percentage: 99 });
        assert.equal((await at(item)).appliedSale, null);
        assert.equal((await at(item)).unitPriceCents, cents);
      });
    }
    await scenario(
      "best of product 30% and category 20% wins without stacking",
      async () => {
        const item = await catalog();
        await enable();
        const product30 = await sale({ productId: item.productId, percentage: 30 });
        await sale({ category: "accessories", percentage: 20 });
        assert.equal((await at(item)).appliedSale.id, product30.id);
        assert.equal((await at(item)).unitPriceCents, 700);
      },
    );
    await scenario(
      "rounded ties prefer product, older creation, then stable ID",
      async () => {
        const item = await catalog(3);
        await enable();
        const older = "2032-01-01T00:00:00Z";
        const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()].sort();
        await sale({
          id: ids[0],
          category: "accessories",
          percentage: 50,
          createdAt: older,
        });
        await sale({ id: ids[1], productId: item.productId, percentage: 34 });
        assert.equal((await at(item)).appliedSale.id, ids[1]);
        await sale({
          id: ids[3],
          productId: item.productId,
          percentage: 40,
          createdAt: older,
        });
        assert.equal((await at(item)).appliedSale.id, ids[3]);
        await sale({
          id: ids[2],
          productId: item.productId,
          percentage: 40,
          createdAt: older,
        });
        assert.equal((await at(item)).appliedSale.id, ids[2]);
      },
    );
    await scenario(
      "includes start, excludes end, reports the next eligible boundary",
      async () => {
        const item = await catalog();
        await enable();
        const rule = await sale({
          productId: item.productId,
          percentage: 50,
          endsAt: end,
        });
        // A scheduled weaker rule cannot change this winner before it ends.
        await sale({
          productId: item.productId,
          percentage: 10,
          startsAt: "2032-02-01T06:00:00Z",
          endsAt: end,
        });
        const before = await batch([item.variantId], "2032-01-31T23:00:00Z");
        assert.equal(before.prices[0].appliedSale, null);
        assert.equal(Date.parse(before.nextChangeAt), Date.parse(start));
        const active = await batch([item.variantId], start);
        assert.equal(active.prices[0].appliedSale.id, rule.id);
        assert.equal(Date.parse(active.nextChangeAt), Date.parse(end));
        assert.equal((await at(item, end)).appliedSale, null);
        assert.equal((await batch([item.variantId], end)).nextChangeAt, null);
      },
    );
    await scenario(
      "new members, moved members, exclusions, separate product rules and stopped sales",
      async () => {
        const first = await catalog();
        await enable();
        const category = await sale({ category: "accessories", percentage: 20 });
        const joined = await catalog();
        assert.equal((await at(joined)).appliedSale.id, category.id);
        await admin.query(
          "insert into pricing_private.sale_rule_exclusions(sale_id, product_id) values($1,$2)",
          [category.id, first.productId],
        );
        const move = (item, category) =>
          admin.query("update products set category=$1 where id=$2", [
            category,
            item.productId,
          ]);
        await move(joined, "electronics");
        assert.equal((await at(joined)).appliedSale, null);
        await move(first, "electronics");
        await move(first, "accessories");
        assert.equal((await at(first)).appliedSale, null);
        const product = await sale({ productId: first.productId, percentage: 10 });
        assert.equal((await at(first)).appliedSale.id, product.id);
        await admin.query(
          "update pricing_private.sale_rules set stopped_at=$2 where id=$1",
          [product.id, start],
        );
        assert.equal((await at(first)).appliedSale, null);
        const prize = await seedPrize(admin);
        await sale({ productId: prize.productId, percentage: 10 });
        assert.equal((await at(prize)).appliedSale, null);
      },
    );
    await scenario(
      "disabled pricing returns regular amounts and no scheduled change",
      async () => {
        const item = await catalog();
        await sale({ productId: item.productId, percentage: 20 });
        const result = await batch([item.variantId]);
        assert.equal(typeof result.pricingRevision, "string");
        assert.deepEqual(result.prices, [
          {
            ...item,
            regularUnitCents: 1000,
            unitPriceCents: 1000,
            savingsUnitCents: 0,
            appliedSale: null,
          },
        ]);
        assert.equal(result.nextChangeAt, null);
      },
    );
    await scenario("product deletion retains its sale history", async () => {
      const item = await catalog();
      const rule = await sale({ productId: item.productId, percentage: 20 });
      await admin.query("delete from public.products where id=$1", [item.productId]);
      assert.equal(
        (
          await admin.query(
            "select product_id from pricing_private.sale_rules where id=$1",
            [rule.id],
          )
        ).rows[0].product_id,
        item.productId,
      );
    });
    const publicRead = (client, selection) =>
      client.query("select public.resolve_current_prices($1) batch", [selection]);
    for (const role of ["anon", "authenticated", "service_role"]) {
      await scenario(role + " reads only current visible ordinary pricing", async () => {
        const visible = await catalog();
        const hidden = [await seedPrize(admin)];
        for (const change of [
          "is_active=false",
          "archived_at=now()",
          "go_live_at=now()+interval '1 hour'",
        ]) {
          const item = await catalog();
          await admin.query("update products set " + change + " where id=$1", [
            item.productId,
          ]);
          hidden.push(item);
        }
        await enable();
        const rule = await sale({
          productId: visible.productId,
          percentage: 10,
          startsAt: "2001-01-01T00:00:00Z",
        });
        await admin.query("set local role " + role);
        for (const [key, ids] of [
          ["variantIds", [visible, ...hidden].map((i) => i.variantId)],
          ["productIds", [visible, ...hidden].map((i) => i.productId)],
        ]) {
          const { batch } = (await publicRead(admin, { [key]: [...ids, ids[0]] }))
            .rows[0];
          assert.deepEqual(Object.keys(batch).sort(), [
            "evaluatedAt",
            "nextChangeAt",
            "prices",
            "pricingRevision",
          ]);
          assert.deepEqual(batch.prices, [
            {
              ...visible,
              regularUnitCents: 1000,
              unitPriceCents: 900,
              savingsUnitCents: 100,
              appliedSale: {
                id: rule.id,
                revision: 1,
                name: "Fixture sale",
                percentage: 10,
              },
            },
          ]);
        }
      });
      await scenario(
        role + " has no direct access to private pricing storage or time override",
        async () => {
          const reader = await connect(role);
          await assert.rejects(reader.query("select * from pricing_private.sale_rules"), {
            code: "42501",
          });
          await assert.rejects(
            reader.query("select pricing_private.resolve_prices(null,'{}',now())"),
            { code: "42501" },
          );
          for (const selection of [
            { variantIds: [randomUUID()], observedAt: end },
            { variantIds: [randomUUID()], owner: randomUUID() },
            { productIds: [randomUUID()], variantIds: [randomUUID()] },
          ]) {
            await assert.rejects(publicRead(reader, selection), { code: "22023" });
          }
        },
      );
    }
    await scenario(
      "direct RPC enforces distinct ID limits for each selection",
      async () => {
        await catalog();
        await admin.query("set local role anon");
        for (const [key, limit] of [
          ["productIds", 100],
          ["variantIds", 200],
        ]) {
          const ids = Array.from({ length: limit }, () => randomUUID());
          assert.deepEqual(
            (await publicRead(admin, { [key]: [...ids, ids[0]] })).rows[0].batch.prices,
            [],
          );
          await admin.query("savepoint malformed");
          await assert.rejects(publicRead(admin, { [key]: [...ids, randomUUID()] }), {
            code: "22023",
          });
          await admin.query("rollback to malformed");
        }
      },
    );
  });
});
