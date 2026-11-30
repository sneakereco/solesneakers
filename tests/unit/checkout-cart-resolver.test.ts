import { resolveCheckoutCart } from "@/lib/checkout/checkout-cart-resolver";

const product = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Air Runner",
  brand: "Sole",
  model: "One",
  titleDisplay: "Sole Air Runner One",
  category: "sneakers",
  condition: "new",
  tenantId: "tenant-1",
  shippingPriceCents: 1200,
  variants: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      sku: "SOLE-1-10",
      sizeLabel: "10",
      salePriceCents: 15000,
      unitCostCents: 9000,
      stock: 2,
    },
  ],
};

const price = {
  productId: product.id,
  variantId: product.variants[0].id,
  regularUnitCents: 15000,
  unitPriceCents: 12000,
  savingsUnitCents: 3000,
  appliedSale: {
    id: "33333333-3333-4333-8333-333333333333",
    revision: 1,
    name: "Sale",
    percentage: 20,
  },
};
const getCheckoutPrices = jest.fn().mockResolvedValue({ prices: [price] });
describe("resolveCheckoutCart", () => {
  it("rejects a forged specialty line even when its product data was retrieved", async () => {
    const repository = {
      getCheckoutPrices,
      getProductsForCheckout: jest
        .fn()
        .mockResolvedValue([{ ...product, category: "specialty" }]),
    };
    await expect(
      resolveCheckoutCart(repository, "tenant-1", [
        {
          productId: "11111111-1111-4111-8111-111111111111",
          variantId: "22222222-2222-4222-8222-222222222222",
          quantity: 1,
        },
      ]),
    ).rejects.toThrow("checkout_cart_unavailable");
  });
  it("uses only authoritative product values", async () => {
    const repository = {
      getCheckoutPrices,
      getProductsForCheckout: jest.fn().mockResolvedValue([product]),
    };

    const result = await resolveCheckoutCart(repository, "tenant-1", [
      {
        productId: "11111111-1111-4111-8111-111111111111",
        variantId: "22222222-2222-4222-8222-222222222222",
        quantity: 2,
      },
    ]);

    expect(result.merchandise).toEqual({
      regularSubtotalCents: 30000,
      savingsCents: 6000,
      subtotalCents: 24000,
    });
    expect(result.prices).toEqual([price]);
    expect(result.items[0].pricing).toEqual({ ...price, version: 1 });
    expect(result.subtotalCents).toBe(24000);
    expect(result.items).toEqual([
      expect.objectContaining({
        productId: "11111111-1111-4111-8111-111111111111",
        variantId: "22222222-2222-4222-8222-222222222222",
        quantity: 2,
        unitPriceCents: 12000,
        unitCostCents: 9000,
        lineTotalCents: 24000,
      }),
    ]);
    expect(result.items[0]).not.toHaveProperty("shippingPriceCents");
  });

  it("rejects cross-tenant products", async () => {
    const repository = {
      getCheckoutPrices,
      getProductsForCheckout: jest
        .fn()
        .mockResolvedValue([{ ...product, tenantId: "tenant-2" }]),
    };

    await expect(
      resolveCheckoutCart(repository, "tenant-1", [
        {
          productId: "11111111-1111-4111-8111-111111111111",
          variantId: "22222222-2222-4222-8222-222222222222",
          quantity: 1,
        },
      ]),
    ).rejects.toThrow("checkout_cart_unavailable");
  });

  it("rejects missing variants and insufficient inventory", async () => {
    const repository = {
      getCheckoutPrices,
      getProductsForCheckout: jest.fn().mockResolvedValue([product]),
    };

    await expect(
      resolveCheckoutCart(repository, "tenant-1", [
        {
          productId: "11111111-1111-4111-8111-111111111111",
          variantId: "missing",
          quantity: 1,
        },
      ]),
    ).rejects.toThrow("checkout_cart_unavailable");

    await expect(
      resolveCheckoutCart(repository, "tenant-1", [
        {
          productId: "11111111-1111-4111-8111-111111111111",
          variantId: "22222222-2222-4222-8222-222222222222",
          quantity: 3,
        },
      ]),
    ).rejects.toThrow("checkout_inventory_unavailable");
  });
});

it.each([
  { prices: [] },
  { prices: [{ ...price, productId: "55555555-5555-4555-8555-555555555555" }] },
])(
  "distinguishes missing or mismatched trusted prices from inventory conflicts",
  async ({ prices }) => {
    const repository = {
      getProductsForCheckout: jest.fn().mockResolvedValue([product]),
      getCheckoutPrices: jest.fn().mockResolvedValue({ prices }),
    };
    await expect(
      resolveCheckoutCart(repository, "tenant-1", [
        { productId: product.id, variantId: price.variantId, quantity: 1 },
      ]),
    ).rejects.toThrow("checkout_pricing_unavailable");
  },
);
