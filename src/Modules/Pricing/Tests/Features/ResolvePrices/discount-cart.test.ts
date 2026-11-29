import { decodeSavedBasket } from "@/Modules/Cart/Source/Features/ManageBasket/decode-saved-basket";
import { reconcileValidation } from "@/Modules/Cart/Source/Features/ValidateBasket/reconcile-validation";

const productId = "11111111-1111-4111-8111-111111111111";
const variantId = "22222222-2222-4222-8222-222222222222";
const line = {
  productId,
  variantId,
  sizeLabel: "10",
  brand: "Sole",
  name: "Runner",
  titleDisplay: "Runner",
  priceCents: 16_000,
  imageUrl: "/images/logo.png",
  quantity: 2,
  maxStock: 2,
};
const pricing = {
  productId,
  variantId,
  regularUnitCents: 20_000,
  unitPriceCents: 16_000,
  savingsUnitCents: 4_000,
  appliedSale: {
    id: "33333333-3333-4333-8333-333333333333",
    revision: 1,
    name: "Holiday sale",
    percentage: 20,
  },
};
const reply = (price = pricing) => ({
  contractVersion: 2,
  items: [{ ...line, pricing: price }],
  removed: [],
  lineState: [
    {
      productId,
      variantId,
      requestedQuantity: 2,
      availableQuantity: 2,
      availability: "available",
      reason: "available",
      facts: { ...line, pricing: price },
    },
  ],
});

test("a saved basket can acquire current pricing and decode it on its next read", () => {
  const old = decodeSavedBasket(JSON.stringify([line]));
  expect(old.complete).toBe(true);
  expect(old.items[0]).not.toHaveProperty("pricing");
  const refreshed = reconcileValidation(old.items, reply());
  expect(refreshed).toMatchObject({ kind: "apply", items: [{ pricing }] });
  if (refreshed.kind !== "apply") throw new Error("Expected a validated cart");
  expect(decodeSavedBasket(JSON.stringify(refreshed.items)).items).toEqual([
    { ...line, pricing },
  ]);
});
test("unchanged nested pricing retains the observed row and equal-cent attribution changes replace it", () => {
  const saved = { ...line, pricing };
  const unchanged = reconcileValidation([saved], JSON.parse(JSON.stringify(reply())));
  expect(unchanged.kind === "apply" && unchanged.items[0]).toBe(saved);
  const revised = { ...pricing, appliedSale: { ...pricing.appliedSale, revision: 2 } };
  expect(reconcileValidation([saved], reply(revised))).toMatchObject({
    kind: "apply",
    items: [{ pricing: revised }],
  });
});
test("malformed saved pricing cannot be accepted as an ordinary row", () => {
  expect(
    decodeSavedBasket(
      JSON.stringify([{ ...line, pricing: { ...pricing, unitPriceCents: 10 } }]),
    ).complete,
  ).toBe(false);
});
