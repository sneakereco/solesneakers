import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";
import { seedAdminShipping, fixtureAddress } from "./fixtures/admin-shipping.mjs";

async function runtime() {
  const scratch = resolve(".superpowers/sdd/2026-12-30-admin-shipping-together");
  await mkdir(scratch, { recursive: true });
  const directory = await mkdtemp(join(scratch, "journey-"));
  assert.ok(resolve(directory).startsWith(scratch + sep));
  const file = join(directory, "runtime.cjs");
  try {
    await build({
      stdin: {
        resolveDir: process.cwd(),
        loader: "ts",
        contents: `
    export {AdminShippingRepository} from "./src/repositories/admin-shipping-repo";
    export {purchaseAdminLabel} from "./src/lib/shipping/admin/label-purchase";
    export {requestReviewedRates,saveReviewedAddress} from "./src/lib/shipping/admin/address-commands";
    export {createCheckoutMailDrainDependencies} from "./src/lib/checkout/checkout-notification-dependencies";
   `,
      },
      bundle: true,
      platform: "node",
      format: "cjs",
      packages: "external",
      outfile: file,
      alias: { "server-only": resolve("tests/shipping/server-only.ts") },
      plugins: [
        {
          name: "shipping-fixture-boundaries",
          setup(builder) {
            builder.onResolve({ filter: /^@\/config\/env$/ }, () => ({
              path: "environment",
              namespace: "shipping-fixture",
            }));
            builder.onResolve({ filter: /^@\/lib\/email\/mailer$/ }, () => ({
              path: "mailer",
              namespace: "shipping-fixture",
            }));
            builder.onLoad({ filter: /.*/, namespace: "shipping-fixture" }, (args) => ({
              loader: "js",
              contents:
                args.path === "environment"
                  ? `
       export const env={NEXT_PUBLIC_SITE_URL:"https://shop.example.test",NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:1",
       NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:"fixture",SUPABASE_SECRET_KEY:"fixture",ORDER_ACCESS_TOKEN_SECRET:"fixture-secret-at-least-16-characters",
       SQUARE_ENVIRONMENT:"sandbox",SQUARE_ACCESS_TOKEN:"fixture",SHIPPO_API_TOKEN:"fixture"};
     `
                  : `
       export async function sendCheckoutMail(input,delivery){await delivery.begin();globalThis.__shippingFixtureMail.push(input);return {messageId:"fixture-"+globalThis.__shippingFixtureMail.length};}
       export async function sendEmailWithRetry(){throw Error("Unexpected legacy SMTP path");}
     `,
            }));
          },
        },
      ],
    });
    return {
      code: createRequire(import.meta.url)(file),
      dispose: () => rm(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}
test("three orders restore one then ship remaining pair with one purchase and one email per milestone", async () => {
  const compiled = await runtime();
  globalThis.__shippingFixtureMail = [];
  try {
    await withCheckoutDatabase(
      process.env.CHECKOUT_LEDGER_MODE ?? "fresh",
      async (fixture) => {
        const { admin: db } = fixture,
          {
            actorId,
            orderIds: [a, b, c],
          } = await seedAdminShipping(fixture, { orders: 3 });
        await db.query(
          "insert into public.shipping_carriers(enabled_carriers) select array['USPS'] where not exists(select 1 from public.shipping_carriers)",
        );
        await db.query(
          "update public.shipping_carriers set enabled_carriers=array['USPS'] where id=(select id from public.shipping_carriers order by created_at,id limit 1)",
        );
        await fixture.withPostgrest(
          async (api) => {
            const {
              AdminShippingRepository,
              purchaseAdminLabel,
              requestReviewedRates,
              saveReviewedAddress,
              createCheckoutMailDrainDependencies,
            } = compiled.code;
            const boundedApi = {
              rpc: (...args) => api.rpc(...args).abortSignal(AbortSignal.timeout(5000)),
              from: api.from.bind(api),
            };
            const repository = new AdminShippingRepository(boundedApi);
            await repository.attachCompanion({
              actorId,
              orderId: b,
              primaryOrderId: a,
              expectedRevision: 0,
            });
            await repository.attachCompanion({
              actorId,
              orderId: c,
              primaryOrderId: a,
              expectedRevision: 0,
            });
            const child = await repository.readGroup(b, actorId);
            await repository.restoreCompanion({
              actorId,
              orderId: b,
              expectedRevision: child.revision,
            });
            assert.deepEqual(
              new Set((await repository.readGroup(a, actorId)).orderIds),
              new Set([a, c]),
            );
            let purchases = 0;
            const rate = {
              id: "journey-rate",
              shipmentId: "journey-shipment",
              carrier: "USPS",
              rate: "4.50",
              currency: "USD",
              service: "Ground",
              estimated_delivery_days: 3,
            };
            const provider = {
              getRate: () => Promise.resolve(rate),
              purchaseLabel: (_rate, metadata) => {
                purchases++;
                return Promise.resolve({
                  id: "journey-transaction",
                  rateId: rate.id,
                  metadata,
                  status: "SUCCESS",
                  carrier: "USPS",
                  rate: "4.50",
                  currency: "USD",
                  trackingNumber: "journey-tracking",
                  trackingUrl: "https://example.invalid/tracking",
                  labelUrl: "https://example.invalid/label",
                  issues: [],
                });
              },
              getTransaction: () => Promise.reject(Error("Unexpected recovery request")),
            };
            const deps = {
              repository,
              validate: (address) =>
                Promise.resolve({ status: "valid", address, issues: [] }),
              enabledCarriers: ["USPS"],
              shippo: {
                createShipment: () =>
                  Promise.resolve({ id: rate.shipmentId, rates: [rate] }),
              },
            };
            const parcel = { weight: 32, length: 18, width: 12, height: 10 };
            const initial = await requestReviewedRates(
              {
                orderId: a,
                actorId,
                parcel,
                reviewedContext: await repository.readContext(a, actorId),
              },
              deps,
            );
            const context = await repository.readContext(a, actorId);
            await assert.rejects(
              saveReviewedAddress(
                {
                  orderId: a,
                  actorId,
                  expectedRevision: context.revision,
                  reviewedContext: context,
                  address: { ...fixtureAddress, phone: "91955501" },
                  affectedOrderIds: context.orderIds,
                },
                deps,
              ),
              { status: 422 },
            );
            await saveReviewedAddress(
              {
                orderId: a,
                actorId,
                expectedRevision: context.revision,
                reviewedContext: context,
                address: { ...fixtureAddress, line1: "18 Fixture Road" },
                affectedOrderIds: context.orderIds,
              },
              deps,
            );
            await assert.rejects(
              purchaseAdminLabel(
                {
                  actorId,
                  orderId: a,
                  shipmentId: rate.shipmentId,
                  quoteId: initial.quote.id,
                  rateId: rate.id,
                  expectedRevision: initial.quote.context.revision,
                },
                { repository, provider },
              ),
              { status: 409 },
            );
            assert.equal(purchases, 0);
            await db.query(
              "update public.order_shipping set line1='14 Fixture Road',square_synced_at=now() where order_id=$1",
              [c],
            );
            const synced = await repository.readContext(a, actorId);
            assert.equal(
              synced.members.find((member) => member.orderId === c).recipient.line1,
              "18 Fixture Road",
            );
            await saveReviewedAddress(
              {
                orderId: a,
                actorId,
                expectedRevision: synced.revision,
                reviewedContext: synced,
                address: { ...fixtureAddress, line1: "18 Fixture Road" },
                affectedOrderIds: synced.orderIds,
              },
              deps,
            );
            const reviewed = await requestReviewedRates(
              {
                orderId: a,
                actorId,
                parcel,
                reviewedContext: await repository.readContext(a, actorId),
              },
              deps,
            );
            const result = await purchaseAdminLabel(
              {
                actorId,
                orderId: a,
                shipmentId: rate.shipmentId,
                quoteId: reviewed.quote.id,
                rateId: rate.id,
                expectedRevision: reviewed.quote.context.revision,
              },
              { repository, provider },
            );
            assert.equal(result.state, "succeeded");
            assert.equal(purchases, 1);
            const mail = createCheckoutMailDrainDependencies(api);
            let handoffs = 0;
            const send = async (kind) => {
              const notification = (
                await db.query(
                  "select * from public.checkout_notification_outbox where order_id=$1 and kind=$2",
                  [a, kind],
                )
              ).rows[0];
              assert.ok(notification);
              const item = {
                id: notification.id,
                orderId: a,
                kind,
                payload: notification.payload,
              };
              await mail.send(item, new AbortController().signal, () => {
                handoffs++;
                return Promise.resolve();
              });
              // Simulate an accepted send followed by lost queue completion.
              await mail.send(item, new AbortController().signal, () => {
                handoffs++;
                return Promise.resolve();
              });
            };
            await send("label_created");
            const shipped = await api.rpc("write_staff_order_fulfillment", {
              p_order_id: c,
              p_action: "fulfill",
              p_actor_id: actorId,
              p_carrier: "USPS",
              p_tracking_number: "journey-tracking",
            });
            assert.equal(shipped.error, null);
            await send("shipping_update");
            const delivered = await api.rpc("record_shippo_tracking_update", {
              p_tracking_number: "journey-tracking",
              p_status: "delivered",
              p_carrier: "USPS",
              p_tracking_url: null,
            });
            assert.equal(delivered.error, null);
            await send("delivery_confirmation");
            assert.equal(handoffs, 3);
            assert.equal(globalThis.__shippingFixtureMail.length, 3);
            for (const message of globalThis.__shippingFixtureMail) {
              assert.equal(message.to, "buyer@example.invalid");
              assert.ok(message.text.includes("#" + a.slice(0, 8).toUpperCase()));
              assert.ok(message.text.includes("#" + c.slice(0, 8).toUpperCase()));
              assert.equal(
                message.text.includes("#" + b.slice(0, 8).toUpperCase()),
                false,
              );
            }
          },
          { safeUpdates: true },
        );
        const rows = (
          await db.query("select * from public.orders where id=any($1)", [[a, b, c]])
        ).rows;
        assert.equal(
          rows.every(
            (row) =>
              row.status === "paid" &&
              Number(row.shipping) === 10 &&
              Number(row.total) === 110,
          ),
          true,
        );
        assert.equal(
          rows.filter((row) => row.fulfillment_status === "delivered").length,
          2,
        );
        const restored = rows.find((row) => row.id === b);
        assert.equal(restored.ships_with_order_id, null);
        assert.equal(restored.tracking_number, null);
        assert.equal(restored.label_url, null);
        assert.equal(
          rows.filter((row) => row.actual_shipping_cost_cents !== null).length,
          1,
        );
        assert.equal(
          (
            await db.query(
              "select count(*)::int n from public.admin_shipping_label_attempts where order_id=any($1)",
              [[a, b, c]],
            )
          ).rows[0].n,
          1,
        );
      },
    );
  } finally {
    delete globalThis.__shippingFixtureMail;
    await compiled.dispose();
  }
});
