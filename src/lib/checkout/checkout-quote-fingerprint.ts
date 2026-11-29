import type { CheckoutReservationItem } from "@/repositories/checkout-reservation-repo";
import { createHash } from "node:crypto";

import type {
  CheckoutQuoteRequest,
  CheckoutTotals,
} from "@/lib/checkout/checkout-request";

export type ExactCheckoutQuoteInput = {
  items: Array<{
    variantId: string;
    quantity: number;
    unitPriceCents: number;
    pricing?: CheckoutReservationItem["pricing"];
  }>;
  fulfillment: CheckoutQuoteRequest["fulfillment"];
  shippingAddress: CheckoutQuoteRequest["shippingAddress"];
  totals: CheckoutTotals;
};

export function createCheckoutQuoteFingerprint(input: ExactCheckoutQuoteInput): string {
  const canonical = {
    fulfillment: input.fulfillment,
    shippingAddress: input.shippingAddress,
    items: [...input.items]
      .sort((a, b) => a.variantId.localeCompare(b.variantId))
      .map(({ variantId, quantity, unitPriceCents, pricing }) => ({
        // Preserve the exact historical digest for a pre-snapshot order.
        variantId,
        quantity,
        unitPriceCents,
        ...(pricing
          ? {
              regularUnitCents: pricing.regularUnitCents,
              savingsUnitCents: pricing.savingsUnitCents,
              saleId: pricing.appliedSale?.id ?? null,
              saleRevision: pricing.appliedSale?.revision ?? null,
            }
          : {}),
      })),
    totals: input.totals,
  };

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
