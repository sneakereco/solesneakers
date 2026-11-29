import "server-only";
import { datasetScopeSchema, type DatasetScope } from "../CommerceFacts/contract";
import { DATASET_IDS } from "../Configuration/dataset";
import type { ReportRequest } from "../ReportContract/types";
import {
  REPORT_QUERY_VERSIONS,
  validateCompiledQuery,
  type CompiledQuery,
  type CsvExecution,
} from "./query-contract";

const period = ["start_inclusive", "end_exclusive"] as const;
const datasetVariables = ["dataset_id", "environment", "activated_at"] as const;
const traffic = ["device", "source", "channel", "campaign"] as const;
const order = ["fulfillment", "customer", "status"] as const;
const product = ["productId", "variantId", "brandId", "categoryId", "sizeId"] as const;
const commerce = [
  ...datasetVariables,
  ...period,
  "date_basis",
  ...traffic,
  ...order,
  ...product.map((key) => key.toLowerCase()),
  "payment_method",
];
const behavior = ["behavior_enabled", "behavior_end"] as const;
const series = [...commerce, "bucket"];
const lifetime = [...commerce, "as_of"];
const activity = [...period, ...behavior, "activated_at", ...traffic];
const mixed = [...commerce, ...behavior];
const ranking = ["sort", "page_start", "page_end"];
const acquisition = [...mixed, ...ranking];
const acquisitionSeries = [...mixed, "bucket"];
const inventory = [...mixed, "inventory_enabled"];

const reportVariables = {
  sole_analytics_sales: commerce,
  sole_analytics_sales_series: series,
  sole_analytics_payments: commerce,
  sole_analytics_health: commerce,
  sole_analytics_customers: lifetime,
  sole_analytics_customer_cohorts: lifetime,
  sole_analytics_sessions: mixed,
  sole_analytics_visitor_series: [...activity, "bucket"],
  sole_analytics_active: activity,
  sole_analytics_inventory_demand: inventory,
  sole_analytics_acquisition: acquisition,
  sole_analytics_acquisition_series: acquisitionSeries,
  sole_analytics_discovery: acquisition,
  sole_analytics_discovery_series: acquisitionSeries,
  sole_analytics_products: [...inventory, ...ranking],
} satisfies Record<keyof typeof REPORT_QUERY_VERSIONS, readonly string[]>;

export function compileReportQuery(
  endpoint: keyof typeof reportVariables,
  request: ReportRequest,
  scope: DatasetScope,
  options: {
    comparison?: boolean;
    limit: number;
    now?: Date;
    mode?: CsvExecution;
  },
): CompiledQuery {
  if (
    !datasetScopeSchema.safeParse(scope).success ||
    DATASET_IDS[scope.environment] !== scope.datasetId
  )
    throw new RangeError("Invalid report dataset.");
  const values: Record<string, string> = {
    dataset_id: scope.datasetId,
    inventory_enabled: "yes",
    behavior_enabled: "yes",
    behavior_end: options.comparison
      ? request.range.comparisonEndExclusive
      : request.range.endExclusive,
    as_of: (options.now ?? new Date()).toISOString(),
    page_start: String((request.page - 1) * request.pageSize),
    page_end: String(request.page * request.pageSize),
    sort: request.sort,
    environment: scope.environment,
    activated_at: scope.activatedAt,
    start_inclusive: options.comparison
      ? request.range.comparisonStartInclusive
      : request.range.startInclusive,
    end_exclusive: options.comparison
      ? request.range.comparisonEndExclusive
      : request.range.endExclusive,
    date_basis: request.dateBasis,
    bucket: request.bucket,
    payment_method: request.paymentMethod ?? "",
  };
  for (const key of [...order, ...product, ...traffic])
    values[key.toLowerCase()] = request[key] ?? "";
  const query = {
    endpoint,
    version: REPORT_QUERY_VERSIONS[endpoint],
    variables: Object.fromEntries(
      reportVariables[endpoint].map((name) => [name, values[name]]),
    ),
    limit: options.limit,
    offset: 0,
  };
  if (!validateCompiledQuery(query, options.mode))
    throw new RangeError("Invalid compiled commerce report.");
  return query;
}
