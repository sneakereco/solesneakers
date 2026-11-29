import {
  readSaleMutation,
  SaleCommandError,
} from "@/Modules/Pricing/Source/Features/ManageSales/manage-sales";
import { saleRoute } from "@/Modules/Pricing/Source/Features/ManageSales/sale-http";

export function GET(
  request: Request,
  { params }: { params: Promise<{ mutationId: string }> },
): Promise<Response> {
  return saleRoute(request, async (db, actorId, signal) => {
    const { mutationId } = await params;
    const sale = await readSaleMutation(db, { mutationId, actorId }, signal);
    if (!sale) throw new SaleCommandError("not_found", 404);
    return sale;
  });
}
