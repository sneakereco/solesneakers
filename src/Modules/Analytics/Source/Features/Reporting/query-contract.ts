import "server-only";

import { z } from "zod";

import { MAX_REPORT_BUCKETS, MAX_REPORT_OFFSET } from "../ReportContract/filters";

export const REPORT_ENDPOINT_VERSIONS = {
  sole_analytics_reconciliation: 1,
  sole_analytics_reconciliation_raw: 1,
  sole_analytics_reconciliation_warehouse: 1,
  sole_analytics_observe_finance: 1,
  sole_analytics_observe_links: 1,
  sole_analytics_observe_native: 1,
  sole_analytics_journey: 1,
  sole_analytics_sales: 1,
  sole_analytics_sales_series: 1,
  sole_analytics_customers: 1,
  sole_analytics_customer_cohorts: 1,
  sole_analytics_sessions: 2,
  sole_analytics_visitor_series: 2,
  sole_analytics_active: 2,
  sole_analytics_inventory_demand: 2,
  sole_analytics_acquisition: 2,
  sole_analytics_acquisition_series: 2,
  sole_analytics_discovery: 2,
  sole_analytics_discovery_series: 2,
  sole_analytics_products: 2,
  sole_analytics_payments: 1,
  sole_analytics_health: 1,
} as const;

export const BEHAVIOR_ENDPOINT_VERSIONS = {
  sole_behavior_sessions: 1,
  sole_behavior_purchase_evidence: 1,
  sole_behavior_acquisition: 1,
  sole_behavior_acquisition_series: 1,
  sole_behavior_product_activity: 1,
  sole_behavior_active: 1,
  sole_behavior_visitor_series: 1,
} as const;

export type BehaviorEndpoint = keyof typeof BEHAVIOR_ENDPOINT_VERSIONS;
const endpointVersions = { ...REPORT_ENDPOINT_VERSIONS, ...BEHAVIOR_ENDPOINT_VERSIONS };
type ReportEndpoint = keyof typeof endpointVersions;

export const MAX_POSTHOG_QUERY_ROWS = MAX_REPORT_BUCKETS;
export const CSV_EXECUTION = Symbol("complete-aggregate-export");
export type CsvExecution = typeof CSV_EXECUTION;
export const CSV_AXIS_LIMIT = 5000;
export class ExportScopeError extends Error {
  constructor() {
    super(
      "The complete aggregate export could not fit or be verified. Narrow the filters or date range.",
    );
  }
}
export const rankedExportAxes: Partial<Record<ReportEndpoint, readonly string[]>> = {
  sole_analytics_products: ["product", "variant", "brand", "category", "size"],
  sole_analytics_acquisition: ["source", "channel", "campaign", "placement"],
  sole_analytics_discovery: ["source", "channel", "campaign", "placement"],
};

const variable = z.union([z.string().max(256), z.number(), z.boolean(), z.null()]);
export type EndpointVariable = z.infer<typeof variable>;

const querySchema = z.strictObject({
  endpoint: z.custom<ReportEndpoint>(
    (value) => typeof value === "string" && Object.hasOwn(endpointVersions, value),
  ),
  version: z.number().int().positive(),
  variables: z
    .record(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/), variable)
    .refine((values) => Object.keys(values).length <= 64),
  limit: z.number().int().min(1).max(MAX_POSTHOG_QUERY_ROWS),
  offset: z.number().int().min(0).max(MAX_REPORT_OFFSET),
});

export type CompiledQuery = z.infer<typeof querySchema>;

const exportQuerySchema = querySchema.extend({
  limit: z.number().int().min(1).max(30000),
});
export function validateCompiledQuery(
  query: CompiledQuery,
  mode?: CsvExecution,
): CompiledQuery | null {
  const expanded = mode === CSV_EXECUTION && query?.limit > MAX_POSTHOG_QUERY_ROWS;
  const parsed = (expanded ? exportQuerySchema : querySchema).safeParse(query);
  if (!parsed.success || endpointVersions[parsed.data.endpoint] !== parsed.data.version) {
    return null;
  }
  if (
    expanded &&
    (parsed.data.limit !==
      (rankedExportAxes[parsed.data.endpoint]?.length ?? 0) * CSV_AXIS_LIMIT ||
      parsed.data.offset !== 0 ||
      parsed.data.variables.page_start !== "0" ||
      parsed.data.variables.page_end !== String(CSV_AXIS_LIMIT))
  )
    return null;
  return parsed.data;
}

/** Fixed runtime calls keyed by the report section that consumes their aggregate rows. */
export type CompiledReportQueries = {
  queries: Record<string, CompiledQuery>;
};

export type SavedReportEndpoint = {
  name: CompiledQuery["endpoint"];
  version: number;
  variables: Array<{ code_name: string; type: "String" }>;
  sql: string;
};
