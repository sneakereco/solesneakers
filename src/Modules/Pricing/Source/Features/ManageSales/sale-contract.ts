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

export const saleDraftSchema = z
  .strictObject({
    name: z.string().trim().pipe(saleNameSchema),
    scope: saleScopeSchema,
    percentage: z.number().int().min(1).max(99),
    startsAt: utcInstantSchema.nullable(),
    endsAt: utcInstantSchema.nullable(),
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
      Date.parse(sale.endsAt) > Date.parse(sale.startsAt),
    "Sale must end after it starts",
  );
export type SaleDraft = z.infer<typeof saleDraftSchema>;

export const saleRecordSchema = saleDraftSchema.safeExtend({
  id: priceIdSchema,
  revision: z.number().int().positive(),
  startsAt: utcInstantSchema,
  createdAt: utcInstantSchema,
  stoppedAt: utcInstantSchema.nullable(),
  status: z.enum(["scheduled", "active", "ended", "stopped"]),
});
export type SaleRecord = z.infer<typeof saleRecordSchema>;

const count = z.number().int().nonnegative();
export const salePreviewSchema = z.strictObject({
  pricingRevision: pricingRevisionSchema,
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
