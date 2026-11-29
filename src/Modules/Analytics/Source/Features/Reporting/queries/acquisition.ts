import "server-only";
import type { DatasetScope } from "../../CommerceFacts/contract";
import { moneyValue } from "../../ReportContract/money";
import type {
  ReportRequest,
  SourceRow,
  AttributionBreakdown,
  PaginatedRows,
} from "../../ReportContract/types";
import {
  rows,
  count,
  decimalText,
  attribution,
  observedCommerceMoney,
} from "./commerce-source";
import { calendarBuckets } from "./financial";
import type { CompiledReportQueries, CsvExecution } from "../query-contract";

import { compileReportQuery } from "../report-query";
const columns = [
  "sessions",
  "purchasing",
  "confirmed",
  "revenue",
  "known",
  "missing",
] as const;
export function compileAcquisitionQueries(
  request: ReportRequest,
  scope: DatasetScope,
  mode?: CsvExecution,
): CompiledReportQueries {
  const queries: CompiledReportQueries["queries"] = {
    purchaseSession: compileReportQuery("sole_analytics_acquisition", request, scope, {
      limit: 4 * request.pageSize,
      mode,
    }),
  };
  if (request.report !== "overview") {
    queries.discovery = compileReportQuery("sole_analytics_discovery", request, scope, {
      limit: 4 * request.pageSize,
      mode,
    });
    queries.purchaseSeries = compileReportQuery(
      "sole_analytics_acquisition_series",
      request,
      scope,
      { limit: 2000 },
    );
    queries.discoverySeries = compileReportQuery(
      "sole_analytics_discovery_series",
      request,
      scope,
      { limit: 2000 },
    );
  }
  return { queries };
}
const net = (value: unknown, known: unknown, missing: unknown) =>
  moneyValue(
    count(known) ? decimalText(value, true) : count(missing) ? null : 0,
    count(missing),
  );
export function readSources(
  raw: unknown,
  request: ReportRequest,
  behavior: boolean,
  commerceAvailable = true,
) {
  const records = rows(
    raw,
    [
      "axis",
      "label",
      ...columns,
      "total",
      "eligible_orders",
      "attributed_orders",
      "invalid_events",
    ],
    4 * request.pageSize,
  );
  if (!records.length) throw new RangeError("Missing acquisition coverage.");
  const page = (axis: string): PaginatedRows<SourceRow> => {
    const subset = records.filter((r) => r.axis === axis);
    if (!subset.length) throw new RangeError("Missing acquisition axis.");
    const totalCount = count(subset[0].total);
    const values = subset
      .filter((r) => r.label !== null && r.label !== undefined)
      .map((r) => {
        if (typeof r.label !== "string")
          throw new RangeError("Invalid acquisition label.");
        const orders = count(r.confirmed);
        return {
          key: r.label,
          label: r.label,
          sessions: behavior ? count(r.sessions) : null,
          purchasingSessions: behavior && commerceAvailable ? count(r.purchasing) : null,
          confirmedOrders: commerceAvailable ? orders : orders || null,
          revenue: observedCommerceMoney(
            net(r.revenue, r.known, r.missing),
            commerceAvailable,
            count(r.known) > 0,
          ),
        };
      });
    return { rows: values, totalCount, page: request.page, pageSize: request.pageSize };
  };
  const orderCoverage = attribution(records[0]);
  return {
    invalidEvents: count(records[0].invalid_events),
    attribution: commerceAvailable || orderCoverage.eligibleOrders ? orderCoverage : null,
    sources: page("source"),
    channels: page("channel"),
    campaigns: page("campaign"),
    placements: page("placement"),
  };
}
export function readAcquisitionSeries(
  series: unknown,
  request: ReportRequest,
  activatedAt: string,
  through: string | null,
  commerceAvailable = true,
): AttributionBreakdown["series"] {
  const entries = rows(
    series,
    [
      "period",
      "traffic",
      "bought",
      "orders",
      "net",
      "known_amounts",
      "missing_amounts",
      "visitors",
    ],
    2000,
  );
  const buckets = new Map(entries.map((r) => [r.period, r]));
  if (buckets.size !== entries.length) throw new RangeError("Duplicate traffic period.");
  const result = calendarBuckets(request, false, (date, startInclusive, endExclusive) => {
    const r = buckets.get(date),
      active = Date.parse(endExclusive) > Date.parse(activatedAt);
    buckets.delete(date);
    const observed =
      active && through !== null && Date.parse(startInclusive) < Date.parse(through);
    const orders = count(r?.orders ?? 0);
    return {
      startInclusive,
      endExclusive,
      confirmedOrders: active ? (commerceAvailable ? orders : orders || null) : null,
      netMerchandise: active
        ? observedCommerceMoney(
            r ? net(r.net, r.known_amounts, r.missing_amounts) : moneyValue(0),
            commerceAvailable,
            count(r?.known_amounts ?? 0) > 0,
          )
        : moneyValue(null),
      visitors: observed ? count(r?.visitors ?? 0) : null,
      sessions: observed ? count(r?.traffic ?? 0) : null,
    };
  });
  if (buckets.size) throw new RangeError("Unexpected traffic period.");
  return result;
}
