import { withRequestDeadline } from "@/lib/http/request-deadline";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import { storePriceSelectionSchema } from "@/lib/validation/storefront";
import { resolvePrices } from "@/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices";
import { logError } from "@/lib/utils/log";

const headers = { "Cache-Control": "no-store" };
export async function POST(request: Request) {
  const selection = storePriceSelectionSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!selection.success)
    return Response.json({ error: "Invalid price selection" }, { status: 400, headers });
  try {
    const batch = await withRequestDeadline(
      (signal) => resolvePrices(createSupabasePublicClient(), selection.data, signal),
      request.signal,
    );
    return Response.json(batch, { headers });
  } catch (error) {
    logError(error, { layer: "api", route: "/api/store/prices" });
    return Response.json(
      { error: "Current prices are unavailable." },
      { status: 503, headers },
    );
  }
}
