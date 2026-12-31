// src/lib/email/orders/delivered.ts
import { renderEmailLayout } from "@/lib/email/template";
import type { OrderDeliveredEmailInput } from "@/types/domain/email";
import {
  buildEmailFooterText,
  buildOrderStatusContentHtml,
  buildOrderUrl,
  buildTrackingPanelText,
  brandLine,
  shippingTogetherText,
} from "@/lib/email/orders/utils";

export const buildOrderDeliveredEmail = (input: OrderDeliveredEmailInput) => {
  const orderShort = input.orderId.slice(0, 8).toUpperCase();
  const orderUrl = buildOrderUrl(input.orderUrl);
  const buttonUrl = input.trackingUrl ?? orderUrl;

  const contentHtml = buildOrderStatusContentHtml({
    order: input,
    orderShort,
    eyebrow: "Delivered",
    heading: "Delivered",
    message:
      input.shippingTogether && input.shippingTogether.orderIds.length > 1
        ? "These orders were delivered together in one package."
        : `Order #${orderShort} has arrived.`,
    buttonUrl,
    buttonLabel: "View tracking",
  });

  const html = renderEmailLayout({
    title: "Order Delivered",
    preheader: `Order #${orderShort} was delivered.`,
    contentHtml,
  });

  const lines = [
    brandLine(),
    `Order #${orderShort}`,
    input.shippingTogether && input.shippingTogether.orderIds.length > 1
      ? "These orders were delivered together in one package."
      : "Your order was delivered.",
    buildTrackingPanelText(input),
    shippingTogetherText(input),
    "",
    `View your order: ${orderUrl}`,
    buildEmailFooterText(),
  ].filter(Boolean);

  return { html, text: lines.join("\n") };
};
