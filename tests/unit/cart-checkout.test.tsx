import { renderToStaticMarkup } from "react-dom/server";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock("@/components/cart/CartProvider", () => ({
  useCart: () => ({
    access: "ready",
    items: [
      {
        productId: "product-1",
        variantId: "variant-1",
        sizeLabel: "10",
        brand: "Sole",
        titleDisplay: "Air Runner",
        priceCents: 10000,
        imageUrl: "https://images.example.com/air-runner.jpg",
        quantity: 1,
      },
    ],
    itemCount: 1,
    removeItem: jest.fn(),
    updateQuantity: jest.fn(),
    total: 10000,
    merchandise: { regularSubtotalCents: 10000, savingsCents: 0, subtotalCents: 10000 },
    isReady: true,
  }),
}));
jest.mock("@/contexts/SessionContext", () => ({
  useSession: () => ({ user: null }),
}));
jest.mock("@/components/cart/ShippingEstimate", () => ({
  ShippingEstimate: () => <div>Shipping estimate</div>,
}));

import CartPage from "../../src/app/(store)/cart/page";

describe("CartPage checkout", () => {
  it("links to checkout without asking for fulfillment in the cart", () => {
    const html = renderToStaticMarkup(<CartPage />);

    expect(html).toContain("air-runner.jpg");
    expect(html).toContain('href="/checkout"');
    expect(html).toContain("Checkout");
    expect(html).toContain("$100.00");
    expect(html).not.toContain("Regular subtotal");
    expect(html).not.toContain("Local pickup");
    expect(html).not.toContain("Continue to secure payment");
  });
});
