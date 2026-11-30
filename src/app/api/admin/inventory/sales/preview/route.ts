import {
  previewSale,
  salePreviewRequestSchema,
} from "@/Modules/Pricing/Source/Features/ManageSales/manage-sales";
import {
  readSaleJson,
  saleRoute,
} from "@/Modules/Pricing/Source/Features/ManageSales/sale-http";

export function POST(request: Request): Promise<Response> {
  return saleRoute(request, async (db, _actorId, signal) => {
    const { draft, ...options } = salePreviewRequestSchema.parse(
      await readSaleJson(request),
    );
    return previewSale(db, draft, options, signal);
  });
}
