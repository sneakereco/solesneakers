import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { require as loadTypeScript } from "tsx/cjs/api";

const load = (path) => loadTypeScript("../../../src/" + path, import.meta.url);
const { checkoutQuoteHandler } = load("lib/checkout/checkout-quote.ts");
const { prepareCheckoutHandler } = load(
  "Modules/Checkout/Source/Features/Preparation/prepare-checkout.ts",
);
const { submitCheckoutHandler } = load(
  "Modules/Checkout/Source/Features/Payments/submit-checkout.ts",
);
const { resolveCheckoutCart } = load("lib/checkout/checkout-cart-resolver.ts");
const { hashNormalizedCheckoutEmail } = load("lib/checkout/checkout-identity.ts");
const { ProductRepository } = load("repositories/product-repo.ts");
const { CheckoutPreparationRepository } = load(
  "Modules/Checkout/Source/Features/Preparation/reservation-repository.ts",
);
const { CheckoutReservationRepository } = load(
  "repositories/checkout-reservation-repo.ts",
);
const { ShippingDefaultsRepository } = load("repositories/shipping-defaults-repo.ts");
const { createCheckoutPricingGateway } = load("lib/checkout/checkout-pricing-gateway.ts");
const { NextRequest } = loadTypeScript("next/server", import.meta.url);

export function discountCheckout(api, owner, user) {
  const secret = randomBytes(32).toString("hex");
  const products = new ProductRepository(api);
  const preparation = new CheckoutPreparationRepository(api);
  const orders = new CheckoutReservationRepository(api);
  const pricing = createCheckoutPricingGateway(new ShippingDefaultsRepository(api));
  const observed = { quotes: [] };
  const config = {
    applicationId: "fixture-square",
    locationId: "fixture-location",
    environment: "sandbox",
  };
  function calculate({ items, subtotalCents, shippingCents }) {
    assert.equal(
      subtotalCents,
      items.reduce((sum, line) => sum + line.lineTotalCents, 0),
    );
    // Model a fixed 5% merchandise tax in place of Square CalculateOrder/CreateOrder.
    const taxCents = Math.round(subtotalCents * 0.05);
    return {
      subtotalCents,
      shippingCents,
      taxCents,
      totalCents: subtotalCents + shippingCents + taxCents,
    };
  }
  const admission = async () => ({ allowed: true, retryAfterSeconds: null });
  const deps = {
    findTenantId: async () => owner,
    getAccess: async () => ({ open: true }),
    verifyBrowser: async () => ({ allowed: true, reason: "passed" }),
    getSession: async () => ({ user }),
    getClientIp: () => "127.0.0.1",
    hashEmail: (email) => hashNormalizedCheckoutEmail(email, secret),
    shippingConfirmationSecret: () => secret,
    validateShippingAddress: async () => ({ status: "valid" }),
    checkAttempt: admission,
    checkResume: admission,
    checkAddressValidationAttempt: admission,
    resolveCart: (tenant, items) =>
      resolveCheckoutCart(products, tenant, items, "reservation"),
    quote: (input) => pricing.quote(input),
    calculateSquareOrder: calculate,
    findExisting: (tenant, key) => orders.findByIdempotencyKey(tenant, key),
    reserve: (input) => preparation.reserveCheckout(input),
    inspectUnavailable: (...args) => preparation.inspectUnavailable(...args),
    getSquareClientConfig: () => config,
    createSquareOrder: async (input) => ({
      ...calculate(input),
      id: "fixture-" + input.localOrderId,
      version: 1,
      taxCalculationId: "square:fixture-" + input.localOrderId + ":v1",
    }),
    attachSquareOrder: (orderId, order) => orders.attachSquareOrder(orderId, order),
    now: () => new Date(),
    reportError: (error) => {
      throw error;
    },
  };
  const makeRequest = (path, body) =>
    new NextRequest("https://checkout-fixture.invalid" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const prepare = (body) =>
    prepareCheckoutHandler(makeRequest("/api/checkout/prepare", body), deps);
  return {
    config,
    observed,
    prepare,
    async route(r, url) {
      const body = r.request().postDataJSON();
      const req = makeRequest(url.pathname, body);
      let response;
      if (url.pathname === "/api/checkout/quote") {
        response = await checkoutQuoteHandler(req, {
          ...deps,
          resolveCart: (tenant, items) =>
            resolveCheckoutCart(products, tenant, items, "catalog"),
        });
        if (response.ok) observed.quotes.push(await response.clone().json());
      } else if (url.pathname === "/api/checkout/review") {
        response = await prepareCheckoutHandler(req, deps, { reviewOnly: true });
      } else {
        assert.equal(url.pathname, "/api/checkout/submit");
        response = await submitCheckoutHandler(req, {
          verify: async () => null,
          prepare: (request) => prepareCheckoutHandler(request, deps),
          // End after real preparation. The shopper can inspect the pending order without a payment.
          permit: async () =>
            Response.json(
              { error: "Fixture stops before payment dispatch" },
              { status: 503 },
            ),
          pay: () => assert.fail("fixture must not dispatch a payment"),
          reportError: deps.reportError,
        });
      }
      const payload = await response.json();
      assert.ok(response.ok, JSON.stringify(payload));
      await r.fulfill({ status: response.status, json: payload });
    },
  };
}

// The real quote handler signs a guest-context cookie even for signed-in shoppers.
export async function withDiscountCheckoutIdentity(work) {
  const previous = process.env.CHECKOUT_IDENTITY_HMAC_SECRET;
  process.env.CHECKOUT_IDENTITY_HMAC_SECRET = randomUUID();
  try {
    return await work();
  } finally {
    if (previous === undefined) delete process.env.CHECKOUT_IDENTITY_HMAC_SECRET;
    else process.env.CHECKOUT_IDENTITY_HMAC_SECRET = previous;
  }
}
