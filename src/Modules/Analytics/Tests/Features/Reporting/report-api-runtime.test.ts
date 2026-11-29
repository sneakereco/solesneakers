import { build } from "esbuild";
import { GET as csv } from "@/app/api/admin/analytics/[report]/export/route";
import { GET as json } from "@/app/api/admin/analytics/[report]/route";
import { GET as summary } from "@/app/api/admin/analytics/summary/route";
import { createScopedSupabaseAdminClient } from "@/lib/supabase/service-role";
import { createReportStore } from "../../../Source/Features/Reporting/report-store";
import { scope } from "./commerce-fixture";
import { makeAudienceFixture } from "./audience-fixture";
import {
  validEnv,
  identitySecret,
  privateQueryKey,
} from "../Configuration/config-fixture";
import type { CompiledQuery } from "../../../Source/Features/Reporting/query-contract";
import { behaviorEndpoints } from "../../../Source/Features/Reporting/queries/native-behavior";
import { loadServerReport } from "../../../Source/Features/Reporting/report-runtime";
import { request } from "./commerce-fixture";
import { parseReportRequest } from "../../../Source/Features/ReportContract/filters";

jest.mock("server-only", () => ({}), { virtual: true });
jest.mock("@/lib/auth/session", () => ({
  requireAdminApi: async () => {},
  AuthError: class extends Error {},
}));
jest.mock("@/lib/supabase/service-role", () => ({
  createScopedSupabaseAdminClient: jest.fn(),
}));
jest.mock("../../../Source/Features/Reporting/report-store", () => ({
  ...jest.requireActual("../../../Source/Features/Reporting/report-store"),
  createReportStore: jest.fn(),
}));
const call = (route: typeof csv, report: string, params = "") =>
  route(
    new Request(
      "http://localhost/api/admin/analytics/" +
        report +
        "?from=2026-06-10&to=2026-06-10" +
        params,
    ),
    { params: Promise.resolve({ report }) },
  );
test.each(["disabled", "missing-query-key"])(
  "direct financial reports survive PostHog %s with no provider calls",
  async (setting) => {
    const before = { ...process.env },
      originalFetch = global.fetch;
    const f = makeAudienceFixture();
    try {
      f.sale("committed-order", "buyer");
      Object.assign(process.env, validEnv);
      if (setting === "disabled") process.env.NEXT_PUBLIC_POSTHOG_ENABLED = "false";
      else delete process.env.POSTHOG_QUERY_API_KEY;
      const finance = jest.fn(async (q: CompiledQuery) => f.execute(q));
      jest.mocked(createScopedSupabaseAdminClient).mockReturnValue({
        from: () => ({
          select: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: {
                    dataset_id: scope.datasetId,
                    environment: scope.environment,
                    activated_at: scope.activatedAt,
                    schema_version: 2,
                    financial_source: "events",
                    behavior_archive_cutoff: null,
                  },
                }),
            }),
          }),
        }),
        rpc: (name: string, args: Record<string, unknown>) => {
          if (name === "analytics_report_privacy_epoch")
            return Promise.resolve({ data: "none" });
          if (name !== "analytics_commerce_query")
            throw Error("The financial report must query committed facts directly.");
          expect(args.p_dataset_id).toBe("sole-staging");
          return {
            abortSignal: async (signal: AbortSignal) => {
              expect(signal.aborted).toBe(false);
              return {
                data: await finance({
                  endpoint: ("sole_analytics_" +
                    args.p_operation) as CompiledQuery["endpoint"],
                  version: 1,
                  variables: args.p_variables as CompiledQuery["variables"],
                  limit: Number(args.p_limit),
                  offset: Number(args.p_offset),
                }),
              };
            },
          };
        },
      } as never);
      jest.mocked(createReportStore).mockReturnValue({
        read: () => Promise.resolve(null),
        lock: () => Promise.resolve(true),
        finish: async () => {},
        admit: () => Promise.resolve("limited"),
        release: async () => {},
        cooldown: async () => {},
      });
      const provider = jest.fn(() =>
        Promise.resolve(new Response(null, { status: 429 })),
      );
      global.fetch = provider;
      const response = await call(json, "payments");
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        state: "ready",
        ingestionAsOf: expect.any(String),
        data: { paidOrders: 1 },
      });
      expect(finance).toHaveBeenCalled();
      expect(provider).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
      process.env = before;
      f.db.close();
    }
  },
);
function attachTransports(f: ReturnType<typeof makeAudienceFixture>) {
  const state = {
    productTruncated: false,
    providerFailure: new Set<string>(),
    hiddenTruncation: false,
    privacyEpoch: "none" as string | null,
    databaseFailure: new Set<string>(),
    commerceTimeout: false,
    oversizedProjection: false,
    oversizedNormalizedPurchases: false,
    archiveCutoff: null as string | null,
    mixedSnapshotMismatch: false,
    datasetMetadataFailure: false,
  };
  const stored = new Map<string, string>();
  const seenDb = jest.fn(async (operation: string, signal: AbortSignal) => {
    if (state.commerceTimeout) {
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      return false;
    }
    return !state.databaseFailure.has(operation);
  });
  const admitted = jest.fn(() => Promise.resolve("ok" as const));
  const cooldown = jest.fn(async () => {});
  const eq = jest.fn(() => ({
    maybeSingle: () =>
      Promise.resolve({
        ...(state.datasetMetadataFailure ? { error: { message: "DB unavailable" } } : {}),
        data: {
          dataset_id: scope.datasetId,
          environment: scope.environment,
          activated_at: scope.activatedAt,
          schema_version: 2,
          financial_source: "warehouse",
          behavior_archive_cutoff: state.archiveCutoff,
        },
      }),
  }));
  const databaseQueries: CompiledQuery[] = [];
  const purchaseInputs: unknown[] = [];
  const providerQueries: CompiledQuery[] = [];
  jest.mocked(createScopedSupabaseAdminClient).mockReturnValue({
    from: () => ({ select: () => ({ eq }) }),
    rpc: (name: string, args: Record<string, unknown>) => {
      expect(args.p_dataset_id).toBe("sole-staging");
      if (name === "analytics_report_privacy_epoch")
        return Promise.resolve({ data: state.privacyEpoch });
      if (name !== "analytics_commerce_query") throw new Error("Unexpected report RPC.");
      const endpoint = ("sole_analytics_" +
        args.p_operation) as CompiledQuery["endpoint"];
      const q = {
        endpoint,
        version:
          /_(products|inventory_demand|sessions|acquisition|discovery)(?:_series)?$/.test(
            endpoint,
          )
            ? 2
            : 1,
        variables: args.p_variables as CompiledQuery["variables"],
        limit: Number(args.p_limit),
        offset: Number(args.p_offset),
      };
      databaseQueries.push(q);
      return {
        abortSignal: async (signal: AbortSignal) => {
          if (!(await seenDb(String(args.p_operation), signal)))
            return { status: 503, error: { code: "08006" } };
          const result = await f.execute(q);
          if (state.mixedSnapshotMismatch && endpoint === "sole_analytics_sessions") {
            for (const column of ["purchasing", "ordered", "completed_checkouts"]) {
              const index = result.columns.indexOf(column);
              for (const row of result.results) row[index] = 0;
            }
          }
          const source = args.p_behavior as {
            products?: unknown;
            sessions?: unknown;
            acquisition?: unknown;
            acquisitionSeries?: unknown;
            purchases?: unknown;
          } | null;
          if (endpoint === "sole_analytics_sessions")
            purchaseInputs.push(source?.purchases);
          if (
            q.version === 2 &&
            Array.isArray(source?.purchases) &&
            !source.purchases.length
          )
            for (const column of [
              "purchasing",
              "ordered",
              "completed_checkouts",
              "converted",
            ]) {
              const index = result.columns.indexOf(column);
              if (index >= 0) for (const row of result.results) row[index] = 0;
            }
          const flags =
            q.version === 2
              ? {
                  behaviorAvailable: !!(
                    source?.sessions ||
                    source?.products ||
                    source?.acquisition ||
                    source?.acquisitionSeries
                  ),
                  purchaseEvidenceAvailable:
                    Array.isArray(source?.purchases) &&
                    !(
                      state.mixedSnapshotMismatch &&
                      endpoint === "sole_analytics_sessions"
                    ),
                }
              : {};
          const output = { ...result, ...flags };
          if (endpoint === "sole_analytics_products")
            output.hasMore = state.productTruncated;
          return { data: output };
        },
      };
    },
  } as never);
  const read = jest.fn((key: string) => Promise.resolve(stored.get(key) ?? null));
  jest.mocked(createReportStore).mockReturnValue({
    read,
    lock: () => Promise.resolve(true),
    finish: (key, _owner, value) => {
      if (value) stored.set(key, value);
      return Promise.resolve();
    },
    admit: admitted,
    release: async () => {},
    cooldown,
  });
  const fetcher: typeof fetch = (url, init) => {
    expect(new Headers(init?.headers).get("Authorization")).toBe(
      "Bearer " + privateQueryKey,
    );
    const endpoint = String(url).split("/").at(-3) as CompiledQuery["endpoint"];
    const definitions = behaviorEndpoints(scope);
    const definition = definitions.find((def) => def.name === endpoint);
    if (!definition) throw new Error("Only native behavior may call the provider.");
    const query = { ...JSON.parse(String(init?.body)), endpoint };
    providerQueries.push(query);
    if (state.providerFailure.has(endpoint))
      return Promise.resolve(
        new Response(null, { status: 429, headers: { "Retry-After": "10" } }),
      );
    if (state.oversizedProjection && endpoint === "sole_behavior_product_activity")
      return Promise.resolve(
        new Response(new Uint8Array(8 * 1024 * 1024 + 1), { status: 200 }),
      );
    const result = f.executeDefinition(definition, query);
    if (
      state.oversizedNormalizedPurchases &&
      endpoint === "sole_behavior_purchase_evidence"
    ) {
      const candidate = result.results[0];
      expect(candidate).toBeDefined();
      const eventIdColumn = result.columns.indexOf("event_id");
      const rowCountColumn = result.columns.indexOf("projection_rows");
      result.results = Array.from({ length: 2000 }, (_, index) => {
        const row = [...candidate];
        row[eventIdColumn] = f.sid(500 + index);
        row[rowCountColumn] = 2000;
        return row;
      });
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(2 * 1024 * 1024);
    }
    if (state.hiddenTruncation && endpoint === "sole_behavior_product_activity")
      result.results[0][result.columns.indexOf("projection_rows")] =
        result.results.length + 1;
    return Promise.resolve(
      Response.json({
        ...result,
        name: endpoint,
        endpoint_version: definition.version,
        execution_id: "bdbba353-57b6-4ca3-91b5-79c4dada3767",
        debug: identitySecret,
      }),
    );
  };
  global.fetch = jest.fn(fetcher);
  return {
    state,
    stored,
    seenDb,
    admitted,
    cooldown,
    read,
    eq,
    databaseQueries,
    providerQueries,
    purchaseInputs,
  };
}

function runtimeTest(
  name: string,
  check: (
    f: ReturnType<typeof makeAudienceFixture>,
    transport: ReturnType<typeof attachTransports>,
  ) => Promise<void>,
  timeoutMs?: number,
) {
  test(
    name,
    async () => {
      const before = { ...process.env },
        originalFetch = global.fetch;
      const f = makeAudienceFixture();
      try {
        Object.assign(process.env, validEnv);
        process.env.POSTHOG_NATIVE_RETENTION_MONTHS = "none";
        process.env.POSTHOG_NATIVE_RETAINED_FROM = "2026-01-01T00:00:00.000Z";
        await check(f, attachTransports(f));
      } finally {
        global.fetch = originalFetch;
        process.env = before;
        f.db.close();
      }
    },
    timeoutMs,
  );
}

function recordObservedPurchase(f: ReturnType<typeof makeAudienceFixture>) {
  const id = f.sid(500);
  f.db.prepare("insert into events values (?,?,?,?,?)").run(
    id,
    "purchase_confirmed",
    "2026-06-10T12:00:04.000Z",
    f.sid(1),
    JSON.stringify({
      environment: "staging",
      storefront: "sole",
      schema_version: 2,
      dataset_id: scope.datasetId,
      $session_id: f.sid(1),
    }),
  );
  return id;
}

runtimeTest(
  "separates private direct SQL and native behavior without exposing credentials",
  async (f, transport) => {
    f.journey();
    for (const [route, report] of [
      [json, "payments"],
      [csv, "products"],
    ] as const) {
      const res = await call(route, report);
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain(privateQueryKey);
      expect(body).not.toContain(identitySecret);
    }
    expect(transport.eq).toHaveBeenCalledWith("dataset_id", "sole-staging");
    expect(transport.databaseQueries).toContainEqual(
      expect.objectContaining({
        endpoint: "sole_analytics_products",
        version: 2,
        limit: 25000,
        offset: 0,
      }),
    );
    expect(
      transport.providerQueries.every(
        (q) =>
          q.endpoint.startsWith("sole_behavior_") && q.offset === 0 && q.limit <= 2000,
      ),
    ).toBe(true);
    expect(transport.providerQueries).toHaveLength(2);
    transport.state.productTruncated = true;
    const failure = await call(csv, "products", "&sort=views");
    expect(failure.status).toBe(422);
    expect(failure.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await failure.text()).not.toContain(privateQueryKey);
    expect(await (await summary()).json()).toMatchObject({
      state: "empty",
      ingestionAsOf: expect.any(String),
      netMerchandise: { cents: 0, complete: true },
      confirmedOrders: 0,
    });
  },
);

runtimeTest(
  "purchase projection throttle preserves measured traffic and committed finance",
  async (f, transport) => {
    f.journey();
    process.env.POSTHOG_PROJECT_ID = "742";
    transport.state.providerFailure.add("sole_behavior_purchase_evidence");
    const response = await call(json, "overview");
    expect(await response.json()).toMatchObject({
      state: "ready",
      ingestionAsOf: expect.any(String),
      behaviorThrough: "2026-06-11T04:00:00.000Z",
      data: {
        summary: {
          confirmedOrders: 1,
          visitors: 1,
          sessions: 2,
          conversion: { numerator: null, denominator: 2, value: null },
        },
        funnel: [
          expect.any(Object),
          expect.any(Object),
          expect.any(Object),
          expect.any(Object),
          expect.objectContaining({ step: "purchase", sessions: null }),
        ],
      },
    });
    expect(transport.cooldown).toHaveBeenCalled();
    const count = transport.admitted.mock.calls.length;
    const payments = await call(json, "payments");
    expect(await payments.json()).toMatchObject({
      state: "ready",
      data: { paidOrders: 1 },
    });
    expect(transport.admitted).toHaveBeenCalledTimes(count);
  },
);

runtimeTest(
  "failed direct source preserves independently available traffic",
  async (f, transport) => {
    f.journey();
    process.env.POSTHOG_PROJECT_ID = "743";
    for (const operation of [
      "sales",
      "sales_series",
      "sessions",
      "acquisition",
      "products",
    ])
      transport.state.databaseFailure.add(operation);
    const response = await call(json, "overview");
    expect(await response.json()).toMatchObject({
      state: "ready",
      ingestionAsOf: null,
      data: {
        summary: { confirmedOrders: null, sessions: 2, netMerchandise: { cents: null } },
        series: [expect.objectContaining({ confirmedOrders: null, sessions: 2 })],
      },
    });
  },
);

runtimeTest(
  "committed orders affect conversion once the purchase evidence reaches the RPC",
  async (f, transport) => {
    process.env.POSTHOG_PROJECT_ID = "745";
    f.journey();
    const read = async () => (await call(json, "overview")).json();
    expect(await read()).toMatchObject({
      data: {
        summary: { confirmedOrders: 1, conversion: { numerator: 0, denominator: 2 } },
      },
    });
    const eventId = recordObservedPurchase(f);
    transport.stored.clear();
    expect(await read()).toMatchObject({
      data: {
        summary: { confirmedOrders: 1, conversion: { numerator: 1, denominator: 2 } },
      },
    });
    expect(transport.purchaseInputs).toEqual([
      [],
      [
        expect.objectContaining({
          eventId,
          sessionId: f.sid(1),
          purchasedAt: expect.stringMatching(/^2026-06-10T12:00:04\.0+Z$/),
        }),
      ],
    ]);
  },
);

runtimeTest(
  "a mixed snapshot mismatch preserves valid finance and session aggregates",
  async (f, transport) => {
    process.env.POSTHOG_PROJECT_ID = "747";
    f.journey();
    recordObservedPurchase(f);
    transport.state.mixedSnapshotMismatch = true;
    const response = await call(json, "overview");
    expect(await response.json()).toMatchObject({
      data: {
        summary: {
          confirmedOrders: 1,
          sessions: 2,
          conversion: { numerator: null, denominator: 2 },
        },
      },
      coverage: expect.arrayContaining([
        expect.objectContaining({
          code: "component-unavailable",
          metric: "sessions.purchase",
        }),
      ]),
    });
  },
);

runtimeTest(
  "missing native retention policy leaves behavior unknown and finance available",
  async (f, transport) => {
    f.journey();
    delete process.env.POSTHOG_NATIVE_RETENTION_MONTHS;
    const response = await call(json, "overview");
    expect(await response.json()).toMatchObject({
      state: "ready",
      behaviorThrough: null,
      data: { summary: { confirmedOrders: 1, visitors: null, sessions: null } },
    });
    expect(transport.providerQueries).toHaveLength(0);
  },
);

runtimeTest(
  "a later retention floor invalidates cached native results",
  async (f, transport) => {
    f.journey();
    process.env.POSTHOG_PROJECT_ID = "748";
    const read = async () => (await call(json, "overview")).json();
    expect(await read()).toMatchObject({
      data: { summary: { confirmedOrders: 1, sessions: 2 } },
    });
    const calls = transport.providerQueries.length;
    process.env.POSTHOG_NATIVE_RETAINED_FROM = "2026-06-12T00:00:00.000Z";
    expect(await read()).toMatchObject({
      data: { summary: { confirmedOrders: 1, sessions: null } },
    });
    expect(transport.providerQueries).toHaveLength(calls);
  },
);

runtimeTest(
  "dataset metadata failure returns structured unavailability",
  async (_f, transport) => {
    transport.state.datasetMetadataFailure = true;
    const response = await call(json, "overview");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: "unavailable", data: null });
    expect(transport.providerQueries).toHaveLength(0);
  },
);

runtimeTest(
  "native session rankings survive a failed acquisition commerce merge",
  async (f, transport) => {
    f.journey();
    process.env.POSTHOG_PROJECT_ID = "749";
    transport.state.databaseFailure.add("acquisition");
    const response = await call(json, "acquisition", "&sort=sessions");
    expect(await response.json()).toMatchObject({
      data: {
        purchaseSession: {
          attribution: null,
          sources: {
            rows: [
              {
                key: "google",
                sessions: 2,
                purchasingSessions: null,
                confirmedOrders: null,
                revenue: { cents: null },
              },
            ],
          },
        },
      },
    });
    expect((await call(csv, "acquisition", "&sort=sessions")).status).toBe(422);
  },
);

runtimeTest(
  "native product view rankings survive a failed commerce merge",
  async (f, transport) => {
    f.journey();
    process.env.POSTHOG_PROJECT_ID = "750";
    transport.state.databaseFailure.add("products");
    const response = await call(json, "products", "&sort=views");
    expect(await response.json()).toMatchObject({
      data: {
        products: {
          rows: [
            {
              productId: f.pid,
              views: 3,
              confirmedOrders: null,
              netMerchandise: { cents: null },
              availableUnits: null,
              viewToPurchase: { numerator: null, denominator: 2 },
            },
          ],
        },
        variants: null,
        brands: null,
        categories: null,
        sizes: null,
      },
    });
    expect((await call(csv, "products", "&sort=views")).status).toBe(422);
  },
);

runtimeTest(
  "a configured native boundary clips traffic without clipping commerce history",
  async (f, transport) => {
    process.env.POSTHOG_PROJECT_ID = "746";
    f.journey();
    f.sale("before-native-history", "buyer", "2026-06-09T12:00:00.000Z");
    transport.state.archiveCutoff = "2026-06-10T04:00:00.000Z";
    const req = parseReportRequest(
      new URLSearchParams({
        report: "overview",
        from: "2026-06-09",
        to: "2026-06-10",
      }),
      f.deps.now,
    );
    const report = await loadServerReport(req, { deadline: performance.now() + 20000 });
    expect(report).toMatchObject({
      state: "ready",
      data: {
        series: [
          expect.objectContaining({ confirmedOrders: 1, sessions: null }),
          expect.objectContaining({ confirmedOrders: 1, sessions: 2 }),
        ],
      },
    });
    expect(
      transport.providerQueries.every(
        (q) => q.variables.start_inclusive === transport.state.archiveCutoff,
      ),
    ).toBe(true);
  },
);

runtimeTest(
  "cached attribution expires with the revocation epoch and ignores legacy results",
  async (f, transport) => {
    f.journey();
    const current = () => call(json, "sales");
    expect(await (await current()).json()).toMatchObject({
      data: { attribution: { attributedOrders: 1 } },
    });
    const [key, jsonValue] = [...transport.stored.entries()][0];
    transport.stored.clear();
    const legacyKey = key.replace("v3", "v2");
    transport.stored.set(legacyKey, jsonValue.replace(key, legacyKey));
    const count = transport.seenDb.mock.calls.length;
    expect(await (await current()).json()).toMatchObject({
      data: { attribution: { attributedOrders: 1 } },
    });
    expect(transport.seenDb.mock.calls.length).toBeGreaterThan(count);
    f.db.prepare("update analytics_purchase_link_export set active=0").run();
    transport.state.privacyEpoch = "1795900000000000";
    expect(await (await current()).json()).toMatchObject({
      data: { attribution: { attributedOrders: 0 } },
    });
    transport.state.privacyEpoch = null;
    transport.state.databaseFailure.add("sales");
    expect(await (await current()).json()).toMatchObject({
      state: "unavailable",
      data: null,
    });
  },
);

runtimeTest(
  "bounds direct SQL with fresh per-call signals and leaves provider admission unused",
  async (f, transport) => {
    f.journey();
    transport.state.commerceTimeout = true;
    const before = performance.now();
    const report = await loadServerReport(request("sales"), { deadline: before + 2425 });
    expect(report.state).toBe("unavailable");
    const signals = transport.seenDb.mock.calls.map(([, signal]) => signal);
    expect(new Set(signals).size).toBe(2);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect(transport.admitted).not.toHaveBeenCalled();
    expect(performance.now() - before).toBeLessThan(1850);
  },
);

runtimeTest(
  "rejects incomplete or oversized provider projections for complete CSV",
  async (_f, transport) => {
    process.env.POSTHOG_PROJECT_ID = "744";
    transport.state.hiddenTruncation = true;
    expect((await call(csv, "products")).status).toBe(422);
    transport.state.hiddenTruncation = false;
    transport.state.oversizedProjection = true;
    expect((await call(csv, "products")).status).toBe(422);
  },
);
runtimeTest(
  "normalized purchase overflow preserves product activity in JSON and rejects CSV",
  async (f, transport) => {
    process.env.POSTHOG_PROJECT_ID = "751";
    f.journey();
    const label = "summer-".repeat(9) + "a";
    const trackingDimensions = Object.fromEntries(
      ["discovery", "session"].flatMap((prefix) =>
        ["source", "channel", "campaign", "placement"].map((key) => [
          prefix + "_" + key,
          label,
        ]),
      ),
    );
    f.db
      .prepare("update events set properties=json_patch(properties,?)")
      .run(JSON.stringify(trackingDimensions));
    recordObservedPurchase(f);
    transport.state.oversizedNormalizedPurchases = true;
    const report = await call(json, "products");
    expect(await report.json()).toMatchObject({
      data: {
        products: {
          rows: expect.arrayContaining([
            expect.objectContaining({
              views: 3,
              viewToPurchase: { numerator: null, denominator: 2, value: null },
            }),
          ]),
        },
      },
      coverage: expect.arrayContaining([
        expect.objectContaining({
          metric: "products.purchase",
          code: "component-unavailable",
        }),
      ]),
    });
    expect((await call(csv, "products")).status).toBe(422);
  },
  15_000,
);
test("generated analytics client chunks have no server reporting graph or private canaries", async () => {
  const root = "src/Modules/Analytics/Source/Features/";
  const bundle = await build({
    entryPoints: [
      root + "ReportContract/filters.ts",
      root + "VisitorMeasurement/MeasurementProvider.tsx",
      root + "VisitorMeasurement/use-checkout-start.ts",
    ],
    platform: "browser",
    bundle: true,
    splitting: true,
    format: "esm",
    external: ["next/*", "react", "posthog-js", "@supabase/*"],
    write: false,
    outdir: "analytics-canary-chunks",
    metafile: true,
    define: {
      "process.env.POSTHOG_QUERY_API_KEY": JSON.stringify(privateQueryKey),
      "process.env.ANALYTICS_IDENTITY_SECRET": JSON.stringify(identitySecret),
      "process.env.UPSTASH_REDIS_REST_TOKEN": JSON.stringify("cache-secret-canary"),
      "process.env.SUPABASE_SECRET_KEY": JSON.stringify("database-secret-canary"),
    },
  });
  expect(bundle.outputFiles.length).toBeGreaterThan(2);
  expect(
    Object.keys(bundle.metafile.inputs).filter((name) =>
      name.includes("/Features/Reporting/"),
    ),
  ).toEqual([]);
  for (const file of bundle.outputFiles)
    for (const canary of [
      privateQueryKey,
      identitySecret,
      "cache-secret-canary",
      "database-secret-canary",
    ])
      expect(file.text).not.toContain(canary);
});
