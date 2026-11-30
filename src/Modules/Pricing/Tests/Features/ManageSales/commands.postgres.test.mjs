import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { withCheckoutDatabase } from "../../../../../../tests/database/fixtures/checkout-hardening.mjs";
import { seedPrize } from "../../../../../../tests/database/fixtures/specialty-claims.mjs";

const mode = process.env.CHECKOUT_HARDENING_SELF_TEST_MODE ?? "fresh";
const future = "2098-02-01T05:00:00.0001Z";
const futureEnd = "2098-02-01T05:00:00.0009Z";
const category = { kind: "category", category: "accessories" };
const product = (item) => ({ kind: "product", productId: item.productId });
const draft = (changes = {}) => ({
  name: "<script>alert(1)</script>",
  scope: category,
  percentage: 20,
  startsAt: null,
  endsAt: null,
  excludedProductIds: [],
  ...changes,
});

function commands(db) {
  const call = async (sql, args) => (await db.query(sql, args)).rows[0].result;
  return {
    preview: (
      proposed,
      { page = 1, limit = 25, saleId = null, expectedRevision = null } = {},
    ) =>
      call("select public.preview_inventory_sale($1,$2,$3,$4,$5) result", [
        proposed,
        page,
        limit,
        saleId,
        expectedRevision,
      ]),
    list: (status = "all", page = 1, limit = 25) =>
      call("select public.list_inventory_sales($1,$2,$3) result", [status, page, limit]),
    apply: ({
      actor = randomUUID(),
      mutation = randomUUID(),
      action = "create",
      saleId = null,
      revision = null,
      pricingRevision = null,
      proposed = null,
    }) =>
      call("select public.apply_inventory_sale_mutation($1,$2,$3,$4,$5,$6,$7) result", [
        actor,
        mutation,
        action,
        saleId,
        revision,
        pricingRevision,
        proposed,
      ]),
    recover: (actor, mutation) =>
      call("select public.read_inventory_sale_mutation($1,$2) result", [actor, mutation]),
  };
}

test("authorized inventory sale commands", async (t) => {
  await withCheckoutDatabase(mode, async ({ admin, seedCatalog, connect }) => {
    const api = commands(admin);
    const currentRevision = async () =>
      (await admin.query("select revision::text from pricing_private.pricing_state"))
        .rows[0].revision;
    const enable = () =>
      admin.query("update pricing_private.pricing_state set sales_enabled=true");
    const expectRejected = async (work, expected) => {
      await admin.query("savepoint invalid_command");
      try {
        await assert.rejects(work, expected);
      } finally {
        await admin.query("rollback to savepoint invalid_command");
        await admin.query("release savepoint invalid_command");
      }
    };
    const scenario = (name, work) =>
      t.test(name, async () => {
        await admin.query("begin");
        try {
          await work();
        } finally {
          await admin.query("rollback");
        }
      });
    async function item({ stock = 3, cents = 1000, visible = true } = {}) {
      const seeded = await seedCatalog({ stock });
      await admin.query(
        "update public.products set is_active=$2, go_live_at=now()-interval '1 day' where id=$1",
        [seeded.productId, visible],
      );
      await admin.query(
        "update public.product_variants set sale_price_cents=$2 where id=$1",
        [seeded.variantId, cents],
      );
      return seeded;
    }

    await scenario(
      "committed requests replay before later staleness and retain their original actor-scoped result",
      async () => {
        const seeded = await item();
        const actor = randomUUID();
        const editor = randomUUID();
        const mutation = randomUUID();
        const proposed = draft({
          scope: product(seeded),
          startsAt: future,
          endsAt: futureEnd,
        });
        const initial = BigInt(await currentRevision());
        const args = { actor, mutation, proposed, pricingRevision: initial.toString() };
        const created = await api.apply(args);
        assert.equal(created.name, proposed.name);
        assert.equal(created.startsAt, "2098-02-01T05:00:00.0001+00:00");
        assert.equal(created.endsAt, "2098-02-01T05:00:00.0009+00:00");
        assert.equal(created.status, "scheduled");
        assert.equal(created.revision, 1);
        assert.equal(await currentRevision(), (initial + 1n).toString());

        const edited = await api.apply({
          actor: editor,
          action: "update",
          saleId: created.id,
          revision: 1,
          pricingRevision: await currentRevision(),
          proposed: { ...proposed, name: "Updated" },
        });
        assert.equal(edited.revision, 2);
        assert.deepEqual(await api.apply(args), created);
        assert.deepEqual(
          await api.apply({
            ...args,
            proposed: { ...proposed, startsAt: "2098-02-01T05:00:00.000100+00:00" },
          }),
          created,
        );
        assert.deepEqual(await api.recover(actor, mutation), created);
        assert.equal(await api.recover(editor, mutation), null);
        assert.equal(await currentRevision(), (initial + 2n).toString());

        await expectRejected(
          () => api.apply({ ...args, proposed: { ...proposed, percentage: 30 } }),
          { code: "PT409", message: "mutation_conflict" },
        );
        await expectRejected(
          async () =>
            api.apply({
              action: "update",
              saleId: created.id,
              revision: 1,
              pricingRevision: await currentRevision(),
              proposed,
            }),
          { code: "PT409", message: "sale_revision_changed" },
        );
        const listed = await api.list("scheduled");
        assert.equal(listed.total, 1);
        assert.equal(listed.sales[0].name, "Updated");
        assert.equal(listed.sales[0].createdBy, actor);
        assert.equal(listed.sales[0].updatedBy, editor);
      },
    );

    await scenario(
      "stopping is terminal and idempotent and stopped history remains visible",
      async () => {
        const seeded = await item();
        const proposed = draft({ scope: product(seeded) });
        const created = await api.apply({
          proposed,
          pricingRevision: await currentRevision(),
        });
        const stop = {
          actor: randomUUID(),
          mutation: randomUUID(),
          action: "stop",
          saleId: created.id,
          revision: 1,
        };
        const stopped = await api.apply(stop);
        assert.equal(stopped.status, "stopped");
        assert.equal(stopped.revision, 2);
        assert.deepEqual(await api.apply(stop), stopped);
        assert.deepEqual(await api.recover(stop.actor, stop.mutation), stopped);
        await expectRejected(
          async () =>
            api.apply({
              action: "update",
              saleId: created.id,
              revision: 2,
              pricingRevision: await currentRevision(),
              proposed,
            }),
          { code: "PT409", message: "sale_inactive" },
        );
        assert.equal((await api.list("active")).total, 0);
        assert.equal((await api.list("stopped")).sales[0].id, created.id);
        assert.equal((await api.list("stopped", 2, 1)).sales.length, 0);
      },
    );

    await scenario(
      "invalid product, specialty and exclusion scopes cannot preview or persist",
      async () => {
        const seeded = await item();
        const prize = await seedPrize(admin);
        const before = await currentRevision();
        const invalid = [
          draft({ scope: { kind: "product", productId: randomUUID() } }),
          draft({ scope: product(prize) }),
          draft({ scope: { kind: "category", category: "specialty" } }),
          draft({ scope: product(seeded), excludedProductIds: [seeded.productId] }),
          draft({ excludedProductIds: [prize.productId] }),
          draft({ extra: 1 }),
          draft({ percentage: "20" }),
          draft({ percentage: 20.5 }),
          draft({ startsAt: "2000-01-01T00:00:00Z" }),
          draft({ endsAt: "2000-01-01T00:00:00Z" }),
          draft({ startsAt: futureEnd, endsAt: future }),
        ];
        for (const proposed of invalid) {
          await expectRejected(() => api.preview(proposed), { code: "22023" });
          await expectRejected(() => api.apply({ proposed, pricingRevision: before }), {
            code: "22023",
          });
        }
        assert.equal(await currentRevision(), before);
        assert.equal((await api.list()).total, 0);
      },
    );

    await scenario(
      "category counts span the entire scope and only the inspection projection is paginated",
      async () => {
        const previewCategory = { kind: "category", category: "electronics" };
        const cheaper = await item({ cents: 101 });
        const excluded = await item();
        const low = await item({ cents: 1, stock: 0 });
        const hidden = await item({ visible: false });
        const stocked = await item();
        await admin.query(
          "update public.products set category='electronics' where id=any($1::uuid[])",
          [[cheaper, excluded, low, hidden, stocked].map(({ productId }) => productId)],
        );
        await admin.query("update public.products set condition='used' where id=$1", [
          stocked.productId,
        ]);
        await enable();
        await api.apply({
          proposed: draft({ scope: product(cheaper), percentage: 70 }),
          pricingRevision: await currentRevision(),
        });
        const baseline = await api.preview(
          draft({
            scope: previewCategory,
            excludedProductIds: [excluded.productId],
            percentage: 50,
          }),
          { limit: 2 },
        );
        const next = await api.preview(
          draft({
            scope: previewCategory,
            excludedProductIds: [excluded.productId],
            percentage: 50,
          }),
          { page: 2, limit: 2 },
        );
        const final = await api.preview(
          draft({
            scope: previewCategory,
            excludedProductIds: [excluded.productId],
            percentage: 50,
          }),
          { page: 3, limit: 2 },
        );
        for (const row of [baseline, next, final]) {
          assert.equal(row.membershipProductCount, 5);
          assert.equal(row.purchasableProductCount, 3);
          assert.equal(row.discountedVariantCount, 2);
          assert.equal(row.excludedProductCount, 1);
          assert.equal(row.betterSaleVariantCount, 1);
          assert.equal(row.total, 5);
        }
        const results = new Map(
          [baseline, next, final].flatMap((row) =>
            row.products.map((p) => [p.productId, p]),
          ),
        );
        assert.equal(results.size, 5);
        assert.equal(results.get(cheaper.productId).before[0].unitPriceCents, 30);
        assert.equal(results.get(cheaper.productId).after[0].unitPriceCents, 30);
        assert.equal(results.get(excluded.productId).excluded, true);
        assert.equal(results.get(excluded.productId).after[0].unitPriceCents, 1000);
        assert.equal(results.get(low.productId).after[0].appliedSale, null);
        assert.equal(results.get(hidden.productId).after[0].unitPriceCents, 500);
        assert.equal(results.get(stocked.productId).after[0].unitPriceCents, 500);
        assert.equal((await api.list()).total, 1);
      },
    );

    await scenario(
      "preview counts an existing winner when the draft saves zero cents, unless its product is excluded",
      async () => {
        const seeded = await item({ cents: 2 });
        const scope = { kind: "category", category: "electronics" };
        await admin.query(
          "update public.products set category='electronics' where id=$1",
          [seeded.productId],
        );
        await enable();
        const winner = await api.apply({
          proposed: draft({ scope: product(seeded), percentage: 50 }),
          pricingRevision: await currentRevision(),
        });
        const proposed = draft({ scope, percentage: 10 });
        const preview = await api.preview(proposed);
        assert.equal(preview.products[0].after[0].unitPriceCents, 1);
        assert.equal(preview.products[0].after[0].appliedSale.id, winner.id);
        assert.equal(preview.discountedVariantCount, 0);
        assert.equal(preview.betterSaleVariantCount, 1);
        const excluded = await api.preview({
          ...proposed,
          excludedProductIds: [seeded.productId],
        });
        assert.equal(excluded.products[0].excluded, true);
        assert.equal(excluded.products[0].after[0].appliedSale.id, winner.id);
        assert.equal(excluded.betterSaleVariantCount, 0);
      },
    );

    await scenario(
      "a stocked product flagged out of stock remains in scope but is not purchasable",
      async () => {
        const seeded = await item({ stock: 3 });
        const proposed = draft({ scope: product(seeded) });
        assert.equal((await api.preview(proposed)).purchasableProductCount, 1);
        await admin.query("update public.products set is_out_of_stock=true where id=$1", [
          seeded.productId,
        ]);
        const preview = await api.preview(proposed);
        assert.equal(preview.membershipProductCount, 1);
        assert.equal(preview.products[0].after[0].variantId, seeded.variantId);
        assert.equal(preview.purchasableProductCount, 0);
      },
    );

    await scenario(
      "future preview is read-only and uses canonical rounding even while application is disabled",
      async () => {
        const seeded = await item({ cents: 101 });
        const proposed = draft({
          scope: product(seeded),
          startsAt: future,
          endsAt: futureEnd,
          percentage: 50,
        });
        const before = await currentRevision();
        const preview = await api.preview(proposed);
        assert.equal(preview.evaluatedAt, "2098-02-01T05:00:00.0001+00:00");
        assert.equal(preview.pricingRevision, before);
        assert.equal(preview.discountedVariantCount, 1);
        assert.equal(preview.products[0].before[0].unitPriceCents, 101);
        assert.equal(preview.products[0].after[0].unitPriceCents, 51);
        assert.equal(await currentRevision(), before);
        assert.equal((await api.list()).total, 0);
      },
    );

    await scenario(
      "an edit preview replaces the old rule and preserves its tie priority",
      async () => {
        const seeded = await item({ cents: 101 });
        await enable();
        const proposed = draft({ scope: product(seeded), percentage: 60 });
        const created = await api.apply({
          proposed,
          pricingRevision: await currentRevision(),
        });
        await api.apply({
          proposed: { ...proposed, percentage: 40 },
          pricingRevision: await currentRevision(),
        });
        const edited = await api.preview(
          { ...proposed, percentage: 40 },
          { saleId: created.id, expectedRevision: 1 },
        );
        assert.equal(edited.products[0].before[0].unitPriceCents, 40);
        assert.equal(edited.products[0].after[0].unitPriceCents, 61);
        assert.equal(edited.products[0].after[0].appliedSale.id, created.id);
        assert.equal(edited.products[0].after[0].appliedSale.revision, 2);
        assert.equal(edited.discountedVariantCount, 1);
        assert.equal(edited.betterSaleVariantCount, 0);
        assert.equal(
          (await api.list("active")).sales.find(({ id }) => id === created.id).percentage,
          60,
        );
      },
    );

    await scenario(
      "a changed preview revision aborts before writing a second rule",
      async () => {
        const seeded = await item();
        const proposed = draft({ scope: product(seeded) });
        const preview = await api.preview(proposed);
        await api.apply({ proposed, pricingRevision: preview.pricingRevision });
        await expectRejected(
          () => api.apply({ proposed, pricingRevision: preview.pricingRevision }),
          { code: "PT409", message: "pricing_revision_changed" },
        );
        assert.equal((await api.list()).total, 1);
      },
    );

    await scenario(
      "retained exclusions survive moves and order does not change the mutation identity",
      async () => {
        const first = await item();
        const second = await item();
        const ids = [second.productId, first.productId];
        const args = {
          actor: randomUUID(),
          mutation: randomUUID(),
          pricingRevision: await currentRevision(),
          proposed: draft({ excludedProductIds: ids }),
        };
        const created = await api.apply(args);
        await admin.query("update public.products set category='clothing' where id=$1", [
          first.productId,
        ]);
        assert.deepEqual(
          await api.apply({
            ...args,
            proposed: draft({ excludedProductIds: [...ids].reverse() }),
          }),
          created,
        );
        const preview = await api.preview(args.proposed, {
          saleId: created.id,
          expectedRevision: 1,
        });
        assert.equal(preview.excludedProductCount, 1);
        const saved = await api.apply({
          action: "update",
          saleId: created.id,
          revision: 1,
          pricingRevision: preview.pricingRevision,
          proposed: args.proposed,
        });
        assert.deepEqual(saved.excludedProductIds, [...ids].sort());
      },
    );

    await t.test(
      "staff RPCs are callable exclusively by service_role and private relations stay inaccessible",
      async () => {
        await item();
        for (const role of ["anon", "authenticated", "service_role"]) {
          const client = await connect(role);
          const roleApi = commands(client);
          await assert.rejects(
            client.query("select * from pricing_private.sale_mutations"),
            { code: "42501" },
          );
          const exercises = [
            () => roleApi.list(),
            () => roleApi.preview(draft()),
            () => roleApi.apply({}),
            () => roleApi.recover(randomUUID(), randomUUID()),
          ];
          if (role === "service_role") {
            assert.ok(Array.isArray((await roleApi.list()).sales));
            assert.equal(
              typeof (await roleApi.preview(draft())).pricingRevision,
              "string",
            );
            await assert.rejects(roleApi.apply({}), { code: "22023" });
            assert.equal(await roleApi.recover(randomUUID(), randomUUID()), null);
          } else {
            for (const invoke of exercises)
              await assert.rejects(invoke, { code: "42501" });
          }
        }
      },
    );

    await t.test(
      "simultaneous editors preserve the first accepted revision",
      async () => {
        const seeded = await item();
        const first = commands(await connect("service_role"));
        const second = commands(await connect("service_role"));
        const proposed = draft({ scope: product(seeded) });
        const started = await first.apply({
          proposed,
          pricingRevision: await currentRevision(),
        });
        const patch = {
          action: "update",
          saleId: started.id,
          revision: started.revision,
          pricingRevision: await currentRevision(),
        };
        const results = await Promise.allSettled([
          first.apply({
            ...patch,
            proposed: { ...proposed, startsAt: started.startsAt, name: "First editor" },
          }),
          second.apply({
            ...patch,
            proposed: { ...proposed, startsAt: started.startsAt, name: "Second editor" },
          }),
        ]);
        const winner = results.filter((result) => result.status === "fulfilled");
        const stale = results.filter((result) => result.status === "rejected");
        assert.equal(winner.length, 1);
        assert.equal(stale.length, 1);
        assert.equal(stale[0].reason.code, "PT409");
        assert.equal(stale[0].reason.message, "sale_revision_changed");
        const saved = (await api.list("active")).sales.find(
          ({ id }) => id === started.id,
        );
        assert.equal(saved.name, winner[0].value.name);
        assert.equal(saved.startsAt, started.startsAt);
        assert.equal(saved.revision, 2);
      },
    );

    await t.test(
      "simultaneous same-identity callers commit one exact response",
      async () => {
        const seeded = await item();
        const first = commands(await connect("service_role"));
        const second = commands(await connect("service_role"));
        const args = {
          actor: randomUUID(),
          mutation: randomUUID(),
          proposed: draft({ scope: product(seeded) }),
          pricingRevision: await currentRevision(),
        };
        const [one, two] = await Promise.all([first.apply(args), second.apply(args)]);
        assert.deepEqual(one, two);
        assert.deepEqual(await first.recover(args.actor, args.mutation), one);
        assert.equal(
          await currentRevision(),
          (BigInt(args.pricingRevision) + 1n).toString(),
        );
      },
    );
  });
});
