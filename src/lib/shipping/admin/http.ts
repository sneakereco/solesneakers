import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth/session";
import { AdminShippingError } from "@/repositories/admin-shipping-repo";
import { AdminShippingReviewError, AdminShippingProviderError } from "./address-commands";
import { logError } from "@/lib/utils/log";

export const shippingNoStore = { "Cache-Control": "no-store" };
const messages: Record<string, string> = {
  shipping_group_changed:
    "Shipping details changed. Refresh the queue and select the order again.",
  shipping_group_frozen:
    "Label purchase has started for this package. Its shipping links cannot be changed.",
  shipping_group_not_ready:
    "An included order needs payment, address or label review. Repair its shipping link before purchasing.",
  shipping_destination_mismatch:
    "These orders must have the same customer email, recipient and complete address, including unit.",
  shipping_recovery_mismatch:
    "This Shippo transaction does not match this label attempt. Check its adminlabel reference and transaction ID.",
  shipping_context_changed:
    "Shipping details changed. Reload the order and request fresh rates.",
  shipping_quote_stale:
    "These rates are no longer current. Reload the order and request fresh rates.",
  shipping_order_not_ready:
    "This order cannot create a label. Review its payment, label, and shipping status.",
  shipping_carriers_disabled:
    "No carriers enabled. Enable a carrier in shipping settings.",
  shipping_rates_unavailable:
    "No rates available for enabled carriers. Review the package and carrier settings.",
  shipping_address_not_square_synced:
    "The shipping address has not been synchronized from Square.",
  shipping_forbidden: "You do not have access to this shipping order.",
};
export function shippingErrorResponse(error: unknown, requestId: string) {
  if (error instanceof AdminShippingProviderError)
    return NextResponse.json(
      {
        error: error.issues.map((issue) => issue.message).join(" "),
        code: error.code,
        issues: error.issues,
        requestId,
      },
      { status: error.status, headers: shippingNoStore },
    );
  if (error instanceof AuthError)
    return NextResponse.json(
      { error: error.message, requestId },
      { status: error.status, headers: shippingNoStore },
    );
  if (error instanceof AdminShippingReviewError)
    return NextResponse.json(
      {
        error: error.issues
          .map(
            (issue) =>
              (issue.side === "sender" ? "Shipping origin: " : "Recipient: ") +
              issue.message,
          )
          .join(" "),
        code: error.code,
        issues: error.issues,
        suggestedAddress: error.suggestedAddress,
        addressSide: error.issues[0]?.side,
        requestId,
      },
      { status: error.status, headers: shippingNoStore },
    );
  if (error instanceof AdminShippingError)
    return NextResponse.json(
      {
        error:
          messages[error.code] ??
          "Shipping could not be completed. Reload the order and review its shipping status.",
        code: error.code,
        requestId,
      },
      { status: error.status, headers: shippingNoStore },
    );
  logError(new Error("Admin shipping operation failed"), { layer: "api", requestId });
  return NextResponse.json(
    {
      error: "Shipping service is temporarily unavailable. Please try again shortly.",
      requestId,
    },
    { status: 503, headers: shippingNoStore },
  );
}
