import "server-only";
import { TZDate } from "@date-fns/tz";
import type { DatasetScope } from "../../CommerceFacts/contract";
import { moneyValue } from "../../ReportContract/money";
import {
  REPORT_FILTER_VALUES,
  REPORT_TIMEZONE,
  type CustomerCohort,
  type ReportRequest,
  type Device,
  type FunnelStep,
} from "../../ReportContract/types";
import { rows, count, rate, decimalText, attribution } from "./commerce-source";
import type { CompiledReportQueries } from "../query-contract";

import { compileReportQuery } from "../report-query";
const stepColumns = [
  "visitors",
  "sessions",
  "viewed",
  "added",
  "checkout",
  "purchasing",
  "ordered",
  "usable_checkouts",
  "completed_checkouts",
] as const;
export function compileActiveQuery(
  request: ReportRequest,
  scope: DatasetScope,
  now: Date,
) {
  const query = compileReportQuery("sole_analytics_active", request, scope, {
    limit: 1,
    now,
  });
  query.variables.start_inclusive = new Date(now.getTime() - 300000).toISOString();
  query.variables.end_exclusive = now.toISOString();
  return query;
}
export function compileVisitorQueries(
  request: ReportRequest,
  scope: DatasetScope,
  now = new Date(),
): CompiledReportQueries {
  const make = (
    endpoint: Parameters<typeof compileReportQuery>[0],
    limit: number,
    comparison = false,
  ) => compileReportQuery(endpoint, request, scope, { limit, comparison, now });
  const queries: CompiledReportQueries["queries"] = {
    sessions: make("sole_analytics_sessions", 5),
  };
  if (request.report === "overview")
    queries.visitorSeries = make("sole_analytics_visitor_series", 2000);
  if (request.compare && (request.report === "health" || request.report === "overview")) {
    queries.comparisonSessions = make("sole_analytics_sessions", 5, true);
    if (request.report === "overview")
      queries.comparisonVisitorSeries = make("sole_analytics_visitor_series", 2000, true);
  }
  if (request.report === "customers") {
    queries.customers = make("sole_analytics_customers", 1);
    queries.cohorts = make("sole_analytics_customer_cohorts", 2000);
    queries.active = compileActiveQuery(request, scope, now);
  }
  return { queries };
}
export function readSessions(
  raw: unknown,
  request: ReportRequest,
  purchaseEvidenceAvailable = true,
) {
  const result = rows(raw, ["segment", ...stepColumns, "invalid_events"], 5);
  const total = result.find((x) => x.segment === "total");
  if (!total) throw new RangeError("Missing session summary.");
  const v = Object.fromEntries(stepColumns.map((k) => [k, count(total[k])]));
  if (
    v.usable_checkouts > v.sessions ||
    v.usable_checkouts < v.checkout ||
    v.completed_checkouts < v.ordered ||
    v.completed_checkouts > v.purchasing
  )
    throw new RangeError("Invalid checkout completion counts.");
  const steps: FunnelStep["step"][] = [
    "session",
    "product-view",
    "cart-addition",
    "checkout",
    "purchase",
  ];
  const counts = [
    v.sessions,
    v.viewed,
    v.added,
    v.checkout,
    purchaseEvidenceAvailable ? v.ordered : null,
  ];
  const funnel = steps.map((step, i) => ({
    step,
    sessions: counts[i],
    fromStart: rate(counts[i], counts[0]),
    fromPrevious: rate(counts[i], counts[i ? i - 1 : 0]),
  }));
  const devices = result
    .filter((r) => r !== total)
    .map((r) => {
      if (!REPORT_FILTER_VALUES.device.includes(r.segment as Device))
        throw new RangeError("Invalid device.");
      return {
        device: r.segment as Device,
        visitors: count(r.visitors),
        sessions: count(r.sessions),
      };
    })
    .sort(
      (a, b) =>
        (request.sort === "visitors"
          ? b.visitors - a.visitors
          : b.sessions - a.sessions) || a.device.localeCompare(b.device),
    );
  const start = (request.page - 1) * request.pageSize;
  return {
    visitors: v.visitors,
    sessions: v.sessions,
    conversion: rate(purchaseEvidenceAvailable ? v.purchasing : null, v.sessions),
    checkoutCompletion: rate(
      purchaseEvidenceAvailable ? v.completed_checkouts : null,
      v.usable_checkouts,
    ),
    invalidEvents: count(total.invalid_events),
    funnel,
    devices: {
      rows: devices.slice(start, start + request.pageSize),
      totalCount: devices.length,
      page: request.page,
      pageSize: request.pageSize,
    },
  };
}

export function readBuyers(raw: unknown) {
  const [r] = rows(
    raw,
    [
      "buyers",
      "new_buyers",
      "missing_buyers",
      "period_value",
      "period_known",
      "period_missing",
      "lifetime_value",
      "lifetime_known",
      "lifetime_missing",
      "eligible_orders",
      "attributed_orders",
    ],
    1,
  );
  if (!r) throw new RangeError("Missing customer aggregate.");
  const buyers = count(r.buyers),
    newBuyers = count(r.new_buyers);
  if (newBuyers > buyers) throw new RangeError("Invalid buyer counts.");
  function spend(k: string) {
    const missing = count(r[k + "_missing"]),
      known = count(r[k + "_known"]);
    return moneyValue(
      !known && missing ? null : decimalText(r[k + "_value"], true),
      missing,
    );
  }
  return {
    buyers,
    newBuyers,
    returningBuyers: buyers - newBuyers,
    missingBuyerOrders: count(r.missing_buyers),
    selectedPeriodSpend: spend("period"),
    observedLifetimeSpend: spend("lifetime"),
    attribution: attribution(r),
  };
}
export function readCohorts(raw: unknown, now: Date): CustomerCohort[] {
  const grouped = new Map<string, { buyers: number; repeats: Map<number, number> }>();
  for (const r of rows(raw, ["cohort", "age", "buyers", "repeaters"], 2000)) {
    if (typeof r.cohort !== "string" || !/^\d{4}-(0[1-9]|1[012])$/.test(r.cohort))
      throw new RangeError("Invalid cohort month.");
    const group = grouped.get(r.cohort) ?? {
      buyers: 0,
      repeats: new Map<number, number>(),
    };
    const age = count(r.age);
    if (age >= 12 || group.repeats.has(age))
      throw new RangeError("Invalid cohort offset.");
    if (age === 0) group.buyers = count(r.buyers);
    group.repeats.set(age, count(r.repeaters));
    grouped.set(r.cohort, group);
  }
  const eastern = new TZDate(now, REPORT_TIMEZONE),
    asOf = eastern.getFullYear() * 12 + eastern.getMonth();
  return [...grouped].map(([month, g]) => {
    const since = asOf - (Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1);
    return {
      month,
      buyers: g.buyers,
      repeatPurchases: Array.from({ length: 12 }, (_, i) => ({
        monthsSinceFirstPurchase: i,
        repeatPurchaseRate:
          i >= since ? rate(null, null) : rate(g.repeats.get(i) ?? 0, g.buyers),
      })),
    };
  });
}
