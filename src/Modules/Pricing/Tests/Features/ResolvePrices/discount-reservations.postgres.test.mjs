import { reserve as reserveHistorical } from "../../../../../../tests/database/fixtures/single-store-expansion.mjs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  withCheckoutDatabase,
  raceAtRowLock,
} from "../../../../../../tests/database/fixtures/checkout-hardening.mjs";

test("discounted checkout allocation", async (t) => {
  await withCheckoutDatabase(
    process.env.CHECKOUT_HARDENING_SELF_TEST_MODE ?? "fresh",
    async ({ admin, connect, seedCatalog, seedOrder }) => {
      const shopper = await connect("service_role"),
        other = await connect("service_role");
      const seed = async (cents = 20000) => {
        const item = await seedCatalog({ stock: 1 });
        await admin.query(
          "update products set is_active=true,is_out_of_stock=false,go_live_at=now()-interval '1 minute' where id=$1",
          [item.productId],
        );
        await admin.query("update product_variants set sale_price_cents=$2 where id=$1", [
          item.variantId,
          cents,
        ]);
        return item;
      };
      await seed();
      const tenantId = (
        await admin.query("select public._single_store_compat_owner() id")
      ).rows[0].id;
      const req = (items) => ({
        version: 2,
        action: "reserve",
        tenantId,
        userId: null,
        guestEmail: "guest@fixture.invalid",
        ownerBinding: "guest:" + "a".repeat(64),
        fulfillment: "pickup",
        currency: "USD",
        paymentMethod: "card",
        idempotencyKey: randomUUID(),
        cartHash: "b".repeat(64),
        subtotalCents: items.reduce((sum, i) => sum + i.lineTotalCents, 0),
        shippingCents: 0,
        taxCents: 80,
        totalCents: items.reduce((sum, i) => sum + i.lineTotalCents, 0) + 80,
        taxCalculationId: "square:calculated",
        customerState: "SC",
        shippingAddress: null,
        billingAddress: {
          givenName: "Fixture",
          familyName: "Buyer",
          line1: "123 Main St",
          city: "Charleston",
          state: "SC",
          postalCode: "29401",
          country: "US",
        },
        pickupContact: { name: "Fixture Buyer", phone: "5555555555" },
        protectionEvidence: {
          version: 2,
          bot_verdict: "passed",
          client_ip_masked: "127.0.0.0/24",
          normalized_email_hmac: "0".repeat(64),
          created_at: new Date().toISOString(),
          shipping_address_override_confirmed: false,
          device_session_id: randomUUID(),
          payment_method: "card",
        },
        items,
      });
      const enable = (on) =>
        admin.query(
          "update pricing_private.pricing_state set sales_enabled=$1 where singleton",
          [on],
        );
      const sale = async (item, category = false) =>
        (
          await admin.query(
            "insert into pricing_private.sale_rules(owner_id,name,product_id,category,percentage,starts_at,created_by,updated_by) values($1,'Fixture', $2,$3,20,now()-interval '1 minute',$4,$4) returning id",
            [
              tenantId,
              category ? null : item.productId,
              category ? "accessories" : null,
              randomUUID(),
            ],
          )
        ).rows[0].id;
      const stop = (id) =>
        admin.query(
          "update pricing_private.sale_rules set stopped_at=now(),revision=revision+1 where id=$1",
          [id],
        );
      const quote = async (item) => {
        const {
          prices: [price],
        } = (
          await shopper.query("select public.resolve_current_prices($1) result", [
            { variantIds: [item.variantId] },
          ])
        ).rows[0].result;
        const line = {
          ...item,
          quantity: 1,
          unitPriceCents: price.unitPriceCents,
          unitCostCents: 0,
          lineTotalCents: price.unitPriceCents,
          variantSku: "fixture",
          productName: "Fixture",
          brand: "Fixture",
          model: null,
          category: "accessories",
          condition: "new",
          sizeLabel: "one",
          pricing: { ...price, version: 1 },
        };
        return { ...req([line]), version: 3 };
      };
      const reserve = async (client, r) =>
        (
          await client.query(
            r.version === 3
              ? "select public.reserve_checkout_inventory_v3($1) result"
              : "select public.reserve_checkout_inventory_v2($1) result",
            [r],
          )
        ).rows[0].result;
      const changed = { code: "PC410", message: "checkout_preparation_changed" };
      const noAllocation = async (r) => {
        assert.equal(
          (
            await admin.query(
              "select count(*)::int n from orders where idempotency_key=$1",
              [r.idempotencyKey],
            )
          ).rows[0].n,
          0,
        );
        for (const line of r.items)
          assert.deepEqual(
            (
              await admin.query(
                "select stock,(select count(*)::int from inventory_reservations where variant_id=$1) holds from product_variants where id=$1",
                [line.variantId],
              )
            ).rows[0],
            { stock: 1, holds: 0 },
          );
      };
      const waitBlocked = async (pid) => {
        const start = Date.now();
        while (
          !(
            await admin.query(
              "select pg_backend_pid()=any(pg_blocking_pids($1)) blocked",
              [pid],
            )
          ).rows[0].blocked
        ) {
          assert.ok(
            Date.now() - start < 4000,
            "shopper must reach the held Postgres lock",
          );
          await new Promise((done) => setTimeout(done, 15));
        }
      };
      await enable(true);
      await t.test(
        "accepted $200 line retains $160 charged and $40 saved after stop and regular-price edit",
        async () => {
          const item = await seed(),
            id = await sale(item),
            r = await quote(item);
          const decision = await reserve(shopper, r);
          assert.equal(decision.reused, false);
          await stop(id);
          await admin.query(
            "update product_variants set sale_price_cents=25000 where id=$1",
            [item.variantId],
          );
          assert.equal((await reserve(other, r)).reused, true);
          assert.deepEqual(
            (
              await admin.query(
                "select (unit_price*100)::int net,(line_total*100)::int total,pricing_snapshot from order_items where order_id=$1",
                [decision.orderId],
              )
            ).rows[0],
            { net: 16000, total: 16000, pricing_snapshot: r.items[0].pricing },
          );
          assert.equal(r.items[0].pricing.savingsUnitCents, 4000);
          await assert.rejects(
            admin.query(
              "update order_items set pricing_snapshot=null where order_id=$1",
              [decision.orderId],
            ),
          );
        },
      );
      await t.test(
        "a paid order without a reservation reference keeps price attribution after catalog deletion",
        async () => {
          const item = await seed();
          await sale(item);
          const request = await quote(item);
          const { orderId } = await seedOrder({ status: "paid", totalCents: 16000 });
          const snapshot = request.items[0].pricing;
          await admin.query(
            "insert into order_items(order_id,product_id,variant_id,quantity,unit_price,unit_cost,line_total,variant_sku,product_name,brand,category,condition,size_label,pricing_snapshot) values($1,$2,$3,1,160,0,160,'SKU','Fixture','Fixture','accessories','new','one',$4)",
            [orderId, item.productId, item.variantId, snapshot],
          );
          await admin.query("delete from products where id=$1", [item.productId]);
          assert.deepEqual(
            (
              await admin.query(
                "select product_id,variant_id,pricing_snapshot from order_items where order_id=$1",
                [orderId],
              )
            ).rows,
            [{ product_id: null, variant_id: null, pricing_snapshot: snapshot }],
          );
        },
      );
      for (const change of [
        "first category insertion",
        "sale revision, same cents",
        "stop",
        "exclusion",
        "category move",
        "base price",
        "scheduled end during inventory wait",
      ]) {
        await t.test(
          change + " forces price review after an independent connection waits",
          async () => {
            const item = await seed(),
              isFirst = change === "first category insertion";
            const rule = isFirst
              ? null
              : await sale(item, change === "exclusion" || change === "category move");
            if (change.startsWith("scheduled"))
              await admin.query(
                "update pricing_private.sale_rules set ends_at=clock_timestamp()+interval '1 second' where id=$1",
                [rule],
              );
            const r = await quote(item);
            assert.equal(r.items[0].unitPriceCents, isFirst ? 20000 : 16000);
            const pid = (await shopper.query("select pg_backend_pid() pid")).rows[0].pid;
            await admin.query("begin");
            let created, rejected;
            try {
              switch (change) {
                case "first category insertion":
                  created = await sale(item, true);
                  break;
                case "sale revision, same cents":
                  await admin.query(
                    "update pricing_private.sale_rules set name='Renamed',revision=revision+1 where id=$1",
                    [rule],
                  );
                  break;
                case "stop":
                  await stop(rule);
                  break;
                case "exclusion":
                  await admin.query(
                    "insert into pricing_private.sale_rule_exclusions values($1,$2)",
                    [rule, item.productId],
                  );
                  break;
                case "category move":
                  await admin.query(
                    "update products set category='electronics' where id=$1",
                    [item.productId],
                  );
                  break;
                case "base price":
                  await admin.query(
                    "update product_variants set sale_price_cents=18000 where id=$1",
                    [item.variantId],
                  );
                  break;
                default:
                  await admin.query(
                    "select id from product_variants where id=$1 for update",
                    [item.variantId],
                  );
              }
              rejected = reserve(shopper, r).then(
                (value) => ({ value }),
                (error) => ({ error }),
              );
              await waitBlocked(pid);
              if (change.startsWith("scheduled"))
                await admin.query(
                  "select pg_sleep(greatest(0,extract(epoch from ends_at-clock_timestamp()))::float8 + 0.03) from pricing_private.sale_rules where id=$1",
                  [rule],
                );
              await admin.query("commit");
              const { error } = await rejected;
              assert.equal(error?.code, changed.code);
              assert.equal(error?.message, changed.message);
              await noAllocation(r);
            } finally {
              await admin.query("rollback");
              if (rejected) await rejected;
              if (created || rule) await stop(created || rule);
            }
          },
        );
      }
      await t.test(
        "rejects inconsistent sale identity, rate or discounted amount with no partial allocation",
        async () => {
          const item = await seed();
          await sale(item);
          const r = await quote(item);
          for (const change of [{ id: randomUUID() }, { percentage: 99 }]) {
            const edited = structuredClone(r);
            Object.assign(edited.items[0].pricing.appliedSale, change);
            await assert.rejects(reserve(shopper, edited), changed);
          }
          const otherItem = await seed();
          const otherQuote = await quote(otherItem);
          const mixed = req([...r.items, ...otherQuote.items]);
          mixed.version = 3;
          mixed.items[1].pricing.regularUnitCents++;
          await assert.rejects(reserve(shopper, mixed), changed);
          await noAllocation(mixed);
        },
      );
      await t.test(
        "unrelated reservations overlap while each holds a shared pricing lock",
        async () => {
          const first = await quote(await seed()),
            second = await quote(await seed());
          await shopper.query("begin");
          await other.query("begin");
          try {
            await reserve(shopper, first);
            await other.query("set local lock_timeout='1000ms'");
            await reserve(other, second);
            await admin.query("begin");
            await assert.rejects(
              admin.query(
                "select 1 from pricing_private.pricing_state for update nowait",
              ),
              { code: "55P03" },
            );
          } finally {
            await admin.query("rollback");
            await shopper.query("rollback");
            await other.query("rollback");
          }
        },
      );
      await t.test(
        "same-variant competition allocates exactly one order and snapshot",
        async () => {
          const item = await seed();
          await sale(item);
          const r = await quote(item);
          const outcomes = await raceAtRowLock(
            admin,
            [shopper, other],
            (c) =>
              c.query("select id from product_variants where id=$1 for update", [
                item.variantId,
              ]),
            (c) => reserve(c, { ...r, idempotencyKey: randomUUID() }),
          );
          assert.deepEqual(
            outcomes
              .map((x) => (x.status === "fulfilled" ? x.value.kind : x.reason.code))
              .sort(),
            ["PC409", "reserved"],
          );
          assert.deepEqual(
            (
              await admin.query(
                "select stock,(select count(*)::int from order_items where variant_id=$1 and pricing_snapshot is not null) n from product_variants where id=$1",
                [item.variantId],
              )
            ).rows[0],
            { stock: 0, n: 1 },
          );
        },
      );
      await t.test(
        "v2 retains its accepted legacy hold through activation and requires new pricing after expiry",
        async () => {
          await enable(false);
          const item = await seed(),
            fresh = await quote(item);
          const { pricing, ...legacy } = fresh.items[0];
          assert.equal(pricing.appliedSale, null);
          const old = req([legacy]);
          const accepted = await reserve(shopper, old);
          await enable(true);
          await sale(item);
          assert.equal((await reserve(shopper, old)).orderId, accepted.orderId);
          assert.equal(
            (
              await reserve(shopper, {
                ...old,
                version: 3,
                items: [{ ...legacy, pricing: null }],
              })
            ).reused,
            true,
          );
          assert.equal(
            (
              await admin.query(
                "select pricing_snapshot from order_items where order_id=$1",
                [accepted.orderId],
              )
            ).rows[0].pricing_snapshot,
            null,
          );
          await assert.rejects(
            reserve(other, { ...old, idempotencyKey: randomUUID() }),
            changed,
          );
          await admin.query(
            "update orders set expires_at=clock_timestamp() where id=$1",
            [accepted.orderId],
          );
          await assert.rejects(reserve(shopper, old), changed);
          const {
            rows: [marked],
          } = await shopper.query("select public.mark_checkout_expiry($1) result", [
            accepted.orderId,
          ]);
          assert.equal(marked.result.kind, "inquire");
          assert.equal(
            (
              await shopper.query("select public.finish_checkout_expiry($1) result", [
                accepted.orderId,
              ])
            ).rows[0].result,
            "released",
          );
          const hold = async (orderId) =>
            (
              await admin.query(
                "select r.status, v.stock from inventory_reservations r join product_variants v on v.id=r.variant_id where r.order_id=$1 and v.id=$2",
                [orderId, item.variantId],
              )
            ).rows[0];
          assert.deepEqual(await hold(accepted.orderId), {
            status: "released",
            stock: 1,
          });

          const requoted = await quote(item);
          assert.notEqual(requoted.idempotencyKey, old.idempotencyKey);
          const renewed = await reserve(other, requoted);
          assert.equal(renewed.reused, false);
          assert.notEqual(renewed.orderId, accepted.orderId);
          assert.deepEqual(await hold(renewed.orderId), { status: "active", stock: 0 });
          const {
            rows: [line],
          } = await admin.query(
            "select unit_price, pricing_snapshot from order_items where order_id=$1 and variant_id=$2",
            [renewed.orderId, item.variantId],
          );
          assert.equal(Number(line.unit_price), 160);
          assert.deepEqual(line.pricing_snapshot, requoted.items[0].pricing);
          assert.equal(line.pricing_snapshot.regularUnitCents, 20000);
          assert.equal(line.pricing_snapshot.unitPriceCents, 16000);
          assert.equal(line.pricing_snapshot.savingsUnitCents, 4000);
        },
      );
      await t.test(
        "a newly archived product cannot acquire a fresh discounted hold",
        async () => {
          const item = await seed();
          await sale(item);
          const r = await quote(item);
          await admin.query(
            "update products set archived_at=clock_timestamp() where id=$1",
            [item.productId],
          );
          await assert.rejects(reserve(shopper, r), {
            code: "PC409",
            message: "checkout_inventory_conflict",
          });
          await noAllocation(r);
        },
      );
      await t.test(
        "the historical and single-store overloads require v3 after activation",
        async () => {
          const item = await seed(1000),
            catalog = {
              owner: tenantId,
              product: item.productId,
              variant: item.variantId,
            };
          for (const legacy of [true, false])
            await assert.rejects(
              reserveHistorical(shopper, catalog, { legacy, key: randomUUID() }),
              changed,
            );
          await enable(false);
          const key = randomUUID();
          const accepted = await reserveHistorical(shopper, catalog, { key });
          await enable(true);
          assert.equal(
            (await reserveHistorical(other, catalog, { key })).order_id,
            accepted.order_id,
          );
        },
      );
      const catalogUser = async (role) => {
        const { userId } = await seedOrder({});
        if (role === "admin") {
          await admin.query("update profiles set role='admin' where id=$1", [userId]);
        }
        const client = await connect("authenticated");
        await client.query("select set_config('request.jwt.claim.sub',$1,false)", [
          userId,
        ]);
        assert.equal(
          (await client.query("select public.is_admin() staff")).rows[0].staff,
          role === "admin",
        );
        return { userId, client };
      };
      await t.test(
        "unmodified catalog prices preserve the staff preview and shopper requests pass a held guard",
        async () => {
          const item = await seed();
          const { userId, client: staff } = await catalogUser("admin");
          const { client: customer } = await catalogUser("customer");
          const proposed = {
            name: "Unchanged preview",
            scope: { kind: "product", productId: item.productId },
            percentage: 20,
            startsAt: null,
            endsAt: null,
            excludedProductIds: [],
          };
          const preview = (
            await shopper.query(
              "select public.preview_inventory_sale($1,1,25,null,null) result",
              [proposed],
            )
          ).rows[0].result;
          const revision = async () =>
            (
              await admin.query(
                "select revision::text from pricing_private.pricing_state",
              )
            ).rows[0].revision;
          assert.equal(await revision(), preview.pricingRevision);
          assert.equal(
            (
              await staff.query("update products set category=category where id=$1", [
                item.productId,
              ])
            ).rowCount,
            1,
          );
          assert.equal(
            (
              await staff.query(
                "update product_variants set sale_price_cents=sale_price_cents where id=$1",
                [item.variantId],
              )
            ).rowCount,
            1,
          );
          assert.equal(
            (
              await staff.query(
                "update product_variants set sale_price_cents=sale_price_cents where false",
              )
            ).rowCount,
            0,
          );
          assert.equal(
            await revision(),
            preview.pricingRevision,
            "unchanged staff writes must preserve the preview revision",
          );

          await admin.query("begin");
          try {
            await admin.query(
              "select singleton from pricing_private.pricing_state for update",
            );
            for (const reader of [customer, await connect("anon")]) {
              const {
                rows: [permissions],
              } = await reader.query(
                "select has_table_privilege('public.products','update') products, has_table_privilege('public.product_variants','update') variants, row_security_active('public.products') product_rls, row_security_active('public.product_variants') variant_rls",
              );
              assert.deepEqual(permissions, {
                products: true,
                variants: true,
                product_rls: true,
                variant_rls: true,
              });
              await reader.query("set lock_timeout='500ms'");
              assert.equal(
                (
                  await reader.query(
                    "update products set category=category where id=$1",
                    [item.productId],
                  )
                ).rowCount,
                0,
              );
              assert.equal(
                (
                  await reader.query(
                    "update product_variants set sale_price_cents=sale_price_cents where id=$1",
                    [item.variantId],
                  )
                ).rowCount,
                0,
              );
            }
          } finally {
            await admin.query("rollback");
          }
          assert.equal(await revision(), preview.pricingRevision);
          const saved = (
            await shopper.query(
              "select public.apply_inventory_sale_mutation($1,$2,'create',null,null,$3,$4) result",
              [userId, randomUUID(), preview.pricingRevision, proposed],
            )
          ).rows[0].result;
          assert.equal(saved.name, proposed.name);
          assert.equal(
            await revision(),
            (BigInt(preview.pricingRevision) + 1n).toString(),
          );
        },
      );
      await t.test(
        "price writers wait before locking catalog tuples, and stock-only writes leave the revision intact",
        async () => {
          const item = await seed();
          const { client: writer } = await catalogUser("admin"),
            pid = (await writer.query("select pg_backend_pid() pid")).rows[0].pid;
          await admin.query("begin");
          let waiting;
          try {
            const before = (
              await admin.query(
                "select revision from pricing_private.pricing_state for share",
              )
            ).rows[0].revision;
            waiting = writer.query(
              "update product_variants set sale_price_cents=sale_price_cents+1 where id=$1",
              [item.variantId],
            );
            await waitBlocked(pid);
            await admin.query(
              "select id from product_variants where id=$1 for update nowait",
              [item.variantId],
            );
            await admin.query("update product_variants set stock=stock+1 where id=$1", [
              item.variantId,
            ]);
            assert.equal(
              (await admin.query("select revision from pricing_private.pricing_state"))
                .rows[0].revision,
              before,
            );
            await admin.query("commit");
            await waiting;
            assert.ok(
              BigInt(
                (await admin.query("select revision from pricing_private.pricing_state"))
                  .rows[0].revision,
              ) > BigInt(before),
            );
          } finally {
            await admin.query("rollback");
            if (waiting) await waiting;
          }
        },
      );
      await t.test(
        "authorized readers can select immutable pricing while private unit costs remain restricted",
        async () => {
          for (const role of ["anon", "authenticated"]) {
            const {
              rows: [row],
            } = await admin.query(
              "select has_column_privilege($1,'public.order_items','pricing_snapshot','select') pricing,has_column_privilege($1,'public.order_items','unit_cost','select') cost,has_function_privilege($1,'public.reserve_checkout_inventory_v3(jsonb)','execute') reserve",
              [role],
            );
            assert.deepEqual(row, { pricing: true, cost: false, reserve: false });
          }
        },
      );
      await enable(false);
    },
  );
});
