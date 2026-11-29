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
} from "@/components/checkout/CheckoutClient";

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
