import {
  createSaleSchema,
  listSales,
  saleListQuerySchema,
  saveSale,
  SaleCommandError,
} from "@/Modules/Pricing/Source/Features/ManageSales/manage-sales";
import {
  readSaleJson,
  saleRoute,
} from "@/Modules/Pricing/Source/Features/ManageSales/sale-http";

export function GET(request: Request): Promise<Response> {
  return saleRoute(request, async (db, _actorId, signal) => {
    const query = new URL(request.url).searchParams;
    const options = Object.fromEntries(query);
    if (Object.keys(options).length !== query.size)
      throw new SaleCommandError("invalid_sale", 422);
    return listSales(db, saleListQuerySchema.parse(options), signal);
  });
}

export function POST(request: Request): Promise<Response> {
  return saleRoute(
    request,
    async (db, actorId, signal) => {
      const input = createSaleSchema.parse(await readSaleJson(request));
      return saveSale(db, { ...input, actorId }, signal);
    },
    201,
  );
}
