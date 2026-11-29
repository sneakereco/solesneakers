import { z } from "zod";
import {
  variantPriceSchema,
  type VariantPrice,
} from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import { observeServerSession } from "@/lib/auth/session";
import {
  createSupabaseAdminClient,
  type AdminSupabaseClient,
} from "@/lib/supabase/service-role";
import { OrderAccessTokenService } from "@/services/order-access-token-service";
import {
  classifyOriginalHold,
  readOriginalHold,
} from "@/Modules/Checkout/Source/Features/Preparation/read-original-hold";
import type { ValidationOrder } from "./validation-contract";

const storedOrderLine = z.strictObject({
  product_id: z.uuid(),
  variant_id: z.uuid(),
  quantity: z.number().int().positive(),
  unit_price: z.number().nonnegative(),
  line_total: z.number().nonnegative(),
  pricing_snapshot: variantPriceSchema.safeExtend({ version: z.literal(1) }).nullable(),
});

async function readAcceptedPrices(
  client: AdminSupabaseClient,
  orderId: string,
  holds: Map<string, { quantity: number }>,
) {
  const { data, error } = await client
    .from("order_items")
    .select("product_id,variant_id,quantity,unit_price,line_total,pricing_snapshot")
    .eq("order_id", orderId)
    .in("variant_id", [...holds.keys()]);
  if (error) throw error;
  const prices = new Map<string, VariantPrice>();
  for (const line of z.array(storedOrderLine).parse(data)) {
    const unitPriceCents = Math.round(line.unit_price * 100);
    const priceEvidence = line.pricing_snapshot;
    const { version, ...snapshot } = priceEvidence ?? {};
    const price = variantPriceSchema.parse(
      version === 1
        ? snapshot
        : {
            productId: line.product_id,
            variantId: line.variant_id,
            regularUnitCents: unitPriceCents,
            unitPriceCents,
            savingsUnitCents: 0,
            appliedSale: null,
          },
    );
    if (
      price.productId !== line.product_id ||
      price.variantId !== line.variant_id ||
      price.unitPriceCents !== unitPriceCents ||
      !Number.isSafeInteger(unitPriceCents * line.quantity) ||
      unitPriceCents * line.quantity !== Math.round(line.line_total * 100) ||
      line.quantity !== holds.get(line.variant_id)?.quantity ||
      prices.has(price.variantId)
    )
      throw new Error("Invalid accepted cart pricing");
    prices.set(price.variantId, price);
  }
  if (prices.size !== holds.size) throw new Error("Incomplete accepted cart pricing");
  return prices;
}

// These quantities are scoped to one already-prepared order. They are never free inventory.
export async function readOwnHolds(reference: ValidationOrder) {
  const session = await observeServerSession();
  const client = createSupabaseAdminClient();
  const order = await readOriginalHold(client, reference.orderId);
  const held = new Map<
    string,
    { quantity: number; recovery: boolean; pricing?: VariantPrice }
  >();
  if (!order) return held;
  const authorized =
    order.user_id !== null
      ? session?.user.id === order.user_id
      : !session &&
        !!reference.guestAccessToken &&
        (await new OrderAccessTokenService(client).validateToken({
          orderId: reference.orderId,
          token: reference.guestAccessToken,
        }));
  if (!authorized) return held;
  const active = !!(await classifyOriginalHold(client, order));
  for (const h of order.inventory_reservations) {
    const previous = held.get(h.variant_id);
    held.set(h.variant_id, {
      quantity: (previous?.quantity ?? 0) + (active ? h.quantity : 0),
      recovery: !active,
    });
  }
  if (active) {
    const prices = await readAcceptedPrices(client, reference.orderId, held);
    for (const [variantId, hold] of held) hold.pricing = prices.get(variantId);
  }
  return held;
}
