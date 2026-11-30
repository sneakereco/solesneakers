import { cookies } from "next/headers";
import { z } from "zod";
import { security } from "@/config/security";
import { AuthError, requireAdminApi, type ServerSession } from "@/lib/auth/session";
import { verifyAdminSessionToken } from "@/lib/http/admin-session";
import { withRequestDeadline } from "@/lib/http/request-deadline";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  createSupabaseAdminClient,
  type AdminSupabaseClient,
} from "@/lib/supabase/service-role";
import { logError } from "@/lib/utils/log";
import { SaleCommandError } from "./manage-sales";

const commandErrors = {
  invalid_sale: "Check the sale's products, exclusions, and schedule.",
  mutation_conflict: "This request ID was already used. Refresh the sale and try again.",
  not_found: "Sale or mutation not found.",
  pricing_revision_changed: "Pricing changed. Refresh the preview before saving.",
  sale_revision_changed: "This sale changed. Refresh it and try again.",
  sale_inactive: "This sale has already ended or stopped.",
} as const;

async function requireSaleAdmin(signal: AbortSignal): Promise<ServerSession> {
  const session = await requireAdminApi();
  const { user } = session;
  const cookie = (await cookies()).get(security.proxy.adminSession.cookieName)?.value;
  if (!cookie || (await verifyAdminSessionToken(cookie))?.sub !== user.id)
    throw new AuthError("Forbidden", 403);

  const client = await createSupabaseServerClient(signal);
  const { data, error } = await client.auth.getClaims();
  if (signal.aborted) throw signal.reason;
  if (error) throw error;
  if (data?.claims.sub !== user.id || data.claims.aal !== "aal2")
    throw new AuthError("MFA required", 403);
  return session;
}

export async function readSaleJson(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new SaleCommandError("invalid_sale", 422);
  }
}

export async function saleRoute(
  request: Request,
  action: (
    db: AdminSupabaseClient,
    actorId: string,
    signal: AbortSignal,
    session: ServerSession,
  ) => Promise<unknown>,
  successStatus = 200,
): Promise<Response> {
  const requestId = getRequestIdFromHeaders(request.headers);
  const headers = { "Cache-Control": "private, no-store", "x-request-id": requestId };
  try {
    const data = await withRequestDeadline(async (signal) => {
      const session = await requireSaleAdmin(signal);
      return action(createSupabaseAdminClient(), session.user.id, signal, session);
    }, request.signal);
    return Response.json(data, { headers, status: successStatus });
  } catch (error) {
    if (error instanceof AuthError)
      return Response.json(
        { error: error.status === 401 ? "Unauthorized" : "Forbidden", requestId },
        { headers, status: error.status },
      );
    if (error instanceof SaleCommandError)
      return Response.json(
        { error: commandErrors[error.code], code: error.code, requestId },
        { headers, status: error.status },
      );
    if (error instanceof z.ZodError)
      return Response.json(
        { error: "Check the sale request.", code: "invalid_sale", requestId },
        { headers, status: 422 },
      );
    const status = error instanceof Error && error.name === "TimeoutError" ? 504 : 503;
    logError(error, { layer: "api", event: "admin_error", requestId, status });
    return Response.json(
      { error: "Inventory sales are temporarily unavailable.", requestId },
      { headers, status },
    );
  }
}
