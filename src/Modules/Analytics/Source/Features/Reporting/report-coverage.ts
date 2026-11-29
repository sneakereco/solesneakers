import "server-only";
import type { DatasetScope } from "../CommerceFacts/contract";
import {
  rollingNativeRetentionFloor,
  type NativeRetentionPolicy,
} from "../Configuration/native-retention";
import type {
  ReportRequest,
  ReportId,
  ReportFilters,
  ReportScope,
  CoverageIssue,
} from "../ReportContract/types";
import {
  analyticsInstantMicros as micros,
  formatAnalyticsMicros as stamp,
} from "../EventDelivery/instant";

const filterKeys = [
  "device",
  "source",
  "channel",
  "campaign",
  "paymentMethod",
  "fulfillment",
  "customer",
  "status",
  "productId",
  "variantId",
  "brandId",
  "categoryId",
  "sizeId",
] as const;

export type DirectReportCoverage = {
  behaviorConfigured: boolean;
  nativeRetention: NativeRetentionPolicy | null;
};

export function resolveReportCoverage(
  request: ReportRequest,
  dataset: DatasetScope | null,
  now: Date,
  comparisonOnly: boolean,
  { behaviorConfigured, nativeRetention }: DirectReportCoverage,
) {
  const coverage: CoverageIssue[] = [];
  const filters: ReportFilters = Object.fromEntries(
    filterKeys.filter((k) => request[k] !== undefined).map((k) => [k, request[k]]),
  );
  const attribution: ReportScope["attribution"] = {
    orderScope:
      request.device || request.source || request.channel || request.campaign
        ? "filtered-orders"
        : "all-orders",
    eligibleOrders: null,
    attributedOrders: null,
    unattributedOrders: null,
  };
  const base = {
    behaviorThrough: null as string | null,
    range: request.range,
    asOf: now.toISOString(),
    ingestionAsOf: null as string | null,
    datasetStartedAt: dataset?.activatedAt ?? null,
    coverage,
    scope: {
      filters,
      attribution,
      dateBasis: request.dateBasis,
      dataset: dataset
        ? {
            datasetId: dataset.datasetId,
            environment: dataset.environment,
            storefront: "sole" as const,
            currency: "USD" as const,
          }
        : null,
    },
  };
  const fail = (
    state: "unavailable" | "unconfigured",
    code: CoverageIssue["code"],
    message: string,
  ) => {
    coverage.push({ code, message });
    return { ...base, state, data: null };
  };
  if (!dataset)
    return {
      kind: "failure" as const,
      envelope: fail(
        "unconfigured",
        "component-unavailable",
        "An activated analytics dataset is unavailable.",
      ),
    };
  const liveOnly = micros(request.range.endExclusive) <= micros(dataset.activatedAt);
  if (liveOnly && (request.report !== "customers" || comparisonOnly))
    return {
      kind: "failure" as const,
      envelope: fail(
        "unavailable",
        "before-dataset-start",
        "This period ends before analytics activation.",
      ),
    };
  if (
    !liveOnly &&
    Date.parse(request.range.startInclusive) < Date.parse(dataset.activatedAt)
  )
    coverage.push({
      code: "before-dataset-start",
      message: "The selected period starts before analytics activation.",
    });
  if (
    request.compare &&
    Date.parse(request.range.comparisonStartInclusive) < Date.parse(dataset.activatedAt)
  )
    coverage.push({
      code: "before-dataset-start",
      metric: "comparison",
      message: "Comparison coverage begins at activation.",
    });
  const nowMicros = micros(now.toISOString());
  const policy = nativeRetention;
  const behaviorFloor = [
    dataset.behaviorArchiveCutoff,
    policy?.retainedFrom,
    policy?.months ? rollingNativeRetentionFloor(now, policy.months) : null,
  ].reduce<string>(
    (floor, boundary) =>
      boundary && micros(boundary) > micros(floor) ? boundary : floor,
    dataset.activatedAt,
  );
  const behaviorEnd = (from: string, to: string, metric: string) => {
    const lo = micros(from) > micros(dataset.activatedAt) ? from : dataset.activatedAt;
    const hi = micros(to) < nowMicros ? to : now.toISOString();
    if (micros(hi) <= micros(lo)) return null;
    if (!behaviorConfigured) {
      coverage.push({
        code: "component-unavailable",
        metric,
        message: "Recorded consented activity is unavailable.",
      });
      return null;
    }
    if (micros(lo) < micros(behaviorFloor)) {
      coverage.push({
        code: "incomplete-coverage",
        metric,
        message:
          "The native activity query covers recorded history from " + behaviorFloor + ".",
      });
      if (micros(hi) <= micros(behaviorFloor)) return null;
    }
    coverage.push({
      code: "incomplete-coverage",
      metric,
      message:
        "Traffic reflects recorded consented activity. Purchase conversion uses recorded purchase events matched to confirmed orders.",
    });
    return hi;
  };
  let comparisonThrough: string | null = null,
    activeWindow: { start: string; end: string } | null = null;
  const report: ReportId = request.report;
  const behavioral = report !== "sales" && report !== "payments";
  base.behaviorThrough = behavioral
    ? behaviorEnd(request.range.startInclusive, request.range.endExclusive, "behavior")
    : null;
  const behavior = base.behaviorThrough !== null;
  if (request.compare && (report === "overview" || report === "health"))
    comparisonThrough = behaviorEnd(
      request.range.comparisonStartInclusive,
      request.range.comparisonEndExclusive,
      "comparison",
    );
  const compar = comparisonThrough !== null;
  if (report === "customers" && !comparisonOnly) {
    const lo = nowMicros - 300000000n;
    if (behaviorConfigured && lo >= micros(behaviorFloor))
      activeWindow = { start: stamp(lo), end: now.toISOString() };
    else
      coverage.push({
        code: "component-unavailable",
        metric: "activeFiveMinuteVisitors",
        message: "The recent five-minute activity window is unavailable.",
      });
  }
  if (liveOnly) {
    if (!activeWindow)
      return {
        kind: "failure" as const,
        envelope: fail(
          "unavailable",
          "before-dataset-start",
          "This period ends before analytics activation and recent activity is unavailable.",
        ),
      };
    coverage.push({
      code: "before-dataset-start",
      metric: "period",
      message:
        "The selected period predates activation. Only recent recorded activity is available.",
    });
  }
  if (behavioral)
    for (const key of ["paymentMethod", "fulfillment", "customer", "status"] as const)
      if (request[key])
        coverage.push({
          code: "inapplicable-filter",
          filter: key,
          metric: "traffic",
          message:
            "This business filter applies to confirmed commerce outcomes. Visitor and session activity retain their behavioral scope.",
        });
  if (behavioral)
    for (const key of [
      "productId",
      "variantId",
      "brandId",
      "categoryId",
      "sizeId",
    ] as const)
      if (request[key])
        coverage.push({
          code: "inapplicable-filter",
          filter: key,
          metric: "traffic",
          message:
            "Traffic denominators are measured independently of purchased line filters. Product behavior requires a matching observed reference.",
        });
  if (report === "products" && !comparisonOnly)
    for (const key of [
      "device",
      "source",
      "channel",
      "campaign",
      "paymentMethod",
      "fulfillment",
      "customer",
      "status",
    ] as const)
      if (request[key])
        coverage.push({
          code: "inapplicable-filter",
          filter: key,
          metric: "inventory",
          message:
            "Current stock covers recorded variants independently of shopper and order filters.",
        });
  const setAttribution = (a: { eligibleOrders: number; attributedOrders: number }) => {
    Object.assign(attribution, a, {
      unattributedOrders: a.eligibleOrders - a.attributedOrders,
    });
  };

  return {
    kind: "ready" as const,
    liveOnly,
    dataset,
    base,
    coverage,
    fail,
    behavior,
    behaviorFloor,
    compar,
    comparisonThrough,
    activeWindow,
    setAttribution,
  };
}
