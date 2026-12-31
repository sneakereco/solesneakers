import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { requireAdminApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { AdminShippingRepository } from "@/repositories/admin-shipping-repo";
import { ShippoService } from "@/services/shipping-label-service";
import {
  purchaseAdminLabel,
  recoverAdminLabel,
} from "@/lib/shipping/admin/label-purchase";
import { shippingErrorResponse, shippingNoStore } from "@/lib/shipping/admin/http";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { scheduleCheckoutNotifications } from "@/lib/checkout/checkout-notification-scheduler";
import { formatShippingIssues } from "@/lib/shipping/admin/provider-errors";

export const dynamic = "force-dynamic";
const payload = z
  .object({
    orderId: z.uuid(),
    shipmentId: z.string().min(1).max(128),
    rateId: z.string().min(1).max(128),
    quoteId: z.uuid(),
    expectedRevision: z.number().int().nonnegative(),
  })
  .strict();
const dependencies = async () => ({
  repository: new AdminShippingRepository(await createSupabaseAdminClient()),
  provider: new ShippoService(),
});
export async function POST(request: NextRequest) {
  const requestId = getRequestIdFromHeaders(request.headers);
  try {
    const session = await requireAdminApi();
    const parsed = payload.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      return NextResponse.json(
        { error: "Invalid payload. Request fresh shipping rates.", requestId },
        { status: 400, headers: shippingNoStore },
      );
    const attempt = await purchaseAdminLabel(
      { ...parsed.data, actorId: session.user.id },
      await dependencies(),
    );
    const evidence = attempt.evidence;
    if (attempt.state !== "succeeded") {
      const code =
        attempt.state === "failed"
          ? "shipping_label_rejected"
          : attempt.state === "purchased"
            ? "shipping_label_purchased_without_tracking"
            : "shipping_label_outcome_unknown";
      return NextResponse.json(
        {
          success: false,
          attempt,
          code,
          requestId,
          issues: evidence?.issues ?? [],
          error:
            attempt.state === "failed"
              ? (evidence?.issues.length ? formatShippingIssues(evidence.issues) : "") ||
                "The provider declined this label. Request fresh rates before trying again."
              : "This label purchase requires review. Check its saved purchase status before continuing.",
        },
        { status: attempt.state === "failed" ? 422 : 202, headers: shippingNoStore },
      );
    }
    scheduleCheckoutNotifications(parsed.data.orderId);
    return NextResponse.json(
      {
        success: true,
        attempt,
        label: { label_url: evidence?.labelUrl, pdf_url: evidence?.labelUrl },
        trackingCode: evidence?.trackingNumber,
        trackingUrl: evidence?.trackingUrl,
        carrier: evidence?.carrier,
        cost: evidence?.costCents,
        message: "Label purchased. Customer notification queued.",
      },
      { headers: shippingNoStore },
    );
  } catch (error) {
    return shippingErrorResponse(error, requestId);
  }
}
export async function GET(request: NextRequest) {
  const requestId = getRequestIdFromHeaders(request.headers);
  try {
    const session = await requireAdminApi();
    const params = new URL(request.url).searchParams;
    const parsed = z
      .object({
        orderId: z.uuid(),
        transactionId: z
          .string()
          .regex(/^[A-Za-z0-9_-]{1,128}$/)
          .optional(),
      })
      .safeParse({
        orderId: params.get("orderId"),
        transactionId: params.get("transactionId") ?? undefined,
      });
    if (!parsed.success)
      return NextResponse.json(
        { error: "Invalid shipping reference", requestId },
        { status: 400, headers: shippingNoStore },
      );
    const attempt = await recoverAdminLabel(
      { ...parsed.data, actorId: session.user.id },
      await dependencies(),
    );
    if (attempt?.state === "succeeded")
      scheduleCheckoutNotifications(parsed.data.orderId);
    return NextResponse.json({ attempt }, { headers: shippingNoStore });
  } catch (error) {
    return shippingErrorResponse(error, requestId);
  }
}
