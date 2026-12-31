import "server-only";
import { z } from "zod";
import { env } from "@/config/env";
import type { ShippingMailSnapshot } from "./contracts";
import type { OrderTrackingEmailBase } from "@/types/domain/email";
import { safeShippingEmailUrl } from "@/lib/email/orders/utils";
import type { AdminSupabaseClient } from "@/lib/supabase/service-role";
import { OrderAccessTokenService } from "@/services/order-access-token-service";
export const shippingMailSnapshotSchema = z
  .object({
    primaryOrderId: z.uuid(),
    orderIds: z.array(z.uuid()).min(1),
    recipientEmail: z.email(),
    transactionId: z.string().min(1),
    trackingNumber: z.string().min(1),
    carrier: z.string().nullable(),
    trackingUrl: z.string().nullable(),
  })
  .refine(
    (value) =>
      value.orderIds.includes(value.primaryOrderId) &&
      new Set(value.orderIds).size === value.orderIds.length,
  );
export async function buildShippingGroupMailInput(
  snapshot: ShippingMailSnapshot,
  deps: {
    readOwner(orderId: string): Promise<{ userId: string | null; email: string | null }>;
    createGuestLink(orderId: string): Promise<string>;
  },
): Promise<{
  to: string;
  orderId: string;
  shippingTogether: NonNullable<OrderTrackingEmailBase["shippingTogether"]>;
}> {
  const captured = shippingMailSnapshotSchema.parse(snapshot);
  const orderLinks = await Promise.all(
    captured.orderIds.map(async (orderId) => {
      const owner = await deps.readOwner(orderId);
      let url: string | null = null;
      if (
        owner.email?.trim().toLowerCase() === captured.recipientEmail.trim().toLowerCase()
      ) {
        url = safeShippingEmailUrl(
          owner.userId
            ? env.NEXT_PUBLIC_SITE_URL + "/order-status/" + orderId
            : await deps.createGuestLink(orderId),
        );
      }
      return { orderId, url };
    }),
  );
  return {
    to: captured.recipientEmail,
    orderId: captured.primaryOrderId,
    shippingTogether: { orderIds: [...captured.orderIds], orderLinks },
  };
}
export function buildAdminShippingMailInput(
  admin: AdminSupabaseClient,
  snapshot: ShippingMailSnapshot,
) {
  const captured = shippingMailSnapshotSchema.parse(snapshot);
  return buildShippingGroupMailInput(captured, {
    readOwner: async (orderId) => {
      const { data, error } = await admin
        .from("orders")
        .select("user_id,guest_email,profiles!user_id(email)")
        .eq("id", orderId)
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("shipping_notification_order_missing");
      return { userId: data.user_id, email: data.profiles?.email ?? data.guest_email };
    },
    createGuestLink: async (orderId) => {
      const result = await new OrderAccessTokenService(admin).createShippingToken({
        orderId,
        recipientEmail: captured.recipientEmail,
      });
      return result
        ? env.NEXT_PUBLIC_SITE_URL +
            "/order-status/" +
            orderId +
            "?token=" +
            encodeURIComponent(result.token)
        : "";
    },
  });
}
