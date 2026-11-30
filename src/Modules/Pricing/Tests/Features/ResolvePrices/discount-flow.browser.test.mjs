import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { expect } from "@playwright/test";
import { mountCheckoutBrowser } from "../../../../../../tests/browser/fixtures/checkout-hardening.mjs";
import {
  discountCheckout,
  withDiscountCheckoutIdentity,
} from "../../../../../../tests/browser/fixtures/discount-checkout.mjs";
import { withCheckoutDatabase } from "../../../../../../tests/database/fixtures/checkout-hardening.mjs";

// Production UI and pricing/reservation RPCs, with an owned HTTP adapter and synthetic tax/provider.
test("staff sale through shopper pricing, accepted reservation, stop, and expiry", async () => {
  await withCheckoutDatabase(
    "fresh",
    async ({ admin, seedCatalog, connect, withPostgrest }) => {
      const included = await seedCatalog({ stock: 5 });
      const excluded = await seedCatalog({ stock: 2 });
      const actorId = randomUUID();
      const service = await connect("service_role");
      const shopper = await connect("anon");
      const result = async (db, sql, args = []) =>
        (await db.query(sql, args)).rows[0].result;
      const owner = await result(
        admin,
        "select public._single_store_compat_owner() result",
      );
      await admin.query("update products set name='Sale fixture' where id=$1", [
        included.productId,
      ]);
      await admin.query("update products set name='Excluded fixture' where id=$1", [
        excluded.productId,
      ]);
      const revision = await result(
        admin,
        "select revision::text result from pricing_private.pricing_state",
      );
      await result(service, "select public.set_inventory_sales_enabled(true,$1) result", [
        revision,
      ]);
      const current = async (id) =>
        result(shopper, "select public.resolve_current_prices($1) result", [
          { variantIds: [id] },
        ]);
      let dropCreate = true;
      let createAttempts = 0;
      const open = [];
      const mount = async (options) => {
        const fixture = await mountCheckoutBrowser(options);
        open.push(fixture);
        return fixture.page;
      };
      const staffRoute = async (route, url) => {
        const path = url.pathname;
        const req = route.request();
        const data = req.postDataJSON() ?? {};
        const base = "/api/admin/inventory/sales";
        let response;
        if (path === base + "/products") {
          response = await result(
            service,
            "select public.search_inventory_discount_products($1,$2,$3) result",
            [
              url.searchParams.get("category"),
              url.searchParams.get("q") ?? "",
              url.searchParams.get("page"),
            ],
          );
        } else if (path === base + "/prices") {
          response = await result(
            service,
            "select public.resolve_inventory_discount_prices($1,$2) result",
            [owner, data.productIds],
          );
        } else if (path === base + "/preview") {
          response = await result(
            service,
            "select public.preview_inventory_sale($1,$2,$3,$4,$5) result",
            [
              data.draft,
              data.page,
              data.limit,
              data.saleId ?? null,
              data.expectedRevision ?? null,
            ],
          );
        } else if (path.startsWith(base + "/mutations/")) {
          response = await result(
            service,
            "select public.read_inventory_sale_mutation($1,$2) result",
            [actorId, path.split("/").at(-1)],
          );
        } else if (path === base && req.method() === "GET") {
          response = await result(
            service,
            "select public.list_inventory_sales($1,$2,$3) result",
            [
              url.searchParams.get("status"),
              url.searchParams.get("page"),
              url.searchParams.get("limit"),
            ],
          );
        } else if (
          path === base ||
          (path.startsWith(base + "/") && req.method() === "PATCH")
        ) {
          response = await result(
            service,
            "select public.apply_inventory_sale_mutation($1,$2,$3,$4,$5,$6,$7) result",
            [
              actorId,
              data.mutationId,
              data.action ?? "create",
              path === base ? null : path.split("/").at(-1),
              data.expectedRevision ?? null,
              data.expectedPricingRevision ?? null,
              data.draft ?? null,
            ],
          );
          if (req.method() === "POST") {
            createAttempts++;
            if (dropCreate) {
              dropCreate = false;
              return route.abort("failed"); // The database committed before the response was lost.
            }
          }
        } else throw new Error("Unhandled staff fixture route " + path);
        return route.fulfill({ status: response === null ? 404 : 200, json: response });
      };
      const staffPage = async (productId) =>
        mount({
          view: "sales",
          documentData: { actorId, productId },
          setupDocument: (data) => {
            window.fixtureSale = data;
          },
          route: staffRoute,
        });
      const offer = (id) =>
        result(shopper, "select public.resolve_store_product_offer($1) result", [id]);
      const catalog = async (query = "") =>
        result(shopper, "select public.list_effectively_priced_products($1) result", [
          {
            matchingProductIds: [included.productId, excluded.productId],
            sort: "price_asc",
            q: query,
          },
        ]);
      const descriptions = (rows) =>
        rows.map((row) => ({
          ...row,
          name: row.id === included.productId ? "Sale fixture" : "Excluded fixture",
          images: [],
          brand: { label: "Fixture" },
          category: "accessories",
        }));
      try {
        const customer = await connect("authenticated");
        await assert.rejects(
          customer.query(
            "select public.apply_inventory_sale_mutation($1,$2,'create',null,null,$3,$4)",
            [
              actorId,
              randomUUID(),
              revision,
              {
                name: "Denied",
                scope: { kind: "category", category: "accessories" },
                percentage: 99,
                startsAt: null,
                endsAt: null,
                excludedProductIds: [],
              },
            ],
          ),
          { code: "42501" },
        );
        const desktop = await staffPage();
        await desktop.getByLabel("Discount category scope").selectOption("accessories");
        await desktop
          .getByRole("button", { name: "Discount category", exact: true })
          .click();
        const dialog = desktop.getByRole("dialog", { name: "Inventory discount" });
        await dialog.getByLabel("Name", { exact: true }).fill("Weekend category");
        await dialog.getByLabel("Discount (%)", { exact: true }).fill("20");
        await dialog.getByRole("checkbox", { name: "Excluded fixture" }).check();
        await dialog.getByRole("button", { name: "Preview discount" }).click();
        await expect(dialog.getByText(/1 excluded/)).toBeVisible();
        await dialog.getByRole("button", { name: "Save discount" }).click();
        await dialog.getByRole("button", { name: "Check save" }).click();
        await expect(dialog).toHaveCount(0);
        assert.equal(createAttempts, 1);
        const grid = await catalog();
        assert.deepEqual(
          grid.products.map((p) => [p.id, p.pricing.unitPriceCents]),
          [
            [included.productId, 800],
            [excluded.productId, 1000],
          ],
        );
        const discovery = await mount({
          view: "discovery",
          documentData: descriptions(grid.products),
          setupDocument: (data) => {
            window.fixtureCatalog = data;
          },
          route: async (r, url) => {
            assert.equal(url.pathname, "/api/store/products");
            const matches = await catalog(url.searchParams.get("q"));
            return r.fulfill({
              json: {
                products: descriptions(matches.products),
                priceBatch: matches.batch,
                total: matches.total,
              },
            });
          },
        });
        await expect(
          discovery.getByTestId("product-card").filter({ hasText: "Sale fixture" }),
        ).toContainText("$8.00");
        await discovery.getByRole("button", { name: "Search catalog" }).click();
        await discovery.getByPlaceholder("SEARCH FOR...").fill("Sale fixture");
        await expect(
          discovery
            .getByRole("dialog")
            .getByRole("link")
            .filter({ hasText: "Sale fixture" })
            .filter({ hasText: "$8.00" }),
        ).toBeVisible();
        const mobile = await staffPage(included.productId);
        await mobile.setViewportSize({ width: 390, height: 844 });
        const editor = mobile.getByRole("dialog", { name: "Inventory discount" });
        await editor.getByLabel("Name", { exact: true }).fill("Product override");
        await editor.getByLabel("Discount (%)", { exact: true }).fill("30");
        await editor.getByRole("button", { name: "Preview discount" }).click();
        await editor.getByRole("button", { name: "Save discount" }).click();
        await expect(editor).toHaveCount(0);
        const productOffer = await offer(included.productId);
        const price = productOffer.batch.prices[0];
        assert.equal(price.unitPriceCents, 700);
        assert.equal((await catalog()).products[0].pricing.unitPriceCents, 700);
        const item = {
          ...included,
          name: "Sale fixture",
          titleDisplay: "Sale fixture",
          brand: "Fixture",
          sizeLabel: "One",
          quantity: 2,
          priceCents: 700,
          imageUrl: "/images/logo.png",
          maxStock: 5,
          pricing: price,
        };
        const product = await mount({
          view: "product",
          documentData: {
            priceBatch: productOffer.batch,
            availableVariantIds: productOffer.availableVariantIds,
            product: {
              id: included.productId,
              name: item.name,
              condition: "new",
              brand: { label: "Fixture" },
              images: [],
              variants: [
                {
                  id: included.variantId,
                  size: { id: "fixture", label: "One" },
                  stock: 5,
                  sale_price_cents: 1000,
                },
              ],
            },
          },
          setupDocument: (data) => {
            window.fixtureProduct = data;
          },
          route: async (r) => r.fulfill({ json: await offer(included.productId) }),
        });
        await expect(product.getByText("$7.00", { exact: true }).first()).toBeVisible();
        const user = { id: randomUUID(), email: "shopper@fixture.invalid" };
        const address = {
          name: "Fixture Buyer",
          phone: "3025550100",
          line1: "1 Main St",
          line2: "",
          city: "Wilmington",
          state: "DE",
          postalCode: "19801",
          country: "US",
        };
        await admin.query(
          "insert into auth.users(id,email,role,aud) values ($1,$2,'authenticated','authenticated')",
          [user.id, user.email],
        );
        await admin.query(
          "insert into profiles(id,email,tenant_id,role) values($1,$2,$3,'customer') on conflict (id) do nothing",
          [user.id, user.email, owner],
        );
        await admin.query(
          "insert into shipping_defaults(tenant_id,category,shipping_cost_cents,default_weight_oz,default_length_in,default_width_in,default_height_in) values($1,'accessories',0,16,8,8,8) on conflict (tenant_id,category) do update set shipping_cost_cents=0",
          [owner],
        );
        await withDiscountCheckoutIdentity(() =>
          withPostgrest(async (api) => {
            const buyerFixturesStart = open.length;
            try {
              const pipeline = discountCheckout(api, owner, user);
              const commerceRoute = async (r, url) => {
                if (url.pathname === "/api/cart/validate") {
                  const latest = (await current(included.variantId)).prices[0];
                  return r.fulfill({
                    json: {
                      items: [
                        { ...item, priceCents: latest.unitPriceCents, pricing: latest },
                      ],
                      removed: [],
                    },
                  });
                }
                return pipeline.route(r, url);
              };
              const buyerBrowser = (view) =>
                mount({
                  view,
                  initialUser: user,
                  accountItems: { [user.id]: [item] },
                  documentData: {
                    ownerId: user.id,
                    isGuest: false,
                    customer: { email: user.email, address },
                    paymentConfig: pipeline.config,
                  },
                  setupDocument: (data) => {
                    window.fixtureInitialCheckout = data;
                  },
                  route: commerceRoute,
                });
              // Both browser sessions belong to the same fixture account and start with its original basket.
              const cart = await buyerBrowser("fullCart");
              await expect(
                cart.getByRole("complementary").getByText("$14.00", { exact: true }),
              ).toBeVisible();
              const checkout = await buyerBrowser("checkout");
              const orderCount = () =>
                result(
                  admin,
                  "select count(*)::int result from orders where user_id=$1",
                  [user.id],
                );
              async function prepareFromBrowser(page, displayed, totals) {
                const button = page.getByRole("button", {
                  name: "Pay " + displayed + " now",
                  exact: true,
                });
                await expect(button).toBeVisible();
                await page
                  .getByLabel("Name on card", { exact: true })
                  .fill("Fixture Buyer");
                const [response] = await Promise.all([
                  page.waitForResponse(
                    (r) => new URL(r.url()).pathname === "/api/checkout/submit",
                  ),
                  button.click(),
                ]);
                const accepted = await response.json();
                const payload = response.request().postDataJSON().preparation;
                const quote = pipeline.observed.quotes.find(
                  (q) => q.quoteFingerprint === payload.quoteFingerprint,
                );
                assert.ok(
                  quote,
                  "submission referenced a quote issued to this browser flow",
                );
                assert.deepEqual(quote.totals, totals);
                assert.deepEqual(accepted.totals, totals);
                assert.equal(accepted.reused, false);
                assert.match(accepted.orderId, /^[0-9a-f-]{36}$/i);
                const saved = (
                  await admin.query(
                    "select user_id,guest_email,fulfillment,idempotency_key,(subtotal*100)::int subtotal,(shipping*100)::int shipping,(tax_amount*100)::int tax,(total*100)::int total from orders where id=$1",
                    [accepted.orderId],
                  )
                ).rows[0];
                assert.deepEqual(saved, {
                  user_id: user.id,
                  guest_email: null,
                  fulfillment: payload.fulfillment,
                  idempotency_key: payload.idempotencyKey,
                  subtotal: totals.subtotalCents,
                  shipping: totals.shippingCents,
                  tax: totals.taxCents,
                  total: totals.totalCents,
                });
                return { payload, accepted };
              }
              const originalTotals = {
                subtotalCents: 1400,
                shippingCents: 0,
                taxCents: 70,
                totalCents: 1470,
              };
              const { payload: originalPayload, accepted } = await prepareFromBrowser(
                checkout,
                "$14.70",
                originalTotals,
              );
              assert.equal(await orderCount(), 1);
              for (const name of ["Product override", "Weekend category"]) {
                const row = mobile.getByRole("article").filter({ hasText: name });
                await row.getByRole("button", { name: "Stop", exact: true }).click();
                await mobile
                  .getByRole("button", { name: "Stop discount", exact: true })
                  .click();
                await expect
                  .poll(async () =>
                    (
                      await result(
                        service,
                        "select public.list_inventory_sales('stopped',1,25) result",
                      )
                    ).sales.some((s) => s.name === name),
                  )
                  .toBe(true);
              }
              const resumed = await pipeline.prepare(originalPayload);
              assert.equal(resumed.status, 200);
              const held = await resumed.json();
              assert.equal(held.reused, true);
              assert.equal(held.orderId, accepted.orderId);
              assert.deepEqual(held.totals, originalTotals);
              const snapshot = await result(
                admin,
                "select pricing_snapshot result from order_items where order_id=$1",
                [accepted.orderId],
              );
              assert.equal(snapshot.unitPriceCents, 700);
              assert.equal(snapshot.appliedSale.name, "Product override");
              await admin.query(
                "update orders set expires_at=clock_timestamp() where id=$1",
                [accepted.orderId],
              );
              const expired = await pipeline.prepare(originalPayload);
              assert.equal(expired.status, 409);
              assert.equal((await expired.json()).orderId, accepted.orderId);
              await result(service, "select public.mark_checkout_expiry($1) result", [
                accepted.orderId,
              ]);
              assert.equal(
                await result(
                  service,
                  "select public.finish_checkout_expiry($1,$2) result",
                  [accepted.orderId, "fixture-" + accepted.orderId],
                ),
                "released",
              );
              const fresh = (await current(included.variantId)).prices[0];
              assert.equal(fresh.unitPriceCents, 1000);
              await cart.evaluate(() => window.dispatchEvent(new Event("focus")));
              await expect(
                cart.getByRole("button", { name: "Accept updated price" }),
              ).toBeVisible();
              assert.equal(
                await orderCount(),
                1,
                "no replacement before the buyer accepts the price",
              );
              await cart.getByRole("button", { name: "Accept updated price" }).click();
              await expect(
                cart.getByRole("complementary").getByText("$20.00", { exact: true }),
              ).toBeVisible();
              assert.equal(
                await orderCount(),
                1,
                "accepting the price alone must not reserve stock",
              );
              await cart.getByRole("link", { name: "Checkout", exact: true }).click();
              const renewed = await prepareFromBrowser(cart, "$21.00", {
                subtotalCents: 2000,
                shippingCents: 0,
                taxCents: 100,
                totalCents: 2100,
              });
              assert.notEqual(renewed.accepted.orderId, accepted.orderId);
              assert.notEqual(
                renewed.payload.idempotencyKey,
                originalPayload.idempotencyKey,
              );
              assert.equal(await orderCount(), 2);
            } finally {
              await Promise.all(
                open.splice(buyerFixturesStart).map((fixture) => fixture.close()),
              );
            }
          }),
        );
        // The second tab stays mounted while the database crosses each boundary.
        await product.setViewportSize({ width: 390, height: 844 });
        const times = (
          await admin.query(
            "select clock_timestamp()+interval '8 seconds' as start,clock_timestamp()+interval '17 seconds' as finish",
          )
        ).rows[0];
        const scheduled = {
          name: "Mobile window",
          scope: { kind: "product", productId: included.productId },
          percentage: 10,
          startsAt: times.start.toISOString(),
          endsAt: times.finish.toISOString(),
          excludedProductIds: [],
        };
        const preview = await result(
          service,
          "select public.preview_inventory_sale($1,1,25,null,null) result",
          [scheduled],
        );
        await result(
          service,
          "select public.apply_inventory_sale_mutation($1,$2,'create',null,null,$3,$4) result",
          [actorId, randomUUID(), preview.pricingRevision, scheduled],
        );
        await product.evaluate(() => window.dispatchEvent(new Event("focus")));
        const productAmount = (amount) =>
          product.getByText(amount, { exact: true }).filter({ visible: true }).first();
        await expect(productAmount("$10.00")).toBeVisible();
        await expect(productAmount("$9.00")).toBeVisible({ timeout: 15000 });
        await expect(productAmount("$9.00")).toHaveCount(0, { timeout: 18000 });
        await expect(productAmount("$10.00")).toBeVisible();
      } finally {
        await Promise.all(open.map((fixture) => fixture.close()));
      }
    },
  );
});
