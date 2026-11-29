import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import test from "node:test";
import { chromium } from "@playwright/test";
import { withCheckoutDatabase } from "../../../../../../tests/database/fixtures/checkout-hardening.mjs";

const root = process.cwd();
const next = createRequire(import.meta.url).resolve("next/dist/bin/next");
async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

test(
  "production Next product cache keeps descriptions warm across current database prices and mounted refresh",
  { timeout: 240000 },
  async () => {
    await withCheckoutDatabase("fresh", async ({ admin, seedCatalog, withPostgrest }) => {
      const item = await seedCatalog({ stock: 2 });
      await admin.query("update products set name='Boundary sneaker' where id=$1", [
        item.productId,
      ]);
      const size = (
        await admin.query("select size_id from product_variants where id=$1", [
          item.variantId,
        ])
      ).rows[0].size_id;
      const alternate = (
        await admin.query(
          "insert into tag_sizes(size_type,canonical_label) values('none','Alternate fixture size') returning id",
        )
      ).rows[0].id;
      await admin.query(
        "insert into product_variants(tenant_id,product_id,size_id,sku,sale_price_cents,stock) values(public._single_store_compat_owner(),$1,$2,$3,1500,1)",
        [item.productId, alternate, randomUUID()],
      );
      await admin.query("update pricing_private.pricing_state set sales_enabled=true");
      const archived = await seedCatalog({ stock: 1 });
      await admin.query("update products set archived_at=now() where id=$1", [
        archived.productId,
      ]);
      await admin.query(
        "insert into featured_items(product_id,sort_order) values($1,0),($2,1)",
        [item.productId, archived.productId],
      );
      await withPostgrest(async (api) => {
        let reads = 0;
        let priceReads = 0;
        let denyPrices = false;
        const gateway = createServer(async (req, res) => {
          try {
            const url = new URL(req.url, "http://127.0.0.1");
            assert.ok(url.pathname.startsWith("/rest/v1/"));
            const route = url.pathname.slice("/rest/v1/".length);
            if (route === "products") reads++;
            if (route === "rpc/resolve_current_prices") {
              priceReads++;
              if (denyPrices) {
                res.writeHead(503).end();
                return;
              }
            }
            const headers = {
              Accept: req.headers.accept ?? "application/json",
              "Content-Type": "application/json",
            };
            if (
              req.headers.apikey === "fixture-admin" &&
              (route === "featured_items" || route === "rpc/resolve_current_prices")
            )
              headers.Authorization = api.headers.get("Authorization");
            const body = [];
            for await (const chunk of req) body.push(chunk);
            const upstream = await fetch(api.url + "/" + route + url.search, {
              method: req.method,
              headers,
              body: body.length ? Buffer.concat(body) : undefined,
            });
            res.writeHead(upstream.status, {
              "Content-Type": upstream.headers.get("content-type") ?? "application/json",
            });
            res.end(await upstream.text());
          } catch {
            res.writeHead(500).end();
          }
        });
        const origin = await listen(gateway);
        const fixture = await mkdtemp(path.join(tmpdir(), "solesneakers-pricing-"));
        let child, browser;
        try {
          const route = path.join(fixture, "app/store/[productId]");
          await mkdir(route, { recursive: true });
          await cp(
            path.join(root, "src/app/(store)/store/[productId]/page.tsx"),
            path.join(route, "page.tsx"),
          );
          const storePage = await readFile(
            path.join(root, "src/app/(store)/store/page.tsx"),
            "utf8",
          );
          await cp(
            path.join(root, "src/components/store/fonts/BarlowCondensed-ExtraBold.ttf"),
            path.join(fixture, "app/store/catalog.ttf"),
          );
          await writeFile(
            path.join(fixture, "app/store/page.tsx"),
            storePage.replace(
              "../../../components/store/fonts/BarlowCondensed-ExtraBold.ttf",
              "./catalog.ttf",
            ),
          );
          for (const apiPath of ["store/prices", "store/products", "featured-items"]) {
            const dir = path.join(fixture, "app/api", apiPath);
            await mkdir(dir, { recursive: true });
            await cp(
              path.join(root, "src/app/api", apiPath, "route.ts"),
              path.join(dir, "route.ts"),
            );
          }
          await symlink(
            path.join(root, "node_modules"),
            path.join(fixture, "node_modules"),
            "junction",
          );
          await writeFile(path.join(fixture, "package.json"), '{"private":true}');
          await writeFile(
            path.join(fixture, "app/layout.jsx"),
            "export default function Root({children}) {return <html><body>{children}</body></html>}",
          );
          await writeFile(
            path.join(fixture, "fixture-cart.js"),
            '"use client"; export function useCart(){return {isReady:true,items:[],addItem:async()=>true}}',
          );
          await writeFile(
            path.join(fixture, "next.config.js"),
            "module.exports=" +
              "{typescript:{ignoreBuildErrors:true},experimental:{cpus:1},webpack(c){c.resolve.alias['@/components/cart/CartProvider']=" +
              JSON.stringify(path.join(fixture, "fixture-cart.js")) +
              ";c.resolve.alias['@']=" +
              JSON.stringify(path.join(root, "src")) +
              ";return c;}}",
          );
          const env = {
            ...process.env,
            NODE_ENV: "production",
            NEXT_TELEMETRY_DISABLED: "1",
            NEXT_PUBLIC_SUPABASE_URL: origin,
            NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture",
            SUPABASE_SECRET_KEY: "fixture-admin",
            SUPABASE_DB_URL: "postgresql://127.0.0.1/unused",
            SHIPPO_API_TOKEN: "fixture",
            SHIPPO_WEBHOOK_TOKEN: "fixture",
            UPSTASH_REDIS_REST_URL: origin,
            UPSTASH_REDIS_REST_TOKEN: "fixture",
            SES_SMTP_HOST: "127.0.0.1",
            SES_SMTP_USER: "fixture",
            SES_SMTP_PASS: "fixture",
            ADMIN_SESSION_SECRET: "fixture",
            ORDER_ACCESS_TOKEN_SECRET: "fixture-secret-1234567890",
            NEXT_PUBLIC_SITE_URL: origin,
          };
          await promisify(execFile)(process.execPath, [next, "build", "--webpack"], {
            cwd: fixture,
            env,
            windowsHide: true,
            timeout: 120000,
          });
          const probe = createServer();
          const base = await listen(probe);
          await new Promise((r) => probe.close(r));
          child = spawn(
            process.execPath,
            [next, "start", "-H", "127.0.0.1", "-p", new URL(base).port],
            { cwd: fixture, env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
          );
          let diagnostic = "";
          for (const stream of [child.stdout, child.stderr])
            stream.on("data", (chunk) => {
              diagnostic = (diagnostic + chunk).slice(-3500);
            });
          const url = base + "/store/" + item.productId;
          for (let i = 0; i < 100; i++) {
            if (child.exitCode !== null) throw Error(diagnostic);
            try {
              await fetch(base);
              break;
            } catch {
              await delay(200);
            }
          }
          browser = await chromium.launch();
          const page = await browser.newPage();
          const meta = page.locator('meta[name="product:price:amount"]');
          async function requestPrice(expected) {
            const result = await page.goto(url);
            assert.equal(result.status(), 200, diagnostic);
            assert.equal(
              Number(await meta.getAttribute("content", { timeout: 8000 })),
              expected,
            );
            await page
              .getByText("$" + expected + ".00", { exact: true })
              .last()
              .waitFor();
          }
          await requestPrice(10);
          assert.equal(reads, 1);
          assert.equal(
            priceReads,
            1,
            "page and metadata share one request-local price result",
          );
          const rule = randomUUID();
          await admin.query(
            "insert into pricing_private.sale_rules(owner_id,id,name,product_id,percentage,starts_at,ends_at,created_by,updated_by) values(public._single_store_compat_owner(),$1,'Browser fixture',$2,40,now()+interval '2 seconds',now()+interval '15 seconds',$3,$3)",
            [rule, item.productId, randomUUID()],
          );
          await requestPrice(10);
          await delay(2300);
          await requestPrice(6);
          assert.equal(reads, 1, "warm description survives sale start");
          await page.getByRole("button", { name: "Alternate fixture size" }).click();
          await page.getByText("$9.00", { exact: true }).waitFor();
          await page.getByRole("button", { name: /Checkout fixture size/ }).click();
          await page.getByText("$6.00", { exact: true }).waitFor();
          const add = page.getByRole("button", { name: "Add to Cart" });
          await page.route("**/api/store/prices", (route) =>
            route.fulfill({ status: 503, json: { error: "Current prices unavailable" } }),
          );
          await page
            .getByRole("button", { name: /retry pric/i })
            .waitFor({ timeout: 20000 });
          assert.equal(await add.isDisabled(), true);
          await page.unroute("**/api/store/prices");
          await page.getByRole("button", { name: /retry pric/i }).click();
          await page.getByText("$10.00", { exact: true }).last().waitFor();
          await requestPrice(10);
          await admin.query(
            "update public.product_variants set sale_price_cents=1200 where id=$1",
            [item.variantId],
          );
          await page.evaluate(() =>
            document.dispatchEvent(new Event("visibilitychange")),
          );
          await page.getByText("$12.00", { exact: true }).last().waitFor();
          await requestPrice(12);
          assert.equal(reads, 1, "warm description survives end and regular-price edit");
          assert.ok(priceReads >= 5);
          await admin.query(
            "update pricing_private.sale_rules set ends_at=now()+interval '3 years' where id=$1",
            [rule],
          );
          const rescheduled = await page.request.post(base + "/api/store/prices", {
            data: { productIds: [item.productId] },
          });
          assert.match(rescheduled.headers()["cache-control"], /no-store/);
          assert.equal(
            (await rescheduled.json()).prices.find((p) => p.variantId === item.variantId)
              .unitPriceCents,
            720,
          );
          for (const filters of [
            {},
            { productIds: [], variantIds: [] },
            { productIds: Array.from({ length: 101 }, () => randomUUID()) },
          ]) {
            assert.equal(
              (
                await page.request.post(base + "/api/store/prices", { data: filters })
              ).status(),
              400,
            );
          }
          const search = await page.request.get(base + "/api/store/products?q=Boundary");
          assert.equal(search.status(), 200);
          assert.match(search.headers()["cache-control"], /no-store/);
          const list = await search.json();
          assert.equal(
            list.products.find((p) => p.id === item.productId).pricing.unitPriceCents,
            720,
          );
          const curated = await page.request.get(base + "/api/featured-items");
          assert.equal(curated.status(), 200);
          assert.match(curated.headers()["cache-control"], /no-store/);
          const featured = await curated.json();
          assert.deepEqual(
            featured.featured.map((p) => p.id),
            [item.productId],
          );
          assert.equal(featured.featured[0].pricing.unitPriceCents, 720);
          assert.ok(!JSON.stringify(featured).includes("unit_cost"));
          await page.goto(url);
          const farFutureReads = priceReads;
          await delay(150);
          assert.equal(
            priceReads,
            farFutureReads,
            "a multi-year expiration cannot overflow into repeated timer requests",
          );
          const control = await seedCatalog({ stock: 1 });
          await admin.query("update products set name='Control sneaker' where id=$1", [
            control.productId,
          ]);
          await admin.query(
            "update product_variants set sale_price_cents=750,size_id=$2 where id=$1",
            [control.variantId, size],
          );
          // A cheaper unmatched size must neither qualify nor displace the matched size.
          await admin.query(
            "update product_variants set sale_price_cents=550 where product_id=$1 and size_id=$2",
            [item.productId, alternate],
          );
          await admin.query(
            "update pricing_private.sale_rules set starts_at=now()+interval '5 seconds',ends_at=now()+interval '15 seconds' where id=$1",
            [rule],
          );
          const gridPage = await browser.newPage();
          await gridPage.goto(
            base +
              "/store?sizeIds=" +
              size +
              "&priceMin=5&priceMax=8&sort=price_asc&limit=1",
          );
          const card = gridPage.locator('[data-testid="product-card"]');
          await card.filter({ hasText: "Control sneaker" }).waitFor({ timeout: 4000 });
          await card.filter({ hasText: "Boundary sneaker" }).waitFor({ timeout: 12000 });
          assert.ok((await card.innerText()).includes("$7.20"));
          await card.filter({ hasText: "Control sneaker" }).waitFor({ timeout: 16000 });
          assert.ok((await card.innerText()).includes("$7.50"));
          await gridPage.close();
          denyPrices = true;
          const outage = await page.goto(url);
          assert.equal(outage.status(), 200);
          await page.getByRole("button", { name: /retry pric/i }).waitFor();
          assert.equal(await add.isDisabled(), true);
          assert.equal(await meta.count(), 0);
          assert.equal(
            (
              await page.request.post(base + "/api/store/prices", {
                data: { productIds: [item.productId] },
              })
            ).status(),
            503,
          );
        } finally {
          await browser?.close();
          if (child && child.exitCode === null) {
            const closed = once(child, "exit");
            child.kill();
            await closed;
          }
          gateway.closeAllConnections();
          await new Promise((r) => gateway.close(r));
          assert.equal(path.dirname(fixture), tmpdir());
          assert.ok(path.basename(fixture).startsWith("solesneakers-pricing-"));
          await rm(fixture, { recursive: true, force: true });
        }
      });
    });
  },
);
