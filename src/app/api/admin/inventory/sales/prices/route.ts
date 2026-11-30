import { z } from "zod";
import { ensureTenantId } from "@/lib/auth/tenant";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { priceIdSchema } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import {
  readSaleJson,
  saleRoute,
} from "@/Modules/Pricing/Source/Features/ManageSales/sale-http";

const selection = z.strictObject({ productIds: z.array(priceIdSchema).min(1).max(100) });

export function POST(request: Request) {
  return saleRoute(request, async (db, _actor, signal, session) => {
    const { productIds } = selection.parse(await readSaleJson(request));
    const tenant = await ensureTenantId(
      session,
      await createSupabaseServerClient(signal),
    );
    const { data, error } = await db
      .rpc("resolve_inventory_discount_prices", {
        p_owner: tenant,
        p_product_ids: productIds,
      })
      .abortSignal(signal);
    if (error) throw error;
    return data;
  });
}
