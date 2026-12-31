import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import {
  AdminShippingRepository,
  adminShippingContextSchema,
} from "@/repositories/admin-shipping-repo";
import { saveReviewedAddress } from "@/lib/shipping/admin/address-commands";
import { validateAdminLabelAddress } from "@/lib/shipping/admin/address-validation";
import { shippingErrorResponse, shippingNoStore } from "@/lib/shipping/admin/http";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { env } from "@/config/env";

export const dynamic = "force-dynamic";
const payload = z
  .object({
    orderId: z.uuid(),
    expectedRevision: z.number().int().nonnegative(),
    address: z.record(z.string(), z.unknown()),
    affectedOrderIds: z.array(z.uuid()).min(1),
    reviewedContext: adminShippingContextSchema,
  })
  .strict();
export async function GET(request: NextRequest) {
  const requestId = getRequestIdFromHeaders(request.headers);
  try {
    const session = await requireAdminApi();
    const orderId = z.uuid().safeParse(new URL(request.url).searchParams.get("orderId"));
    if (!orderId.success)
      return NextResponse.json(
        { error: "Invalid order", requestId },
        { status: 400, headers: shippingNoStore },
      );
    const repository = new AdminShippingRepository(await createSupabaseAdminClient());
    return NextResponse.json(
      { context: await repository.readContext(orderId.data, session.user.id) },
      { headers: shippingNoStore },
    );
  } catch (error) {
    return shippingErrorResponse(error, requestId);
  }
}
export async function PATCH(request: NextRequest) {
  const requestId = getRequestIdFromHeaders(request.headers);
  try {
    const session = await requireAdminApi();
    const parsed = payload.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return NextResponse.json(
        { error: "Invalid payload", requestId },
        { status: 400, headers: shippingNoStore },
      );
    const repository = new AdminShippingRepository(await createSupabaseAdminClient());
    const context = await saveReviewedAddress(
      { ...parsed.data, actorId: session.user.id },
      {
        repository,
        validate: (address, side) =>
          validateAdminLabelAddress(address, side, {
            token: env.SHIPPO_API_TOKEN,
            fetcher: fetch,
          }),
      },
    );
    return NextResponse.json({ context }, { headers: shippingNoStore });
  } catch (error) {
    return shippingErrorResponse(error, requestId);
  }
}
