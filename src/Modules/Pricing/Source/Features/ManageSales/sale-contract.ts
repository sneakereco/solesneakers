import { z } from "zod";
import {
  priceIdSchema,
  pricingRevisionSchema,
  saleNameSchema,
  utcInstantSchema,
  variantPriceSchema,
} from "../ResolvePrices/price-contract";

export const saleScopeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("product"), productId: priceIdSchema }),
  z.strictObject({
    kind: z.literal("category"),
    category: z.enum(["sneakers", "clothing", "accessories", "electronics"]),
  }),
]);
export type SaleScope = z.infer<typeof saleScopeSchema>;

const saleInstantSchema = utcInstantSchema.refine(
  (instant) => !instant.startsWith("0000-") && !/\.\d{7}/.test(instant),
  "Expected a calendar instant with at most six fractional digits",
);

// Compare canonical UTC wall time and pad the fraction to PostgreSQL precision.
function comparableInstant(instant: string) {
  const [time, fraction = ""] = instant.replace(/(?:Z|\+00:00)$/, "").split(".");
  return (time.length === 16 ? time + ":00" : time) + fraction.padEnd(6, "0");
}

export const saleDraftSchema = z
  .strictObject({
    name: z.string().trim().pipe(saleNameSchema),
    scope: saleScopeSchema,
    percentage: z.number().int().min(1).max(99),
    startsAt: saleInstantSchema.nullable(),
    endsAt: saleInstantSchema.nullable(),
    excludedProductIds: z.array(priceIdSchema).transform((ids) => [...new Set(ids)]),
  })
  .refine(
    (sale) => sale.scope.kind === "category" || sale.excludedProductIds.length === 0,
    "Only category sales may exclude products",
  )
  .refine(
    (sale) =>
      !sale.startsAt ||
      !sale.endsAt ||
      comparableInstant(sale.endsAt) > comparableInstant(sale.startsAt),
    "Sale must end after it starts",
  );
export type SaleDraft = z.infer<typeof saleDraftSchema>;

export const saleStatusSchema = z.enum(["scheduled", "active", "ended", "stopped"]);

export const saleRecordSchema = saleDraftSchema.safeExtend({
  id: priceIdSchema,
  revision: z.number().int().positive(),
  startsAt: saleInstantSchema,
  createdAt: saleInstantSchema,
  stoppedAt: saleInstantSchema.nullable(),
  status: saleStatusSchema,
  createdBy: priceIdSchema.optional(),
  updatedBy: priceIdSchema.optional(),
  updatedAt: saleInstantSchema.optional(),
});
export type SaleRecord = z.infer<typeof saleRecordSchema>;

const count = z.number().int().nonnegative();
export const salePreviewSchema = z.strictObject({
  pricingRevision: pricingRevisionSchema,
  evaluatedAt: saleInstantSchema,
  membershipProductCount: count,
  purchasableProductCount: count,
  discountedVariantCount: count,
  excludedProductCount: count,
  betterSaleVariantCount: count,
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
  total: count,
  products: z.array(
    z.strictObject({
      productId: priceIdSchema,
      name: z.string(),
      excluded: z.boolean(),
      before: z.array(variantPriceSchema),
      after: z.array(variantPriceSchema),
    }),
  ),
});
export type SalePreview = z.infer<typeof salePreviewSchema>;
