import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { DatasetScope } from "../CommerceFacts/contract";
import {
  warehouseFreshness,
  type HistoryEvidence,
} from "../EventDelivery/history-source";
import { analyticsInstantMicros as micros } from "../EventDelivery/instant";
import type {
  ReportRequest,
  ReportDataMap,
  ReportEnvelope,
  ReportId,
  CustomerPeriod,
} from "../ReportContract/types";
import type { getReport, ReportQueryContext } from "./report-service";
import { resolveReportCoverage, type DirectReportCoverage } from "./report-coverage";
import type { BehaviorEvidence } from "./behavior-evidence";
import {
  CSV_EXECUTION,
  ExportScopeError,
  type CompiledQuery,
  type CsvExecution,
} from "./query-contract";
import { checkRankedExport } from "./csv-export";
import {
  isTransientReportError,
  PostHogQueryError,
  QUERY_TIMEOUT_MS,
} from "./posthog-query";
import { reserveReportProject, type ReportStore } from "./report-store";
import { CommerceQueryError } from "./commerce-query";

type Envelope = ReportEnvelope<ReportDataMap[ReportId]>;
type CommerceTransport = (
  query: CompiledQuery,
  timeoutMs: number,
  behavior?: BehaviorEvidence,
) => Promise<unknown>;
type TransportLanes = {
  provider: (query: CompiledQuery) => Promise<unknown>;
  commerce: (query: CompiledQuery, behavior?: BehaviorEvidence) => Promise<unknown>;
};
type DirectTransport = DirectReportCoverage & {
  privacyEpoch: string | null;
  executeCommerce: CommerceTransport;
  route: (
    query: CompiledQuery,
    context: ReportQueryContext,
    lanes: TransportLanes,
  ) => Promise<unknown>;
};
export interface ReportLoaderDependencies {
  dataset: DatasetScope | null;
  history: HistoryEvidence;
  project: string;
  clock: () => Date;
  service: typeof getReport;
  store: ReportStore | null;
  execute: (query: CompiledQuery, timeoutMs: number) => Promise<unknown>;
  direct?: DirectTransport;
  mode?: CsvExecution;
  deadline?: number;
}

function digest(value: unknown) {
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([k, x]) => [k, stable(x)]),
          )
        : v;
  return createHash("sha256")
    .update(JSON.stringify(stable(value)))
    .digest("hex");
}
export function reportCacheKey(request: ReportRequest, dataset: DatasetScope) {
  return digest({ request, dataset });
}
const flights = new Map<string, Promise<Envelope>>();
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
// The report store caps each Redis operation at one second.
const REPORT_STORE_TIMEOUT_MS = 1000;
// Releasing the last permit and finishing the cache owner run in sequence.
const REPORT_SETTLEMENT_RESERVE_MS = 2 * REPORT_STORE_TIMEOUT_MS + 250;
const MIXED_COMMERCE_RESERVE_MS = 3500;
const MAX_CONCURRENT_COMMERCE = 64;
let commerceInFlight = 0;
const temporary = () =>
  new PostHogQueryError({ status: "retryable", reason: "provider-unavailable" });
const deadlineError = () =>
  new PostHogQueryError({ status: "retryable", reason: "timeout" });

function refreshLive(report: Envelope, now: number): Envelope {
  if (
    report.data &&
    "activeWindow" in report.data &&
    report.data.activeWindow &&
    now - Date.parse(report.data.activeWindow.end) > 300000
  ) {
    const coverage: Envelope["coverage"] = [
      ...report.coverage,
      {
        code: "incomplete-coverage",
        metric: "activeFiveMinuteVisitors",
        message: "The last observed five-minute window is no longer recent.",
      },
    ];
    // A non-null section includes a verified zero or a genuinely empty table.
    const hasPeriodReading = (period: CustomerPeriod | null) =>
      period !== null &&
      (period.attribution !== null || period.devices !== null || period.cohorts !== null);
    if (!hasPeriodReading(report.data) && !hasPeriodReading(report.data.comparison)) {
      return { ...report, state: "unavailable", data: null, coverage };
    }
    return {
      ...report,
      data: { ...report.data, activeWindow: null, activeFiveMinuteVisitors: null },
      coverage,
    };
  }
  return report;
}
function freshSeconds(r: ReportRequest, now: number) {
  return r.dateBasis === "order-cohort" ||
    ["customers", "products", "health", "overview", "payments"].includes(r.report) ||
    now - Date.parse(r.range.endExclusive) < 86400000
    ? 60
    : 300;
}
function decode(value: string | null, key: string, now: number): Envelope | null {
  if (!value || Buffer.byteLength(value) > 1024 * 1024) return null;
  try {
    const record = JSON.parse(value);
    if (
      record.key !== key ||
      !record.report?.data ||
      !["ready", "stale", "empty"].includes(record.report.state)
    )
      return null;
    const age = now - Date.parse(record.report.asOf);
    return age >= 0 && age < 900000 ? refreshLive(record.report, now) : null;
  } catch {
    return null;
  }
}
function stale(report: Envelope): Envelope {
  if (report.data === null) return report;
  return {
    ...report,
    state: "stale",
    data: report.data,
    coverage: [
      ...report.coverage,
      {
        code: "component-unavailable",
        message:
          "Reporting is temporarily unavailable. Showing the last verified result at its original as-of time.",
      },
    ],
  };
}

/** Two local lanes avoid polling Redis against our own fan-out. The atomic store
 * independently admits each call across all workers and both representations. */
function execution(
  deps: Pick<ReportLoaderDependencies, "store" | "execute" | "mode">,
  project: string,
  deadline: number,
  queryDeadline = deadline,
  maxCalls = 10,
) {
  const store = deps.store;
  // Fit admission before the report's query deadline so it cannot consume
  // the time reserved for mapping the result and settling Redis.
  const admissionDeadline =
    queryDeadline < deadline ? queryDeadline - REPORT_STORE_TIMEOUT_MS : queryDeadline;
  let localProject: ReturnType<typeof reserveReportProject> | undefined;
  const lanes = [Promise.resolve(), Promise.resolve()];
  let calls = 0,
    stopped = false,
    transient = false,
    permanent = false,
    exportError = false;
  const execute = (q: CompiledQuery) => {
    const index = calls++ % 2;
    if (calls > maxCalls) return Promise.reject(temporary());
    const task = lanes[index].then(async () => {
      if (stopped || !store) throw temporary();
      const gate = (localProject ??= reserveReportProject(project, store, deadline));
      if (!gate) throw temporary();
      const id = randomUUID();
      let acquired = false;
      try {
        for (let delay = 150; ; delay = Math.min(delay * 2, 500)) {
          if (stopped || performance.now() >= admissionDeadline) throw deadlineError();
          if (await gate.blocked()) throw temporary();
          if (stopped || performance.now() >= admissionDeadline) throw deadlineError();
          const admission = await store.admit(project, id);
          if (admission === "ok") {
            acquired = true;
            break;
          }
          if (admission !== "busy") throw temporary();
          const remaining = admissionDeadline - performance.now();
          if (remaining > 0) await sleep(Math.min(delay, remaining));
        }
        if (gate.isBlocked()) throw temporary();
        const remaining = Math.floor(queryDeadline - performance.now());
        if (stopped || remaining < 1) throw deadlineError();
        const raw = await deps.execute(q, Math.min(QUERY_TIMEOUT_MS, remaining));
        if (deps.mode === CSV_EXECUTION) checkRankedExport(q, raw);
        return raw;
      } catch (error) {
        if (error instanceof ExportScopeError) {
          exportError = true;
          stopped = true;
        } else if (isTransientReportError(error)) {
          transient = true;
          if (error.reason === "rate-limited") {
            stopped = true;
            // Only the coordinated transition may release this permit, even if
            // the response to that Redis write is lost.
            acquired = false;
            await gate.rateLimited(
              id,
              Math.min(3600000, Math.max(1000, error.retryAfterMs ?? 60000)),
            );
          }
        } else permanent = true;
        throw error;
      } finally {
        if (acquired) await store.release(project, id).catch(() => {});
      }
    });
    lanes[index] = task.then(
      () => {},
      () => {},
    );
    return task;
  };
  return {
    execute,
    close: async () => {
      stopped = true;
      await Promise.all(lanes);
      localProject?.close();
    },
    transientOnly: () => transient && !permanent,
    exportFailed: () => exportError,
  };
}

function commerceExecution(
  execute: CommerceTransport,
  deadline: number,
  mode?: CsvExecution,
) {
  const lanes = [Promise.resolve(), Promise.resolve()];
  let calls = 0;
  let stopped = false;
  return {
    execute(query: CompiledQuery, behavior?: BehaviorEvidence) {
      const index = calls++ % lanes.length;
      const task = lanes[index].then(async () => {
        const remaining = Math.floor(deadline - performance.now());
        if (stopped || remaining < 1) throw deadlineError();
        if (commerceInFlight >= MAX_CONCURRENT_COMMERCE)
          throw new CommerceQueryError("retryable", "database-unavailable");
        commerceInFlight++;
        try {
          const raw = await execute(
            query,
            Math.min(QUERY_TIMEOUT_MS, remaining),
            behavior,
          );
          if (mode === CSV_EXECUTION) checkRankedExport(query, raw);
          return raw;
        } finally {
          commerceInFlight--;
        }
      });
      lanes[index] = task.then(
        () => {},
        () => {},
      );
      return task;
    },
    close: () => {
      stopped = true;
      return Promise.all(lanes);
    },
  };
}

export function createObservationQueryBudget(
  deps: Pick<ReportLoaderDependencies, "project" | "store" | "execute">,
  deadline: number,
) {
  if (!deps.store) throw new Error("Shared report budget unavailable");
  return execution(deps, providerBudgetKey(deps.project), deadline);
}
function providerBudgetKey(project: string) {
  return "sole:analytics:v1:{" + digest(project) + "}";
}
export async function loadAnalyticsReport(
  request: ReportRequest,
  deps: ReportLoaderDependencies,
): Promise<Envelope> {
  const now = deps.clock(),
    deadline = deps.deadline ?? performance.now() + 20000;
  const { direct } = deps;
  const resolved = resolveReportCoverage(
    request,
    deps.dataset,
    deps.history,
    now,
    false,
    direct,
  );
  if (resolved.kind === "failure") return resolved.envelope;
  const failed = (): Envelope => ({
    ...resolved.base,
    state: "unavailable",
    data: null,
    coverage: [
      ...resolved.coverage,
      {
        code: "component-unavailable",
        message: "The reporting source is temporarily unavailable.",
      },
    ],
  });
  const store = deps.store;
  if ((!store && !direct) || performance.now() >= deadline) return failed();
  const project = providerBudgetKey(deps.project);
  async function runWorker(queryDeadline: number) {
    const provider = execution(
      deps,
      project,
      deadline,
      direct ? queryDeadline - MIXED_COMMERCE_RESERVE_MS : queryDeadline,
      direct ? 12 : 10,
    );
    const commerce =
      direct && commerceExecution(direct.executeCommerce, queryDeadline, deps.mode);
    let transientUnavailable = false;
    let partial = false;
    let report: Envelope;
    try {
      report = await deps.service(request, {
        dataset: deps.dataset,
        history: deps.history,
        direct,
        now,
        execute:
          direct && commerce
            ? (query, context) =>
                direct.route(query, context!, {
                  provider: provider.execute,
                  commerce: commerce.execute,
                })
            : provider.execute,
        mode: deps.mode,
        onTransientUnavailable: () => {
          transientUnavailable = true;
        },
        onSourceFailure: () => {
          partial = true;
        },
      });
    } finally {
      await Promise.all([provider.close(), commerce?.close()]);
    }
    if (provider.exportFailed()) throw new ExportScopeError();
    return {
      report: refreshLive(report, deps.clock().getTime()),
      transientUnavailable,
      cacheable: !provider.transientOnly() && (!direct || !partial),
    };
  }
  const behaviorReport = request.report !== "sales" && request.report !== "payments";
  const { behaviorFloor } = resolved;
  function clippedNativeScope(start: string, end: string) {
    if (micros(end) <= micros(behaviorFloor)) return "expired";
    return micros(start) < micros(behaviorFloor) ? behaviorFloor : null;
  }
  const key =
    (direct ? "sole:report:v3:{" : "sole:report:v2:{") +
    digest(
      direct
        ? [
            behaviorReport ? project : null,
            reportCacheKey(request, resolved.dataset),
            deps.mode === CSV_EXECUTION ? "csv" : "json",
            direct.privacyEpoch,
            behaviorReport ? direct.nativeRetention : null,
            behaviorReport && direct.behaviorConfigured
              ? [
                  clippedNativeScope(
                    request.range.startInclusive,
                    request.range.endExclusive,
                  ),
                  request.compare
                    ? clippedNativeScope(
                        request.range.comparisonStartInclusive,
                        request.range.comparisonEndExclusive,
                      )
                    : null,
                ]
              : null,
          ]
        : [
            project,
            reportCacheKey(request, resolved.dataset),
            deps.mode === CSV_EXECUTION ? "csv" : "json",
            deps.history,
            warehouseFreshness(deps.history?.observation ?? null, now).status,
          ],
    ) +
    "}";
  const isFresh = (r: Envelope) =>
    deps.clock().getTime() - Date.parse(r.asOf) <
    freshSeconds(request, now.getTime()) * 1000;
  const cached = async () => {
    try {
      return decode(await store!.read(key), key, deps.clock().getTime());
    } catch (error) {
      if (!direct) throw error;
      return null;
    }
  };
  const run = async () => {
    if (!store || (direct && direct.privacyEpoch === null))
      return (await runWorker(deadline - REPORT_STORE_TIMEOUT_MS)).report;
    let prior = await cached();
    if (prior && isFresh(prior)) return prior;
    const owner = randomUUID();
    let locked;
    try {
      locked = await store.lock(key, owner);
    } catch (error) {
      if (!direct) throw error;
      return (await runWorker(deadline - REPORT_STORE_TIMEOUT_MS)).report;
    }
    if (!locked) {
      // Keep the short grace period when a stale result can already be served.
      const waitUntil = prior ? Math.min(deadline, performance.now() + 1250) : deadline;
      const maxDelay = prior ? 250 : 1000;
      for (let delay = 250; ; delay = Math.min(delay * 2, maxDelay)) {
        const remaining = waitUntil - performance.now();
        if (remaining <= 0) break;
        await sleep(Math.min(delay, remaining));
        if (performance.now() >= deadline) break;
        prior = await cached();
        if (prior && isFresh(prior)) return prior;
      }
      return prior ? stale(prior) : failed();
    }
    let value: string | null = null;
    try {
      prior = await cached();
      if (prior && isFresh(prior)) return prior;
      const { report, cacheable, transientUnavailable } = await runWorker(
        deadline - REPORT_SETTLEMENT_RESERVE_MS,
      );
      if (report.data) {
        if (cacheable) {
          const candidate = JSON.stringify({ key, report });
          if (Buffer.byteLength(candidate) <= 1024 * 1024) value = candidate;
        }
        return report;
      }
      prior =
        prior &&
        decode(JSON.stringify({ key, report: prior }), key, deps.clock().getTime());
      return prior && report.state === "unavailable" && transientUnavailable
        ? stale(prior)
        : report;
    } finally {
      await store.finish(key, owner, value).catch(() => {});
    }
  };
  const cacheEnabled = !!store && (!direct || direct.privacyEpoch !== null);
  let work = cacheEnabled ? flights.get(key) : run();
  if (!work) {
    if (flights.size >= 32) return failed();
    work = run().finally(() => flights.delete(key));
    flights.set(key, work);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      work,
      new Promise<Envelope>((resolve) => {
        timer = setTimeout(
          () => resolve(failed()),
          Math.max(0, deadline - performance.now()),
        );
      }),
    ]);
    return refreshLive(result, deps.clock().getTime());
  } catch (error) {
    if (error instanceof ExportScopeError) throw error;
    return failed();
  } finally {
    clearTimeout(timer);
  }
}
