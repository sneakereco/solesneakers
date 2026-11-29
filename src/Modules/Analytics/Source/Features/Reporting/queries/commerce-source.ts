import "server-only";
import { z } from "zod";
import type { ReportRequest, Rate, MoneyValue } from "../../ReportContract/types";

const providerRows = z.object({
  columns: z.array(z.string()),
  results: z.array(z.array(z.unknown())),
  hasMore: z.literal(false),
});
export function rows(
  raw: unknown,
  expected: readonly string[],
  max: number,
): Record<string, unknown>[] {
  const { columns, results } = providerRows.parse(raw);
  if (
    results.length > max ||
    columns.length !== expected.length ||
    new Set(columns).size !== expected.length ||
    expected.some((k) => !columns.includes(k)) ||
    results.some((row) => row.length !== columns.length)
  )
    throw new RangeError("Invalid or truncated report columns.");
  return results.map((row) => Object.fromEntries(columns.map((k, i) => [k, row[i]])));
}
export function integer(raw: unknown): number {
  if (
    typeof raw !== "number" &&
    (typeof raw !== "string" || !/^-?(0|[1-9]\d*)$/.test(raw))
  )
    throw new RangeError("Expected integer aggregate.");
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new RangeError("Unsafe integer aggregate.");
  return n;
}
/** SQL explicitly returns canonical decimal text for exact money projections.
 * A JSON number may have already rounded before this boundary can inspect it. */
export function decimalText(raw: unknown, signed = false): number {
  if (typeof raw !== "string") throw new RangeError("Expected a decimal-text aggregate.");
  const n = signed ? integer(raw) : count(raw);
  if (String(n) !== raw) throw new RangeError("Invalid decimal-text aggregate.");
  return n;
}
export function count(raw: unknown): number {
  const n = integer(raw);
  if (n < 0) throw new RangeError("Negative count.");
  return n;
}
export function rate(numerator: number | null, denominator: number | null): Rate {
  if (numerator !== null && denominator !== null && numerator > denominator)
    throw new RangeError("Invalid rate denominator.");
  return {
    numerator,
    denominator,
    value: numerator !== null && denominator ? numerator / denominator : null,
  };
}

export function observedCommerceMoney(
  value: MoneyValue,
  commerceAvailable: boolean,
  recorded: boolean,
): MoneyValue {
  if (commerceAvailable) return value;
  return { ...value, cents: recorded ? value.cents : null, complete: false };
}

export const reportInput = z.object({
  activatedAt: z.iso.datetime({ offset: true }),
  request: z.custom<ReportRequest>((r) => !!r && typeof r === "object" && "range" in r),
  summary: z.unknown(),
  comparison: z.unknown().optional(),
  series: z.unknown().optional(),
  comparisonSeries: z.unknown().optional(),
});
export function attribution(row: Record<string, unknown>) {
  const eligibleOrders = count(row.eligible_orders),
    attributedOrders = count(row.attributed_orders);
  if (attributedOrders > eligibleOrders)
    throw new RangeError("Invalid attribution denominator.");
  return { eligibleOrders, attributedOrders };
}
export function hasComparison(input: z.infer<typeof reportInput>) {
  return (
    input.request.compare &&
    Date.parse(input.activatedAt) < Date.parse(input.request.range.comparisonEndExclusive)
  );
}
