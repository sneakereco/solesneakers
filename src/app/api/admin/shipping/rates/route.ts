import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import {
  AdminShippingRepository,
  adminShippingContextSchema,
} from "@/repositories/admin-shipping-repo";
import { ShippingCarriersRepository } from "@/repositories/shipping-carriers-repo";
import { ShippoService } from "@/services/shipping-label-service";
import { parseStoredCarrierSelection } from "@/lib/shipping/carriers";
import { requestReviewedRates } from "@/lib/shipping/admin/address-commands";
import { validateAdminLabelAddress } from "@/lib/shipping/admin/address-validation";
import { shippingErrorResponse, shippingNoStore } from "@/lib/shipping/admin/http";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { env } from "@/config/env";

export const dynamic = "force-dynamic";
const payload = z
  .object({
    orderId: z.uuid(),
    weight: z.number().positive(),
    length: z.number().positive(),
    width: z.number().positive(),
    height: z.number().positive(),
    recipient: z.unknown().optional(),
    reviewedContext: adminShippingContextSchema,
  })
  .strict();
export async function POST(request: NextRequest) {
  const requestId = getRequestIdFromHeaders(request.headers);
  try {
    const session = await requireAdminApi();
    const parsed = payload.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return NextResponse.json(
        { error: "Invalid payload", requestId },
        { status: 400, headers: shippingNoStore },
      );
    const db = await createSupabaseAdminClient();
    const carriers = await new ShippingCarriersRepository(db).get();
    const { orderId, weight, length, width, height } = parsed.data;
    const { quote, rates } = await requestReviewedRates(
      {
        orderId,
        actorId: session.user.id,
        reviewedContext: parsed.data.reviewedContext,
        parcel: { weight, length, width, height },
      },
      {
        repository: new AdminShippingRepository(db),
        shippo: new ShippoService(),
        enabledCarriers: parseStoredCarrierSelection(carriers?.enabled_carriers),
        validate: (address, side) =>
          validateAdminLabelAddress(address, side, {
            token: env.SHIPPO_API_TOKEN,
            fetcher: fetch,
          }),
      },
    );
    return NextResponse.json(
      {
        shipment: {
          id: quote.shipmentId,
          rates: rates.map((rate) => ({
            ...rate,
            delivery_days: rate.estimated_delivery_days,
          })),
          quoteId: quote.id,
          revision: quote.context.revision,
          expiresAt: quote.expiresAt,
        },
      },
      { headers: shippingNoStore },
    );
  } catch (error) {
    return shippingErrorResponse(error, requestId);
  }
}
