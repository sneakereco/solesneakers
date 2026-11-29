import type { AdminSupabaseClient } from "@/lib/supabase/service-role";
import { parseReportRequest } from "../../../Source/Features/ReportContract/filters";
import { executeCommerceQuery } from "../../../Source/Features/Reporting/commerce-query";
import type { CompiledQuery } from "../../../Source/Features/Reporting/query-contract";
import { compileAcquisitionQueries } from "../../../Source/Features/Reporting/queries/acquisition";
import { compileCommerceHealthQueries } from "../../../Source/Features/Reporting/queries/commerce-health";
import { decimalText } from "../../../Source/Features/Reporting/queries/commerce-source";
import { compileFinancialQueries } from "../../../Source/Features/Reporting/queries/financial";
import { compileProductQueries } from "../../../Source/Features/Reporting/queries/products";
import { compileVisitorQueries } from "../../../Source/Features/Reporting/queries/visitors";

const salesQuery: CompiledQuery = {
  endpoint: "sole_analytics_sales",
  version: 1,
  variables: {
    dataset_id: "sole-staging",
    environment: "staging",
    activated_at: "2024-01-01T00:00:00Z",
    start_inclusive: "2024-05-01T04:00:00.000Z",
    end_exclusive: "2024-06-01T04:00:00.000Z",
    date_basis: "activity",
  },
  offset: 0,
  limit: 1,
};

function deps(data: unknown) {
  const abortSignal = jest.fn(() => Promise.resolve({ data, error: null, status: 200 }));
  const rpc = jest.fn(() => ({ abortSignal }));
  return {
    rpc,
    abortSignal,
    db: { rpc } as unknown as AdminSupabaseClient,
    datasetId: "sole-staging",
    timeoutMs: 1_000,
  };
}

it("passes an exact decimal string through a bounded commerce read", async () => {
  const response = {
    columns: ["captured", ...Array.from({ length: 65 }, (_, i) => "aggregate_" + i)],
    results: [["9007199254740991", ...Array.from({ length: 65 }, () => "0")]],
    hasMore: false,
  };
  const dependencies = deps(response);
  await expect(executeCommerceQuery(salesQuery, dependencies)).resolves.toEqual(response);
  expect(dependencies.rpc).toHaveBeenCalledWith("analytics_commerce_query", {
    p_dataset_id: "sole-staging",
    p_operation: "sales",
    p_variables: salesQuery.variables,
    p_limit: 1,
    p_offset: 0,
    p_behavior: null,
  });
  expect(dependencies.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
});

it("keeps the mapper's canonical decimal and safe integer boundary", () => {
  expect(decimalText("300")).toBe(300);
  expect(() => decimalText("300.0")).toThrow("Expected integer aggregate.");
  expect(() => decimalText("9007199254740993")).toThrow("Unsafe integer aggregate.");
});

it("rejects noncommerce endpoints, out-of-scope selectors and arbitrary variables before calling the DB", async () => {
  const dependencies = deps(null);
  for (const query of [
    { ...salesQuery, endpoint: "sole_analytics_active" as const, version: 2 },
    { ...salesQuery, variables: { ...salesQuery.variables, environment: "production" } },
    { ...salesQuery, variables: { ...salesQuery.variables, sql: "select 1" } },
    {
      ...salesQuery,
      variables: {
        ...salesQuery.variables,
        start_inclusive: "2024-05-01T04:00:00.0000001Z",
      },
    },
    { ...salesQuery, limit: 2 },
  ]) {
    await expect(executeCommerceQuery(query, dependencies)).rejects.toMatchObject({
      category: "permanent-failure",
      reason: "invalid-query",
    });
  }
  expect(dependencies.rpc).not.toHaveBeenCalled();
});

it.each([
  { columns: ["captured", "captured"], results: [["1", "2"]], hasMore: false },
  { columns: ["captured"], results: [["1", "2"]], hasMore: false },
  { columns: ["captured"], results: [["1"], ["2"]], hasMore: false },
  { columns: ["captured"], results: [[{ unsafe: "nested" }]], hasMore: false },
  { columns: ["captured"], results: [["1"]], hasMore: true },
])("rejects a malformed or truncated commerce envelope %#", async (response) => {
  await expect(executeCommerceQuery(salesQuery, deps(response))).rejects.toMatchObject({
    reason: "invalid-response",
  });
});

it("accepts the scalar variables and bounds emitted by every direct and mixed report compiler", async () => {
  const now = new Date("2024-05-01T17:00:00Z");
  const scope = {
    datasetId: "sole-staging",
    environment: "staging",
    activatedAt: "2024-01-01T00:00:00+00:00",
    schemaVersion: 2,
    financialSource: "warehouse",
    behaviorArchiveCutoff: null,
  } as const;
  const request = (report: string) =>
    parseReportRequest(new URLSearchParams({ report, compare: "true" }), now);
  const queries = [
    ...Object.values(compileFinancialQueries(request("sales"), scope).queries),
    ...Object.values(compileFinancialQueries(request("payments"), scope).queries),
    ...Object.values(compileCommerceHealthQueries(request("health"), scope).queries),
    ...Object.values(compileAcquisitionQueries(request("acquisition"), scope).queries),
    ...Object.values(compileProductQueries(request("products"), scope).queries),
  ];
  const { sessions, customers, cohorts } = compileVisitorQueries(
    request("customers"),
    scope,
    now,
  ).queries;
  queries.push(sessions, customers, cohorts);
  const envelope = { columns: ["orders"], results: [], hasMore: false };
  const mixed = new Set([
    "sole_analytics_acquisition",
    "sole_analytics_acquisition_series",
    "sole_analytics_discovery",
    "sole_analytics_discovery_series",
    "sole_analytics_products",
    "sole_analytics_inventory_demand",
    "sole_analytics_sessions",
  ]);
  for (const query of queries) {
    const response = mixed.has(query.endpoint)
      ? { ...envelope, behaviorAvailable: false, purchaseEvidenceAvailable: false }
      : envelope;
    await expect(executeCommerceQuery(query, deps(response))).resolves.toEqual(response);
  }
});

it("rejects a mixed response that could mistake absent behavioral evidence for zero", async () => {
  const query = {
    ...salesQuery,
    endpoint: "sole_analytics_sessions",
    version: 2,
    limit: 5,
  } satisfies CompiledQuery;
  const response = { columns: ["sessions"], results: [[0]], hasMore: false };
  await expect(executeCommerceQuery(query, deps(response))).rejects.toMatchObject({
    reason: "invalid-response",
  });
});
