import { renderToStaticMarkup } from "react-dom/server";

import { CheckoutOrderSummary } from "@/components/checkout/CheckoutOrderSummary";

const items = [
  {
    productId: "11111111-1111-4111-8111-111111111111",
    variantId: "22222222-2222-4222-8222-222222222222",
    titleDisplay: "Air Runner",
    sizeLabel: "10",
    brand: "Sole",
    name: "Air Runner",
    quantity: 1,
    priceCents: 10_000,
    imageUrl: "https://images.example.com/air-runner.jpg",
  },
];

const merchandiseQuote = {
  merchandise: {
    regularSubtotalCents: 10000,
    savingsCents: 0,
    subtotalCents: 10000,
  },
  prices: [
    {
      productId: "11111111-1111-4111-8111-111111111111",
      variantId: "22222222-2222-4222-8222-222222222222",
      regularUnitCents: 10000,
      unitPriceCents: 10000,
      savingsUnitCents: 0,
      appliedSale: null,
    },
  ],
};

describe("CheckoutOrderSummary", () => {
  it("labels preliminary totals and defers tax", () => {
    const html = renderToStaticMarkup(
      <CheckoutOrderSummary
        items={items}
        quoteState={{
          status: "ready",
          quote: {
            ...merchandiseQuote,
            completeness: "preliminary",
            totals: {
              subtotalCents: 10_000,
              shippingCents: 1_000,
              taxCents: null,
              totalCents: 11_000,
            },
            quoteFingerprint: null,
          },
        }}
      />,
    );

    expect(html).toContain("Air Runner");
    expect(html).toContain(
      '<h2 id="order-summary-heading" class="sr-only">Order summary</h2>',
    );
    expect(html).toContain("Calculated after address");
    expect(html).toContain("Estimated total");
    expect(html).toContain("$110.00");
  });

  it("shows Square-authoritative exact tax and total", () => {
    const html = renderToStaticMarkup(
      <CheckoutOrderSummary
        items={items}
        quoteState={{
          status: "ready",
          quote: {
            ...merchandiseQuote,
            completeness: "exact",
            totals: {
              subtotalCents: 10_000,
              shippingCents: 1_000,
              taxCents: 800,
              totalCents: 11_800,
            },
            quoteFingerprint: "a".repeat(64),
          },
        }}
      />,
    );

    expect(html).toContain("$8.00");
    expect(html).toContain("$118.00");
    expect(html).toContain(">Total<");
    expect(html).not.toContain("Other Also Bought");
    expect(html).not.toContain("Shipping Insurance");
    expect(html).not.toContain("Discount code");
    expect(html).not.toContain("Protection Coverage");
  });
});

it("shows accepted quantity-extended savings once and uses the accepted selected-size amount", () => {
  const merchandise = {
    regularSubtotalCents: 40_000,
    savingsCents: 8_000,
    subtotalCents: 32_000,
  };
  const prices = [
    {
      ...merchandiseQuote.prices[0],
      regularUnitCents: 20_000,
      unitPriceCents: 16_000,
      savingsUnitCents: 4_000,
      appliedSale: {
        id: "33333333-3333-4333-8333-333333333333",
        revision: 1,
        name: "Holiday sale",
        percentage: 20,
      },
    },
  ];
  const html = renderToStaticMarkup(
    <CheckoutOrderSummary
      items={[{ ...items[0], quantity: 2, priceCents: 19_000 }]}
      quoteState={{
        status: "ready",
        quote: {
          completeness: "exact",
          merchandise,
          prices,
          quoteFingerprint: "a".repeat(64),
          totals: {
            subtotalCents: 32_000,
            shippingCents: 1500,
            taxCents: 2240,
            totalCents: 35_740,
          },
        },
      }}
    />,
  );
  expect(html).toContain(">Regular subtotal<");
  expect(html).toContain(">Savings<");
  expect(html).toContain(">Merchandise subtotal<");
  expect(html).toContain("$400.00");
  expect(html).toContain("−$80.00");
  expect(html).toContain("Save $80.00");
  expect(html).toContain("$320.00");
  expect(html).toContain("$15.00");
  expect(html).toContain("$22.40");
  expect(html).toContain("$357.40");
  expect(html).not.toContain("$380.00");
});
