import {
  readOrderPricing,
  readReceiptPricing,
} from "../../../Source/Features/ResolvePrices/order-pricing";

const snapshot = {
  version: 1,
  productId: "00000000-0000-4000-8000-000000000001",
  variantId: "00000000-0000-4000-8000-000000000002",
  regularUnitCents: 20000,
  unitPriceCents: 16000,
  savingsUnitCents: 4000,
  appliedSale: {
    id: "00000000-0000-4000-8000-000000000003",
    revision: 2,
    name: "Original sale",
    percentage: 20,
  },
};
const row = {
  quantity: 2,
  pricing_snapshot: snapshot,
  product_id: null,
  variant_id: null,
  unit_price: 160,
  line_total: 320,
};
const line = { quantity: 2, unitPriceCents: 16000, pricing: snapshot };

test("reads immutable amounts and attribution with deleted catalog references", () => {
  const result = readReceiptPricing([row], 320);
  expect(result.merchandise).toEqual({
    regularSubtotalCents: 40000,
    subtotalCents: 32000,
    savingsCents: 8000,
  });
  expect(result.lines[0].price?.appliedSale).toEqual(snapshot.appliedSale);
  expect(readOrderPricing([line])?.merchandise).toEqual(result.merchandise);
});

test("legacy and mixed receipts never invent an aggregate", () => {
  expect(readOrderPricing([{ ...line, pricing: null }])).toBeNull();
  const result = readReceiptPricing([{ ...row, pricing_snapshot: null }, row], 640);
  expect(result.merchandise).toBeNull();
  expect(result.lines.map(({ price }) => price?.savingsUnitCents ?? null)).toEqual([
    null,
    4000,
  ]);
});

test("rejects corrupt present snapshots, even alongside legacy rows", () => {
  expect(() =>
    readOrderPricing([
      { ...line, pricing: null },
      { ...line, pricing: {} },
    ]),
  ).toThrow();
  expect(() => readReceiptPricing([{ ...row, unit_price: 165 }], 320)).toThrow();
  expect(() => readReceiptPricing([{ ...row, line_total: 160 }], 320)).toThrow();
  expect(() => readReceiptPricing([row], 400)).toThrow();
  expect(() =>
    readReceiptPricing([row, { ...row, pricing_snapshot: null }], 100),
  ).toThrow();
  expect(() =>
    readOrderPricing([{ ...line, quantity: Number.MAX_SAFE_INTEGER }]),
  ).toThrow();
});
