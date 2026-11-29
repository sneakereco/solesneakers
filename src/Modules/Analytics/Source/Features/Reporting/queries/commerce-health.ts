import "server-only";
import { factPayloadSchemas, type DatasetScope } from "../../CommerceFacts/contract";
import type {
  HealthData,
  HealthPeriod,
  ReportRequest,
  FunnelStep,
} from "../../ReportContract/types";
import type { CompiledReportQueries } from "../query-contract";
import {
  attribution,
  rows,
  count,
  rate,
  reportInput,
  hasComparison,
} from "./commerce-source";

import { compileReportQuery } from "../report-query";
export function compileCommerceHealthQueries(
  request: ReportRequest,
  scope: DatasetScope,
): CompiledReportQueries {
  if (request.report !== "health") throw new RangeError("Unknown operational report.");
  return {
    queries: {
      summary: compileReportQuery("sole_analytics_health", request, scope, {
        limit: 512,
      }),
      ...(request.compare
        ? {
            comparison: compileReportQuery("sole_analytics_health", request, scope, {
              comparison: true,
              limit: 512,
            }),
          }
        : {}),
    },
  };
}
export function readHealthPeriod(raw: unknown, request: ReportRequest): HealthPeriod {
  const values = rows(
    raw,
    [
      "section",
      "first_key",
      "second_key",
      "third_key",
      "observations",
      "middle_sum",
      "middle_count",
      "p90",
      "eligible_orders",
      "attributed_orders",
    ],
    512,
  );
  if (!values.length) throw new RangeError("Missing operational evidence.");
  const data = {
    attribution: attribution(values[0]),
    outcomes: [] as NonNullable<HealthPeriod["outcomes"]>,
    backlog: [] as NonNullable<HealthPeriod["backlog"]>,
    paymentToFulfillment: [] as NonNullable<HealthPeriod["paymentToFulfillment"]>,
    fulfillmentPreference: { ship: 0, pickup: 0, unknown: 0 },
    fulfillmentDateBasis: "latest-state-of-orders-confirmed-in-range",
    missingFulfillmentDurations: 0,
    missingFulfillmentStates: 0,
    checkoutCompletion: rate(null, null),
    funnel: (
      [
        "session",
        "product-view",
        "cart-addition",
        "checkout",
        "purchase",
      ] as FunnelStep["step"][]
    ).map((step) => ({
      step,
      sessions: null,
      fromStart: rate(null, null),
      fromPrevious: rate(null, null),
    })),
  } satisfies HealthPeriod;
  const seen = new Set<string>();
  for (const row of values) {
    const { section, first_key: a, second_key: b, third_key: c } = row;
    if ([section, a, b, c].some((k) => typeof k !== "string"))
      throw new RangeError("Invalid operational dimension.");
    const key = JSON.stringify([section, a, b, c]);
    if (seen.has(key)) throw new RangeError("Duplicate operational group.");
    seen.add(key);
    const n = count(row.observations),
      sum = count(row.middle_sum),
      middle = count(row.middle_count),
      p90 = count(row.p90);
    if (section !== "duration" && (sum || middle || p90))
      throw new RangeError("Unexpected operational statistic.");
    switch (section) {
      case "outcome": {
        const s = factPayloadSchemas.payment_attempt.shape;
        data.outcomes.push({
          stage: s.stage.parse(a),
          outcome: s.outcome.parse(b),
          reason: s.reason.parse(c),
          count: n,
        });
        break;
      }
      case "preference":
        if (a !== "ship" && a !== "pickup" && a !== "unknown")
          throw new RangeError("Unexpected preference.");
        data.fulfillmentPreference[a] = n;
        break;
      case "state":
        data.backlog.push({
          fulfillment: factPayloadSchemas.fulfillment.shape.method.parse(a),
          state: factPayloadSchemas.fulfillment.shape.state.parse(b),
          count: n,
        });
        break;
      case "duration":
        if (!n || middle !== (n % 2 ? 1 : 2))
          throw new RangeError("Invalid time distribution.");
        data.paymentToFulfillment.push({
          fulfillment: factPayloadSchemas.fulfillment.shape.method.parse(a),
          fulfilledOrders: n,
          medianSeconds: sum / middle,
          p90Seconds: p90,
        });
        break;
      case "missing_state":
        data.missingFulfillmentStates = n;
        break;
      case "missing_duration":
        data.missingFulfillmentDurations = n;
        break;
      default:
        throw new RangeError("Unexpected operational row.");
    }
  }
  if (
    !seen.has(JSON.stringify(["missing_state", "", "", ""])) ||
    !seen.has(JSON.stringify(["missing_duration", "", "", ""]))
  )
    throw new RangeError("Missing operational coverage.");
  const byCountOrState = (
    left: { state: string; count: number },
    right: { state: string; count: number },
  ) =>
    (request.sort === "count" ? right.count - left.count : 0) ||
    left.state.localeCompare(right.state);
  data.backlog.sort(
    (a, b) => byCountOrState(a, b) || a.fulfillment.localeCompare(b.fulfillment),
  );
  data.outcomes.sort(
    (a, b) =>
      byCountOrState(
        { state: a.outcome, count: a.count },
        { state: b.outcome, count: b.count },
      ) ||
      a.stage.localeCompare(b.stage) ||
      a.reason.localeCompare(b.reason),
  );
  data.paymentToFulfillment.sort((a, b) => a.fulfillment.localeCompare(b.fulfillment));
  return data;
}
export function mapHealthResult(raw: unknown): HealthData {
  const input = reportInput.parse(raw);
  return {
    ...readHealthPeriod(input.summary, input.request),
    comparison: hasComparison(input)
      ? readHealthPeriod(input.comparison, input.request)
      : null,
  };
}
