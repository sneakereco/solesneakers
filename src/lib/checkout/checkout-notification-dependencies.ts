import type {
  DrainDependencies,
  MailDelivery,
} from "@/Modules/Checkout/Source/Features/Recovery/notification-drain";
import { CheckoutDependencyLeaseRepository } from "@/Modules/Checkout/Source/Features/Recovery/dependency-lease";
import { z } from "zod";

import { env } from "@/config/env";
import { RESELLER_ORDER_NOTIFICATION_EMAIL } from "@/config/constants/mail";
import type {
  CheckoutNotification,
  CheckoutNotificationWorkerDependencies,
} from "@/lib/checkout/checkout-notification-worker";
import type { AdminSupabaseClient } from "@/lib/supabase/service-role";
import { OrderEventsRepository } from "@/repositories/order-events-repo";
import { OrderAccessTokenService } from "@/services/order-access-token-service";
import { OrderEmailService } from "@/services/order-email-service";
import { RefundNotificationService } from "@/services/refund-notification-service";
import type { Json } from "@/types/db/database.types";
import {
  buildAdminShippingMailInput,
  shippingMailSnapshotSchema,
} from "@/lib/shipping/admin/group-notifications";

const notificationsSchema = z.array(
  z.object({
    id: z.string().uuid(),
    orderId: z.string().uuid(),
    kind: z.enum([
      "order_confirmation",
      "reseller_order_placed",
      "pickup_instructions",
      "refund_confirmation",
      "label_created",
      "shipping_update",
      "delivery_confirmation",
    ]),
    payload: z.unknown(),
  }),
);

const refundPayloadSchema = z.object({
  refundAmountCents: z.number().int().positive(),
});

const shippingPayloadSchema = z.object({
  trackingNumber: z.string().min(1),
  carrier: z.string().nullable(),
  trackingUrl: z.string().nullable(),
  shippingTogether: shippingMailSnapshotSchema.optional(),
});

async function wasNotificationSent(
  admin: AdminSupabaseClient,
  notification: CheckoutNotification,
): Promise<boolean> {
  // A previous attempt may have sent successfully but failed to finish the queue row.
  const { data: sent, error } = await admin
    .from("email_audit_log")
    .select("id")
    .eq("notification_id", notification.id)
    .eq("delivery_status", "sent")
    .limit(1)
    .maybeSingle();
  if (error) {
    throw error;
  }
  return Boolean(sent);
}

async function sendShippingUpdate(
  admin: AdminSupabaseClient,
  notification: CheckoutNotification,
  delivery?: MailDelivery,
) {
  const payload = shippingPayloadSchema.parse(notification.payload);
  const order = await loadDetailedOrder(admin, notification.orderId);
  let recipient = order.profiles?.email ?? order.guest_email ?? null;
  let shippingTogether;
  let orderUrl: string | null = null;
  if (payload.shippingTogether) {
    if (payload.shippingTogether.primaryOrderId !== notification.orderId)
      throw new Error("shipping_snapshot_order_mismatch");
    const captured = payload.shippingTogether;
    const group = await buildAdminShippingMailInput(admin, captured);
    recipient = group.to;
    shippingTogether = group.shippingTogether;
    orderUrl =
      group.shippingTogether.orderLinks.find((link) => link.orderId === order.id)?.url ??
      null;
  }
  if (!recipient) {
    throw new Error("shipping_notification_recipient_missing");
  }
  if (!payload.shippingTogether && !order.user_id && order.guest_email) {
    const { token } = await new OrderAccessTokenService(admin).createToken({
      orderId: order.id,
    });
    orderUrl = `${env.NEXT_PUBLIC_SITE_URL}/order-status/${order.id}?token=${encodeURIComponent(token)}`;
  }
  const email = new OrderEmailService(
    admin,
    order.tenant_id,
    notification.id,
    ...(delivery ? [delivery] : []),
  );
  const input = {
    ...payload,
    ...(payload.shippingTogether
      ? {
          trackingNumber: payload.shippingTogether.trackingNumber,
          carrier: payload.shippingTogether.carrier,
          trackingUrl: payload.shippingTogether.trackingUrl,
        }
      : {}),
    to: recipient,
    orderId: order.id,
    orderUrl,
    shippingTogether,
  };
  if (notification.kind === "label_created") {
    await email.sendOrderLabelCreated(input);
  } else if (notification.kind === "shipping_update") {
    await email.sendOrderInTransit(input);
  } else {
    await email.sendOrderDelivered(input);
  }
}

async function loadDetailedOrder(admin: AdminSupabaseClient, orderId: string) {
  // The nested relation is intentionally kept in one query so the email is a
  // snapshot of the same persisted order that the webhook authorized.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await (admin as any)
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

  if (error) {
    throw error;
  }
  if (!data) {
    throw new Error("checkout_notification_order_not_found");
  }
  return data;
}

async function sendOrderConfirmation(
  admin: AdminSupabaseClient,
  notification: CheckoutNotification,
  delivery?: MailDelivery,
): Promise<void> {
  const order = await loadDetailedOrder(admin, notification.orderId);
  const recipient = order.profiles?.email ?? order.guest_email ?? null;
  if (!recipient) {
    throw new Error("checkout_notification_recipient_missing");
  }

  let orderUrl: string | null = null;
  if (!order.user_id && order.guest_email) {
    const { token } = await new OrderAccessTokenService(admin).createToken({
      orderId: order.id,
    });
    orderUrl = `${env.NEXT_PUBLIC_SITE_URL}/order-status/${order.id}?token=${encodeURIComponent(token)}`;
  }

  const shippingRaw = order.shippingAddress;
  const shippingAddress = Array.isArray(shippingRaw) ? shippingRaw[0] : shippingRaw;
  await new OrderEmailService(
    admin,
    order.tenant_id,
    notification.id,
    ...(delivery ? [delivery] : []),
  ).sendOrderConfirmationFromDetailed({
    to: recipient,
    order: {
      orderId: order.id,
      createdAt: order.created_at ?? new Date().toISOString(),
      fulfillment: order.fulfillment === "pickup" ? "pickup" : "ship",
      currency: order.currency ?? "USD",
      subtotal: Number(order.subtotal ?? 0),
      tax: Number(order.tax_amount ?? 0),
      shipping: Number(order.shipping ?? 0),
      total: Number(order.total ?? 0),
      shippingAddress: shippingAddress
        ? {
            name: shippingAddress.name ?? null,
            line1: shippingAddress.line1 ?? null,
            line2: shippingAddress.line2 ?? null,
            city: shippingAddress.city ?? null,
            state: shippingAddress.state ?? null,
            postalCode: shippingAddress.postal_code ?? null,
            country: shippingAddress.country ?? null,
          }
        : null,
      orderUrl,
    },
    itemsDetailed: order.items ?? [],
  });

  await new OrderEventsRepository(admin).insertEvent({
    orderId: order.id,
    type: "order_confirmation_sent",
    message: "Square order confirmation sent",
  });
}

async function sendResellerOrderPlaced(
  admin: AdminSupabaseClient,
  notification: CheckoutNotification,
  delivery?: MailDelivery,
): Promise<void> {
  const order = await loadDetailedOrder(admin, notification.orderId);
  await new OrderEmailService(
    admin,
    order.tenant_id,
    notification.id,
    ...(delivery ? [delivery] : []),
  ).sendResellerOrderPlacedFromDetailed({
    to: RESELLER_ORDER_NOTIFICATION_EMAIL,
    order: {
      orderId: order.id,
      fulfillment: order.fulfillment === "pickup" ? "pickup" : "ship",
      customerEmail: order.profiles?.email ?? order.guest_email ?? null,
      subtotal: Number(order.subtotal ?? 0),
      tax: Number(order.tax_amount ?? 0),
      shipping: Number(order.shipping ?? 0),
      total: Number(order.total ?? 0),
    },
    itemsDetailed: order.items ?? [],
  });
}

async function sendPickupInstructions(
  admin: AdminSupabaseClient,
  notification: CheckoutNotification,
  delivery?: MailDelivery,
): Promise<void> {
  const order = await loadDetailedOrder(admin, notification.orderId);
  const recipient = order.profiles?.email ?? order.guest_email ?? null;
  if (!recipient) {
    throw new Error("checkout_notification_recipient_missing");
  }

  let orderUrl: string | null = null;
  if (!order.user_id && order.guest_email) {
    const { token } = await new OrderAccessTokenService(admin).createToken({
      orderId: order.id,
    });
    orderUrl = `${env.NEXT_PUBLIC_SITE_URL}/order-status/${order.id}?token=${encodeURIComponent(token)}`;
  }

  await new OrderEmailService(
    admin,
    order.tenant_id,
    notification.id,
    ...(delivery ? [delivery] : []),
  ).sendPickupInstructions({
    to: recipient,
    orderId: order.id,
    orderUrl,
  });
}

async function sendRefundConfirmation(
  admin: AdminSupabaseClient,
  notification: CheckoutNotification,
  delivery?: MailDelivery,
): Promise<void> {
  const payload = refundPayloadSchema.parse(notification.payload);
  const order = await loadDetailedOrder(admin, notification.orderId);
  const sender = delivery
    ? new RefundNotificationService(admin, notification.id, delivery)
    : new RefundNotificationService(admin);
  const result = await sender.sendRefundNotification({
    order,
    refundAmountCents: payload.refundAmountCents,
    cumulativeRefundCents: Math.max(0, Math.round(Number(order.refund_amount ?? 0))),
    skipIfAlreadySent: true,
  });
  if (delivery && result.status !== "sent" && result.status !== "skipped_duplicate")
    throw Error("refund_recipient_unavailable");
}

async function deliver(
  admin: AdminSupabaseClient,
  notification: CheckoutNotification,
  delivery?: MailDelivery,
) {
  if (await wasNotificationSent(admin, notification)) return;
  switch (notification.kind) {
    case "order_confirmation":
      return sendOrderConfirmation(admin, notification, delivery);
    case "reseller_order_placed":
      return sendResellerOrderPlaced(admin, notification, delivery);
    case "pickup_instructions":
      return sendPickupInstructions(admin, notification, delivery);
    case "refund_confirmation":
      return sendRefundConfirmation(admin, notification, delivery);
    default:
      return sendShippingUpdate(admin, notification, delivery);
  }
}

export function createCheckoutMailDrainDependencies(
  admin: AdminSupabaseClient,
  orderId?: string,
): DrainDependencies {
  const leases = new CheckoutDependencyLeaseRepository(admin);
  return {
    acquireDependencyLease: (i) => leases.acquireDependencyLease(i),
    releaseDependencyLease: (t) => leases.releaseDependencyLease(t),
    async claim(n) {
      const { data, error } = await admin.rpc("claim_checkout_mail", {
        p_limit: n,
        p_order_id: orderId,
      });
      if (error) throw error;
      return z
        .array(notificationsSchema.element.extend({ leaseToken: z.guid() }))
        .parse(data)
        .map((row) => ({ ...row, payload: row.payload as Json }));
    },
    async beginHandoff(n) {
      const { data, error } = await admin.rpc("begin_checkout_mail_handoff", {
        p_id: n.id,
        p_token: n.leaseToken,
      });
      if (error) throw error;
      return data === true;
    },
    async finish(n, outcome, refusal) {
      const { data, error } = await admin.rpc("finish_checkout_mail_disposition", {
        p_id: n.id,
        p_token: n.leaseToken,
        p_outcome: outcome,
        ...(refusal ? { p_reply: refusal.reply, p_phase: refusal.phase } : {}),
      });
      if (error) throw error;
      return z.enum(["sent", "failed", "review"]).nullable().parse(data);
    },
    send: (n, signal, begin) => deliver(admin, n, { signal, begin }),
    async remaining() {
      let query = admin
        .from("checkout_notification_outbox")
        .select("id", { head: true, count: "exact" })
        .neq("status", "sent");
      if (orderId) query = query.eq("order_id", orderId);
      const { error, count } = await query;
      if (error || count === null) throw error ?? Error("missing_mail_count");
      return count;
    },
  };
}
export function createCheckoutNotificationDependencies(
  admin: AdminSupabaseClient,
  orderId?: string,
): CheckoutNotificationWorkerDependencies {
  return {
    claim: async (limit) => {
      const { data, error } = await admin.rpc("claim_checkout_notifications_v2", {
        p_limit: limit,
        ...(orderId ? { p_order_id: orderId } : {}),
      });
      if (error) {
        throw error;
      }
      return notificationsSchema.parse(data).map((notification) => ({
        ...notification,
        payload: notification.payload as Json,
      }));
    },
    send: (n) => deliver(admin, n),
    markSent: async (id) => {
      const { data, error } = await admin.rpc("finish_checkout_notification", {
        p_notification_id: id,
        p_succeeded: true,
      });
      if (error || !data) {
        throw error ?? new Error("checkout_notification_finish_failed");
      }
    },
    markFailed: async (id) => {
      const { data, error } = await admin.rpc("finish_checkout_notification", {
        p_notification_id: id,
        p_succeeded: false,
      });
      if (error || !data) {
        throw error ?? new Error("checkout_notification_retry_failed");
      }
    },
  };
}
