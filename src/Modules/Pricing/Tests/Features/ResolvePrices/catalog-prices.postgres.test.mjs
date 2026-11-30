import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { seedPrize } from "../../../../../../tests/database/fixtures/specialty-claims.mjs";
import { withCheckoutDatabase } from "../../../../../../tests/database/fixtures/checkout-hardening.mjs";

test("catalog prices qualify the same variant before sorting, counting and pagination", async () => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_HARDENING_SELF_TEST_MODE ?? "fresh",
    async ({ admin, seedCatalog }) => {
      const sale = await seedCatalog({ stock: 2 });
      const regular = await seedCatalog({ stock: 1 });
      const productIds = [sale.productId, regular.productId];
      await admin.query(
        "update public.product_variants set sale_price_cents=case when id=$1 then 25000 else 18000 end where product_id=any($2)",
        [sale.variantId, productIds],
      );
      await admin.query("update pricing_private.pricing_state set sales_enabled=true");
      await admin.query(
        "insert into pricing_private.sale_rules(owner_id,id,name,product_id,percentage,starts_at,created_by,updated_by) values(public._single_store_compat_owner(),$1,'Catalog fixture',$2,40,now()-interval '1 hour',$3,$3)",
        [randomUUID(), sale.productId, randomUUID()],
      );
      const read = async (filters) =>
        (
          await admin.query(
            "select public.list_effectively_priced_products($1) catalog",
            [{ matchingProductIds: productIds, limit: 1, ...filters }],
          )
        ).rows[0].catalog;
      const first = await read({ sort: "price_asc" });
      assert.equal(first.total, 2);
      assert.equal(first.products[0].id, sale.productId);
      assert.equal(first.products[0].pricing.regularUnitCents, 25000);
      assert.equal(first.products[0].pricing.unitPriceCents, 15000);
      assert.equal(
        (await read({ sort: "price_desc" })).products[0].id,
        regular.productId,
      );
      assert.equal(
        (await read({ sort: "price_asc", page: 2 })).products[0].id,
        regular.productId,
      );
      assert.equal((await read({ priceMinCents: 14000, priceMaxCents: 16000 })).total, 1);
      assert.equal((await read({ priceMinCents: 24000 })).total, 0);
      const originalSize = (
        await admin.query("select size_id from product_variants where id=$1", [
          sale.variantId,
        ])
      ).rows[0].size_id;
      async function addVariant(cents, stock) {
        const size = (
          await admin.query(
            "insert into tag_sizes(size_type,canonical_label) values ('none',$1) returning id",
            [randomUUID()],
          )
        ).rows[0].id;
        const variant = (
          await admin.query(
            "insert into product_variants(tenant_id,product_id,size_id,sku,sale_price_cents,stock) values(public._single_store_compat_owner(),$1,$2,$3,$4,$5) returning id",
            [sale.productId, size, randomUUID(), cents, stock],
          )
        ).rows[0].id;
        return { size, variant };
      }
      const sold = await addVariant(100, 0);
      const cheaper = await addVariant(20000, 1);
      const allSizes = (await read({ sort: "price_asc" })).products[0];
      assert.equal(allSizes.pricing.variantId, cheaper.variant);
      assert.equal(allSizes.pricing.regularUnitCents, 20000);
      assert.equal(allSizes.pricing.unitPriceCents, 12000);
      assert.equal(allSizes.priceVaries, true);
      assert.equal((await read({ sizeIds: [sold.size] })).total, 0);
      const selected = (await read({ sizeIds: [originalSize], sort: "price_asc" }))
        .products[0];
      assert.equal(selected.pricing.variantId, sale.variantId);
      assert.equal(selected.priceVaries, false);
      assert.equal(
        (await read({ sizeIds: [originalSize], priceMaxCents: 12500 })).total,
        0,
      );
      assert.equal(
        (await read({ priceMinCents: 14000, priceMaxCents: 16000 })).products[0].pricing
          .variantId,
        sale.variantId,
      );
      const hidden = [await seedPrize(admin)];
      for (const change of [
        "is_active=false",
        "archived_at=now()",
        "go_live_at=now()+interval '1 hour'",
      ]) {
        const item = await seedCatalog({ stock: 2 });
        await admin.query("update products set " + change + " where id=$1", [
          item.productId,
        ]);
        hidden.push(item);
      }
      const unavailable = await seedCatalog({ stock: 0 });
      await admin.query("update products set is_out_of_stock=true where id=$1", [
        unavailable.productId,
      ]);
      for (const role of ["anon", "authenticated", "service_role"]) {
        await admin.query("set role " + role);
        try {
          for (const key of ["productIds", "variantIds"]) {
            const id =
              key === "productIds" ? unavailable.productId : unavailable.variantId;
            const forbidden = await admin.query(
              "select public.resolve_current_prices($1) result",
              [{ [key]: [id] }],
            );
            assert.deepEqual(
              forbidden.rows[0].result.prices,
              [],
              role + " " + key + " must omit a marked product",
            );
          }
          const offer = async (id) =>
            (
              await admin.query("select public.resolve_store_product_offer($1) offer", [
                id,
              ])
            ).rows[0].offer;
          assert.deepEqual((await offer(unavailable.productId)).availableVariantIds, []);
          const visible = await offer(sale.productId);
          assert.deepEqual(Object.keys(visible).sort(), ["availableVariantIds", "batch"]);
          assert.ok(!visible.availableVariantIds.includes(sold.variant));
          assert.ok(visible.availableVariantIds.includes(sale.variantId));
          assert.ok(visible.batch.prices.some((p) => p.variantId === sold.variant));
          const publicRows = await read({
            matchingProductIds: [
              ...productIds,
              unavailable.productId,
              ...hidden.map((v) => v.productId),
            ],
            stockStatus: "all",
            limit: 100,
          });
          assert.deepEqual(
            publicRows.products.map((p) => p.id).sort(),
            [...productIds].sort(),
          );
          assert.ok(!JSON.stringify(publicRows).includes("unit_cost"));
          assert.ok(!JSON.stringify(publicRows).includes("created_by"));
        } finally {
          await admin.query("reset role");
        }
      }

      // Exercise the nested catalog statement itself. EXPLAIN on the public
      // PL/pgSQL wrapper alone would reveal only a single Result node.
      await admin.query(
        `with added as (
      insert into products(tenant_id,name,condition,category,brand_id,size_type)
      select p.tenant_id,'Plan shoe '||i,p.condition,p.category,p.brand_id,p.size_type
      from products p cross join generate_series(1,520) n(i) where p.id=$1 returning id,tenant_id)
      insert into product_variants(tenant_id,product_id,size_id,sku,sale_price_cents,stock)
      select a.tenant_id,a.id,$2,a.id::text,18000,2 from added a`,
        [regular.productId, originalSize],
      );
      const brand = "Unbounded catalog brand";
      await admin.query(
        "update tag_brands set canonical_label=$1 where id=(select brand_id from products where id=$2)",
        [brand, regular.productId],
      );
      const lastId = (
        await admin.query("select id from products where name='Plan shoe 520'")
      ).rows[0].id;
      await admin.query(
        "update product_variants set sale_price_cents=25000 where product_id=$1",
        [lastId],
      );
      await admin.query(
        "insert into pricing_private.sale_rules(owner_id,id,name,product_id,percentage,starts_at,created_by,updated_by) values(public._single_store_compat_owner(),$1,'Page 521 offer',$2,40,now()-interval '1 hour',$3,$3)",
        [randomUUID(), lastId, randomUUID()],
      );
      const uncapped = async (filters) =>
        (
          await admin.query("select public.list_effectively_priced_products($1) page", [
            {
              q: brand,
              searchTerms: [brand.toLowerCase()],
              limit: 1,
              sort: "price_asc",
              ...filters,
            },
          ])
        ).rows[0].page;
      const complete = await uncapped({});
      assert.equal(
        complete.total,
        521,
        "brand membership includes the entire matching catalog before price sort",
      );
      assert.equal(complete.products[0].id, lastId);
      assert.equal(
        (await uncapped({ priceMinCents: 14000, priceMaxCents: 16000 })).total,
        1,
      );
      await admin.query("analyze products; analyze product_variants");
      // Explain the installed function's actual nested SELECT with its own PL/pgSQL
      // bindings. The harness role cannot load auto_explain; this diagnostic copy
      // exists only in this test connection's temporary schema.
      const source = (
        await admin.query(
          "select prosrc from pg_proc where oid='public.list_effectively_priced_products(jsonb)'::regprocedure",
        )
      ).rows[0].prosrc;
      const explained = source
        .replace(
          "with candidates as materialized",
          "for result in explain (analyze,buffers,format json) with candidates as materialized",
        )
        .replace(/into result;\s+return result;/, "loop return result; end loop;");
      assert.notEqual(explained, source);
      await admin.query(
        "create function pg_temp.explain_catalog(p_filters jsonb) returns jsonb language plpgsql set search_path='' as $fixture$" +
          explained +
          "$fixture$",
      );
      for (const [label, filters] of [
        ["normal", {}],
        ["search", { q: "Plan shoe", sort: "relevance", searchTerms: ["plan", "shoe"] }],
        ["range", { priceMinCents: 14000, priceMaxCents: 16000 }],
        ["price-sort", { sort: "price_desc" }],
      ]) {
        const plan = (
          await admin.query("select pg_temp.explain_catalog($1) plan", [filters])
        ).rows[0].plan[0].Plan;
        const nodes = [];
        function visit(node) {
          nodes.push(node["Node Type"]);
          for (const child of node.Plans ?? []) visit(child);
        }
        visit(plan);
        console.log(
          label +
            " actual plan: " +
            [...new Set(nodes)].join(", ") +
            "; " +
            plan["Actual Total Time"] +
            " ms; shared hits=" +
            plan["Shared Hit Blocks"],
        );
      }
    },
  );
});
