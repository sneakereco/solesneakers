import { fixtureQuotePricing } from "./fixtures/checkout-quote-pricing.mjs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { fixture, origin, order, totals, receipt } from "./checkout-browser-fixture.mjs";
import { shoe } from "./checkout-browser-fixture.mjs";

const checkoutCalls = new WeakMap();

async function finalFixture(
  t,
  { suggestAddress = false, revalidate = false, browserContext = {} } = {},
) {
  const f = await fixture(t, { owner: null, browserContext });
  const calls = { quotes: 0, reviews: [], submissions: [], diagnostics: [] };
  checkoutCalls.set(f.ctx, calls);
  await f.ctx.route(origin + "/api/checkout/diagnostics", async (route) => {
    calls.diagnostics.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await f.ctx.addInitScript(() => {
    const create = window.Square.payments;
    window.Square.payments = (...args) => {
      const p = create(...args);
      p.paymentRequest = (input) => ({
        input,
        addEventListener(event, callback) {
          if (event === "shippingcontactchanged") window.fixtureWalletShipping = callback;
        },
        update(value) {
          Object.assign(this.input, value);
          return true;
        },
      });
      p.afterpayClearpay = async (request) => {
        window.fixtureAfterpayCreated = (window.fixtureAfterpayCreated ?? 0) + 1;
        return {
          attach: async () => {
            window.fixtureAfterpayAttached = (window.fixtureAfterpayAttached ?? 0) + 1;
          },
          destroy: async () => true,
          tokenize: async () => {
            window.afterpayTokenizations = (window.afterpayTokenizations ?? 0) + 1;
            window.afterpayTrustedClick = window.event?.isTrusted === true;
            window.approvalStarted = true;
            if (window.holdApproval)
              await new Promise((r) => (window.releaseApproval = r));
            return {
              status: "OK",
              token: "afterpay-source",
              details: { shipping: { contact: request.input.shippingContact } },
            };
          },
        };
      };
      return p;
    };
  });
  await f.ctx.route(origin + "/api/checkout/quote", (route) => {
    calls.quotes++;
    const body = route.request().postDataJSON();
    return route.fulfill({
      json: {
        completeness: "exact",
        quoteFingerprint: (body.shippingAddress?.postalCode === "20001-0001"
          ? "b"
          : "a"
        ).repeat(64),
        totals,
        ...fixtureQuotePricing(body.items, [shoe]),
      },
    });
  });
  await f.ctx.route(origin + "/api/checkout/review", async (route) => {
    const body = route.request().postDataJSON();
    calls.reviews.push(body);
    if (suggestAddress && calls.reviews.length === 1)
      return route.fulfill({
        status: 422,
        json: {
          code: "SHIPPING_ADDRESS_SUGGESTION",
          error: "Confirm your address.",
          suggestedAddress: {
            ...body.shippingAddress,
            line1: "1 MARKET ST",
            postalCode: "20001-0001",
          },
          shippingConfirmation: "suggested-confirmation",
          enteredShippingConfirmation: "entered-confirmation",
        },
      });
    return route.fulfill({ json: { reviewed: true, totals } });
  });
  await f.ctx.route(origin + "/api/checkout/submit", async (route) => {
    calls.submissions.push(route.request().postDataJSON());
    f.flow.reservations.set(
      route.request().postDataJSON().preparation.idempotencyKey,
      order,
    );
    if (f.flow.holdSubmission)
      await new Promise((resolve) => (f.flow.releaseSubmission = resolve));
    if (revalidate) {
      const page = route.request().frame().page();
      await page.evaluate(() => window.dispatchEvent(new Event("sessionUpdate")));
      await page.waitForFunction(
        () =>
          window.fixtureSessionStatus === "ready" &&
          window.cart.validationStatus === "idle",
      );
    }
    return route
      .fulfill({
        json: {
          orderId: order,
          guestAccessToken: "from-prepare",
          totals,
          paymentResult: { status: 202, body: { status: "UNKNOWN" } },
        },
      })
      .catch(() => {});
  });
  return { ...f, calls };
}
async function afterpay(page, { reviewOnly = false } = {}) {
  await page.getByRole("radio", { name: "Afterpay", exact: true }).click();
  await page.getByRole("button", { name: "Continue with Afterpay", exact: true }).click();
  if (reviewOnly) return;
  try {
    await page.getByRole("button", { name: "Open Afterpay", exact: true }).click();
  } catch (cause) {
    const setup = await page.evaluate(() => {
      return {
        created: window.fixtureAfterpayCreated ?? 0,
        attached: window.fixtureAfterpayAttached ?? 0,
        session: window.fixtureSessionStatus,
        cart: window.cart?.access,
        validation: window.cart?.validationStatus,
        alert: document.querySelector("dialog [role=alert]")?.textContent,
      };
    });
    const calls = checkoutCalls.get(page.context());
    throw new Error(
      `Afterpay fixture could not open approval: ${JSON.stringify({ ...setup, quotes: calls.quotes, reviews: calls.reviews.length })}`,
      { cause },
    );
  }
}

test("Afterpay opens only from a fresh trusted click after checkout review", async (t) => {
  const { open, calls, flow } = await finalFixture(t);
  const page = await open();
  await page.evaluate(() => (window.holdApproval = true));
  await afterpay(page, { reviewOnly: true });
  await expect(
    page.getByRole("button", { name: "Open Afterpay", exact: true }),
  ).toBeVisible();
  assert.equal(await page.evaluate(() => Boolean(window.approvalStarted)), false);
  assert.equal(calls.submissions.length, 0);
  assert.equal(flow.prepares.length, 0);
  await page.getByRole("button", { name: "Open Afterpay", exact: true }).click();
  await page.waitForFunction(() => window.approvalStarted);
  assert.equal(await page.evaluate(() => window.afterpayTrustedClick), true);
  assert.equal(calls.submissions.length, 0);
  await page.getByRole("button", { name: "Cancel checkout" }).click();
  await page.evaluate(() => window.releaseApproval());
  await expect(page.getByRole("dialog")).not.toBeVisible();
  assert.equal(calls.submissions.length, 0);
});

test("canceling a ready Afterpay checkout never opens the provider", async (t) => {
  const { open, calls } = await finalFixture(t);
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await expect(
    page.getByRole("button", { name: "Open Afterpay", exact: true }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Cancel checkout" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  assert.equal(await page.evaluate(() => Boolean(window.approvalStarted)), false);
  assert.equal(calls.submissions.length, 0);
});

test("a basket change invalidates ready Afterpay approval before tokenization", async (t) => {
  const { open, calls } = await finalFixture(t);
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await expect(
    page.getByRole("button", { name: "Open Afterpay", exact: true }),
  ).toBeVisible();
  await page.evaluate(async (shoe) => window.cart.addItem(shoe), shoe);
  const approval = page.getByRole("button", { name: "Open Afterpay", exact: true });
  await expect(approval).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Return to checkout" })).toBeVisible();
  assert.equal(await page.evaluate(() => Boolean(window.approvalStarted)), false);
  assert.equal(calls.submissions.length, 0);
});

test("unavailable owner verification invalidates ready Afterpay approval", async (t) => {
  const { open, calls, flow } = await finalFixture(t);
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await expect(
    page.getByRole("button", { name: "Open Afterpay", exact: true }),
  ).toBeVisible();
  flow.sessionFailure = true;
  await page.evaluate(() => window.dispatchEvent(new Event("sessionUpdate")));
  await expect(page.getByRole("button", { name: "Retry cart access" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Open Afterpay", exact: true }),
  ).not.toBeVisible();
  assert.equal(await page.evaluate(() => Boolean(window.approvalStarted)), false);
  assert.equal(calls.submissions.length, 0);
});

for (const phase of ["create", "attach", "timeout"]) {
  test("Afterpay waits for SDK readiness during " + phase, async (t) => {
    const { ctx, calls } = await finalFixture(t);
    await ctx.addInitScript((phase) => {
      const payments = window.Square.payments;
      window.Square.payments = (...args) => {
        const sdk = payments(...args);
        const create = sdk.afterpayClearpay;
        let first = true;
        const hold = () =>
          new Promise((resolve) => (window.releaseAfterpayInit = resolve));
        sdk.afterpayClearpay = async (request) => {
          const held = first;
          first = false;
          if (held && phase === "create") await hold();
          const method = await create(request);
          return {
            ...method,
            async attach(...args) {
              if (held && phase !== "create") await hold();
              return method.attach(...args);
            },
            tokenize(...args) {
              window.approvalCount = (window.approvalCount ?? 0) + 1;
              return method.tokenize(...args);
            },
          };
        };
        return sdk;
      };
    }, phase);
    const page = await ctx.newPage();
    if (phase === "timeout") await page.clock.install();
    await page.goto(origin + "/checkout");
    await page.waitForFunction(() => window.releaseAfterpayInit);
    await expect(page.getByRole("button", { name: "Pay $20.00 now" })).toBeEnabled();
    await page.getByRole("radio", { name: "Afterpay", exact: true }).click();
    const action = page.getByRole("button", {
      name: "Continue with Afterpay",
      exact: true,
    });
    await action.click({ force: true });
    assert.equal(await action.isDisabled(), true);
    await expect(page.getByText(/Your payment method is still loading/)).toHaveCount(0);
    if (phase === "timeout") {
      await page.clock.fastForward(15001);
      await expect(
        page.getByText(/Afterpay is unavailable for this checkout/),
      ).toBeVisible();
      await expect(action).toBeDisabled();
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(action).toBeEnabled();
    }
    await page.evaluate(() => window.releaseAfterpayInit());
    await expect(action).toBeEnabled();
    assert.equal(calls.reviews.length, 0);
    assert.equal(calls.submissions.length, 0);
    assert.equal(await page.evaluate(() => window.approvalCount ?? 0), 0);
    await action.click();
    const approve = page.getByRole("button", { name: "Open Afterpay", exact: true });
    await expect(approve).toBeVisible();
    assert.equal(calls.reviews.length, 1);
    assert.equal(await page.evaluate(() => window.approvalCount ?? 0), 0);
    await approve.click();
    await expect(page.getByText("Order Confirmed!")).toBeVisible();
    assert.equal(await page.evaluate(() => window.afterpayTrustedClick), true);
    assert.equal(await page.evaluate(() => window.approvalCount), 1);
    assert.equal(calls.submissions.length, 1);
  });
}

test("a provider failure is visible and reaches diagnostics before financial submission", async (t) => {
  const { open, calls, ctx } = await finalFixture(t);
  await ctx.addInitScript(() => {
    const create = window.Square.payments;
    window.Square.payments = (...args) => {
      const payments = create(...args);
      const afterpay = payments.afterpayClearpay;
      payments.afterpayClearpay = async (request) => ({
        ...(await afterpay(request)),
        tokenize: async () => {
          throw new TypeError("Provider unavailable PRIVATE");
        },
      });
      return payments;
    };
  });
  const page = await open();
  await afterpay(page);
  await expect(
    page.getByText("Provider unavailable PRIVATE", { exact: true }),
  ).toBeVisible();
  await expect
    .poll(() =>
      calls.diagnostics.some(
        (row) => row.phase === "tokenize" && row.outcome === "failed",
      ),
    )
    .toBe(true);
  assert.equal(calls.submissions.length, 0);
  assert.ok(!JSON.stringify(calls.diagnostics).includes("PRIVATE"));
});

test("verified unpaid cancellation retires recovery without consuming the cart", async (t) => {
  const { open, flow, calls } = await finalFixture(t);
  flow.status = {
    ...receipt,
    status: "canceled",
    financial: {
      source: "ledger",
      snapshot: {
        orderId: order,
        revision: "1",
        financialState: "unpaid",
        capturedCents: 0,
        refundedCents: 0,
        fulfillmentStatus: "unfulfilled",
        reviewReason: null,
      },
    },
  };
  const page = await open();
  await afterpay(page);
  await page.getByRole("heading", { name: "Order canceled", exact: true }).waitFor();
  const originalKey = calls.submissions[0].preparation.idempotencyKey;
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key")))
    .toBe(null);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("checkout_original_recovery_v1")),
    null,
  );
  assert.deepEqual(
    await page.evaluate(() => window.cart.items.map((row) => row.quantity)),
    [2],
  );
  await page.evaluate(() => window.navigate("/checkout"));
  await afterpay(page);
  await expect.poll(() => calls.submissions.length).toBe(2);
  assert.notEqual(calls.submissions[1].preparation.idempotencyKey, originalKey);
});

for (const kind of ["legacy", "review", "refunded"]) {
  test(`a ${kind} cancellation cannot unlock an uncertain payment`, async (t) => {
    const { open, flow } = await finalFixture(t);
    flow.status = {
      ...receipt,
      status: "canceled",
      financial:
        kind === "legacy"
          ? { source: "legacy" }
          : {
              source: "ledger",
              snapshot: {
                orderId: order,
                revision: "1",
                financialState: kind === "refunded" ? "refunded" : "unpaid",
                capturedCents: kind === "refunded" ? 2000 : 0,
                refundedCents: kind === "refunded" ? 2000 : 0,
                fulfillmentStatus: "unfulfilled",
                reviewReason: kind === "review" ? "square_status_conflict" : null,
              },
            },
    };
    const page = await open();
    await afterpay(page);
    await page
      .getByRole("heading", {
        name:
          kind === "legacy"
            ? "Order canceled"
            : kind === "refunded"
              ? "Order refund recorded"
              : "Payment under review",
        exact: true,
      })
      .waitFor();
    assert.ok(
      await page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key")),
    );
    assert.ok(
      await page.evaluate(() => sessionStorage.getItem("checkout_original_recovery_v1")),
    );
    assert.deepEqual(
      await page.evaluate(() => window.cart.items.map((row) => row.quantity)),
      [2],
    );
  });
}

test("guest accepted address keeps its quote through a same-owner session recheck", async (t) => {
  const { open, calls, flow } = await finalFixture(t, {
    suggestAddress: true,
    revalidate: true,
  });
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await page.getByRole("button", { name: "Accept suggested address" }).click();
  await page.getByRole("button", { name: "Open Afterpay", exact: true }).click();
  await expect.poll(() => calls.submissions.length).toBe(1);
  await expect
    .poll(() => new URL(page.url()).pathname)
    .toMatch(/checkout\/(processing|success)/);
  assert.equal(calls.submissions[0].preparation.quoteFingerprint, "b".repeat(64));
  assert.equal(
    calls.submissions[0].preparation.shippingConfirmation,
    "suggested-confirmation",
  );
  assert.equal(calls.submissions[0].sourceId, "afterpay-source");
  assert.equal(flow.prepares.length, 0);
});

test("reload after server acceptance retains the original lookup and cannot start another payment", async (t) => {
  const { open, flow, calls } = await finalFixture(t);
  flow.holdSubmission = true;
  const page = await open();
  await afterpay(page);
  await expect.poll(() => !!flow.releaseSubmission).toBe(true);
  const key = await page.evaluate(() =>
    sessionStorage.getItem("checkout_idempotency_key"),
  );
  assert.equal(
    await page.evaluate(
      () =>
        JSON.parse(sessionStorage.getItem("checkout_original_recovery_v1") || "null")
          ?.pair[0],
    ),
    key,
    "recovery must be durable before any response or unload callback",
  );
  await page.reload();
  await expect(page.getByRole("button", { name: "Check original order" })).toBeVisible();
  await page.getByRole("button", { name: "Check original order" }).press("Enter");
  await page.getByText("Order Confirmed!").waitFor();
  assert.equal(calls.submissions.length, 1);
  assert.equal(flow.prepares[0].idempotencyKey, key);
  assert.equal(flow.prepares[0].recoveryOnly, true);
  flow.releaseSubmission();
});

test("unwritable recovery state refuses payment before the final server request", async (t) => {
  const { open, calls, ctx } = await finalFixture(t);
  await ctx.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "checkout_original_recovery_v1")
        throw new DOMException("denied", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  const page = await open();
  await afterpay(page);
  await expect(page.getByRole("button", { name: "Return to checkout" })).toBeVisible();
  assert.equal(calls.submissions.length, 0);
});

test("unavailable owner verification ends review with an actionable error", async (t) => {
  const { open, flow, ctx, calls } = await finalFixture(t);
  await ctx.route(origin + "/api/checkout/review", async (route) => {
    flow.sessionFailure = true;
    await route
      .request()
      .frame()
      .page()
      .evaluate(() => window.dispatchEvent(new Event("sessionUpdate")));
    return route.fulfill({ json: { reviewed: true, totals } });
  });
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await expect(page.getByRole("button", { name: "Retry cart access" })).toBeVisible();
  await expect(page.locator("dialog")).not.toBeVisible();
  assert.equal(calls.submissions.length, 0);
});

test("original-order recovery settles only captured units after a lost response and cart edit", async (t) => {
  const { open, flow, calls } = await finalFixture(t);
  flow.holdSubmission = true;
  const page = await open();
  await afterpay(page);
  await expect.poll(() => !!flow.releaseSubmission).toBe(true);
  assert.equal(
    (await page.evaluate(async (shoe) => window.cart.addItem(shoe), shoe)).status,
    "saved",
  );
  await page.reload();
  const recover = page
    .locator("[data-checkout]")
    .getByRole("button", { name: "Check original order" });
  await expect(recover).toBeVisible();
  await recover.press("Enter");
  await page.getByText("Order Confirmed!").waitFor();
  assert.equal(flow.prepares.length, 1);
  assert.equal(flow.prepares[0].recoveryOnly, true);
  assert.equal(flow.gets.length, 1);
  await expect
    .poll(() => page.evaluate(() => window.cart.items.map((row) => row.quantity)))
    .toEqual([1]);
  assert.equal(calls.submissions.length, 1);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key")),
    null,
  );
  flow.releaseSubmission();
});

test("a known guest order refreshes an unstored access token after checkout reload", async (t) => {
  const { open, flow, calls, ctx } = await finalFixture(t);
  let pending = true;
  flow.status = (url) =>
    url.searchParams.get("token") === "from-prepare"
      ? pending
        ? { ...receipt, status: "pending", purchasedLines: null }
        : receipt
      : 403;
  await ctx.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "rdk_guest_order_token")
        throw new DOMException("denied", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  const page = await open();
  await afterpay(page);
  await expect.poll(() => flow.gets.length).toBeGreaterThan(0);
  assert.equal(
    await page.evaluate(() => sessionStorage.getItem("rdk_guest_order_token")),
    null,
  );
  pending = false;
  await page.goto(origin + "/checkout");
  await page.getByRole("button", { name: "Check original order" }).press("Enter");
  await page.getByText("Order Confirmed!").waitFor();
  assert.equal(calls.submissions.length, 1);
  assert.equal(flow.prepares.at(-1).recoveryOnly, true);
});

test("a stalled original-order lookup ends without another financial submission", async (t) => {
  const { open, flow, calls, ctx } = await finalFixture(t);
  flow.holdSubmission = true;
  const page = await open();
  await afterpay(page);
  await expect.poll(() => !!flow.releaseSubmission).toBe(true);
  await page.reload();
  await ctx.route(origin + "/api/checkout/prepare", () => new Promise(() => {}));
  await page.clock.install();
  await page.getByRole("button", { name: "Check original order" }).press("Enter");
  await page.clock.fastForward(15001);
  await expect(page.getByText(/We could not find your original order/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Check original order" })).toBeEnabled();
  assert.equal(calls.submissions.length, 1);
  flow.releaseSubmission();
});

async function cashAppFixture(t) {
  const f = await finalFixture(t);
  await f.ctx.addInitScript(() => {
    const create = window.Square.payments;
    window.Square.payments = (...args) => {
      const p = create(...args);
      p.cashAppPay = async (_req, options) => {
        let listener;
        return {
          attach: async () => {
            window.startCashApproval = () => options.shouldTokenize();
            window.finishCashApproval = () =>
              listener({
                detail: { tokenResult: { status: "OK", token: "cash-source" } },
              });
          },
          addEventListener(_event, fn) {
            listener = fn;
          },
          destroy: async () => true,
        };
      };
      return p;
    };
  });
  return f;
}

for (const cancel of [true, false])
  test(
    cancel
      ? "Cash App cancel ignores a late approval and permits a same-method retry"
      : "Cash App approval timeout permits a same-method retry",
    async (t) => {
      const { open, calls } = await cashAppFixture(t);
      const page = await open();
      await page.clock.install();
      await page.getByRole("radio", { name: "Cash App Pay", exact: true }).click();
      await page.waitForFunction(() => typeof window.startCashApproval === "function");
      assert.equal(
        await page.evaluate(() => {
          window.lateCashApproval = window.finishCashApproval;
          return window.startCashApproval();
        }),
        true,
      );
      if (cancel) await page.getByRole("button", { name: "Cancel checkout" }).click();
      else {
        await page.clock.fastForward(301000);
        await page.getByRole("button", { name: "Return to checkout" }).click();
      }
      await page.evaluate(() => window.lateCashApproval());
      assert.equal(calls.submissions.length, 0);
      await page.waitForFunction(
        () => window.finishCashApproval !== window.lateCashApproval,
      );
      assert.equal(await page.evaluate(() => window.startCashApproval()), true);
      await page.evaluate(() => window.finishCashApproval());
      await expect.poll(() => calls.submissions.length).toBe(1);
    },
  );

test("a changed review quote refreshes the visible total before another approval", async (t) => {
  const { open, ctx, calls } = await finalFixture(t);
  let changed = false;
  await ctx.route(origin + "/api/checkout/quote", (route) =>
    route.fulfill({
      json: {
        completeness: "exact",
        quoteFingerprint: (changed ? "b" : "a").repeat(64),
        totals: changed ? { ...totals, totalCents: 2100, taxCents: 100 } : totals,
        ...fixtureQuotePricing(route.request().postDataJSON().items, [shoe]),
      },
    }),
  );
  await ctx.route(origin + "/api/checkout/review", (route) => {
    changed = true;
    return route.fulfill({
      status: 409,
      json: {
        code: "CHECKOUT_TOTALS_CHANGED",
        error: "Checkout totals changed. Review the updated total and try again.",
      },
    });
  });
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await page.getByRole("button", { name: "Return to checkout" }).click();
  await expect
    .poll(() => page.getByText("$21.00", { exact: true }).count())
    .toBeGreaterThan(0);
  assert.equal(calls.submissions.length, 0);
});

test("a stock conflict during review offers cart recovery before any financial submission", async (t) => {
  const { open, ctx, calls } = await finalFixture(t);
  await ctx.route(origin + "/api/checkout/review", (route) =>
    route.fulfill({
      status: 409,
      json: {
        code: "INVENTORY_CONFLICT",
        paymentState: "not_submitted",
        conflicts: [
          {
            productId: shoe.productId,
            variantId: shoe.variantId,
            requestedQuantity: 2,
            availableQuantity: 0,
            reason: "sold_out",
          },
        ],
      },
    }),
  );
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await expect(page.getByRole("link", { name: "Review your cart" })).toBeVisible();
  assert.equal(calls.submissions.length, 0);
});

test("long Afterpay approval holds no stock and submits only after a usable source", async (t) => {
  const { open, calls, flow } = await finalFixture(t);
  const page = await open();
  await page.evaluate(() => (window.holdApproval = true));
  await page.clock.install();
  await afterpay(page);
  await page.waitForFunction(() => window.approvalStarted);
  assert.equal(calls.submissions.length, 0);
  assert.equal(flow.permits, 0);
  assert.equal(flow.prepares.length, 0);
  await page.clock.fastForward(15_100);
  await expect(
    page.getByRole("status").filter({ hasText: "Still waiting for Afterpay approval" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel approval" })).toBeVisible();
  await page.clock.fastForward(118_000);
  assert.equal(calls.submissions.length, 0);
  await page.evaluate(() => window.releaseApproval());
  await expect.poll(() => calls.submissions.length).toBe(1);
});

for (const cancel of [true, false])
  test(
    cancel
      ? "canceling provider approval retires a late callback"
      : "stalled provider approval ends with recovery controls",
    async (t) => {
      const { open, calls } = await finalFixture(t);
      const page = await open();
      await page.evaluate(() => (window.holdApproval = true));
      await page.clock.install();
      await afterpay(page);
      await page.waitForFunction(() => window.approvalStarted);
      if (cancel) await page.getByRole("button", { name: "Cancel checkout" }).click();
      else await page.clock.fastForward(301000);
      if (cancel) await expect(page.locator("dialog")).not.toBeVisible();
      else
        await expect(
          page.getByRole("button", { name: "Return to checkout" }),
        ).toBeVisible();
      await page.evaluate(() => window.releaseApproval());
      await page.waitForTimeout(30);
      assert.equal(calls.submissions.length, 0);
    },
  );

for (const replaceDevice of [false, true])
  test(
    "Afterpay token during a guest recheck " +
      (replaceDevice ? "rejects a replaced device" : "waits for fresh access"),
    async (t) => {
      const { open, calls, ctx } = await finalFixture(t);
      const page = await open();
      await page.evaluate(() => (window.holdApproval = true));
      await afterpay(page);
      await page.waitForFunction(() => window.releaseApproval);
      const gate = Promise.withResolvers();
      await ctx.route(origin + "/api/auth/session", async (route) => {
        await gate.promise;
        await route.fallback();
      });
      try {
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await page.waitForFunction(() => window.fixtureSessionStatus === "checking");
        await page.evaluate(() => window.releaseApproval());
        assert.equal(calls.submissions.length, 0);
        if (replaceDevice)
          await page.evaluate(() =>
            sessionStorage.setItem(
              "rdk_checkout_device_session_id",
              "90000000-0000-4000-8000-000000000009",
            ),
          );
        gate.resolve();
        if (replaceDevice) {
          await expect(
            page.getByRole("button", { name: "Return to checkout" }),
          ).toBeVisible();
          assert.equal(calls.submissions.length, 0);
        } else {
          await page.getByText("Order Confirmed!").waitFor();
          assert.equal(calls.submissions.length, 1);
          assert.equal(calls.submissions[0].sourceId, "afterpay-source");
        }
      } finally {
        gate.resolve();
      }
    },
  );

for (const trigger of ["pageshow", "visibilitychange", "token", "owner", "basket"]) {
  test("retire suspended Afterpay approval on " + trigger, async (t) => {
    const { open, calls, flow } = await finalFixture(t);
    const page = await open();
    await page.evaluate(() => (window.holdApproval = true));
    await page.clock.install();
    await afterpay(page);
    await page.waitForFunction(() => window.approvalStarted);
    if (trigger === "owner") {
      flow.user = "replacement";
      await page.evaluate(() => window.dispatchEvent(new Event("sessionUpdate")));
      await expect(page.getByRole("dialog")).not.toBeVisible();
    } else if (trigger === "basket") {
      await page.evaluate(async (shoe) => window.cart.addItem(shoe), shoe);
      await expect(
        page.getByRole("button", { name: "Return to checkout" }),
      ).toBeVisible();
    } else {
      await page.clock.setFixedTime(new Date(Date.now() + 301000));
      if (trigger !== "token") {
        await page.evaluate(
          (type) =>
            (type === "pageshow" ? window : document).dispatchEvent(new Event(type)),
          trigger,
        );
        await expect(
          page.getByRole("alert").filter({ hasText: "timed out" }),
        ).toBeVisible();
      }
    }
    await page.evaluate(() => window.releaseApproval());
    if (trigger === "token")
      await expect(
        page.getByRole("alert").filter({ hasText: "timed out" }),
      ).toBeVisible();
    await page.waitForTimeout(60);
    assert.equal(calls.submissions.length, 0);
  });
}

test("expired guest challenge retires a suspended Afterpay approval", async (t) => {
  const { open, ctx, calls } = await finalFixture(t);
  await ctx.addInitScript(() => {
    const render = window.turnstile.render;
    window.turnstile.render = (el, options) => {
      window.expireChallenge = options["expired-callback"];
      return render(el, options);
    };
  });
  const page = await open();
  await page.evaluate(() => (window.holdApproval = true));
  await afterpay(page);
  await page.waitForFunction(() => window.approvalStarted);
  await page.evaluate(() => {
    window.expireChallenge();
    window.releaseApproval();
  });
  await page.getByRole("button", { name: "Return to checkout" }).waitFor();
  assert.equal(calls.submissions.length, 0);
});

test("lost submission response offers only original-order recovery", async (t) => {
  const { open, calls, flow } = await finalFixture(t);
  flow.holdSubmission = true;
  const page = await open();
  await page.clock.install();
  await afterpay(page);
  await expect.poll(() => !!flow.releaseSubmission).toBe(true);
  await expect(page.getByRole("button", { name: /Cancel/ })).not.toBeVisible();
  await page.clock.fastForward(15100);
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Checking your original payment" }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "Check order status" }).click();
  await page.getByText("Order Confirmed!").waitFor();
  assert.equal(flow.prepares.length, 1);
  assert.equal(flow.prepares[0].recoveryOnly, true);
  assert.equal(
    flow.prepares[0].idempotencyKey,
    calls.submissions[0].preparation.idempotencyKey,
  );
  assert.equal(calls.submissions.length, 1);
  flow.releaseSubmission();
});

for (const method of ["applePay", "card"]) {
  test(
    method + " cancellation retires the SDK instance and ignores late tokens",
    async (t) => {
      const { open, calls, ctx } = await finalFixture(t);
      await ctx.addInitScript((method) => {
        const create = window.Square.payments;
        window.Square.payments = (...args) => {
          const payments = create(...args);
          const original = payments[method];
          payments[method] = async (...args) => {
            const instance = await original(...args);
            window.instances = (window.instances ?? 0) + 1;
            return {
              ...instance,
              tokenize: async () => {
                await new Promise((resolve) => (window.resumeToken = resolve));
                return instance.tokenize();
              },
              destroy: async () => {
                window.destroyed = true;
                return true;
              },
            };
          };
          return payments;
        };
      }, method);
      const page = await open();
      await page.clock.install();
      if (method === "card") {
        await page.getByLabel("Name on card", { exact: true }).fill("Test Buyer");
        await page.getByRole("button", { name: "Pay $20.00 now" }).click();
      } else await page.getByRole("button", { name: "Pay with Apple Pay" }).click();
      await page.waitForFunction(() => window.resumeToken);
      const count = await page.evaluate(() => window.instances);
      await page.clock.fastForward(15001);
      await page.getByRole("button", { name: "Cancel approval" }).click();
      await page.waitForFunction((n) => window.instances > n && window.destroyed, count);
      await page.evaluate(() => window.resumeToken());
      await page.waitForTimeout(80);
      assert.equal(calls.submissions.length, 0);
      await expect(page.getByRole("dialog")).not.toBeVisible();
    },
  );
}

for (const mismatch of [false, true]) {
  test(
    "Apple Pay ignores a retired shipping quote when the successor total " +
      (mismatch ? "differs" : "matches"),
    async (t) => {
      const { ctx, open, calls } = await finalFixture(t);
      const first = Promise.withResolvers();
      let pending = false;
      t.after(() => first.resolve());
      await ctx.route(origin + "/api/checkout/quote", async (route) => {
        const { items, shippingAddress } = route.request().postDataJSON();
        const zip = shippingAddress?.postalCode;
        if (zip === "20002") {
          pending = true;
          await first.promise;
        }
        const shippingCents = (mismatch ? zip === "20003" : zip === "20002") ? 500 : 0;
        return route.fulfill({
          json: {
            ...fixtureQuotePricing(items, [shoe]),
            completeness: "exact",
            quoteFingerprint: "a".repeat(64),
            totals: { ...totals, shippingCents, totalCents: 2000 + shippingCents },
          },
        });
      });
      await ctx.addInitScript(() => {
        const create = window.Square.payments;
        window.Square.payments = (...args) => {
          const p = create(...args);
          const apple = p.applePay;
          p.applePay = async (request) => {
            const method = await apple(request);
            return {
              ...method,
              tokenize: async () => {
                await new Promise((resolve) => (window.acceptApple = resolve));
                return method.tokenize();
              },
            };
          };
          return p;
        };
      });
      const page = await open();
      const pay = page.getByRole("button", { name: "Pay with Apple Pay" });
      await pay.click();
      await page.evaluate(() => {
        window.firstApple = window.fixtureWalletShipping;
        window.retiredReply = window.firstApple({
          countryCode: "US",
          state: "DC",
          postalCode: "20002",
        });
      });
      await expect.poll(() => pending).toBe(true);
      await page.getByRole("button", { name: "Cancel checkout" }).click();
      await page.waitForFunction(
        () => window.firstApple !== window.fixtureWalletShipping,
      );
      await page.evaluate(() => window.completeCheckoutChallenge());
      await pay.click();
      const current = await page.evaluate(() =>
        window.fixtureWalletShipping({
          countryCode: "US",
          state: "DC",
          postalCode: "20003",
        }),
      );
      assert.equal(current.total.amount, mismatch ? "25.00" : "20.00");
      first.resolve();
      const late = await page.evaluate(() => window.retiredReply);
      await page.evaluate(() => window.acceptApple());
      if (mismatch) {
        await page.getByText(/Your total changed/).waitFor();
        assert.equal(calls.submissions.length, 0);
      } else await expect.poll(() => calls.submissions.length).toBe(1);
      assert.ok(late.error);
    },
  );
}

async function countSettlements(page) {
  await page.evaluate((orderId) => {
    // A read of an existing Cart receipt also returns "matched". Count the
    // actual purchase journal commit, not idempotent observations of it.
    const set = Storage.prototype.setItem;
    window.matchedSettlements = 0;
    Storage.prototype.setItem = function (key, value) {
      set.call(this, key, value);
      if (
        this === sessionStorage &&
        key === "rdk_cart_session:purchase-v1" &&
        JSON.parse(value).some((r) => r.orderId === orderId && r.stage === "receipt")
      )
        window.matchedSettlements++;
    };
  }, order);
}

test("completed payment survives a held success navigation with one settlement", async (t) => {
  const { open, flow, calls } = await finalFixture(t);
  const page = await open();
  await countSettlements(page);
  await page.evaluate(() => (window.holdSuccess = true));
  await afterpay(page);
  await page.waitForFunction(() => window.nextSuccess);
  // router.replace can run before React commits the layout's handoff timer.
  // Exercise the real deadline instead of jumping past an unarmed timer.
  await page.getByText("Order Confirmed!").waitFor({ timeout: 15000 });
  await expect.poll(() => page.evaluate(() => window.cart.items.length)).toBe(0);
  await page.evaluate(async (shoe) => window.cart.addItem(shoe), shoe);
  await expect.poll(() => page.evaluate(() => window.cart.items[0]?.quantity)).toBe(1);
  await page.evaluate(() => window.navigate(window.nextSuccess));
  await page.waitForTimeout(120);
  await expect(page.getByText("Order Confirmed!")).toBeVisible();
  assert.equal(flow.gets.length, 1);
  assert.equal(calls.submissions.length, 1);
  assert.equal(await page.evaluate(() => window.cart.items[0].quantity), 1);
  await reverifySettledReceipt(page, flow, calls);
});

async function reverifySettledReceipt(page, flow, calls) {
  const key = () =>
    page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key"));
  await expect.poll(key).toBe(null);
  assert.equal(await page.evaluate(() => window.matchedSettlements), 1);
  const session = Promise.withResolvers();
  const checking = Promise.withResolvers();
  await page.route(
    origin + "/api/auth/session",
    async (route) => {
      checking.resolve();
      await session.promise;
      await route.fulfill({ json: { user: null, role: null } });
    },
    { times: 1 },
  );
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await checking.promise;
  await expect(page.getByText("Order Confirmed!")).not.toBeVisible();
  await expect(page.getByText(order, { exact: true })).not.toBeVisible();
  session.resolve();
  await expect(page.getByText("Order Confirmed!")).toBeVisible();
  assert.equal(await key(), null);
  assert.equal(calls.submissions.length, 1);
  assert.equal(await page.evaluate(() => window.cart.items[0].quantity), 1);
  assert.equal(await page.evaluate(() => window.matchedSettlements), 1);
  assert.equal(flow.gets.length, 2);
  assert.ok(flow.gets.every((read) => read.includes("from-prepare")));
}

async function stalledHandoff(t, hold = false, beforeClick = false, fast = false) {
  const { open, calls, flow } = await finalFixture(t);
  flow.holdStatus = hold;
  const page = await open();
  await page.clock.install();
  await page.evaluate(() => {
    // The router records its destination before React commits the layout timer.
    // The financial request timer is cleared before navigating to processing.
    const timers = new Set();
    const schedule = window.setTimeout.bind(window);
    const cancel = window.clearTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) => {
      const id = schedule(callback, delay, ...args);
      if (delay === 10_000) timers.add(id);
      return id;
    };
    window.clearTimeout = (id) => {
      timers.delete(id);
      cancel(id);
    };
    window.fixtureHandoffArmed = () => Boolean(window.heldProcessing && timers.size);
    const navigate = window.navigate;
    window.navigate = (url) => {
      if (url.startsWith("/checkout/processing") && !window.heldProcessing) {
        window.heldProcessing = url;
        return;
      }
      navigate(url);
    };
  });
  await afterpay(page);
  await page.waitForFunction(() => window.fixtureHandoffArmed());
  await countSettlements(page);
  if (fast) return { page, flow, calls };
  await page.clock.fastForward(10050);
  await expect(page.getByRole("button", { name: /Cancel/ })).not.toBeVisible();
  assert.equal(flow.gets.length, 0);
  if (beforeClick) return { page, flow, calls };
  await page.getByRole("button", { name: "Check order status", exact: true }).click();
  await expect.poll(() => flow.gets.length).toBeGreaterThan(0);
  assert.equal(calls.submissions.length, 1);
  assert.ok((await page.evaluate(() => window.heldProcessing)).includes(order));
  return { page, flow, calls };
}

test("stalled processing handoff checks only the original guest order", async (t) => {
  const { page, flow, calls } = await stalledHandoff(t);
  await page.getByText("Order Confirmed!").waitFor();
  await expect.poll(() => page.evaluate(() => window.cart.items.length)).toBe(0);
  const reads = flow.gets.length;
  await page.evaluate(() => window.navigate(window.heldProcessing));
  await page.waitForTimeout(100);
  assert.equal(flow.gets.length, reads);
  await expect(page.getByText("Order Confirmed!")).toBeVisible();
  assert.equal(calls.submissions.length, 1);
  assert.ok(JSON.stringify(flow.gets).includes("from-prepare"));
  await page.evaluate(async (shoe) => window.cart.addItem(shoe), shoe);
  await expect.poll(() => page.evaluate(() => window.cart.items[0]?.quantity)).toBe(1);
  await reverifySettledReceipt(page, flow, calls);
});

test("a new account cannot inherit a settled guest handoff grant", async (t) => {
  const { open, flow, calls } = await finalFixture(t);
  const page = await open();
  await afterpay(page);
  await page.getByText("Order Confirmed!").waitFor();
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key")))
    .toBe(null);
  flow.user = "other";
  flow.status = 403;
  await page.evaluate(() => window.dispatchEvent(new Event("sessionUpdate")));
  await page.getByText("Order details unavailable").waitFor();
  assert.deepEqual(
    flow.gets.map((q) => new URLSearchParams(q).get("token")),
    ["from-prepare", null],
  );
  assert.equal(calls.submissions.length, 1);
});

for (const change of ["pair", "cleared replacement", "grant", "owner"]) {
  test("settled fallback retires on a different " + change, async (t) => {
    const { page, flow, calls } = await stalledHandoff(t);
    await page.getByText("Order Confirmed!").waitFor();
    await expect
      .poll(() => page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key")))
      .toBe(null);
    if (change === "owner") flow.user = "other";
    await page.evaluate((change) => {
      if (change === "pair" || change === "cleared replacement") {
        sessionStorage.setItem(
          "checkout_idempotency_key",
          "90000000-0000-4000-8000-000000000008",
        );
        sessionStorage.setItem("checkout_cart_fingerprint", "replacement");
        window.dispatchEvent(new Event("checkout-financial-pair"));
        if (change === "cleared replacement") {
          sessionStorage.removeItem("checkout_idempotency_key");
          sessionStorage.removeItem("checkout_cart_fingerprint");
          window.dispatchEvent(new Event("checkout-financial-pair"));
        }
      } else if (change === "grant") {
        const old = sessionStorage.getItem("rdk_guest_order_token");
        sessionStorage.setItem("rdk_guest_order_token", "superseded");
        window.dispatchEvent(new Event("checkout-guest-access"));
        sessionStorage.setItem("rdk_guest_order_token", old);
        window.dispatchEvent(new Event("checkout-guest-access"));
      }
      document.dispatchEvent(new Event("visibilitychange"));
    }, change);
    await expect(page.getByText("Order Confirmed!")).not.toBeVisible();
    if (change !== "owner") await page.getByText("Order details unavailable").waitFor();
    else await page.waitForFunction(() => window.fixtureSessionStatus === "ready");
    assert.equal(flow.gets.length, 1);
    assert.equal(calls.submissions.length, 1);
    if (change === "pair")
      assert.equal(
        await page.evaluate(() => sessionStorage.getItem("checkout_cart_fingerprint")),
        "replacement",
      );
  });
}

for (const status of [403, 503]) {
  test("held processing retries masked access after " + status, async (t) => {
    const { page, flow, calls } = await stalledHandoff(t, false, false, true);
    await page.route(
      origin + "/api/auth/session",
      (route) => route.fulfill({ status, json: {} }),
      { times: 1 },
    );
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await page.waitForFunction(() =>
      ["unavailable", "denied"].includes(window.fixtureSessionStatus),
    );
    await page.clock.fastForward(10050);
    await expect(page.getByText("Order access unavailable")).toBeVisible();
    assert.equal(flow.gets.length, 0);
    assert.equal(calls.submissions.length, 1);
    assert.ok(!(await page.locator("body").innerText()).includes(order));
    await page.getByRole("button", { name: "Check order status", exact: true }).click();
    await page.getByText("Order Confirmed!").waitFor();
    assert.equal(flow.gets.length, 1);
    assert.ok(JSON.stringify(flow.gets).includes("from-prepare"));
    assert.equal(calls.submissions.length, 1);
  });
}

for (const before of [true, false]) {
  test(
    "fast processing refuses device replacement " +
      (before ? "before mount" : "during GET"),
    async (t) => {
      const { page, flow, calls } = await stalledHandoff(t, true, false, true);
      const replace = () =>
        page.evaluate(() =>
          sessionStorage.setItem(
            "rdk_checkout_device_session_id",
            "90000000-0000-4000-8000-000000000009",
          ),
        );
      const key = () =>
        page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key"));
      const original = await key();
      assert.ok(original);
      if (before) await replace();
      await page.evaluate(() => window.navigate(window.heldProcessing));
      if (!before) {
        await expect.poll(() => !!flow.releaseStatus).toBe(true);
        await replace();
        flow.releaseStatus();
      }
      await expect(page.getByText("Order details unavailable")).toBeVisible();
      assert.equal(flow.gets.length, before ? 0 : 1);
      assert.equal(calls.submissions.length, 1);
      assert.equal(await page.evaluate(() => window.cart.items.length), 1);
      assert.equal(await key(), original);
    },
  );
}

for (const before of [true, false]) {
  test(
    "a changed device blocks original order recovery " +
      (before ? "before clicking" : "during GET"),
    async (t) => {
      const { page, flow, calls } = await stalledHandoff(t, true, before);
      if (!before) await expect.poll(() => !!flow.releaseStatus).toBe(true);
      await page.evaluate(() =>
        sessionStorage.setItem(
          "rdk_checkout_device_session_id",
          "90000000-0000-4000-8000-000000000009",
        ),
      );
      if (before)
        await page
          .getByRole("button", { name: "Check order status", exact: true })
          .click();
      else flow.releaseStatus();
      await page.getByText("Order details unavailable").waitFor();
      assert.equal(flow.gets.length, before ? 0 : 1);
      assert.equal(calls.submissions.length, 1);
      assert.equal(await page.evaluate(() => window.cart.items.length), 1);
      assert.ok(
        await page.evaluate(() => sessionStorage.getItem("checkout_idempotency_key")),
      );
    },
  );
}

test("a retired guest credential blocks an in-flight stalled handoff receipt", async (t) => {
  const { page, flow, calls } = await stalledHandoff(t, true);
  await expect.poll(() => !!flow.releaseStatus).toBe(true);
  await page.evaluate(() => {
    sessionStorage.removeItem("rdk_guest_order_token");
    sessionStorage.removeItem("rdk_guest_order_id");
    window.dispatchEvent(new Event("checkout-guest-access"));
  });
  flow.releaseStatus();
  await page.getByText("Order details unavailable").waitFor();
  assert.equal(calls.submissions.length, 1);
  assert.equal(await page.evaluate(() => window.cart.items.length), 1);
  assert.equal(flow.gets.length, 1);
});

for (const scenario of ["fresh", "unknown", "resumed", "device", "grant"]) {
  test("final shipping outage after review " + scenario, async (t) => {
    const { open, ctx, calls, flow } = await finalFixture(t);
    const refused = [];
    await ctx.route(
      origin + "/api/checkout/submit",
      async (route) => {
        const page = route.request().frame().page();
        refused.push(route.request().postDataJSON());
        if (scenario === "device")
          await page.evaluate(() =>
            sessionStorage.setItem(
              "rdk_checkout_device_session_id",
              "90000000-0000-4000-8000-000000000009",
            ),
          );
        if (scenario === "grant")
          await page.evaluate(() => {
            sessionStorage.setItem(
              "rdk_guest_order_id",
              "90000000-0000-4000-8000-000000000009",
            );
            sessionStorage.setItem("rdk_guest_order_token", "other");
            window.dispatchEvent(new Event("checkout-guest-access"));
          });
        return route.fulfill({
          status: 503,
          json: {
            code: "SHIPPING_ADDRESS_UNAVAILABLE",
            error: "Address verification is temporarily unavailable.",
            ...(scenario === "unknown" || (scenario === "resumed" && refused.length === 1)
              ? {}
              : { paymentState: "not_submitted" }),
          },
        });
      },
      { times: scenario === "resumed" ? 2 : 1 },
    );
    const page = await open();
    const attempt = () =>
      page.evaluate(() => [
        sessionStorage.getItem("checkout_idempotency_key"),
        sessionStorage.getItem("checkout_cart_fingerprint"),
      ]);
    await afterpay(page);
    await page.getByRole("button", { name: "Return to checkout" }).waitFor();
    assert.equal(calls.reviews.length, 1);
    assert.equal(calls.submissions.length, 0);
    assert.equal(flow.reservations.size, 0);
    if (scenario === "fresh") {
      await expect.poll(attempt).toEqual([null, null]);
      assert.equal(
        await page.evaluate(() =>
          sessionStorage.getItem("checkout_original_recovery_v1"),
        ),
        null,
      );
      await page.getByRole("button", { name: "Return to checkout" }).click();
      await page.evaluate(() => window.completeCheckoutChallenge());
      await afterpay(page, { reviewOnly: true });
      await page.getByRole("button", { name: "Open Afterpay", exact: true }).waitFor();
      assert.equal(calls.submissions.length, 0);
      await page.getByRole("button", { name: "Open Afterpay", exact: true }).click();
      await expect.poll(() => calls.submissions.length).toBe(1);
      assert.equal(calls.reviews.length, 2);
      assert.equal(await page.evaluate(() => window.afterpayTokenizations), 2);
      assert.notEqual(
        calls.submissions[0].preparation.idempotencyKey,
        refused[0].preparation.idempotencyKey,
      );
      return;
    }
    if (scenario === "resumed") {
      // Model a prior captured attempt with its financial pair but no durable
      // submission marker. The next response must not retire the earlier pair.
      await page.evaluate(() =>
        sessionStorage.removeItem("checkout_original_recovery_v1"),
      );
      await page.reload();
      await afterpay(page);
      await page.getByRole("button", { name: "Return to checkout" }).waitFor();
      assert.equal(refused.length, 2);
      assert.equal(
        refused[0].preparation.idempotencyKey,
        refused[1].preparation.idempotencyKey,
      );
    }
    assert.equal((await attempt())[0], refused[0].preparation.idempotencyKey);
    assert.ok(
      await page.evaluate(() => sessionStorage.getItem("checkout_original_recovery_v1")),
    );
    assert.equal(calls.submissions.length, 0);
    assert.equal(flow.reservations.size, 0);
  });
}

test("invalid addresses explain the rejection and require a correction before rechecking", async (t) => {
  const { open, ctx, calls } = await finalFixture(t);
  await ctx.route(origin + "/api/checkout/review", async (route) => {
    calls.reviews.push(route.request().postDataJSON());
    if (calls.reviews.length === 1)
      return route.fulfill({
        status: 422,
        json: {
          code: "SHIPPING_ADDRESS_INVALID",
          error: "PRIVATE_PROVIDER_MESSAGE",
        },
      });
    return route.fulfill({ json: { reviewed: true, totals } });
  });
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await expect(page.getByText(/We could not verify this shipping address/)).toBeVisible();
  assert.equal(calls.submissions.length, 0);
  await page.getByRole("button", { name: "Save and continue" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Update your shipping address before checking it again.",
  );
  assert.equal(calls.reviews.length, 1);
  await page
    .getByRole("dialog")
    .getByLabel("Street address", { exact: true })
    .fill("2 Main Street");
  await page.getByRole("button", { name: "Save and continue" }).click();
  await page.getByRole("button", { name: "Open Afterpay", exact: true }).click();
  await expect.poll(() => calls.submissions.length).toBe(1);
  assert.equal(calls.submissions[0].preparation.shippingAddress.line1, "2 Main Street");
  await expect
    .poll(() =>
      calls.diagnostics.some(
        (r) => r.addressResult === "invalid" && r.addressAction === "corrected",
      ),
    )
    .toBe(true);
  assert.ok(!JSON.stringify(calls.diagnostics).includes("Main Street"));
});

test("the entered address choice retains its signed confirmation", async (t) => {
  const { open, calls } = await finalFixture(t, { suggestAddress: true });
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await page.getByRole("button", { name: "Continue with address I entered" }).click();
  await page.getByRole("button", { name: "Open Afterpay", exact: true }).click();
  await expect.poll(() => calls.submissions.length).toBe(1);
  assert.equal(
    calls.submissions[0].preparation.shippingConfirmation,
    "entered-confirmation",
  );
  assert.equal(calls.submissions[0].preparation.shippingAddressOverride, true);
  await expect
    .poll(() => calls.diagnostics.some((r) => r.addressAction === "kept_entered"))
    .toBe(true);
});

test("canceling an address review records the choice and submits no payment", async (t) => {
  const { open, calls } = await finalFixture(t, { suggestAddress: true });
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await page.getByRole("button", { name: "Accept suggested address" }).waitFor();
  await page.getByRole("button", { name: "Cancel checkout" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  assert.equal(calls.submissions.length, 0);
  await expect
    .poll(() => calls.diagnostics.some((r) => r.addressAction === "canceled"))
    .toBe(true);
});

const instagramAgents = {
  ios: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1 Instagram 350.0.0.0.0",
  android:
    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36 Instagram 350.0.0.0.0 Android",
};
for (const [platform, userAgent] of Object.entries(instagramAgents)) {
  test(`simulated Instagram ${platform} offers a clean store link and preserves payment recovery`, async (t) => {
    const { open, calls, ctx, flow } = await finalFixture(t, {
      browserContext: {
        userAgent,
        viewport: { width: 390, height: 844 },
        hasTouch: true,
      },
    });
    await ctx.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          writeText: async (value) => {
            window.copiedStoreLink = value;
          },
        },
      });
    });
    flow.holdSubmission = true;
    const page = await open();
    await page.evaluate(() =>
      history.replaceState(null, "", "/checkout?token=PRIVATE#PRIVATE"),
    );
    const notice = page.getByRole("region", { name: "Paying in Instagram" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("paste the link");
    await expect(notice).not.toContainText("Instagram’s menu");
    await expect(notice).toContainText("add your items again");
    await notice.getByRole("button", { name: "Copy store link" }).click();
    await expect
      .poll(() => page.evaluate(() => window.copiedStoreLink))
      .toBe(origin + "/store");
    await expect(notice.getByRole("status")).toContainText("copied");
    await afterpay(page);
    await expect.poll(() => calls.submissions.length).toBe(1);
    await expect(notice).not.toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("button", { name: "Check original order" }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Paying in Instagram" }),
    ).not.toBeVisible();
    assert.equal(calls.submissions.length, 1);
    flow.releaseSubmission();
  });
}

test("simulated Instagram denied clipboard leaves a selectable safe link", async (t) => {
  const { open, ctx } = await finalFixture(t, {
    browserContext: { userAgent: instagramAgents.ios },
  });
  await ctx.addInitScript(() =>
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async () => {
          throw new DOMException("denied", "NotAllowedError");
        },
      },
    }),
  );
  const page = await open();
  const notice = page.getByRole("region", { name: "Paying in Instagram" });
  await notice.getByRole("button", { name: "Copy store link" }).click();
  await expect(notice.getByLabel("Store link", { exact: true })).toHaveValue(
    origin + "/store",
  );
  await expect(notice.getByRole("status")).toContainText("Copy the link below");
});

test("an unsupported SDK browser gets an actionable external-browser message", async (t) => {
  const { open, ctx, calls } = await finalFixture(t, {
    browserContext: { userAgent: instagramAgents.ios },
  });
  await ctx.addInitScript(() => {
    window.Square.payments = () => {
      throw Object.assign(new Error("PRIVATE_SDK_MESSAGE"), {
        name: "BrowserNotSupportedError",
      });
    };
  });
  const page = await open();
  await expect(
    page.getByText(
      "This browser cannot load secure payments. Open the store in Safari or Chrome and review your cart.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(page.getByRole("region", { name: "Paying in Instagram" })).toBeVisible();
  await expect
    .poll(() =>
      calls.diagnostics.some((r) => r.errorCode === "square_browser_unsupported"),
    )
    .toBe(true);
  assert.equal(calls.submissions.length, 0);
  assert.ok(!JSON.stringify(calls.diagnostics).includes("PRIVATE_SDK_MESSAGE"));
});

test("simulated Instagram blocked approval returns to checkout without submitting a payment", async (t) => {
  const { open, ctx, calls } = await finalFixture(t, {
    browserContext: { userAgent: instagramAgents.android },
  });
  await ctx.addInitScript(() => {
    const create = window.Square.payments;
    window.Square.payments = (...args) => {
      const payments = create(...args),
        afterpay = payments.afterpayClearpay;
      payments.afterpayClearpay = async (request) => ({
        ...(await afterpay(request)),
        tokenize: async () => {
          throw new DOMException("Payment window blocked", "NotAllowedError");
        },
      });
      return payments;
    };
  });
  const page = await open();
  await afterpay(page);
  await expect(page.getByRole("dialog")).toContainText("Payment window blocked");
  assert.equal(calls.submissions.length, 0);
  await page.getByRole("button", { name: "Return to checkout" }).click();
  await expect(page.getByRole("region", { name: "Paying in Instagram" })).toBeVisible();
  assert.equal(calls.submissions.length, 0);
});

test("ordinary browsers do not receive Instagram guidance", async (t) => {
  const { open } = await finalFixture(t);
  const page = await open();
  await expect(page.getByRole("radio", { name: "Afterpay", exact: true })).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Paying in Instagram" }),
  ).not.toBeAttached();
});

test("cancel and retry reopens a rejected address locally until it is corrected", async (t) => {
  const { open, ctx, calls } = await finalFixture(t);
  await ctx.route(origin + "/api/checkout/review", async (route) => {
    calls.reviews.push(route.request().postDataJSON());
    return calls.reviews.length === 1
      ? route.fulfill({ status: 422, json: { code: "SHIPPING_ADDRESS_INVALID" } })
      : route.fulfill({ json: { reviewed: true, totals } });
  });
  const page = await open();
  await afterpay(page, { reviewOnly: true });
  await page.getByRole("button", { name: "Cancel checkout" }).click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  // Cancellation retires the previous challenge. Explicitly solve a new one.
  await expect(
    page.getByRole("button", { name: "Continue with Afterpay", exact: true }),
  ).toBeDisabled();
  await page.evaluate(() => window.completeCheckoutChallenge());
  await afterpay(page, { reviewOnly: true });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("We could not verify this shipping address");
  assert.equal(calls.reviews.length, 1);
  assert.equal(calls.submissions.length, 0);
  await dialog.getByLabel("Street address", { exact: true }).fill("2 Main Street");
  await dialog.getByRole("button", { name: "Save and continue" }).click();
  await page.getByRole("button", { name: "Open Afterpay", exact: true }).click();
  await expect.poll(() => calls.submissions.length).toBe(1);
  assert.equal(calls.reviews.length, 2);
});

test("unsupported SDK is terminal across payment selections", async (t) => {
  const { open, ctx, calls } = await finalFixture(t);
  await ctx.addInitScript(() => {
    window.Square.payments = () => {
      throw Object.assign(new Error("PRIVATE"), { name: "BrowserNotSupportedError" });
    };
  });
  const page = await open();
  await expect(page.getByText(/This browser cannot load secure payments/)).toBeVisible();
  for (const method of ["Afterpay", "Cash App Pay"]) {
    await page.getByRole("radio", { name: method, exact: true }).click();
    await expect(
      page.getByText(/This browser cannot load secure payments/),
    ).toBeVisible();
    await expect(page.getByText(/Loading payment method/)).not.toBeVisible();
    if (method === "Afterpay")
      await expect(
        page.getByRole("button", { name: "Continue with Afterpay", exact: true }),
      ).toBeDisabled();
  }
  assert.equal(calls.submissions.length, 0);
});

test("an unsupported SDK during original-order recovery never suggests changing browsers", async (t) => {
  const { open, ctx, flow, calls } = await finalFixture(t, {
    browserContext: { userAgent: instagramAgents.ios },
  });
  flow.holdSubmission = true;
  const page = await open();
  await afterpay(page);
  await expect.poll(() => calls.submissions.length).toBe(1);
  await ctx.addInitScript(() => {
    window.Square.payments = () => {
      throw Object.assign(new Error("PRIVATE"), { name: "BrowserNotSupportedError" });
    };
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "Check original order" })).toBeVisible();
  await expect(
    page.getByText(
      /Secure payments cannot load in this browser. Check your original order/,
    ),
  ).toBeVisible();
  await expect(page.getByText(/Open the store in Safari or Chrome/)).not.toBeVisible();
  await expect(
    page.getByRole("region", { name: "Paying in Instagram" }),
  ).not.toBeVisible();
  assert.equal(calls.submissions.length, 1);
  flow.releaseSubmission();
});

for (const phase of ["create", "attach"])
  test(`a card-specific unsupported ${phase} error leaves other methods available`, async (t) => {
    const { open, ctx, calls } = await finalFixture(t);
    await ctx.addInitScript((phase) => {
      const create = window.Square.payments;
      window.Square.payments = (...args) => {
        const payments = create(...args);
        const card = payments.card;
        const fail = () => {
          throw Object.assign(new Error("PRIVATE"), { name: "BrowserNotSupportedError" });
        };
        payments.card =
          phase === "create"
            ? async () => fail()
            : async (...input) => ({
                ...(await card(...input)),
                attach: async () => fail(),
              });
        return payments;
      };
    }, phase);
    const page = await open();
    await expect(
      page.getByText(
        "Secure card payments cannot load in this browser. Choose another available payment method.",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry card fields" }),
    ).not.toBeVisible();
    await afterpay(page);
    await expect.poll(() => calls.submissions.length).toBe(1);
  });

for (const [method, factory] of [
  ["Afterpay", "afterpayClearpay"],
  ["Cash App Pay", "cashAppPay"],
]) {
  test(`an unsupported ${method} is local to that method`, async (t) => {
    const { open, ctx, calls } = await finalFixture(t);
    await ctx.addInitScript((factory) => {
      const create = window.Square.payments;
      window.Square.payments = (...args) => {
        const payments = create(...args);
        payments[factory] = async () => {
          throw Object.assign(new Error("PRIVATE"), { name: "BrowserNotSupportedError" });
        };
        return payments;
      };
    }, factory);
    const page = await open();
    await page.getByRole("radio", { name: method, exact: true }).click();
    await expect(
      page.getByText(
        `${method} is not supported in this browser. Choose another available payment method.`,
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Retry", exact: true }),
    ).not.toBeVisible();
    await page.getByRole("radio", { name: "Credit card", exact: true }).click();
    await expect(
      page.getByText(/This browser cannot load secure payments/),
    ).not.toBeVisible();
    assert.equal(calls.submissions.length, 0);
  });
}

test("repricing the same items requires review and a fresh exact quote before payment", async (t) => {
  const { ctx, open, calls } = await finalFixture(t);
  const sale = {
    ...shoe,
    pricing: {
      productId: shoe.productId,
      variantId: shoe.variantId,
      regularUnitCents: 1250,
      unitPriceCents: 1000,
      savingsUnitCents: 250,
      appliedSale: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Holiday sale",
        revision: 1,
        percentage: 20,
      },
    },
  };
  const regular = { ...shoe, priceCents: 1250 };
  let stopped = false;
  const quoteRequests = [];
  let releaseUpdatedQuote;
  const updatedQuote = new Promise((resolve) => (releaseUpdatedQuote = resolve));
  t.after(releaseUpdatedQuote);
  await ctx.route(origin + "/api/cart/validate", (route) =>
    route.fulfill({
      json: {
        items: route
          .request()
          .postDataJSON()
          .items.map((line) => ({
            ...(stopped ? regular : sale),
            ...line,
            maxStock: 10,
          })),
        removed: [],
      },
    }),
  );
  await ctx.route(origin + "/api/checkout/quote", async (route) => {
    const { items } = route.request().postDataJSON();
    const afterSale = stopped;
    quoteRequests.push({ items, afterSale });
    if (afterSale) await updatedQuote;
    const quotePricing = fixtureQuotePricing(items, [afterSale ? regular : sale]);
    const subtotalCents = quotePricing.merchandise.subtotalCents;
    return route.fulfill({
      json: {
        completeness: "exact",
        quoteFingerprint: (afterSale ? "b" : "a").repeat(64),
        totals: {
          subtotalCents,
          shippingCents: 0,
          taxCents: 0,
          totalCents: subtotalCents,
        },
        ...quotePricing,
      },
    });
  });

  const page = await open();
  await expect(page.getByRole("button", { name: "Pay $20.00 now" })).toBeEnabled();
  await expect(page.getByText("−$5.00", { exact: true })).toBeVisible();
  stopped = true;
  await page.evaluate(() => window.cart.recheckAvailability());
  const accept = page.getByRole("button", { name: "Accept updated price" });
  await expect(accept).toBeVisible();
  assert.equal(
    quoteRequests.some((request) => request.afterSale),
    false,
  );
  await expect(page.getByRole("button", { name: "Pay $20.00 now" })).not.toBeVisible();

  await accept.click();
  await expect.poll(() => quoteRequests.some((request) => request.afterSale)).toBe(true);
  await expect(page.getByRole("button", { name: "Pay $20.00 now" })).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Pay $25.00 now" })).not.toBeVisible();
  assert.deepEqual(
    quoteRequests.find((request) => request.afterSale).items,
    quoteRequests[0].items,
  );
  assert.equal(calls.submissions.length, 0);
  releaseUpdatedQuote();
  await expect(page.getByRole("button", { name: "Pay $25.00 now" })).toBeEnabled();
  await expect(page.getByText("−$5.00", { exact: true })).toHaveCount(0);
});

test("an exact quote arriving before cart repricing requires deliberate acceptance", async (t) => {
  const { ctx, open, calls } = await finalFixture(t);
  const sale = {
    ...shoe,
    pricing: {
      productId: shoe.productId,
      variantId: shoe.variantId,
      regularUnitCents: 1250,
      unitPriceCents: 1000,
      savingsUnitCents: 250,
      appliedSale: {
        id: "11111111-1111-4111-8111-111111111111",
        name: "Holiday sale",
        revision: 1,
        percentage: 20,
      },
    },
  };
  const regular = { ...shoe, priceCents: 1250 };
  const picked = [];
  const quoteRequests = [];
  const acceptedQuote = Promise.withResolvers();
  t.after(acceptedQuote.resolve);
  let stopped = false;
  await ctx.route(origin + "/api/cart/validate", (route) => {
    const catalog = stopped ? regular : sale;
    picked.push(catalog.priceCents);
    return route.fulfill({
      json: {
        items: route
          .request()
          .postDataJSON()
          .items.map((line) => ({
            ...catalog,
            ...line,
            maxStock: 10,
          })),
        removed: [],
      },
    });
  });
  await ctx.route(origin + "/api/checkout/quote", async (route) => {
    const { items } = route.request().postDataJSON();
    stopped = true;
    quoteRequests.push(items);
    if (quoteRequests.length > 1) await acceptedQuote.promise;
    const pricing = fixtureQuotePricing(items, [regular]);
    const subtotalCents = pricing.merchandise.subtotalCents;
    return route.fulfill({
      json: {
        completeness: "exact",
        quoteFingerprint: "b".repeat(64),
        totals: {
          subtotalCents,
          shippingCents: 0,
          taxCents: 0,
          totalCents: subtotalCents,
        },
        ...pricing,
      },
    });
  });

  const page = await open();
  await expect.poll(() => quoteRequests.length).toBe(1);
  assert.equal(picked[0], sale.priceCents);
  const accept = page.getByRole("button", { name: "Accept updated price" });
  await expect(accept).toBeVisible();
  assert.ok(picked.includes(regular.priceCents));
  await expect(page.getByText(/price changed from.*10.00.*12.50/i)).toBeVisible();
  await expect(page.getByRole("button", { name: "Pay $25.00 now" })).not.toBeVisible();
  assert.equal(calls.reviews.length, 0);
  assert.equal(calls.submissions.length, 0);

  await accept.click();
  await expect.poll(() => quoteRequests.length).toBe(2);
  assert.deepEqual(quoteRequests[0], quoteRequests[1]);
  await expect(page.getByRole("button", { name: "Pay $25.00 now" })).not.toBeVisible();
  acceptedQuote.resolve();
  await expect(page.getByRole("button", { name: "Pay $25.00 now" })).toBeEnabled();
});

test("delayed wallet price mismatches leave the newer address quote payable", async (t) => {
  const { ctx, open, calls } = await finalFixture(t);
  const walletDestinations = ["20002", "20003"];
  const pendingWallet = new Map(
    walletDestinations.map((zip) => [zip, Promise.withResolvers()]),
  );
  const walletRequests = [];
  let validations = 0;
  let catalogUnitCents = shoe.priceCents;
  t.after(() => {
    for (const request of pendingWallet.values()) request.resolve();
  });
  await ctx.route(origin + "/api/cart/validate", (route) => {
    validations++;
    if (catalogUnitCents === shoe.priceCents) return route.fallback();
    return route.fulfill({
      json: {
        items: route
          .request()
          .postDataJSON()
          .items.map((line) => ({
            ...shoe,
            ...line,
            maxStock: 10,
            priceCents: catalogUnitCents,
          })),
        removed: [],
      },
    });
  });
  await ctx.route(origin + "/api/checkout/quote", async (route) => {
    const { items, shippingAddress } = route.request().postDataJSON();
    const zip = shippingAddress?.postalCode;
    const wallet = pendingWallet.get(zip);
    if (wallet) {
      walletRequests.push(zip);
      await wallet.promise;
    }
    const latestAddress = zip === "20004";
    const pricing = fixtureQuotePricing(items, [
      wallet ? { ...shoe, priceCents: 1250 } : shoe,
    ]);
    const subtotalCents = pricing.merchandise.subtotalCents;
    const shippingCents = latestAddress ? 300 : 0;
    return route.fulfill({
      json: {
        completeness: "exact",
        quoteFingerprint: (wallet ? "b" : latestAddress ? "c" : "a").repeat(64),
        totals: {
          subtotalCents,
          shippingCents,
          taxCents: 0,
          totalCents: subtotalCents + shippingCents,
        },
        ...pricing,
      },
    });
  });

  await ctx.addInitScript(() => {
    const create = window.Square.payments;
    window.Square.payments = (...args) => {
      const p = create(...args);
      p.applePay = async () => ({
        tokenize: () => new Promise(() => {}),
        destroy: async () => true,
      });
      return p;
    };
  });
  const page = await open();
  await expect(page.getByRole("button", { name: "Pay $20.00 now" })).toBeEnabled();
  await page.getByRole("button", { name: "Pay with Apple Pay" }).click();
  await page.waitForFunction(() => typeof window.fixtureWalletShipping === "function");
  await page.evaluate((zips) => {
    window.fixtureOldWalletReplies = zips.map((postalCode) =>
      window.fixtureWalletShipping({
        countryCode: "US",
        state: "DC",
        postalCode,
      }),
    );
  }, walletDestinations);
  await expect.poll(() => walletRequests.length).toBe(2);
  await page.getByRole("button", { name: "Cancel checkout" }).click();
  await page.evaluate(() => window.completeCheckoutChallenge());

  await page.getByLabel("ZIP code", { exact: true }).fill("20004");
  const currentPay = page.getByRole("button", { name: "Pay $23.00 now" });
  await expect(currentPay).toBeEnabled();
  const currentValidations = validations;

  for (const [index, zip] of walletDestinations.entries()) {
    pendingWallet.get(zip).resolve();
    const reply = await page.evaluate(async (position) => {
      const result = await window.fixtureOldWalletReplies[position];
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
      return result;
    }, index);
    assert.match(reply.error, /Cart prices changed/);
    await expect(currentPay).toBeEnabled();
  }
  await expect(page.getByText("Updating totals…", { exact: true })).toHaveCount(0);
  assert.equal(validations, currentValidations);

  catalogUnitCents = 1250;
  await page.getByRole("button", { name: "Pay with Apple Pay" }).click();
  const currentReply = await page.evaluate(
    (postalCode) =>
      window.fixtureWalletShipping({ countryCode: "US", state: "DC", postalCode }),
    walletDestinations[0],
  );
  assert.match(currentReply.error, /Cart prices changed/);
  await expect(page.getByRole("button", { name: "Accept updated price" })).toBeVisible();
  await expect(currentPay).not.toBeVisible();
  assert.ok(validations > currentValidations);
  assert.equal(calls.reviews.length, 0);
  assert.equal(calls.submissions.length, 0);
});
