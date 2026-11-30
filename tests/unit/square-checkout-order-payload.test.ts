import {
  buildSquareCheckoutOrder,
  readSquareCheckoutTotals,
} from "@/lib/square/checkout-order-payload";

const item = {
  pricing: null,
  productId: "product-1",
  variantId: "variant-1",
  quantity: 1,
  unitPriceCents: 25_000,
  unitCostCents: 15_000,
  lineTotalCents: 25_000,
  variantSku: "SKU-1",
  productName: "Air Runner",
  brand: "Sole",
  model: "One",
  category: "shoes",
  condition: "new",
  sizeLabel: "10",
};

describe("Square checkout order payload", () => {
  it("includes the pickup recipient while keeping billing separate", () => {
    const order = buildSquareCheckoutOrder("LOCATION", {
      fulfillment: "pickup",
      referenceId: "order-1",
      buyerEmail: "buyer@example.com",
      pickupContact: { name: "Pickup Buyer", phone: "3365550100" },
      shippingAddress: null,
      subtotalCents: 25_000,
      shippingCents: 0,
      items: [item],
    });
    expect(order.fulfillments?.[0]?.pickupDetails?.recipient).toEqual({
      displayName: "Pickup Buyer",
      emailAddress: "buyer@example.com",
      phoneNumber: "3365550100",
    });
  });
  it("builds a tax quote from a redacted wallet destination", () => {
    const order = buildSquareCheckoutOrder("LOCATION", {
      fulfillment: "ship",
      subtotalCents: 25_000,
      shippingCents: 1_500,
      shippingAddress: {
        state: "DE",
        postalCode: "19801",
        country: "US",
      },
      items: [item],
    });

    expect(order.fulfillments).toBeUndefined();
  });

  it("builds the final shipment contract from server prices", () => {
    expect(
      buildSquareCheckoutOrder("LOCATION", {
        referenceId: "local-order-1",
        fulfillment: "ship",
        buyerEmail: "buyer@example.com",
        subtotalCents: 25_000,
        shippingCents: 1_500,
        shippingAddress: {
          name: "Buyer Example",
          phone: "8435550100",
          line1: "1 Main Street",
          line2: null,
          city: "Charleston",
          state: "SC",
          postalCode: "29401",
          country: "US",
        },
        items: [item],
      }),
    ).toEqual({
      locationId: "LOCATION",
      referenceId: "local-order-1",
      lineItems: [
        {
          name: "Air Runner - 10",
          quantity: "1",
          note: "SKU SKU-1",
          basePriceMoney: { amount: BigInt(25_000), currency: "USD" },
        },
      ],
      serviceCharges: [
        {
          name: "Shipping",
          amountMoney: { amount: BigInt(1_500), currency: "USD" },
          calculationPhase: "SUBTOTAL_PHASE",
          taxable: true,
        },
      ],
      fulfillments: [
        {
          type: "SHIPMENT",
          state: "PROPOSED",
          shipmentDetails: {
            recipient: {
              displayName: "Buyer Example",
              emailAddress: "buyer@example.com",
              phoneNumber: "8435550100",
              address: {
                addressLine1: "1 Main Street",
                addressLine2: undefined,
                locality: "Charleston",
                administrativeDistrictLevel1: "SC",
                postalCode: "29401",
                country: "US",
              },
            },
          },
        },
      ],
      pricingOptions: { autoApplyTaxes: true, autoApplyDiscounts: false },
    });
  });

  it("builds ASAP pickup without a shipping charge", () => {
    const order = buildSquareCheckoutOrder("LOCATION", {
      fulfillment: "pickup",
      subtotalCents: 25_000,
      shippingCents: 0,
      shippingAddress: null,
      items: [item],
    });

    expect(order.serviceCharges).toBeUndefined();
    expect(order.fulfillments).toEqual([
      {
        type: "PICKUP",
        state: "PROPOSED",
        pickupDetails: { scheduleType: "ASAP", prepTimeDuration: "PT0S" },
      },
    ]);
  });

  it("rejects a subtotal that differs from its line items", () => {
    expect(() =>
      buildSquareCheckoutOrder("LOCATION", {
        fulfillment: "pickup",
        subtotalCents: 24_999,
        shippingCents: 0,
        shippingAddress: null,
        items: [item],
      }),
    ).toThrow("square_checkout_order_subtotal_mismatch");
  });

  it("reads and reconciles calculated Square totals", () => {
    expect(
      readSquareCheckoutTotals(
        {
          locationId: "LOCATION",
          totalMoney: { amount: BigInt(28_563), currency: "USD" },
          totalTaxMoney: { amount: BigInt(2_063), currency: "USD" },
          totalServiceChargeMoney: { amount: BigInt(1_500), currency: "USD" },
        },
        25_000,
        1_500,
      ),
    ).toEqual({
      subtotalCents: 25_000,
      shippingCents: 1_500,
      taxCents: 2_063,
      totalCents: 28_563,
    });
  });
});

it("uses the 51-cent net unit twice and preserves Square tax calculation", () => {
  const order = buildSquareCheckoutOrder("LOCATION", {
    fulfillment: "pickup",
    subtotalCents: 102,
    shippingCents: 0,
    shippingAddress: null,
    items: [{ ...item, quantity: 2, unitPriceCents: 51, lineTotalCents: 102 }],
  });
  expect(order.lineItems?.[0]).toMatchObject({
    quantity: "2",
    basePriceMoney: { amount: 51n, currency: "USD" },
  });
  expect(order).not.toHaveProperty("discounts");
  expect(order.lineItems?.[0]).not.toHaveProperty("appliedDiscounts");
  expect(order.pricingOptions).toEqual({
    autoApplyTaxes: true,
    autoApplyDiscounts: false,
  });
});

it("refuses to calculate or create with a line total inconsistent with the accepted net units", () => {
  expect(() =>
    buildSquareCheckoutOrder("LOCATION", {
      fulfillment: "pickup",
      subtotalCents: 101,
      shippingCents: 0,
      shippingAddress: null,
      items: [{ ...item, quantity: 2, unitPriceCents: 51, lineTotalCents: 101 }],
    }),
  ).toThrow("square_checkout_order_subtotal_mismatch");
});
