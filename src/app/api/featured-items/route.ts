// app/api/featured-items/route.ts
import { minimumProductPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-summary";
import { NextResponse } from "next/server";

import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { FeaturedItemsService } from "@/services/featured-items-service";
import { withRequestDeadline } from "@/lib/http/request-deadline";
import { resolvePrices } from "@/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices";
import type { PriceBatch } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import { logError } from "@/lib/utils/log";

const headers = { "Cache-Control": "no-store" };
export const dynamic = "force-dynamic";

export async function GET(request?: Request) {
  try {
    // This endpoint exposes only the curated public projection below. Using the
    // server client keeps storefront reads independent of visitor table grants.
    const supabase = createSupabaseAdminClient();
    const service = new FeaturedItemsService(supabase);

    return await withRequestDeadline(async (signal) => {
      const items = (await service.getFeaturedItems()).filter(
        (item) =>
          item.product.category !== "specialty" &&
          item.product.variants?.some((v) => v.stock > 0),
      );
      const ids = [...new Set(items.map((i) => i.product.id))];
      const batches: PriceBatch[] = [];
      for (let i = 0; i < ids.length; i += 100)
        batches.push(
          await resolvePrices(supabase, { productIds: ids.slice(i, i + 100) }, signal),
        );
      const prices = new Map(
        batches.flatMap((b) => b.prices).map((p) => [p.variantId, p]),
      );
      const featured = items.map(({ product, sort_order }) => {
        const eligible = (product.variants ?? [])
          .filter((v) => v.stock > 0)
          .map((v) => {
            const price = prices.get(v.id);
            if (!price || price.productId !== product.id)
              throw Error("Incomplete featured pricing");
            return price;
          });
        const { pricing, priceVaries } = minimumProductPrice(eligible);
        if (!pricing) throw Error("Incomplete featured pricing");
        return {
          id: product.id,
          name: product.name,
          brand: product.brand,
          model: product.model,
          titleDisplay: product.name,
          category: product.category,
          primaryImage: product.images?.[0]?.url ?? null,
          minPrice: pricing.unitPriceCents,
          pricing,
          priceVaries,
          sortOrder: sort_order,
          variants:
            product.variants?.map((v) => ({ size: v.size, stock: v.stock })) ?? [],
        };
      });
      const earliest =
        batches
          .filter((b) => b.nextChangeAt)
          .sort((a, b) => Date.parse(a.nextChangeAt!) - Date.parse(b.nextChangeAt!))[0] ??
        batches[0];
      const priceClock = earliest
        ? { evaluatedAt: earliest.evaluatedAt, nextChangeAt: earliest.nextChangeAt }
        : null;
      return NextResponse.json({ featured, priceClock }, { headers });
    }, request?.signal);
  } catch (error) {
    logError(error, { layer: "api", endpoint: "GET /api/featured-items" });
    return NextResponse.json(
      { error: "Failed to fetch featured items" },
      { status: 503, headers },
    );
  }
}
