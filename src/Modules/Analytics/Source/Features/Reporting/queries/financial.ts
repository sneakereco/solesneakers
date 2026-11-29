import "server-only";
import { TZDate } from "@date-fns/tz";

import type { DatasetScope } from "../../CommerceFacts/contract";
import { moneyValue } from "../../ReportContract/money";
import {
  REPORT_FILTER_VALUES,
  REPORT_TIMEZONE,
  type SalesData,
  type ReportRequest,
  type TimeBucket,
  type PaymentsData,
  type SalesPeriod,
  type PaymentsPeriod,
  type PaymentRow,
} from "../../ReportContract/types";
import type { CompiledReportQueries } from "../query-contract";
import {
  attribution,
  integer,
  decimalText,
  count,
  rate,
  rows,
  reportInput,
  hasComparison,
} from "./commerce-source";

import { compileReportQuery } from "../report-query";
const valueBins = [0, 5000, 10000, 25000, 50000, 100000] as const;
const componentFields = {
  gross: "grossMerchandiseCents",
  discount: "discountCents",
  merchandise: "merchandiseCents",
  shipping: "shippingCents",
  tax: "taxCents",
  refund_merch: "merchandiseCents",
  refund_shipping: "shippingCents",
  refund_tax: "taxCents",
} as const;
const seriesFields = [
  "orders",
  "merchandise",
  "merchandise_known",
  "merchandise_missing",
  "refund_merch",
  "refund_merch_known",
  "refund_merch_missing",
];
const salesMetrics = [
  ...Object.keys(componentFields).flatMap((name) => [
    name,
    name + "_known",
    name + "_missing",
  ]),
  "observed_financial_facts",
  "captured",
  "refunded",
  "unallocated",
  "orders",
  "buyers",
  "missing_buyers",
  "order_value",
  "missing_values",
  "middle_sum",
  "middle_count",
  "units",
  "missing_lines",
  "returned",
  "missing_returns",
  "line_cost",
  "returned_cost",
  "known_costs",
  "missing_costs",
  "costed_revenue",
  "profit_line_cost",
  "profit_refund",
  "profit_return_cost",
  "known_profit",
  "missing_profit",
  "covered_orders",
  "lines",
  "covered_lines",
  "fees",
  "known_fees",
  "missing_fees",
  "label_cost",
  "missing_labels",
  ...valueBins.map((_, index) => "bin_" + index),
];
export function compileFinancialQueries(
  request: ReportRequest,
  scope: DatasetScope,
): CompiledReportQueries {
  if (request.report === "payments")
    return {
      queries: {
        summary: compileReportQuery("sole_analytics_payments", request, scope, {
          limit: 7,
        }),
        ...(request.compare
          ? {
              comparison: compileReportQuery("sole_analytics_payments", request, scope, {
                comparison: true,
                limit: 7,
              }),
            }
          : {}),
      },
    };
  if (request.report !== "sales") throw new RangeError("Unknown financial report.");
  return {
    queries: {
      summary: compileReportQuery("sole_analytics_sales", request, scope, { limit: 1 }),
      series: compileReportQuery("sole_analytics_sales_series", request, scope, {
        limit: 2000,
      }),
      ...(request.compare
        ? {
            comparison: compileReportQuery("sole_analytics_sales", request, scope, {
              comparison: true,
              limit: 1,
            }),
            comparisonSeries: compileReportQuery(
              "sole_analytics_sales_series",
              request,
              scope,
              {
                limit: 2000,
                comparison: true,
              },
            ),
          }
        : {}),
    },
  };
}
const salesColumns = ["period", ...salesMetrics, "eligible_orders", "attributed_orders"];
function readSales(raw: Record<string, unknown>) {
  if (typeof raw.period !== "string") throw new RangeError("Invalid report period.");
  const values: Record<string, number> = {};
  for (const key of salesColumns.slice(1)) {
    // Provider decimals are projected as strings. Component inputs, quantities and
    // counts cannot be negative. Signed adjustments may include fee or label credits.
    values[key] =
      key === "eligible_orders" || key === "attributed_orders"
        ? count(raw[key])
        : decimalText(raw[key], key === "fees" || key === "label_cost");
  }
  return { period: raw.period, v: values };
}
const exact = (a: number, b: number, subtract = false) =>
  integer((BigInt(a) + (subtract ? -BigInt(b) : BigInt(b))).toString());
const divide = (numerator: number, n: number) =>
  n
    ? integer(((2n * BigInt(numerator) + BigInt(n)) / (2n * BigInt(n))).toString())
    : null;
const knownMoney = (value: number, known: number, missing: number) =>
  moneyValue(missing && !known ? null : value, missing);
type Totals = Record<string, number>;
function component(v: Totals, key: keyof typeof componentFields) {
  return knownMoney(v[key], v[key + "_known"], v[key + "_missing"]);
}
function net(
  v: Totals,
  key: "merchandise" | "shipping" | "tax",
  deduction: "refund_merch" | "refund_shipping" | "refund_tax",
) {
  return knownMoney(
    exact(v[key], v[deduction], true),
    exact(v[key + "_known"], v[deduction + "_known"]),
    exact(v[key + "_missing"], v[deduction + "_missing"]),
  );
}
export function readSalesBuckets(
  raw: unknown,
  request: ReportRequest,
  comparison: boolean,
  activatedAt: string,
): TimeBucket[] {
  const entries = rows(raw, ["period", ...seriesFields], 2000).map((row) => {
    if (typeof row.period !== "string") throw new RangeError("Invalid sales bucket.");
    return {
      period: row.period,
      v: Object.fromEntries(seriesFields.map((k) => [k, decimalText(row[k])])),
    };
  });
  const byDate = new Map(entries.map((x) => [x.period, x.v]));
  if (byDate.size !== entries.length) throw new RangeError("Duplicate sales bucket.");
  const result = calendarBuckets(
    request,
    comparison,
    (date, startInclusive, endExclusive) => {
      const v = byDate.get(date);
      byDate.delete(date);
      const beforeActivation = Date.parse(endExclusive) <= Date.parse(activatedAt);
      const netMerchandise = v ? net(v, "merchandise", "refund_merch") : moneyValue(0);
      return {
        startInclusive,
        endExclusive,
        confirmedOrders: beforeActivation ? null : (v?.orders ?? 0),
        netMerchandise: beforeActivation ? moneyValue(null) : netMerchandise,
        sessions: null,
        visitors: null,
      };
    },
  );
  if (byDate.size) throw new RangeError("Unexpected provider bucket.");
  return result;
}
export function calendarBuckets<T>(
  request: ReportRequest,
  comparison: boolean,
  map: (period: string, start: string, end: string) => T,
): T[] {
  const r = request.range;
  let cursor = new TZDate(
    comparison ? r.comparisonStartInclusive : r.startInclusive,
    REPORT_TIMEZONE,
  );
  const end = Date.parse(comparison ? r.comparisonEndExclusive : r.endExclusive);
  const result: T[] = [];
  while (cursor.getTime() < end) {
    const anchor = new TZDate(cursor.getTime(), REPORT_TIMEZONE);
    if (request.bucket === "month") anchor.setDate(1);
    if (request.bucket === "week")
      anchor.setDate(anchor.getDate() - ((anchor.getDay() + 6) % 7));
    const date = [
      anchor.getFullYear().toString().padStart(4, "0"),
      String(anchor.getMonth() + 1).padStart(2, "0"),
      String(anchor.getDate()).padStart(2, "0"),
    ].join("-");
    const next = new TZDate(anchor.getTime(), REPORT_TIMEZONE);
    if (request.bucket === "month") next.setMonth(next.getMonth() + 1);
    else next.setDate(next.getDate() + (request.bucket === "week" ? 7 : 1));
    const stop = Math.min(end, next.getTime());
    if (stop <= cursor.getTime() || result.length >= 2000)
      throw new RangeError("Invalid bucket boundaries.");
    result.push(
      map(date, new Date(cursor.getTime()).toISOString(), new Date(stop).toISOString()),
    );
    cursor = new TZDate(stop, REPORT_TIMEZONE);
  }
  return result;
}
export function readSalesPeriod(raw: unknown) {
  const summaries = rows(raw, salesColumns, 1);
  if (summaries.length !== 1) throw new RangeError("Missing sales summary.");
  const { period, v } = readSales(summaries[0]);
  const knownOrders = v.orders - v.missing_values;
  const binnedOrders = valueBins.reduce<number>(
    (total, _, i) => exact(total, v["bin_" + i]),
    0,
  );
  const expectedMiddleCount = knownOrders === 0 ? 0 : knownOrders % 2 === 0 ? 2 : 1;
  if (
    period !== "summary" ||
    v.missing_values > v.orders ||
    v.attributed_orders > v.eligible_orders ||
    v.missing_buyers > v.orders ||
    v.buyers > v.orders - v.missing_buyers ||
    binnedOrders !== knownOrders ||
    v.middle_count !== expectedMiddleCount
  )
    throw new RangeError("Invalid sales denominators.");
  const netShipping = net(v, "shipping", "refund_shipping");
  const cogs = exact(v.line_cost, v.returned_cost, true);
  const profit = exact(
    exact(v.costed_revenue, v.profit_refund, true),
    exact(v.profit_line_cost, v.profit_return_cost, true),
    true,
  );
  const parts = (key: keyof typeof componentFields) => component(v, key);
  const data: SalesPeriod = {
    grossMerchandise: parts("gross"),
    discounts: parts("discount"),
    merchandiseRefunds: parts("refund_merch"),
    shippingCollected: parts("shipping"),
    shippingRefunds: parts("refund_shipping"),
    taxCollected: parts("tax"),
    taxRefunds: parts("refund_tax"),
    unallocatedRefunds: moneyValue(v.unallocated),
    netMerchandise: net(v, "merchandise", "refund_merch"),
    netShipping: netShipping,
    netTax: net(v, "tax", "refund_tax"),
    totalCollected: moneyValue(exact(v.captured, v.refunded, true)),
    confirmedOrders: v.orders,
    averageOrderValue: moneyValue(
      v.missing_values ? null : divide(v.order_value, v.orders),
      v.missing_values,
    ),
    medianOrderValue: moneyValue(
      v.missing_values ? null : divide(v.middle_sum, v.middle_count),
      v.missing_values,
    ),
    orderValueBins: valueBins.map((minimumCents, i) => ({
      minimumCents,
      maximumCentsExclusive: valueBins[i + 1] ?? null,
      confirmedOrders: v["bin_" + i],
    })),
    missingOrderValues: v.missing_values,
    units: v.missing_lines ? null : v.units,
    netUnits:
      v.missing_returns || v.missing_lines ? null : exact(v.units, v.returned, true),
    missingReturnQuantities: v.missing_returns,
    buyers: { known: v.buyers, missingOrders: v.missing_buyers },
    attribution: {
      eligibleOrders: v.eligible_orders,
      attributedOrders: v.attributed_orders,
    },
    recordedCogs: knownMoney(cogs, v.known_costs, v.missing_costs),
    recordedProfit: knownMoney(
      profit,
      v.known_profit,
      exact(v.missing_costs, v.missing_profit),
    ),
    costCoverage: {
      orders: rate(v.covered_orders, v.orders),
      lines: rate(v.covered_lines, v.missing_lines ? null : v.lines),
      revenue: rate(v.costed_revenue, v.missing_values ? null : v.order_value),
    },
    shippingContribution: moneyValue(
      v.missing_labels || netShipping.cents === null
        ? null
        : exact(netShipping.cents, v.label_cost, true),
      exact(v.missing_labels, netShipping.missingCount),
    ),
    fees: knownMoney(v.fees, v.known_fees, v.missing_fees),
  };
  return { data, available: true };
}
export function readSalesReport(raw: unknown) {
  const input = reportInput.parse(raw);
  return {
    summary: readSalesPeriod(input.summary),
    comparison: hasComparison(input) ? readSalesPeriod(input.comparison) : null,
    series: readSalesBuckets(input.series, input.request, false, input.activatedAt),
    comparisonSeries: input.request.compare
      ? readSalesBuckets(input.comparisonSeries, input.request, true, input.activatedAt)
      : null,
  };
}
export function mapSalesResult(raw: unknown): SalesData {
  const { summary, comparison, ...series } = readSalesReport(raw);
  return { ...summary.data, ...series, comparison: comparison?.data ?? null };
}
const paymentColumns = [
  "method",
  "paid_orders",
  "original_value",
  "bad_paid",
  "revenue",
  "missing_revenue",
  "known_revenue",
  "fees",
  "known_fees",
  "missing_fees",
  "succeeded",
  "failed",
  "pending",
];
export function readPaymentsPeriod(raw: unknown, request: ReportRequest): PaymentsPeriod {
  const allRows = rows(
    raw,
    [...paymentColumns, "eligible_orders", "attributed_orders"],
    7,
  );
  const evidence = allRows.filter((r) => r.method === "coverage");
  if (
    evidence.length !== 1 ||
    paymentColumns.slice(1).some((k) => integer(evidence[0][k]) !== 0)
  )
    throw new RangeError("Invalid method coverage.");
  const scope = attribution(evidence[0]);
  const aggregates = allRows.filter((r) => r.method !== "coverage");
  const methods = new Set<string>();
  const parsed = aggregates.map((row) => {
    const method = REPORT_FILTER_VALUES.paymentMethod.find((m) => m === row.method);
    if (!method || methods.has(method))
      throw new RangeError("Invalid payment method rows.");
    methods.add(method);
    const v: Totals = {};
    for (const key of paymentColumns.slice(1))
      v[key] = ["succeeded", "failed", "pending"].includes(key)
        ? count(row[key])
        : decimalText(row[key], key === "fees" || key === "revenue");
    if (v.bad_paid > v.paid_orders)
      throw new RangeError("Invalid paid order denominator.");
    return { method, v };
  });
  const paidOrders = parsed.reduce((total, r) => exact(total, r.v.paid_orders), 0);
  let resolvedAttempts = 0,
    pendingAttempts = 0;
  const methodRows: PaymentRow[] = parsed.map(({ method, v }) => {
    const resolved = exact(v.succeeded, v.failed);
    resolvedAttempts = exact(resolvedAttempts, resolved);
    pendingAttempts = exact(pendingAttempts, v.pending);
    return {
      method,
      paidOrders: v.paid_orders,
      paidOrderShare: rate(v.paid_orders, paidOrders),
      resolvedAttempts: resolved,
      successfulAttempts: v.succeeded,
      failedAttempts: v.failed,
      pendingAttempts: v.pending,
      successRate: rate(v.succeeded, resolved),
      revenue: knownMoney(v.revenue, v.known_revenue, v.missing_revenue),
      averageOrderValue: moneyValue(
        v.bad_paid ? null : divide(v.original_value, v.paid_orders),
        v.bad_paid,
      ),
      fees: knownMoney(v.fees, v.known_fees, v.missing_fees),
    };
  });
  const sortValue = (row: PaymentRow) =>
    request.sort === "revenue"
      ? row.revenue.cents
      : request.sort === "fees"
        ? row.fees.cents
        : request.sort === "successRate"
          ? row.successRate.value
          : row.paidOrders;
  methodRows.sort(
    (a, b) =>
      (sortValue(b) ?? -Infinity) - (sortValue(a) ?? -Infinity) ||
      a.method.localeCompare(b.method),
  );
  const { page, pageSize } = request;
  return {
    attribution: scope,
    paidOrders,
    resolvedAttempts,
    pendingAttempts,
    methods: {
      rows: methodRows.slice((page - 1) * pageSize, page * pageSize),
      totalCount: methodRows.length,
      page,
      pageSize,
    },
  };
}
export function mapPaymentsResult(raw: unknown): PaymentsData {
  const input = reportInput.parse(raw);
  const comparison = hasComparison(input)
    ? readPaymentsPeriod(input.comparison, input.request)
    : null;
  return {
    ...readPaymentsPeriod(input.summary, input.request),
    comparison,
  };
}
