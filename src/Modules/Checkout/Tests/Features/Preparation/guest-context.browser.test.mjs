import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createServer } from "node:https";
import { dirname, join } from "node:path";
import { chromium, webkit } from "@playwright/test";

const require = createRequire(import.meta.url);
require("tsx/cjs");
// Reuse the pinned Playwright runtime's ephemeral TLS certificate for loopback.
const { generateSelfSignedCertificate } = require(
  join(
    dirname(require.resolve("playwright-core/package.json")),
    "lib/server/utils/crypto.js",
  ),
);
const { checkoutQuoteHandler } = require("../../../../../lib/checkout/checkout-quote.ts");
const {
  prepareCheckoutHandler,
} = require("../../../../../lib/checkout/prepare-checkout.ts");

test(
  "overlapping first quotes in two browser tabs preserve a lost preparation after the second Set-Cookie arrives",
  { timeout: 45000 },
  async () => {
    const secret = "browser-fixture-signing-secret-for-task7";
    const prior = process.env.CHECKOUT_IDENTITY_HMAC_SECRET;
    process.env.CHECKOUT_IDENTITY_HMAC_SECRET = secret;
    const item = {
      productId: "11111111-1111-4111-8111-111111111111",
      variantId: "22222222-2222-4222-8222-222222222222",
      quantity: 1,
      unitPriceCents: 1000,
      unitCostCents: 0,
      lineTotalCents: 1000,
      variantSku: "test",
      productName: "Fixture",
      brand: "fixture",
      model: null,
      category: "shoes",
      condition: "new",
      sizeLabel: "10",
    };
    const totals = {
      subtotalCents: 1000,
      shippingCents: 0,
      taxCents: 80,
      totalCents: 1080,
    };
    const quoteBody = {
      items: [{ productId: item.productId, variantId: item.variantId, quantity: 1 }],
      fulfillment: "pickup",
      shippingAddress: null,
    };
    const orderId = "33333333-3333-4333-8333-333333333333",
      deviceSessionId = "44444444-4444-4444-8444-444444444444";
    const prepareBody = {
      ...quoteBody,
      deviceSessionId,
      idempotencyKey: orderId,
      pickupContact: { name: "Buyer", phone: "5555555555" },
      billingAddress: {
        givenName: "Test",
        familyName: "Buyer",
        line1: "1 Main St",
        city: "Charleston",
        state: "SC",
        postalCode: "29401",
        country: "US",
      },
      buyerEmail: "buyer@fixture.invalid",
      paymentMethod: "card",
    };
    const starts = [Promise.withResolvers(), Promise.withResolvers()];
    const send = [Promise.withResolvers(), Promise.withResolvers()];
    let prepared = null,
      quotes = 0,
      allocations = 0,
      lost = false;
    const deps = {
      findTenantId: async () => "fixture-tenant",
      getAccess: async () => ({ open: true }),
      verifyBrowser: async () => ({ allowed: true, reason: "passed" }),
      getSession: async () => null,
      shippingConfirmationSecret: () => secret,
      getClientIp: () => "127.0.0.1",
      hashEmail: () => "f".repeat(64),
      getSquareClientConfig: () => ({}),
      findExisting: async () => prepared,
      now: () => new Date(),
      checkResume: async () => ({ allowed: true }),
      checkAttempt: async () => ({ allowed: true }),
      resolveCart: async () => ({ items: [item], subtotalCents: 1000 }),
      quote: async () => ({ shippingCents: 0, customerState: "SC" }),
      calculateSquareOrder: async () => totals,
      reserve: async (input) => {
        if (prepared) {
          assert.equal("guest:" + prepared.guestContextHash, input.ownerBinding);
          return {
            kind: "reserved",
            orderId,
            expiresAt: prepared.expiresAt,
            reused: true,
          };
        }
        allocations++;
        prepared = {
          orderId,
          guarded: true,
          guestContextHash: input.ownerBinding.slice(6),
          userId: null,
          deviceSessionId,
          cartHash: input.cartHash,
          status: "pending",
          items: [item],
          expiresAt: new Date(Date.now() + 900000).toISOString(),
          ...totals,
        };
        return {
          kind: "reserved",
          orderId,
          expiresAt: prepared.expiresAt,
          reused: false,
        };
      },
      createSquareOrder: async () => ({ ...totals, id: "fixture-order", version: 1 }),
      attachSquareOrder: async () => {
        prepared.squareOrderId = "fixture-order";
        prepared.squareOrderVersion = 1;
      },
      createGuestAccessToken: async () => "inert-fixture-result",
      reportError: (e) => {
        throw e;
      },
    };
    // WebKit's intercepted request headers omit HttpOnly cookies. Exercise the
    // browser's actual HTTPS cookie transport at both quote and prepare boundaries.
    const runtime = process.env.CHECKOUT_TEST_BROWSER === "webkit" ? webkit : chromium;
    const errors = [];
    const emittedProofNames = new Set();
    const serverFailure = Promise.withResolvers();
    // Observe the error even if both quote barriers have already completed.
    void serverFailure.promise.catch(() => {});
    let origin, browser, pendingQuote;
    const server = createServer(
      generateSelfSignedCertificate(),
      async (incoming, outgoing) => {
        try {
          if (incoming.method === "GET" && incoming.url === "/") {
            outgoing.writeHead(200, { "content-type": "text/html" });
            outgoing.end('<!doctype html><link rel="icon" href="data:,">');
            return;
          }
          assert.equal(incoming.method, "POST");
          const chunks = [];
          for await (const chunk of incoming) chunks.push(chunk);
          const input = new Request(origin + incoming.url, {
            method: "POST",
            headers: incoming.headers,
            body: Buffer.concat(chunks),
          });
          let response;
          if (incoming.url === "/api/checkout/quote") {
            const idx = quotes++;
            assert.equal(incoming.headers.cookie, undefined);
            response = await checkoutQuoteHandler(input, deps);
            assert.equal(response.status, 200);
            starts[idx].resolve();
            await send[idx].promise;
          } else {
            assert.equal(incoming.url, "/api/checkout/prepare");
            response = await prepareCheckoutHandler(input, deps);
            if (!lost) {
              assert.equal(response.status, 201);
              lost = true;
              // Send response headers before dropping the body. Chromium can replay a
              // request when a reused connection dies before any bytes arrive.
              outgoing.writeHead(201, {
                "content-type": "application/json",
                "content-length": "256",
              });
              outgoing.write("{", () => outgoing.destroy());
              return;
            }
          }
          const headers = Object.fromEntries(response.headers);
          const cookies = response.headers.getSetCookie();
          for (const cookie of cookies) {
            const [pair, ...attributes] = cookie.split(";").map((part) => part.trim());
            const name = pair.split("=", 1)[0];
            if (name.startsWith("__Host-checkout-context")) {
              for (const expected of ["Secure", "HttpOnly", "Path=/", "SameSite=Lax"])
                assert.ok(
                  attributes.includes(expected),
                  `Missing proof cookie attribute ${expected}`,
                );
              emittedProofNames.add(name);
            }
          }
          if (cookies.length) headers["set-cookie"] = cookies;
          outgoing.writeHead(response.status, headers);
          outgoing.end(await response.text());
        } catch (error) {
          errors.push(error);
          serverFailure.reject(error);
          outgoing.writeHead(500);
          outgoing.end();
        }
      },
    );
    try {
      await new Promise((resolve, reject) =>
        server.once("error", reject).listen(0, "127.0.0.1", resolve),
      );
      origin = "https://127.0.0.1:" + server.address().port;
      browser = await runtime.launch();
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const firstPage = await context.newPage();
      const other = await context.newPage();
      await Promise.all([firstPage.goto(origin), other.goto(origin)]);
      const post = (page, path, body) =>
        page.evaluate(
          async ({ path, body }) => {
            try {
              const result = await fetch(path, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
              });
              return { status: result.status, body: await result.json() };
            } catch {
              return { status: 0 };
            }
          },
          { path, body },
        );
      const first = post(firstPage, "/api/checkout/quote", quoteBody);
      await Promise.race([starts[0].promise, serverFailure.promise]);
      pendingQuote = post(other, "/api/checkout/quote", quoteBody);
      // Preserve the original assertion if a held request rejects during teardown.
      void pendingQuote.catch(() => {});
      await Promise.race([starts[1].promise, serverFailure.promise]);
      send[0].resolve();
      const quote = await first;
      assert.equal(quote.status, 200);
      const body = { ...prepareBody, quoteFingerprint: quote.body.quoteFingerprint };
      assert.equal((await post(firstPage, "/api/checkout/prepare", body)).status, 0);
      assert.ok(lost);
      send[1].resolve();
      assert.equal((await pendingQuote).status, 200);
      const retry = await post(firstPage, "/api/checkout/prepare", body);
      assert.equal(retry.status, 200);
      assert.equal(retry.body.orderId, orderId);
      assert.equal(retry.body.reused, true);
      const second = await post(other, "/api/checkout/prepare", body);
      assert.equal(second.status, 200);
      assert.equal(second.body.orderId, orderId);
      assert.equal(second.body.reused, true);
      assert.equal(allocations, 1);
      const proofs = (await context.cookies()).filter((c) =>
        c.name.startsWith("__Host-checkout-context"),
      );
      assert.equal(proofs.length, 2);
      assert.deepEqual(new Set(proofs.map((proof) => proof.name)), emittedProofNames);
      assert.ok(
        proofs.every((proof) => proof.secure && proof.httpOnly && proof.path === "/"),
      );
      // Windows WebKit reports None even for the explicit Lax headers checked above.
      if (runtime !== webkit || process.platform !== "win32")
        assert.ok(proofs.every((proof) => proof.sameSite === "Lax"));
      assert.ok(
        !(await other.evaluate(() => document.cookie)).includes(
          "__Host-checkout-context",
        ),
      );
    } finally {
      for (const handle of send) handle.resolve();
      try {
        await browser?.close();
        await Promise.allSettled([pendingQuote]);
      } finally {
        server.closeAllConnections();
        if (server.listening) await new Promise((resolve) => server.close(resolve));
      }
      if (prior === undefined) delete process.env.CHECKOUT_IDENTITY_HMAC_SECRET;
      else process.env.CHECKOUT_IDENTITY_HMAC_SECRET = prior;
      if (errors.length) throw errors[0];
    }
  },
);
