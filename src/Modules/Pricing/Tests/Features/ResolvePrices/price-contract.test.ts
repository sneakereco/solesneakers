import { randomUUID } from "node:crypto";
import {
  variantPriceSchema,
  priceSelectionSchema,
  type VariantPrice,
} from "../../../Source/Features/ResolvePrices/price-contract";
import { resolvePrices } from "../../../Source/Features/ResolvePrices/resolve-prices";
import { summarizeMerchandise } from "../../../Source/Features/ResolvePrices/price-summary";
import { saleDraftSchema } from "../../../Source/Features/ManageSales/sale-contract";

const price: VariantPrice = {
  productId: randomUUID(),
  variantId: randomUUID(),
  regularUnitCents: 101,
  unitPriceCents: 51,
  savingsUnitCents: 50,
  appliedSale: { id: randomUUID(), revision: 1, name: "Half off", percentage: 50 },
};
const batch = {
  evaluatedAt: "2032-01-01T01:00:00Z",
  pricingRevision: "9007199254740993",
  nextChangeAt: null,
  prices: [price],
};
test.each([
  { regularUnitCents: -1 },
  { unitPriceCents: Number.MAX_SAFE_INTEGER + 1 },
  { savingsUnitCents: 49 },
  { appliedSale: null },
  { unitPriceCents: 101, savingsUnitCents: 0 },
  { unitPriceCents: 0, savingsUnitCents: 101 },
])("rejects invalid variant price %p", (override) => {
  expect(variantPriceSchema.safeParse({ ...price, ...override }).success).toBe(false);
});
test("two 51-cent units total 102 cents and save 100", () => {
  expect(summarizeMerchandise([{ quantity: 2, price }])).toEqual({
    regularSubtotalCents: 202,
    savingsCents: 100,
    subtotalCents: 102,
  });
  expect(() =>
    summarizeMerchandise([{ quantity: Number.MAX_SAFE_INTEGER, price }]),
  ).toThrow();
  expect(() => summarizeMerchandise([{ quantity: 0, price }])).toThrow();
});
test("selection limits use distinct IDs and forbid mixed selections", () => {
  for (const [key, limit] of [
    ["productIds", 100],
    ["variantIds", 200],
  ] as const) {
    const ids = Array.from({ length: limit }, () => randomUUID());
    expect(priceSelectionSchema.parse({ [key]: [...ids, ids[0].toUpperCase()] })).toEqual(
      { [key]: ids },
    );
    expect(
      priceSelectionSchema.safeParse({ [key]: [...ids, randomUUID()] }).success,
    ).toBe(false);
  }
  expect(
    priceSelectionSchema.safeParse({
      productIds: [price.productId],
      variantIds: [price.variantId],
    }).success,
  ).toBe(false);
});
test("one RPC resolves the bounded batch, preserving high precision revision", async () => {
  const second = { ...price, variantId: randomUUID() };
  const result = { ...batch, prices: [price, second] };
  const rpc = jest.fn().mockResolvedValue({ data: result, error: null });
  const selection = { variantIds: [price.variantId, second.variantId] };
  expect(await resolvePrices({ rpc }, selection)).toEqual(result);
  expect(rpc).toHaveBeenCalledTimes(1);
  expect(rpc).toHaveBeenCalledWith("resolve_current_prices", { p_selection: selection });
});
test.each([
  { selection: { variantIds: [price.variantId] }, prices: [] },
  { selection: { productIds: [randomUUID()] }, prices: [price] },
  { selection: { variantIds: [randomUUID()] }, prices: [price] },
  { selection: { variantIds: [price.variantId] }, prices: [price, price] },
])("rejects missing, duplicate or unrelated results", async ({ selection, prices }) => {
  const rpc = jest.fn().mockResolvedValue({ data: { ...batch, prices }, error: null });
  await expect(resolvePrices({ rpc }, selection)).rejects.toThrow();
});
test("RPC failure propagates and optional abort signal reaches the query", async () => {
  const signal = new AbortController().signal;
  const abortSignal = jest
    .fn()
    .mockResolvedValue({ data: null, error: { message: "unavailable" } });
  await expect(
    resolvePrices(
      { rpc: jest.fn().mockReturnValue({ abortSignal }) },
      { productIds: [price.productId] },
      signal,
    ),
  ).rejects.toThrow();
  expect(abortSignal).toHaveBeenCalledWith(signal);
});
test.each([
  [51, true],
  [100, true],
  [101, false],
] as const)(
  "sale names with %i Unicode code points follow the database limit",
  (length, valid) => {
    const name = "👟".repeat(length);
    const draft = saleDraftSchema.safeParse({
      name,
      scope: { kind: "product", productId: price.productId },
      percentage: 20,
      startsAt: null,
      endsAt: null,
      excludedProductIds: [],
    });
    const projection = variantPriceSchema.safeParse({
      ...price,
      appliedSale: { ...price.appliedSale, name },
    });
    expect({ draft: draft.success, projection: projection.success }).toEqual({
      draft: valid,
      projection: valid,
    });
  },
);

test("sale drafts enforce ordinary scope, whole percentages, names, UTC and product exclusion rules", () => {
  const draft = {
    name: " Winter ",
    scope: { kind: "product", productId: price.productId },
    percentage: 20,
    startsAt: null,
    endsAt: null,
    excludedProductIds: [],
  };
  expect(saleDraftSchema.parse(draft).name).toBe("Winter");
  for (const override of [
    { name: " " },
    { name: "a".repeat(101) },
    { percentage: 0 },
    { percentage: 100 },
    { percentage: 12.5 },
    { startsAt: "2032-01-01T08:00:00" },
    { endsAt: batch.evaluatedAt, startsAt: batch.evaluatedAt },
    { excludedProductIds: [price.productId] },
    { scope: { kind: "category", category: "specialty" } },
  ]) {
    expect(saleDraftSchema.safeParse({ ...draft, ...override }).success).toBe(false);
  }
});
