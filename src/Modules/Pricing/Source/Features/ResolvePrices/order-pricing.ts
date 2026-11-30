import { z } from "zod";
import { variantPriceSchema, type VariantPrice } from "./price-contract";
import { summarizeMerchandise } from "./price-summary";

const storedPriceSchema = variantPriceSchema.safeExtend({ version: z.literal(1) });
type HistoricalLine = { quantity: number; unitPriceCents: number; pricing: unknown };

function readLine(line: HistoricalLine): VariantPrice | null {
  if (line.pricing === null || line.pricing === undefined) return null;
  const { version, ...price } = storedPriceSchema.parse(line.pricing);
  if (version !== 1 || price.unitPriceCents !== line.unitPriceCents)
    throw new Error("Order pricing snapshot disagrees with charged unit price");
  return price;
}

function summarize(lines: readonly { quantity: number; price: VariantPrice | null }[]) {
  const accepted = lines.flatMap(({ quantity, price }) =>
    price ? [{ quantity, price }] : [],
  );
  if (!accepted.length) return null;
  const merchandise = summarizeMerchandise(accepted);
  return accepted.length === lines.length ? merchandise : null;
}

export function readOrderPricing(lines: readonly HistoricalLine[]) {
  const parsed = lines.map((line) => ({
    quantity: line.quantity,
    price: readLine(line),
  }));
  const merchandise = summarize(parsed);
  return merchandise
    ? { merchandise, lines: parsed.flatMap(({ price }) => (price ? [price] : [])) }
    : null;
}

type StoredOrderLine = {
  product_id?: string | null;
  variant_id?: string | null;
  product_name?: string | null;
  quantity?: number | null;
  unit_price?: number | null;
  line_total?: number | null;
  pricing_snapshot?: unknown;
};

function cents(amount: number | null | undefined) {
  const value = Math.round((amount ?? NaN) * 100);
  if (!Number.isSafeInteger(value) || value < 0 || value / 100 !== amount)
    throw new Error("Invalid monetary amount on historical order");
  return value;
}

export function hasStoredOrderPrice(row: StoredOrderLine) {
  return row.pricing_snapshot !== null && row.pricing_snapshot !== undefined;
}

export function readStoredLinePrice(row: StoredOrderLine) {
  if (!hasStoredOrderPrice(row)) return null;
  const quantity = row.quantity ?? 0;
  const unitPriceCents = cents(row.unit_price);
  const price = readLine({ pricing: row.pricing_snapshot, quantity, unitPriceCents });
  if (
    !price ||
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    !Number.isSafeInteger(price.regularUnitCents * quantity) ||
    quantity * unitPriceCents !== cents(row.line_total) ||
    (row.product_id !== null &&
      row.product_id !== undefined &&
      price.productId !== row.product_id) ||
    (row.variant_id !== null &&
      row.variant_id !== undefined &&
      price.variantId !== row.variant_id)
  )
    throw new Error("Order pricing snapshot disagrees with stored line");
  return price;
}

export function readReceiptPricing(rows: readonly StoredOrderLine[], subtotal: number) {
  const lines = rows.map((row) => ({
    title: row.product_name ?? "Item",
    quantity: row.quantity ?? 0,
    price: readStoredLinePrice(row),
  }));
  const merchandise = summarize(lines);
  if (lines.some((line) => line.price !== null)) {
    const charged = rows.reduce((sum, row) => sum + cents(row.line_total), 0);
    if (!Number.isSafeInteger(charged) || charged !== cents(subtotal))
      throw new Error("Order pricing snapshot disagrees with merchandise subtotal");
  }
  return { lines, merchandise };
}

export type ReceiptPricing = ReturnType<typeof readReceiptPricing>;

export function saleDescription(price: VariantPrice | null | undefined) {
  if (!price?.appliedSale) return null;
  const money = (amount: number) => "$" + (amount / 100).toFixed(2);
  return `${price.appliedSale.name} (${price.appliedSale.percentage}% off) · Regular ${money(price.regularUnitCents)}, savings ${money(price.savingsUnitCents)}, net ${money(price.unitPriceCents)} each`;
}
