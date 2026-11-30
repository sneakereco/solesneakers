import { renderToStaticMarkup } from "react-dom/server";
import { minimumProductPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-summary";
import { ProductCard } from "@/components/store/ProductCard";
import type { StorefrontProduct } from "@/types/domain/product";

it("shows the paired regular and effective amounts for the qualifying size", () => {
  const product = {
    id: "11000000-0000-4000-a000-000000000001",
    name: "Catalog fixture",
    category: "sneakers",
    brand: { label: "Fixture" },
    images: [],
    variants: [
      { stock: 0, sale_price_cents: 3000 },
      { stock: 1, sale_price_cents: 25000 },
      { stock: 1, sale_price_cents: 30000 },
    ],
    priceVaries: true,
    pricing: {
      regularUnitCents: 25000,
      unitPriceCents: 15000,
      savingsUnitCents: 10000,
      appliedSale: { percentage: 40, name: "Fixture sale" },
    },
  } as unknown as StorefrontProduct;
  const html = renderToStaticMarkup(<ProductCard product={product} />);
  expect(html).toMatch(/<del[^>]*>[^<]*\$250/);
  expect(html).toContain("$150");
  expect(html).toContain("From");
  expect(html).not.toContain("$30");
});

it("chooses a stable qualifying variant on a net tie and retains that variant's regular amount", () => {
  const first = {
    productId: "p",
    variantId: "a",
    regularUnitCents: 25000,
    unitPriceCents: 15000,
    savingsUnitCents: 10000,
    appliedSale: { id: "s", revision: 1, name: "Fixture", percentage: 40 },
  };
  const tied = {
    ...first,
    variantId: "b",
    regularUnitCents: 15000,
    savingsUnitCents: 0,
    appliedSale: null,
  };
  expect(minimumProductPrice([tied, first])).toEqual({
    pricing: first,
    priceVaries: false,
  });
  expect(minimumProductPrice([])).toEqual({ pricing: null, priceVaries: false });
  expect(
    minimumProductPrice([
      { ...tied, unitPriceCents: 18000, regularUnitCents: 18000 },
      first,
    ]),
  ).toEqual({ pricing: first, priceVaries: true });
});
