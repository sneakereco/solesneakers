import { z } from "zod";

export const priceIdSchema = z
  .string()
  .regex(/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i)
  .toLowerCase();
export const pricingRevisionSchema = z.string().regex(/^[1-9]\d*$/);
export const utcInstantSchema = z.iso
  .datetime({ offset: true })
  .refine((instant) => /(?:Z|\+00:00)$/.test(instant), "Expected a UTC instant");
const cents = z.number().int().nonnegative();

// PostgreSQL char_length counts Unicode code points for the stored sale name.
export const saleNameSchema = z
  .string()
  .min(1)
  .refine(
    (name) => Array.from(name).length <= 100,
    "Sale name must be at most 100 characters",
  );

export const appliedSaleSchema = z.strictObject({
  id: priceIdSchema,
  revision: z.number().int().positive(),
  name: saleNameSchema,
  percentage: z.number().int().min(1).max(99),
});
export type AppliedSale = z.infer<typeof appliedSaleSchema>;

export const variantPriceSchema = z
  .strictObject({
    productId: priceIdSchema,
    variantId: priceIdSchema,
    regularUnitCents: cents,
    unitPriceCents: cents,
    savingsUnitCents: cents,
    appliedSale: appliedSaleSchema.nullable(),
  })
  .refine(
    (price) =>
      price.regularUnitCents - price.unitPriceCents === price.savingsUnitCents &&
      price.savingsUnitCents > 0 === (price.appliedSale !== null) &&
      (price.regularUnitCents === 0 || price.unitPriceCents > 0),
    "Inconsistent sale price",
  );
export type VariantPrice = z.infer<typeof variantPriceSchema>;

export const priceBatchSchema = z.strictObject({
  evaluatedAt: utcInstantSchema,
  pricingRevision: pricingRevisionSchema,
  nextChangeAt: utcInstantSchema.nullable(),
  prices: z.array(variantPriceSchema),
});
export type PriceBatch = z.infer<typeof priceBatchSchema>;

function distinctIds(limit: number) {
  return z
    .array(priceIdSchema)
    .min(1)
    .transform((ids) => [...new Set(ids)])
    .refine((ids) => ids.length <= limit, `Expected at most ${limit} distinct IDs`);
}
export const priceSelectionSchema = z.union([
  z.strictObject({ productIds: distinctIds(100) }),
  z.strictObject({ variantIds: distinctIds(200) }),
]);
export type PriceSelection = z.infer<typeof priceSelectionSchema>;
export type MerchandiseSummary = {
  regularSubtotalCents: number;
  savingsCents: number;
  subtotalCents: number;
};
