import "server-only";

import { z } from "zod";
import type { AdminSupabaseClient } from "@/lib/supabase/service-role";
import { factFields } from "../CommerceFacts/contract";
import { DATASET_IDS } from "../Configuration/dataset";
import { analyticsInstantMicros } from "../EventDelivery/instant";
import { MAX_REPORT_OFFSET, REPORT_SORTS } from "../ReportContract/filters";
import { REPORT_FILTER_VALUES } from "../ReportContract/types";
import { behaviorEvidenceSchema, MAX_BEHAVIOR_EVIDENCE_BYTES } from "./behavior-evidence";
import {
  CSV_AXIS_LIMIT,
  CSV_EXECUTION,
  ExportScopeError,
  MAX_POSTHOG_QUERY_ROWS,
  validateCompiledQuery,
  type CompiledQuery,
} from "./query-contract";

const MAX_COMMERCE_QUERY_MS = 15_000;
const MAX_COMMERCE_RESULT_BYTES = 16 * 1024 * 1024;
const MAX_COMMERCE_COLUMNS = 66;

const operations = {
  sole_analytics_sales: { name: "sales", limit: 1, mixed: false },
  sole_analytics_sales_series: { name: "sales_series", limit: 2_000, mixed: false },
  sole_analytics_payments: { name: "payments", limit: 7, mixed: false },
  sole_analytics_health: { name: "health", limit: 512, mixed: false },
  sole_analytics_customers: { name: "customers", limit: 1, mixed: false },
  sole_analytics_customer_cohorts: {
    name: "customer_cohorts",
    limit: 2_000,
    mixed: false,
  },
  sole_analytics_products: { name: "products", limit: 5 * CSV_AXIS_LIMIT, mixed: true },
  sole_analytics_inventory_demand: { name: "inventory_demand", limit: 1, mixed: true },
  sole_analytics_sessions: { name: "sessions", limit: 5, mixed: true },
  sole_analytics_acquisition: {
    name: "acquisition",
    limit: 4 * CSV_AXIS_LIMIT,
    mixed: true,
  },
  sole_analytics_acquisition_series: {
    name: "acquisition_series",
    limit: 2_000,
    mixed: true,
  },
  sole_analytics_discovery: { name: "discovery", limit: 4 * CSV_AXIS_LIMIT, mixed: true },
  sole_analytics_discovery_series: {
    name: "discovery_series",
    limit: 2_000,
    mixed: true,
  },
} as const satisfies Partial<
  Record<CompiledQuery["endpoint"], { name: string; limit: number; mixed: boolean }>
>;

const instant = factFields.effectiveAt;
const page = z.string().regex(/^(0|[1-9]\d{0,5})$/);
const empty = z.literal("");
const slug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/)
  .refine((value) => !/[a-z0-9]{24,}|token|secret|password|auth|session|key/.test(value));
const toggle = z.enum(["yes", "no"]);
const sort = new Set<string>(Object.values(REPORT_SORTS).flat());
const variables = z
  .strictObject({
    dataset_id: z.enum([DATASET_IDS.staging, DATASET_IDS.production]),
    environment: z.enum(["staging", "production"]),
    activated_at: instant,
    start_inclusive: instant,
    end_exclusive: instant,
    date_basis: z.enum(REPORT_FILTER_VALUES.dateBasis),
    bucket: z.enum(REPORT_FILTER_VALUES.bucket).optional(),
    as_of: instant.optional(),
    behavior_end: instant.optional(),
    inventory_enabled: toggle.optional(),
    behavior_enabled: toggle.optional(),
    grouping: z.literal("summary").optional(),
    sort: z
      .string()
      .refine((value) => sort.has(value))
      .optional(),
    page_start: page.optional(),
    page_end: page.optional(),
    payment_method: z
      .union([empty, z.enum(REPORT_FILTER_VALUES.paymentMethod)])
      .optional(),
    fulfillment: z.union([empty, z.enum(REPORT_FILTER_VALUES.fulfillment)]).optional(),
    customer: z.union([empty, z.enum(REPORT_FILTER_VALUES.customer)]).optional(),
    status: z.union([empty, z.enum(REPORT_FILTER_VALUES.status)]).optional(),
    productid: z.union([empty, z.uuid()]).optional(),
    variantid: z.union([empty, z.uuid()]).optional(),
    brandid: z.union([empty, z.uuid()]).optional(),
    categoryid: z.union([empty, z.uuid()]).optional(),
    sizeid: z.union([empty, z.uuid()]).optional(),
    device: z.union([empty, z.enum(REPORT_FILTER_VALUES.device)]).optional(),
    source: z.union([empty, slug]).optional(),
    channel: z.union([empty, slug]).optional(),
    campaign: z.union([empty, slug]).optional(),
  })
  .refine(
    (scope) =>
      scope.dataset_id === DATASET_IDS[scope.environment] &&
      ((scope.page_start === undefined && scope.page_end === undefined) ||
        (Number(scope.page_start) <= MAX_REPORT_OFFSET &&
          Number(scope.page_end) > Number(scope.page_start) &&
          Number(scope.page_end) - Number(scope.page_start) <= CSV_AXIS_LIMIT)),
  );

const cell = z.union([z.string().max(512), z.number().int(), z.null()]);
const rowEnvelope = z.strictObject({
  columns: z
    .array(z.string().regex(/^[a-z][a-z0-9_]{0,63}$/))
    .min(1)
    .max(MAX_COMMERCE_COLUMNS),
  results: z.array(z.array(cell).max(MAX_COMMERCE_COLUMNS)).max(25_000),
  hasMore: z.boolean(),
  behaviorAvailable: z.boolean().optional(),
  purchaseEvidenceAvailable: z.boolean().optional(),
});

export class CommerceQueryError extends Error {
  constructor(
    readonly category: "retryable" | "permanent-failure",
    readonly reason:
      | "timeout"
      | "database-unavailable"
      | "database-rejected"
      | "invalid-query"
      | "invalid-response",
  ) {
    super(`Commerce report query failed (${reason})`);
    this.name = "CommerceQueryError";
  }
}

export async function executeCommerceQuery(
  query: CompiledQuery,
  dependencies: {
    db: AdminSupabaseClient;
    datasetId: string;
    timeoutMs: number;
    behavior?: unknown;
  },
): Promise<unknown> {
  const csv = query?.limit > MAX_POSTHOG_QUERY_ROWS;
  const compiled = validateCompiledQuery(query, csv ? CSV_EXECUTION : undefined);
  const operation =
    compiled && Object.hasOwn(operations, compiled.endpoint)
      ? operations[compiled.endpoint as keyof typeof operations]
      : null;
  const parsed = variables.safeParse(compiled?.variables);
  if (
    !compiled ||
    !operation ||
    !parsed.success ||
    parsed.data.dataset_id !== dependencies.datasetId ||
    analyticsInstantMicros(parsed.data.start_inclusive) >=
      analyticsInstantMicros(parsed.data.end_exclusive) ||
    compiled.limit > operation.limit ||
    (operation.name.endsWith("_series") && !parsed.data.bucket) ||
    ((operation.name === "customers" || operation.name === "customer_cohorts") &&
      !parsed.data.as_of)
  ) {
    throw new CommerceQueryError("permanent-failure", "invalid-query");
  }

  const behavior =
    dependencies.behavior === undefined || dependencies.behavior === null
      ? null
      : behaviorEvidenceSchema.safeParse(dependencies.behavior);
  if (
    behavior &&
    (!operation.mixed ||
      !behavior.success ||
      Buffer.byteLength(JSON.stringify(behavior.data)) > MAX_BEHAVIOR_EVIDENCE_BYTES)
  ) {
    throw new CommerceQueryError("permanent-failure", "invalid-query");
  }
  const timeout = Math.min(Math.floor(dependencies.timeoutMs), MAX_COMMERCE_QUERY_MS);
  if (!Number.isFinite(timeout) || timeout < 1) {
    throw new CommerceQueryError("retryable", "timeout");
  }
  const signal = AbortSignal.timeout(timeout);

  const { data, error, status } = await dependencies.db
    .rpc("analytics_commerce_query", {
      p_dataset_id: dependencies.datasetId,
      p_operation: operation.name,
      p_variables: parsed.data,
      p_limit: compiled.limit,
      p_offset: compiled.offset,
      p_behavior: behavior?.data ?? null,
    })
    .abortSignal(signal);
  if (signal.aborted || error?.code === "57014" || status === 408 || status === 504) {
    throw new CommerceQueryError("retryable", "timeout");
  }
  if (error) {
    throw status === 0 || status === 429 || status >= 500
      ? new CommerceQueryError("retryable", "database-unavailable")
      : new CommerceQueryError("permanent-failure", "database-rejected");
  }

  const result = rowEnvelope.safeParse(data);
  if (
    !result.success ||
    (operation.mixed
      ? result.data.behaviorAvailable === undefined ||
        result.data.purchaseEvidenceAvailable === undefined
      : result.data.behaviorAvailable !== undefined ||
        result.data.purchaseEvidenceAvailable !== undefined) ||
    new Set(result.data.columns).size !== result.data.columns.length ||
    result.data.results.some((row) => row.length !== result.data.columns.length)
  ) {
    throw new CommerceQueryError("permanent-failure", "invalid-response");
  }
  if (
    result.data.hasMore ||
    result.data.results.length > compiled.limit ||
    Buffer.byteLength(JSON.stringify(result.data)) > MAX_COMMERCE_RESULT_BYTES
  ) {
    if (csv) throw new ExportScopeError();
    throw new CommerceQueryError("permanent-failure", "invalid-response");
  }
  return result.data;
}
