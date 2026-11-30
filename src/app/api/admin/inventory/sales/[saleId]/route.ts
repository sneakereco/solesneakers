import {
  changeSaleSchema,
  saveSale,
  stopSale,
  SaleCommandError,
} from "@/Modules/Pricing/Source/Features/ManageSales/manage-sales";
import {
  readSaleJson,
  saleRoute,
} from "@/Modules/Pricing/Source/Features/ManageSales/sale-http";
import { priceIdSchema } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";

export function GET(
  request: Request,
  { params }: { params: Promise<{ saleId: string }> },
) {
  return saleRoute(request, async (db, _actor, signal) => {
    const saleId = priceIdSchema.parse((await params).saleId);
    const { data, error } = await db
      .rpc("read_inventory_discount_sale", { p_sale_id: saleId })
      .abortSignal(signal);
    if (error) throw error;
    if (!data) throw new SaleCommandError("not_found", 404);
    return data;
  });
}

export function PATCH(
  request: Request,
  { params }: { params: Promise<{ saleId: string }> },
): Promise<Response> {
  return saleRoute(request, async (db, actorId, signal) => {
    const { saleId } = await params;
    const input = changeSaleSchema.parse(await readSaleJson(request));
    if (input.action === "stop") {
      const { mutationId, expectedRevision } = input;
      return stopSale(db, { actorId, saleId, mutationId, expectedRevision }, signal);
    }
    const { action: _action, ...update } = input;
    return saveSale(db, { ...update, actorId, saleId }, signal);
  });
}
