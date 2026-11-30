import type { TypedSupabaseClient } from "@/lib/supabase/server";
import type { OrderStatusResponse } from "@/types/domain/checkout";
import { z } from "zod";
import {
  hasStoredOrderPrice,
  readReceiptPricing,
} from "@/Modules/Pricing/Source/Features/ResolvePrices/order-pricing";
type PurchasedLine = NonNullable<OrderStatusResponse["purchasedLines"]>[number];

const rowSchema = z.object({
  id: z.uuid(),
  order_id: z.uuid(),
  product_id: z.uuid(),
  variant_id: z.uuid(),
  quantity: z.number().int().positive(),
});

type ReceiptAccess = {
  orderId: string;
  authorizedAccess: {
    orderId: string;
    status: string;
    financialReview: boolean;
  } | null;
};

async function readRows(
  { orderId, authorizedAccess }: ReceiptAccess,
  client: TypedSupabaseClient,
) {
  try {
    if (
      !z.uuid().safeParse(orderId).success ||
      authorizedAccess?.orderId !== orderId ||
      authorizedAccess.financialReview ||
      !["paid", "shipped"].includes(authorizedAccess.status)
    )
      return null;
    const { data, count, error } = await client
      .from("order_items")
      .select(
        "id, order_id, product_id, variant_id, product_name, quantity, unit_price, line_total, pricing_snapshot",
        { count: "exact" },
      )
      .eq("order_id", orderId);
    if (
      error ||
      !Array.isArray(data) ||
      !count ||
      data.length !== count ||
      data.some((row) => row.order_id !== orderId) ||
      new Set(data.map((row) => row.id)).size !== count
    )
      return null;
    return data;
  } catch {
    return null;
  }
}

function purchasedLines(
  data: Awaited<ReturnType<typeof readRows>>,
): readonly PurchasedLine[] | null {
  if (!data) return null;
  const pairs = new Set<string>();
  const result: PurchasedLine[] = [];
  for (const raw of data) {
    const row = rowSchema.safeParse(raw);
    if (!row.success) return null;
    const { product_id: productId, variant_id: variantId, quantity } = row.data;
    const pair = productId + "/" + variantId;
    if (pairs.has(pair)) return null;
    pairs.add(pair);
    result.push({ productId, variantId, quantity });
  }
  return result;
}

export async function readPurchasedLines(
  access: ReceiptAccess,
  client: TypedSupabaseClient,
) {
  return purchasedLines(await readRows(access, client));
}

export async function readPurchaseReceipt(
  access: ReceiptAccess,
  client: TypedSupabaseClient,
  subtotal: number,
) {
  const rows = await readRows(access, client);
  return {
    purchasedLines: purchasedLines(rows),
    pricing: rows?.some(hasStoredOrderPrice)
      ? readReceiptPricing(rows, subtotal)
      : undefined,
  };
}
