import {
  variantPriceSchema,
  type MerchandiseSummary,
  type VariantPrice,
} from "./price-contract";

export function summarizeMerchandise(
  lines: readonly { quantity: number; price: VariantPrice }[],
): MerchandiseSummary {
  let regularSubtotalCents = 0;
  let savingsCents = 0;
  let subtotalCents = 0;
  for (const { quantity, price } of lines) {
    if (!Number.isSafeInteger(quantity) || quantity < 1)
      throw new Error("Invalid merchandise quantity");
    const { regularUnitCents, savingsUnitCents, unitPriceCents } =
      variantPriceSchema.parse(price);
    regularSubtotalCents += regularUnitCents * quantity;
    savingsCents += savingsUnitCents * quantity;
    subtotalCents += unitPriceCents * quantity;
    // Every term is nonnegative and no individual term exceeds the regular amount.
    if (
      !Number.isSafeInteger(regularSubtotalCents) ||
      regularSubtotalCents - savingsCents !== subtotalCents
    ) {
      throw new Error("Invalid merchandise subtotal");
    }
  }
  return { regularSubtotalCents, savingsCents, subtotalCents };
}

export function minimumProductPrice(prices: readonly VariantPrice[]) {
  let pricing: VariantPrice | null = null;
  let maximum = -1;
  for (const row of prices) {
    if (
      !pricing ||
      row.unitPriceCents < pricing.unitPriceCents ||
      (row.unitPriceCents === pricing.unitPriceCents && row.variantId < pricing.variantId)
    )
      pricing = row;
    maximum = Math.max(maximum, row.unitPriceCents);
  }
  return { pricing, priceVaries: pricing !== null && maximum > pricing.unitPriceCents };
}
