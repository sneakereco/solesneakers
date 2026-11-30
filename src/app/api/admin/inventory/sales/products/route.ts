import { z } from "zod";
import { saleRoute } from "@/Modules/Pricing/Source/Features/ManageSales/sale-http";

const query = z.strictObject({
  category: z.enum(["sneakers", "clothing", "accessories", "electronics"]),
  q: z.string().trim().max(200).default(""),
  page: z.coerce.number().int().min(1).max(2147483647).default(1),
});

export function GET(request: Request) {
  return saleRoute(request, async (db, _actor, signal) => {
    const { category, q, page } = query.parse(
      Object.fromEntries(new URL(request.url).searchParams),
    );
    const { data, error } = await db
      .rpc("search_inventory_discount_products", {
        p_category: category,
        p_query: q,
        p_page: page,
      })
      .abortSignal(signal);
    if (error) throw error;
    return data;
  });
}
