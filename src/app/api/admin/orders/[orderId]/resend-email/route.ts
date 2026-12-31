// app/api/admin/orders/[orderId]/resend-email/route.ts
// Resends a specific transactional email for an order.
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { z } from "zod";

import { env } from "@/config/env";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { requireAdminApi } from "@/lib/auth/session";
import { OrderEmailService } from "@/services/order-email-service";
import { hasStoredOrderPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/order-pricing";
import {
  hasConfirmedReceipt,
  readOrderFinancialEvidence,
} from "@/Modules/Orders/Source/Features/OrderStatus/financial-evidence";
import { OrderAccessTokenService } from "@/services/order-access-token-service";
import { RefundNotificationService } from "@/services/refund-notification-service";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { logError } from "@/lib/utils/log";
import { AdminShippingRepository } from "@/repositories/admin-shipping-repo";
import {
  buildAdminShippingMailInput,
  shippingMailSnapshotSchema,
} from "@/lib/shipping/admin/group-notifications";

const paramsSchema = z.object({ orderId: z.string().uuid() });

const bodySchema = z.object({
  emailType: z.enum([
    "order_confirmation",
    "pickup_instructions",
    "label_created",
    "in_transit",
    "delivered",
    "refund_notification",
  ]),
});

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ orderId: string }> },
) {
  const requestId = getRequestIdFromHeaders(request.headers);
  const { orderId } = await params;

  try {
    const session = await requireAdminApi();

    const paramsParsed = paramsSchema.safeParse({ orderId });
    if (!paramsParsed.success) {
      return NextResponse.json(
        { error: "Invalid order ID", requestId },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid payload", requestId },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const { emailType } = parsed.data;

    const admin = createSupabaseAdminClient();
    const accessTokenService = new OrderAccessTokenService(admin);

    // Load order with items and shipping
    const { data: order, error: orderError } = await admin
      .from("orders")
      .select(
        `
        *,
        profiles!user_id(email),
        items:order_items(
          product_name, brand, model, category, variant_sku, size_label,
          quantity, unit_price, line_total, product_id, variant_id, pricing_snapshot,
          product:products(name, category, images:product_images(url, is_primary, sort_order)),
          variant:product_variants(sku)
        ),
        shippingAddress:order_shipping(*)
        `,
      )
      .eq("id", orderId)
      .maybeSingle();

    if (orderError) {
      throw orderError;
    }
    if (!order) {
      return NextResponse.json(
        { error: "Order not found", requestId },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (["label_created", "in_transit", "delivered"].includes(emailType)) {
      const root = order.ships_with_order_id ?? order.id;
      const { data: attempt, error: attemptError } = await admin
        .from("admin_shipping_label_attempts")
        .select("mail_snapshot")
        .eq("order_id", root)
        .eq("state", "succeeded")
        .maybeSingle();
      if (attemptError) throw attemptError;
      if (attempt?.mail_snapshot) {
        await new AdminShippingRepository(admin).readGroup(order.id, session.user.id);
        const snapshot = shippingMailSnapshotSchema.parse(attempt.mail_snapshot);
        const kind =
          emailType === "in_transit"
            ? "shipping_update"
            : emailType === "delivered"
              ? "delivery_confirmation"
              : "label_created";
        const { data: notification, error: notificationError } = await admin
          .from("checkout_notification_outbox")
          .select("id")
          .eq("event_key", "shipping:" + snapshot.transactionId + ":" + kind)
          .maybeSingle();
        if (notificationError) throw notificationError;
        if (!notification)
          return NextResponse.json(
            { error: "This shipping milestone has not been recorded.", requestId },
            { status: 409, headers: { "Cache-Control": "no-store" } },
          );
        const group = await buildAdminShippingMailInput(admin, snapshot);
        const input = {
          ...snapshot,
          ...group,
          orderUrl:
            group.shippingTogether.orderLinks.find(
              (link) => link.orderId === snapshot.primaryOrderId,
            )?.url ?? null,
        };
        const mail = new OrderEmailService(admin, order.tenant_id, notification.id);
        if (emailType === "label_created") await mail.sendOrderLabelCreated(input);
        else if (emailType === "in_transit") await mail.sendOrderInTransit(input);
        else await mail.sendOrderDelivered(input);
        return NextResponse.json(
          { success: true, requestId },
          { headers: { "Cache-Control": "no-store" } },
        );
      }
    }
    const recipientEmail = order.profiles?.email ?? order.guest_email ?? null;

    if (!recipientEmail) {
      return NextResponse.json(
        { error: "No recipient email on file for this order", requestId },
        { status: 422, headers: { "Cache-Control": "no-store" } },
      );
    }

    const tenantId = order.tenant_id ?? null;
    if (emailType === "order_confirmation" && order.items?.some(hasStoredOrderPrice)) {
      const evidence = await readOrderFinancialEvidence(order, admin);
      if (!hasConfirmedReceipt(evidence.order, evidence.financial)) {
        return NextResponse.json(
          {
            error: "Payment confirmation is required to resend this receipt.",
            requestId,
          },
          {
            status: evidence.financial.source === "unavailable" ? 503 : 409,
            headers: { "Cache-Control": "no-store" },
          },
        );
      }
    }
    const emailService = new OrderEmailService(admin, tenantId);
    const refundNotifications = new RefundNotificationService(admin);

    const shippingRaw = order.shippingAddress;
    const shippingAddr = Array.isArray(shippingRaw) ? shippingRaw[0] : shippingRaw;
    let guestOrderUrl: string | null = null;

    if (!order.user_id && order.guest_email) {
      const { token } = await accessTokenService.createToken({ orderId: order.id });
      guestOrderUrl = `${env.NEXT_PUBLIC_SITE_URL}/order-status/${order.id}?token=${encodeURIComponent(token)}`;
    }

    switch (emailType) {
      case "order_confirmation": {
        await emailService.sendOrderConfirmationFromDetailed({
          to: recipientEmail,
          order: {
            orderId: order.id,
            orderUrl: guestOrderUrl,
            createdAt: order.created_at ?? new Date().toISOString(),
            fulfillment: (order.fulfillment as "ship" | "pickup") ?? "ship",
            currency: "USD",
            subtotal: Number(order.subtotal ?? 0),
            tax: Number(order.tax_amount ?? 0),
            shipping: Number(order.shipping ?? 0),
            total: Number(order.total ?? 0),
            shippingAddress: shippingAddr
              ? {
                  name: shippingAddr.name ?? null,
                  line1: shippingAddr.line1 ?? null,
                  line2: shippingAddr.line2 ?? null,
                  city: shippingAddr.city ?? null,
                  state: shippingAddr.state ?? null,
                  postalCode: shippingAddr.postal_code ?? null,
                  country: shippingAddr.country ?? null,
                }
              : null,
          },
          itemsDetailed: order.items ?? [],
        });
        break;
      }
      case "pickup_instructions": {
        await emailService.sendPickupInstructions({
          to: recipientEmail,
          orderId: order.id,
        });
        break;
      }
      case "label_created": {
        await emailService.sendOrderLabelCreated({
          to: recipientEmail,
          orderId: order.id,
          carrier: order.shipping_carrier ?? null,
          trackingNumber: order.tracking_number ?? null,
          orderUrl: guestOrderUrl,
        });
        break;
      }
      case "in_transit": {
        await emailService.sendOrderInTransit({
          to: recipientEmail,
          orderId: order.id,
          carrier: order.shipping_carrier ?? null,
          trackingNumber: order.tracking_number ?? null,
          orderUrl: guestOrderUrl,
        });
        break;
      }
      case "delivered": {
        await emailService.sendOrderDelivered({
          to: recipientEmail,
          orderId: order.id,
          carrier: order.shipping_carrier ?? null,
          trackingNumber: order.tracking_number ?? null,
          orderUrl: guestOrderUrl,
        });
        break;
      }
      case "refund_notification": {
        const latestRefund = await refundNotifications.getLatestRefundNotification(
          order.id,
        );
        const refundAmountCents =
          latestRefund?.refundAmountCents ??
          Math.max(0, Math.round(Number(order.refund_amount ?? 0)));

        if (refundAmountCents <= 0) {
          return NextResponse.json(
            {
              error: "This order does not have a refundable email amount to resend",
              requestId,
            },
            { status: 422, headers: { "Cache-Control": "no-store" } },
          );
        }

        await emailService.sendOrderRefunded({
          to: recipientEmail,
          orderId: order.id,
          refundAmount: refundAmountCents,
          orderUrl: guestOrderUrl,
        });
        break;
      }
    }

    return NextResponse.json(
      { success: true, requestId },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    logError(error, {
      layer: "api",
      requestId,
      route: `/api/admin/orders/${orderId}/resend-email`,
    });
    return NextResponse.json(
      { error: "Failed to resend email", requestId },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
