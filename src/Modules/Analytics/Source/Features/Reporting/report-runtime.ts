import "server-only";

import { createScopedSupabaseAdminClient } from "@/lib/supabase/service-role";
import type { DatasetScope } from "../CommerceFacts/contract";
import { createFactRepository } from "../CommerceFacts/repository";
import { resolveActiveDataset } from "../Configuration/dataset";
import { readNativeRetentionPolicy } from "../Configuration/native-retention";
import {
  readCommerceEnvironment,
  readServerAnalyticsConfig,
} from "../Configuration/server-config";
import { analyticsInstantMicros } from "../EventDelivery/instant";
import type { ReportRequest } from "../ReportContract/types";
import {
  behaviorEvidenceSchema,
  decodeBehaviorEvidence,
  IncompleteBehaviorProjectionError,
  type BehaviorEvidence,
} from "./behavior-evidence";
import { executeCommerceQuery } from "./commerce-query";
import { executePostHogQuery } from "./posthog-query";
import { loadAnalyticsReport, type ReportLoaderDependencies } from "./report-cache";
import { getReport } from "./report-service";
import { createReportStore } from "./report-store";
import {
  CSV_EXECUTION,
  ExportScopeError,
  type BehaviorEndpoint,
  type CompiledQuery,
  type CsvExecution,
} from "./query-contract";
import { compileBehaviorQuery } from "./queries/native-behavior";

const noLegacyObservations = { native: [], archive: [], observation: null };

function aggregate(columns: string[], results: unknown[][]) {
  return { columns, results, hasMore: false };
}

function nativeRankedRows(query: CompiledQuery, evidence: BehaviorEvidence) {
  const start = Number(query.variables.page_start);
  const end = Number(query.variables.page_end);
  const keyOrder = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  if (evidence.acquisition && query.variables.sort === "sessions") {
    const { groups, invalidEvents } = evidence.acquisition;
    return aggregate(
      [
        "axis",
        "label",
        "sessions",
        "purchasing",
        "confirmed",
        "revenue",
        "known",
        "missing",
        "total",
        "eligible_orders",
        "attributed_orders",
        "invalid_events",
      ],
      ["source", "channel", "campaign", "placement"].flatMap((axis) => {
        const ranked = groups
          .filter((row) => row.axis === axis)
          .sort((a, b) => b.sessions - a.sessions || keyOrder(a.key, b.key));
        const page = ranked.slice(start, end);
        const row = (label: string | null, sessions: number) => [
          axis,
          label,
          sessions,
          0,
          0,
          "0",
          0,
          0,
          ranked.length,
          0,
          0,
          invalidEvents,
        ];
        return page.length
          ? page.map(({ key, sessions }) => row(key, sessions))
          : [row(null, 0)];
      }),
    );
  }
  if (
    query.endpoint === "sole_analytics_products" &&
    evidence.products &&
    query.variables.sort === "views" &&
    !query.variables.variantid
  ) {
    const { groups, invalidEvents } = evidence.products;
    const ranked = groups
      .filter((row) => row.variantId === null)
      .sort((a, b) => b.views - a.views || keyOrder(a.productId, b.productId));
    const page = ranked.slice(start, end);
    const columns = [
      "axis",
      "item",
      "label",
      "pid",
      "brand",
      "brand_name",
      "category",
      "category_name",
      "size",
      "size_name",
      "orders",
      "sold",
      "net_units",
      "net",
      "missing",
      "unknown_units",
      "views",
      "viewed",
      "converted",
      "stock",
      "known_money",
      "additions",
      "selections",
      "requests",
      "stockouts",
      "total",
      "eligible_orders",
      "attributed_orders",
      "unassigned_orders",
      "unassigned_returns",
      "invalid_events",
    ];
    const row = (axis: string, product?: (typeof ranked)[number]) => [
      axis,
      product?.productId ?? null,
      null,
      product?.productId ?? null,
      null,
      null,
      null,
      null,
      null,
      null,
      0,
      0,
      0,
      "0",
      0,
      0,
      product?.views ?? 0,
      product?.viewedSessions ?? 0,
      0,
      null,
      0,
      product?.additions ?? 0,
      product?.selections ?? 0,
      product?.unavailable ?? 0,
      product?.stockouts ?? 0,
      axis === "product" ? ranked.length : 0,
      0,
      0,
      0,
      0,
      invalidEvents,
    ];
    return aggregate(columns, [
      ...(page.length
        ? page.map((product) => row("product", product))
        : [row("product")]),
      ...["variant", "brand", "category", "size"].map((axis) => row(axis)),
    ]);
  }
}

function behaviorOnly(query: CompiledQuery, evidence: BehaviorEvidence) {
  const endpoint = query.endpoint;
  let raw;
  if (endpoint === "sole_analytics_sessions" && evidence.sessions) {
    const { totals, devices, invalidEvents } = evidence.sessions;
    const group = (segment: string, values: typeof totals, invalid: number) => [
      segment,
      values.visitors,
      values.sessions,
      values.viewed,
      values.added,
      values.checkout,
      0,
      0,
      values.usableCheckouts,
      0,
      invalid,
    ];
    raw = aggregate(
      [
        "segment",
        "visitors",
        "sessions",
        "viewed",
        "added",
        "checkout",
        "purchasing",
        "ordered",
        "usable_checkouts",
        "completed_checkouts",
        "invalid_events",
      ],
      [
        group("total", totals, invalidEvents),
        ...devices.map((row) => group(row.device, row, 0)),
      ],
    );
  } else if (endpoint === "sole_analytics_inventory_demand" && evidence.products) {
    const { signals, invalidEvents } = evidence.products;
    raw = aggregate(
      [
        "variants",
        "known",
        "units",
        "in_stock",
        "out_stock",
        "last_stock",
        "invalid_events",
        "stockouts",
        "unavailable",
        "selections",
        "searches",
        "no_results",
      ],
      [
        [
          0,
          0,
          null,
          0,
          0,
          null,
          invalidEvents,
          signals.stockouts,
          signals.unavailable,
          signals.selections,
          signals.searches,
          signals.noResults,
        ],
      ],
    );
  } else if (evidence.acquisitionSeries) {
    raw = aggregate(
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
      evidence.acquisitionSeries.buckets.map((row) => [
        row.period,
        row.sessions,
        0,
        0,
        "0",
        0,
        0,
        row.visitors,
      ]),
    );
  } else raw = nativeRankedRows(query, evidence);
  return (
    raw && {
      ...raw,
      behaviorAvailable: true,
      purchaseEvidenceAvailable: false,
      commerceAvailable: false,
    }
  );
}

function createReportRouter(
  dataset: DatasetScope,
  mode: CsvExecution | undefined,
): NonNullable<ReportLoaderDependencies["direct"]>["route"] {
  // Reuse a projection only when the endpoint and all filter/window variables match.
  const projections = new Map<string, Promise<unknown>>();
  return async (query, context, { commerce, provider }) => {
    const { request, comparison, through, now, behaviorFloor } = context;
    const endpoint = query.endpoint;
    const segmentMode =
      endpoint === "sole_analytics_discovery" ||
      endpoint === "sole_analytics_discovery_series"
        ? "discovery"
        : "purchase_session";
    const projection = endpoint === "sole_analytics_products" ? "product" : "session";
    function read(behaviorEndpoint: BehaviorEndpoint) {
      const compiled = compileBehaviorQuery(behaviorEndpoint, request, dataset, {
        comparison,
        through,
        now,
        mode: segmentMode,
        projection,
      });
      const start = compiled.variables.start_inclusive;
      if (
        typeof start === "string" &&
        analyticsInstantMicros(start) < analyticsInstantMicros(behaviorFloor)
      )
        compiled.variables.start_inclusive = behaviorFloor;
      const key = JSON.stringify(compiled);
      let work = projections.get(key);
      if (!work) {
        work = provider(compiled);
        projections.set(key, work);
      }
      return work;
    }
    function readEvidence(input: Parameters<typeof decodeBehaviorEvidence>[0]) {
      try {
        return decodeBehaviorEvidence(input);
      } catch (error) {
        if (mode === CSV_EXECUTION && error instanceof IncompleteBehaviorProjectionError)
          throw new ExportScopeError();
        throw error;
      }
    }
    async function evidence(
      input: () => Promise<Parameters<typeof decodeBehaviorEvidence>[0]>,
    ) {
      try {
        return readEvidence(await input());
      } catch (error) {
        if (error instanceof ExportScopeError) throw error;
        return null;
      }
    }
    if (endpoint === "sole_analytics_active") {
      const { active } = readEvidence({ active: await read("sole_behavior_active") });
      if (!active) throw Error("Recent activity evidence unavailable.");
      return aggregate(
        ["visitors", "invalid_events"],
        [[active.visitors, active.invalidEvents]],
      );
    }
    if (endpoint === "sole_analytics_visitor_series") {
      const { visitorSeries } = readEvidence({
        visitorSeries: await read("sole_behavior_visitor_series"),
      });
      if (!visitorSeries) throw Error("Visitor series evidence unavailable.");
      return aggregate(
        ["period", "visitors", "sessions"],
        visitorSeries.map(({ period, visitors, sessions }) => [
          period,
          visitors,
          sessions,
        ]),
      );
    }
    if (!through) return commerce(query);
    const needsPurchases =
      endpoint === "sole_analytics_sessions" ||
      endpoint === "sole_analytics_acquisition" ||
      endpoint === "sole_analytics_discovery" ||
      (endpoint === "sole_analytics_products" && !request.variantId);
    let core: Promise<BehaviorEvidence | null>;
    switch (endpoint) {
      case "sole_analytics_sessions":
        core = evidence(async () => ({ sessions: await read("sole_behavior_sessions") }));
        break;
      case "sole_analytics_acquisition":
      case "sole_analytics_discovery":
        core = evidence(async () => ({
          acquisition: {
            mode: segmentMode,
            raw: await read("sole_behavior_acquisition"),
          },
        }));
        break;
      case "sole_analytics_acquisition_series":
      case "sole_analytics_discovery_series":
        core = evidence(async () => ({
          acquisitionSeries: {
            mode: segmentMode,
            raw: await read("sole_behavior_acquisition_series"),
          },
        }));
        break;
      case "sole_analytics_products":
      case "sole_analytics_inventory_demand":
        if (request.brandId || request.categoryId || request.sizeId)
          return commerce(query);
        core = evidence(async () => ({
          products: await read("sole_behavior_product_activity"),
        }));
        break;
      default:
        return commerce(query);
    }
    const [observation, purchases] = await Promise.all([
      core,
      needsPurchases
        ? evidence(async () => ({
            purchases: await read("sole_behavior_purchase_evidence"),
          }))
        : null,
    ]);
    let combined = observation ?? undefined;
    if (observation && purchases) {
      const parsed = behaviorEvidenceSchema.safeParse({
        ...observation,
        purchases: purchases.purchases,
      });
      if (parsed.success) combined = parsed.data;
      else if (mode === CSV_EXECUTION) throw new ExportScopeError();
    }
    try {
      return await commerce(query, combined);
    } catch (error) {
      if (error instanceof ExportScopeError) throw error;
      const available = combined && behaviorOnly(query, combined);
      if (
        mode === CSV_EXECUTION &&
        available &&
        ((request.report === "acquisition" && combined?.acquisition) ||
          (request.report === "products" && endpoint === "sole_analytics_products"))
      )
        throw new ExportScopeError();
      if (available) return available;
      throw error;
    }
  };
}

export async function loadServerReport(
  request: ReportRequest,
  { deadline, mode }: { deadline: number; mode?: CsvExecution },
) {
  const environment = readCommerceEnvironment(process.env);
  const config = readServerAnalyticsConfig(process.env);
  const clock = () => new Date();
  const unconfigured = () =>
    getReport(request, {
      dataset: null,
      history: noLegacyObservations,
      direct: { behaviorConfigured: false, nativeRetention: null },
      now: clock(),
      execute: () => Promise.reject(new Error("Analytics unavailable.")),
    });
  if (!environment) return unconfigured();

  let remainingBytes = 32 * 1024 * 1024;
  function boundedTransport(signal?: AbortSignal) {
    let tooLarge = false;
    const boundedFetch: typeof fetch = async (input, init) => {
      const upstream = init?.signal;
      const response = await fetch(input, {
        ...init,
        cache: "no-store",
        signal:
          signal && upstream ? AbortSignal.any([signal, upstream]) : (signal ?? upstream),
      });
      if (response.redirected || !response.body) return response;
      let bytes = 0;
      const stream = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            bytes += chunk.byteLength;
            remainingBytes -= chunk.byteLength;
            if (bytes > 8 * 1024 * 1024 || remainingBytes < 0) {
              tooLarge = true;
              controller.error(new Error("Report response exceeded its limit."));
              return;
            }
            controller.enqueue(chunk);
          },
        }),
      );
      return new Response(stream, { status: response.status, headers: response.headers });
    };
    return { fetch: boundedFetch, exceeded: () => tooLarge };
  }
  const metadataClient = () =>
    createScopedSupabaseAdminClient(
      boundedTransport(
        AbortSignal.timeout(
          Math.max(1, Math.min(3000, Math.floor(deadline - performance.now()))),
        ),
      ).fetch,
    );
  let dataset;
  try {
    dataset = await resolveActiveDataset(
      createFactRepository(metadataClient()),
      environment,
      clock(),
    );
  } catch {
    return {
      ...(await unconfigured()),
      state: "unavailable" as const,
      data: null,
      coverage: [
        {
          code: "component-unavailable" as const,
          message: "Analytics dataset metadata is temporarily unavailable.",
        },
      ],
    };
  }
  if (!dataset) return unconfigured();

  const nativeRetention = readNativeRetentionPolicy(process.env);
  let store;
  try {
    store = createReportStore();
  } catch {
    store = null;
  }
  let privacyEpoch: string | null = null;
  if (store) {
    try {
      const { data, error } = await metadataClient().rpc(
        "analytics_report_privacy_epoch",
        {
          p_dataset_id: dataset.datasetId,
        },
      );
      if (!error && typeof data === "string" && /^(none|[0-9]{1,20})$/.test(data))
        privacyEpoch = data;
    } catch {
      // Without a current revocation epoch, query live and bypass stored reports.
    }
  }

  return loadAnalyticsReport(request, {
    mode,
    deadline,
    dataset,
    history: noLegacyObservations,
    clock,
    project: config ? config.apiHost + "/" + config.projectId : "",
    store,
    service: getReport,
    direct: {
      behaviorConfigured: !!config && !!store && !!nativeRetention,
      nativeRetention,
      privacyEpoch,
      route: createReportRouter(dataset, mode),
      executeCommerce: async (query, timeoutMs, behavior) => {
        const bounded = boundedTransport();
        const db = createScopedSupabaseAdminClient(bounded.fetch);
        try {
          return await executeCommerceQuery(query, {
            db,
            datasetId: dataset.datasetId,
            timeoutMs,
            behavior,
          });
        } catch (error) {
          if (bounded.exceeded() && mode === CSV_EXECUTION) throw new ExportScopeError();
          throw error;
        }
      },
    },
    execute: async (query, timeoutMs) => {
      const bounded = boundedTransport();
      try {
        return await executePostHogQuery(query, {
          config,
          now: clock,
          fetch: bounded.fetch,
          timeoutMs,
          mode,
        });
      } catch (error) {
        if (bounded.exceeded() && mode === CSV_EXECUTION) throw new ExportScopeError();
        throw error;
      }
    },
  });
}
