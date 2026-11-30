import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db/database.types";
import {
  priceBatchSchema,
  priceIdSchema,
  priceSelectionSchema,
  type PriceBatch,
  type PriceSelection,
} from "./price-contract";

export async function resolvePrices(
  db: Pick<SupabaseClient<Database>, "rpc">,
  selection: PriceSelection,
  signal?: AbortSignal,
): Promise<PriceBatch> {
  const selected = priceSelectionSchema.parse(selection);
  const query = db.rpc("resolve_current_prices", { p_selection: selected });
  const { data, error } = await (signal ? query.abortSignal(signal) : query);
  if (error) throw new Error("Current pricing is unavailable", { cause: error });
  return readSelectedPriceBatch(selected, data);
}

// Used on both sides of the HTTP boundary. A valid JSON shape alone does not
// establish that the result belongs to the requested product/variant selection.
export function readSelectedPriceBatch(
  selected: PriceSelection,
  data: unknown,
): PriceBatch {
  const batch = priceBatchSchema.parse(data);
  const byProduct = "productIds" in selected;
  const requested = new Set(byProduct ? selected.productIds : selected.variantIds);
  const found = new Set<string>();
  const seenVariants = new Set<string>();
  for (const row of batch.prices) {
    const id = byProduct ? row.productId : row.variantId;
    if (!requested.has(id) || seenVariants.has(row.variantId))
      throw new Error("Unexpected price identity");
    seenVariants.add(row.variantId);
    found.add(id);
  }
  if (found.size !== requested.size) throw new Error("Incomplete price selection");
  return batch;
}
export const productOfferMediaType = "application/vnd.solesneakers.product-offer+json";
const productOfferSchema = z.strictObject({
  batch: priceBatchSchema,
  availableVariantIds: z.array(priceIdSchema),
});
export type ProductOffer = z.infer<typeof productOfferSchema>;

export function readProductOffer(productId: string, data: unknown): ProductOffer {
  const offer = productOfferSchema.parse(data);
  const batch = readSelectedPriceBatch({ productIds: [productId] }, offer.batch);
  const priced = new Set(batch.prices.map((row) => row.variantId));
  if (
    new Set(offer.availableVariantIds).size !== offer.availableVariantIds.length ||
    offer.availableVariantIds.some((id) => !priced.has(id))
  )
    throw Error("Unexpected product availability");
  return offer;
}

export async function resolveProductOffer(
  db: Pick<SupabaseClient<Database>, "rpc">,
  productId: string,
  signal: AbortSignal,
): Promise<ProductOffer> {
  const { data, error } = await db
    .rpc("resolve_store_product_offer", { p_product_id: productId })
    .abortSignal(signal);
  if (error) throw Error("Current product offer unavailable", { cause: error });
  return readProductOffer(productId, data);
}
