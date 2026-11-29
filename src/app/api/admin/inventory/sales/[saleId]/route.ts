import {
  changeSaleSchema,
  saveSale,
  stopSale,
} from "@/Modules/Pricing/Source/Features/ManageSales/manage-sales";
import {
  readSaleJson,
  saleRoute,
} from "@/Modules/Pricing/Source/Features/ManageSales/sale-http";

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
