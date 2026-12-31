import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { AdminShippingRepository } from "@/repositories/admin-shipping-repo";
import {
  listShippingCandidates,
  attachShippingCompanion,
  restoreShippingCompanion,
} from "@/lib/shipping/admin/group-commands";
import { shippingErrorResponse, shippingNoStore } from "@/lib/shipping/admin/http";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
export const dynamic = "force-dynamic";
const mutation = z.object({
  orderId: z.uuid(),
  expectedRevision: z.number().int().nonnegative(),
});
export async function GET(request: NextRequest) {
  const requestId = getRequestIdFromHeaders(request.headers);
  try {
    const session = await requireAdminApi(),
      params = new URL(request.url).searchParams;
    const parsed = z
      .object({
        orderId: z.uuid(),
        query: z.string().trim().max(64),
        page: z.coerce.number().int().min(1).max(100),
      })
      .safeParse({
        orderId: params.get("orderId"),
        query: params.get("query") ?? "",
        page: params.get("page") ?? 1,
      });
    if (!parsed.success)
      return NextResponse.json(
        { error: "Invalid shipping search", requestId },
        { status: 400, headers: shippingNoStore },
      );
    const repository = new AdminShippingRepository(await createSupabaseAdminClient());
    const group = await repository.readGroup(parsed.data.orderId, session.user.id);
    const candidates =
      group.primaryOrderId === parsed.data.orderId &&
      group.orderIds.length === 1 &&
      !group.attention.length
        ? await listShippingCandidates(
            { ...parsed.data, actorId: session.user.id },
            repository,
          )
        : { orders: [], hasMore: false, ambiguous: false };
    return NextResponse.json({ group, ...candidates }, { headers: shippingNoStore });
  } catch (error) {
    return shippingErrorResponse(error, requestId);
  }
}
async function mutate(request: NextRequest, restore: boolean) {
  const requestId = getRequestIdFromHeaders(request.headers);
  try {
    const session = await requireAdminApi();
    const schema = restore
      ? mutation.strict()
      : mutation.extend({ primaryOrderId: z.uuid() }).strict();
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return NextResponse.json(
        {
          error: "Select an eligible order and refresh its shipping details.",
          requestId,
        },
        { status: 400, headers: shippingNoStore },
      );
    const repository = new AdminShippingRepository(await createSupabaseAdminClient());
    const input = { ...parsed.data, actorId: session.user.id };
    const group = restore
      ? await restoreShippingCompanion(input, repository)
      : await attachShippingCompanion(
          {
            ...input,
            primaryOrderId: mutation
              .extend({ primaryOrderId: z.uuid() })
              .parse(parsed.data).primaryOrderId,
          },
          repository,
        );
    return NextResponse.json({ group }, { headers: shippingNoStore });
  } catch (error) {
    return shippingErrorResponse(error, requestId);
  }
}
export const POST = (request: NextRequest) => mutate(request, false);
export const DELETE = (request: NextRequest) => mutate(request, true);
