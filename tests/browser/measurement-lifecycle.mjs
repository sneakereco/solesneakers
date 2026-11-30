import { fixtureQuotePricing } from "./fixtures/checkout-quote-pricing.mjs";
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";

const receiptId = "123e4567-e89b-42d3-a456-426614174000";
const buyer = (account) => "sole-buyer:v1:" + account.repeat(64);
const cartItem = {
  productId: receiptId,
  variantId: "123e4567-e89b-42d3-a456-426614174001",
  sizeLabel: "10",
  brand: "Sole",
  name: "Fixture",
  titleDisplay: "Fixture",
  priceCents: 10000,
  imageUrl: "/shoe.png",
  maxStock: 1,
  quantity: 1,
};
function gate() {
  return Promise.withResolvers();
}

export async function waitForPostHogPost(page, description, observed) {
  if (observed()) return;
  try {
    await page.waitForResponse(
      (response) =>
        response.ok() &&
        response.request().method() === "POST" &&
        new URL(response.url()).hostname === "us.i.posthog.com" &&
        observed(),
      { timeout: 4500 },
    );
  } catch (cause) {
    throw new Error(`Missing PostHog POST for ${description}`, { cause });
  }
}

async function exercise(browser, bundle, scenario) {
  const ctx = await browser.newContext();
  const preference = gate(),
    identity = gate(),
    auth = gate();
  let account = [
      "identity",
      "identity-refresh",
      "recovery",
      "scheduled",
      "session-outage",
      "peer",
    ].includes(scenario)
      ? "a"
      : null,
    choice = ["fresh", "fresh-peer"].includes(scenario) ? "unknown" : "accepted",
    unavailable = ["recovery", "scheduled"].includes(scenario);
  const initialCheckoutRead = gate();
  let sessionDown = false;
  let checkoutReads = 0;
  let authHold = false,
    identityReads = 0;
  const wire = [];
  const peerWire = new Map();
  try {
    await ctx.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "us.i.posthog.com") {
        const bytes = route.request().postDataBuffer();
        if (bytes && route.request().method() === "POST") {
          const payload = JSON.parse(
            (bytes[0] === 0x1f ? gunzipSync(bytes) : bytes).toString(),
          );
          wire.push(...payload.batch);
          if (scenario === "peer") {
            const tab = route.request().frame().page();
            peerWire.set(tab, [...(peerWire.get(tab) ?? []), ...payload.batch]);
          }
        }
        return route.fulfill({ json: {} });
      }
      if (url.pathname === "/api/analytics/preferences") {
        if (route.request().method() === "POST")
          choice = route.request().postDataJSON().choice;
        const snapshot = choice;
        if (
          scenario === "fresh-peer" &&
          new URL(route.request().frame().url()).pathname === "/checkout" &&
          snapshot === "unknown"
        ) {
          initialCheckoutRead.resolve();
          await preference.promise;
        }
        if (scenario === "identity-refresh" && ++checkoutReads === 2)
          initialCheckoutRead.resolve();
        if (scenario === "changed-cart" || scenario === "unmounted") {
          if (++checkoutReads === 2) initialCheckoutRead.resolve();
          await preference.promise;
        }
        if (scenario === "preferences") await preference.promise;
        return route.fulfill({
          json:
            snapshot === "accepted"
              ? { choice: snapshot, receiptId, consentVersion: 2 }
              : { choice: snapshot },
        });
      }
      if (url.pathname === "/api/auth/session") {
        if (authHold) await auth.promise;
        if (sessionDown)
          return route.fulfill({ status: 503, json: { error: "Session unavailable" } });
        return route.fulfill({
          json: {
            user: account ? { id: account, email: "" } : null,
            role: account ? "customer" : null,
          },
        });
      }
      if (url.pathname === "/api/analytics/identity") {
        identityReads++;
        if (scenario === "identity" || scenario === "identity-refresh")
          await identity.promise;
        return route.fulfill({
          status: unavailable ? 503 : account ? 200 : 403,
          json: account && !unavailable ? { buyerKey: buyer(account) } : null,
        });
      }
      if (url.pathname === "/api/cart/validate")
        return route.fulfill({ json: { items: [cartItem], removed: [] } });
      if (url.pathname === "/api/checkout/quote")
        return route.fulfill({
          json: {
            completeness: "preliminary",
            quoteFingerprint: null,
            ...fixtureQuotePricing(route.request().postDataJSON().items, [cartItem]),
            totals: {
              subtotalCents: 10000,
              shippingCents: 0,
              taxCents: null,
              totalCents: 10000,
            },
          },
        });
      return route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' });
    });
    async function open(pathname) {
      const tab = await ctx.newPage();
      tab.setDefaultTimeout(4500);
      await tab.goto("https://soles-stg.vercel.app" + pathname);
      await tab.evaluate(
        ({ account, cartItem }) => {
          window.fixtureMode = "lifecycle";
          window.initialAccount = account;
          (account ? localStorage : sessionStorage).setItem(
            account ? "rdk_cart_user_" + account : "rdk_cart_session",
            JSON.stringify([cartItem]),
          );
        },
        { account, cartItem },
      );
      await tab.addScriptTag({ content: bundle });
      return tab;
    }
    if (scenario === "fresh-peer") {
      const checkout = await open("/checkout");
      await checkout.locator("[data-summary]").waitFor({ state: "attached" });
      await initialCheckoutRead.promise;
      const peer = await open("/store");
      await peer.getByRole("button", { name: "Allow analytics" }).click();
      await peer.waitForFunction(() => !!window.actions.context());
      await checkout.evaluate(() => window.dispatchEvent(new Event("focus")));
      await checkout.waitForFunction(() => !!window.actions.context());
      preference.resolve();
      await checkout.waitForTimeout(250);
      assert.equal(
        wire.filter((e) => e.event === "checkout_started").length,
        0,
        "fresh peer grant replayed the already usable checkout",
      );
    } else if (scenario === "changed-cart" || scenario === "unmounted") {
      const tab = await open("/checkout");
      await tab.locator("[data-summary]").waitFor({ state: "attached" });
      // Both the provider's read and the first usable cart's read are outstanding.
      await Promise.race([
        initialCheckoutRead.promise,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Missing checkout receipt request")), 4500),
        ),
      ]);
      if (scenario === "changed-cart") {
        assert.equal(
          await tab.evaluate(async () => (await window.removeCheckoutItem()).status),
          "saved",
        );
        await tab.locator("[data-summary]").waitFor({ state: "detached" });
      } else {
        await tab.evaluate(() => window.leaveCheckout());
      }
      preference.resolve();
      await tab.waitForFunction(() => !!window.actions.context());
      await tab.waitForTimeout(180);
      assert.equal(
        wire.filter((e) => e.event === "checkout_started").length,
        0,
        scenario,
      );
    } else if (scenario === "session-outage") {
      const tab = await open("/store");
      await tab.waitForFunction(
        (key) => window.actions.context()?.visitorId === key,
        buyer("a"),
      );
      const before = await tab.evaluate(() => window.actions.context());
      sessionDown = true;
      await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
      await tab
        .locator('[data-session-available="false"]')
        .waitFor({ state: "attached" });
      assert.equal(
        await tab.locator("output").getAttribute("data-session-user"),
        "guest",
      );
      assert.equal(await tab.evaluate(() => window.actions.context()), null);
      const since = wire.length;
      await tab.evaluate(() => window.observe());
      await tab.waitForTimeout(100);
      assert.equal(
        wire.slice(since).filter((e) => e.event === "public_page_viewed").length,
        0,
      );
      sessionDown = false;
      await tab.evaluate(() => window.dispatchEvent(new Event("online")));
      await tab.waitForFunction(
        (key) => window.actions.context()?.visitorId === key,
        buyer("a"),
      );
      assert.deepEqual(await tab.evaluate(() => window.actions.context()), before);
    } else if (
      ["preferences", "identity", "identity-refresh", "fresh"].includes(scenario)
    ) {
      const tab = await open("/checkout");
      await tab.locator("[data-summary]").waitFor({ state: "attached" });
      assert.equal(wire.filter((e) => e.event === "checkout_started").length, 0);
      if (scenario === "identity-refresh") {
        await initialCheckoutRead.promise;
        await tab.getByRole("button", { name: "Privacy choices" }).waitFor();
        authHold = true;
        await tab.evaluate(() => window.dispatchEvent(new Event("focus")));
        await tab
          .locator('[data-session-available="false"]')
          .waitFor({ state: "attached" });
        assert.equal(await tab.evaluate(() => window.actions.context()), null);
        authHold = false;
        auth.resolve();
        await tab
          .locator('[data-session-available="true"]')
          .waitFor({ state: "attached" });
      }
      preference.resolve();
      identity.resolve();
      if (scenario === "fresh")
        await tab.getByRole("button", { name: "Allow analytics" }).click();
      await tab.waitForFunction(() => !!window.actions.context());
      if (scenario === "fresh") await tab.waitForTimeout(180);
      else
        await waitForPostHogPost(tab, `${scenario} checkout_started`, () =>
          wire.some((e) => e.event === "checkout_started"),
        );
      assert.equal(
        wire.filter((e) => e.event === "checkout_started").length,
        scenario === "fresh" ? 0 : 1,
        scenario + " checkout starts",
      );
    } else if (["recovery", "scheduled"].includes(scenario)) {
      const tab = await open("/store");
      await tab.getByRole("button", { name: "Privacy choices" }).waitFor();
      await tab.waitForTimeout(180);
      assert.ok(identityReads);
      assert.equal(await tab.evaluate(() => window.actions.context()), null);
      const prior = await tab.evaluate(() => ({
        id: window.actions.nativeId(),
        session: window.actions.nativeSession(),
      }));
      unavailable = false;
      const initial = identityReads;
      if (scenario === "recovery")
        await tab.evaluate(() => window.dispatchEvent(new Event("online")));
      await tab.waitForFunction(() => !!window.actions.context(), null, {
        timeout: 8500,
      });
      assert.equal(
        (await tab.evaluate(() => window.actions.context())).visitorId,
        buyer("a"),
      );
      assert.equal(identityReads, initial + 1);
      await waitForPostHogPost(tab, `${scenario} $identify`, () =>
        wire.some((e) => e.event === "$identify"),
      );
      const linked = wire.find((e) => e.event === "$identify");
      assert.equal(linked?.properties.$anon_distinct_id, prior.id);
      assert.equal(linked?.properties.$session_id, prior.session);
    } else {
      const first = await open("/store"),
        peer = await open("/store");
      for (const tab of [first, peer]) {
        await tab.waitForFunction(() =>
          window.actions.context()?.visitorId.startsWith("sole-buyer:"),
        );
        // Settle each tab's expected traffic before taking the transition baseline.
        await waitForPostHogPost(tab, "original account page view", () =>
          peerWire
            .get(tab)
            ?.some(
              (e) =>
                e.event === "public_page_viewed" &&
                e.properties.distinct_id === buyer("a"),
            ),
        );
      }
      const originalEpoch = await peer.evaluate(() => window.actions.epoch());
      assert.equal(typeof originalEpoch, "number");
      const receipt = await peer.evaluate(() => window.actions.context().receiptId);
      account = "b";
      authHold = true;
      await first.evaluate(() => window.changeSession());
      await peer.waitForFunction(() => window.actions.context() === null);
      assert.equal(await peer.evaluate(() => window.actions.epoch()), null);
      const cutoff = wire.length;
      await peer.evaluate(() => window.observe());
      auth.resolve();
      authHold = false;
      await peer.waitForFunction(
        (key) => window.actions.context()?.visitorId === key,
        buyer("b"),
      );
      assert.equal(
        await peer.evaluate(() => window.actions.context().receiptId),
        receipt,
      );
      const nextEpoch = await peer.evaluate(() => window.actions.epoch());
      assert.equal(typeof nextEpoch, "number");
      assert.notEqual(nextEpoch, originalEpoch);
      await peer.evaluate(() => window.observe());
      await waitForPostHogPost(peer, "peer account page view", () =>
        wire
          .slice(cutoff)
          .some(
            (e) =>
              e.event === "public_page_viewed" && e.properties.distinct_id === buyer("b"),
          ),
      );
      assert.ok(wire.slice(cutoff).some((e) => e.properties.distinct_id === buyer("b")));
      assert.ok(!wire.slice(cutoff).some((e) => e.properties.distinct_id === buyer("a")));
      account = null;
      await first.evaluate(() => window.changeSession());
      await peer.waitForFunction(
        () =>
          !!window.actions.context() &&
          !window.actions.context().visitorId.startsWith("sole-buyer:"),
      );
      const after = wire.length;
      await peer.evaluate(() => window.observe());
      await waitForPostHogPost(peer, "peer guest page view", () =>
        wire
          .slice(after)
          .some(
            (e) =>
              e.event === "public_page_viewed" &&
              !e.properties.distinct_id.startsWith("sole-buyer:"),
          ),
      );
      assert.ok(
        wire
          .slice(after)
          .some((e) => !e.properties.distinct_id.startsWith("sole-buyer:")),
      );
      assert.ok(!wire.slice(after).some((e) => e.properties.distinct_id === buyer("b")));
    }
    console.log("PASS measurement lifecycle " + scenario);
  } finally {
    preference.resolve();
    identity.resolve();
    auth.resolve();
    await ctx.close();
  }
}
export async function checkMeasurementLifecycle(browser, bundle) {
  const names = [
    "preferences",
    "identity",
    "identity-refresh",
    "fresh",
    "fresh-peer",
    "changed-cart",
    "unmounted",
    "recovery",
    "scheduled",
    "session-outage",
    "peer",
  ];
  const outcomes = await Promise.allSettled(
    names.map((name) => exercise(browser, bundle, name)),
  );
  const errors = outcomes.flatMap((outcome, i) =>
    outcome.status === "rejected" ? [names[i] + ": " + outcome.reason] : [],
  );
  assert.deepEqual(errors, []);
}
