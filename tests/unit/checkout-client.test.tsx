jest.mock("next/navigation", () => ({
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => "/checkout",
}));

import { renderToStaticMarkup } from "react-dom/server";

jest.mock("@/components/cart/CartProvider", () => ({
  useCart: () => ({
    items: [
      {
        productId: "product-1",
        variantId: "variant-1",
        titleDisplay: "Air Runner",
        quantity: 1,
        priceCents: 10000,
        imageUrl: "https://images.example.com/air-runner.jpg",
      },
    ],
    itemCount: 1,
    total: 10000,
    isReady: true,
  }),
}));

jest.mock("@/contexts/SessionContext", () => ({
  useSession: () => ({ user: { id: "user-1" }, status: "ready", isCurrent: () => true }),
}));

import {
  buildCheckoutPreparePayload,
  CheckoutClient,
  checkoutBasketKey,
  requestCheckoutQuote,
} from "@/components/checkout/CheckoutClient";

import { reconcileValidation } from "@/Modules/Cart/Source/Features/ValidateBasket/reconcile-validation";

describe("CheckoutClient", () => {
  it("includes the selected payment method and billing address in prepare", () => {
    const billingAddress = {
      givenName: "Ada",
      familyName: "Lovelace",
      phone: null,
      line1: "1 Billing St",
      line2: null,
      city: "Wilmington",
      state: "DE",
      postalCode: "19801",
      country: "US" as const,
    };

    expect(
      buildCheckoutPreparePayload({
        items: [{ productId: "product-1", variantId: "variant-1", quantity: 1 }],
        fulfillment: "pickup",
        paymentMethod: "afterpay",
        buyerEmail: "buyer@example.com",
        shippingAddress: null,
        billingAddress,
        quoteFingerprint: "a".repeat(64),
        idempotencyKey: "idempotency-1",
        deviceSessionId: "device-1",
      }),
    ).toEqual({
      items: [{ productId: "product-1", variantId: "variant-1", quantity: 1 }],
      fulfillment: "pickup",
      paymentMethod: "afterpay",
      buyerEmail: "buyer@example.com",
      shippingAddress: null,
      billingAddress,
      quoteFingerprint: "a".repeat(64),
      idempotencyKey: "idempotency-1",
      deviceSessionId: "device-1",
    });
  });

  it("shows the complete checkout immediately with signed-in defaults", () => {
    const html = renderToStaticMarkup(
      <CheckoutClient
        initialData={{
          ownerId: "user-1",
          isGuest: false,
          customer: {
            ownerId: "user-1",
            email: "buyer@example.com",
            address: {
              name: "Buyer Example",
              phone: "3025550100",
              line1: "1 Market St",
              line2: "",
              city: "Wilmington",
              state: "DE",
              postalCode: "19801",
              country: "US",
            },
          },
          paymentConfig: {
            applicationId: "sandbox-app",
            locationId: "location-1",
            environment: "sandbox",
          },
        }}
      />,
    );

    expect(html).toContain("Contact");
    expect(html).toContain("data-checkout");
    expect(html).toContain('aria-label="Go to cart, 1 item"');
    expect(html).toContain('href="/cart"');
    expect(html).toContain("Delivery");
    expect(html).toContain("Payment");
    expect(html).toContain("Ship");
    expect(html).toContain("Pickup");
    expect(html).not.toContain('href="/auth/login?next=%2Fcheckout"');
    expect(html).toContain('type="email"');
    expect(html).toContain('value="buyer@example.com"');
    expect(html).toContain('value="1 Market St"');
    expect(html).toContain('autoComplete="shipping street-address"');
    expect(html).toContain('id="square-card-container"');
    expect(html).toContain("focus-visible:outline-none");
    expect(html).toContain("Subtotal");
    expect(html).toContain("Tax");
    expect(html).toContain("Updating totals");
    expect(html).toContain("air-runner.jpg");
    expect(html).toContain('<h1 class="sr-only">Checkout</h1>');
    expect(html.indexOf("Order summary")).toBeLessThan(html.indexOf("Contact"));
    expect(html).not.toContain("Continue to secure payment");
    expect(html).not.toContain("Update order");
    expect(html).not.toContain("news and offers");
    expect(html).not.toContain("Shipping method");
    expect(html).not.toContain("Save my information");
    for (const excluded of [
      "Other Also Bought",
      "unlocked free",
      "Shipping Insurance",
      "Protection Coverage",
      "Discount code",
      "Email me with news",
      "Text me with news",
      "5-Star Reviews",
    ]) {
      expect(html).not.toContain(excluded);
    }
  });
});

describe("checkout quote pricing", () => {
  const productId = "11111111-1111-4111-8111-111111111111",
    variantId = "22222222-2222-4222-8222-222222222222";
  const input = {
    items: [{ productId, variantId, quantity: 2 }],
    fulfillment: "pickup" as const,
    shippingAddress: null,
  };
  const price = {
    productId,
    variantId,
    regularUnitCents: 20_000,
    unitPriceCents: 16_000,
    savingsUnitCents: 4000,
    appliedSale: {
      id: "33333333-3333-4333-8333-333333333333",
      revision: 1,
      name: "Sale",
      percentage: 20,
    },
  };
  const exact = {
    completeness: "exact",
    quoteFingerprint: "a".repeat(64),
    prices: [price],
    merchandise: {
      regularSubtotalCents: 40_000,
      savingsCents: 8_000,
      subtotalCents: 32_000,
    },
    totals: {
      subtotalCents: 32_000,
      shippingCents: 0,
      taxCents: 2240,
      totalCents: 34_240,
    },
  };

  const observed = [{ ...input.items[0], priceCents: price.unitPriceCents }];

  afterEach(() => jest.restoreAllMocks());
  it("accepts a complete exact quote with authoritative line prices", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(Response.json(exact));
    await expect(requestCheckoutQuote(input, observed)).resolves.toEqual(exact);
  });
  it("rejects a valid exact quote whose unit differs from the observed basket", async () => {
    jest.spyOn(global, "fetch").mockResolvedValue(Response.json(exact));
    await expect(
      requestCheckoutQuote(input, [
        {
          ...input.items[0],
          priceCents: 15_000,
        },
      ]),
    ).rejects.toThrow("Cart prices changed. Review your cart before paying.");
  });
  it("compares each variant even when the merchandise subtotal is unchanged", async () => {
    const another = {
      ...price,
      variantId: "55555555-5555-4555-8555-555555555555",
    };
    const items = [
      { ...input.items[0], quantity: 1 },
      {
        ...input.items[0],
        variantId: another.variantId,
        quantity: 1,
      },
    ];
    jest
      .spyOn(global, "fetch")
      .mockResolvedValue(Response.json({ ...exact, prices: [price, another] }));
    await expect(
      requestCheckoutQuote({ ...input, items }, [
        { ...items[0], priceCents: 15000 },
        { ...items[1], priceCents: 17000 },
      ]),
    ).rejects.toThrow("Cart prices changed. Review your cart before paying.");
  });
  it("invalidates the prior quote after accepting a new price on identical variants and quantities", () => {
    const original = {
      ...input.items[0],
      priceCents: price.unitPriceCents,
      pricing: price,
      maxStock: 3,
      name: "Runner",
      titleDisplay: "Runner",
      brand: "Sole",
      sizeLabel: "10",
      imageUrl: "/images/logo.png",
    };
    const oldQuoteBasket = checkoutBasketKey([original]);
    expect(checkoutBasketKey(JSON.parse(JSON.stringify([original])))).toBe(
      oldQuoteBasket,
    );
    const revised = { ...price, appliedSale: { ...price.appliedSale, revision: 2 } };
    expect(checkoutBasketKey([{ ...original, pricing: revised }])).not.toBe(
      oldQuoteBasket,
    );
    const stopped = {
      ...price,
      unitPriceCents: 20_000,
      savingsUnitCents: 0,
      appliedSale: null,
    };
    const reconciled = reconcileValidation([original], {
      removed: [],
      items: [{ ...original, priceCents: 20_000, pricing: stopped }],
    });
    if (reconciled.kind !== "apply") throw new Error("Expected a validated cart");
    const { previousPriceCents, ...accepted } = reconciled.items[0];
    expect(previousPriceCents).toBe(16_000);
    expect(accepted).toMatchObject({
      ...input.items[0],
      priceCents: 20_000,
      pricing: stopped,
    });
    expect(checkoutBasketKey([accepted])).not.toBe(oldQuoteBasket);
  });
  it.each([
    ["missing breakdown", { ...exact, merchandise: undefined }],
    ["missing price", { ...exact, prices: [] }],
    ["unknown pricing format", { ...exact, prices: [{ ...price, version: 1 }] }],
    ["wrong selection", { ...exact, prices: [{ ...price, variantId: productId }] }],
    [
      "inconsistent savings",
      { ...exact, merchandise: { ...exact.merchandise, savingsCents: 4000 } },
    ],
    [
      "double-subtracted total",
      { ...exact, totals: { ...exact.totals, totalCents: 26_240 } },
    ],
  ])("rejects an otherwise exact quote with %s", async (_label, response) => {
    jest.spyOn(global, "fetch").mockResolvedValue(Response.json(response));
    await expect(requestCheckoutQuote(input, observed)).rejects.toThrow(
      "Unable to verify checkout totals.",
    );
  });
});
