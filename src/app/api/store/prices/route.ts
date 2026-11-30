import { withRequestDeadline } from "@/lib/http/request-deadline";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import { storePriceSelectionSchema } from "@/lib/validation/storefront";
import {
  productOfferMediaType,
  resolvePrices,
  resolveProductOffer,
} from "@/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices";
import { logError } from "@/lib/utils/log";

const headers = { "Cache-Control": "no-store" };
export async function POST(request: Request) {
  const selection = storePriceSelectionSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!selection.success)
    return Response.json({ error: "Invalid price selection" }, { status: 400, headers });
  const detail = request.headers.get("Accept") === productOfferMediaType;
  const productId =
    "productIds" in selection.data && selection.data.productIds.length === 1
      ? selection.data.productIds[0]
      : undefined;
  if (detail && !productId)
    return Response.json(
      { error: "Expected one product for a detail offer" },
      { status: 400, headers },
    );
  try {
    const batch = await withRequestDeadline(
      async (signal) =>
        detail && productId
          ? resolveProductOffer(createSupabasePublicClient(), productId, signal)
          : resolvePrices(createSupabasePublicClient(), selection.data, signal),
      request.signal,
    );
    return Response.json(batch, {
      headers: detail ? { ...headers, "Content-Type": productOfferMediaType } : headers,
    });
  } catch (error) {
    logError(error, { layer: "api", route: "/api/store/prices" });
    return Response.json(
      { error: "Current prices are unavailable." },
      { status: 503, headers },
    );
  }
}
