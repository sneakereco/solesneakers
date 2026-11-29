import {
  loadAnalyticsReport,
  reportCacheKey,
  type ReportLoaderDependencies,
} from "../../../Source/Features/Reporting/report-cache";
import { PostHogQueryError } from "../../../Source/Features/Reporting/posthog-query";
import { getReport } from "../../../Source/Features/Reporting/report-service";
import { makeAudienceFixture } from "./audience-fixture";
import { request, scope } from "./commerce-fixture";
import {
  createReportStore,
  reserveReportProject,
} from "../../../Source/Features/Reporting/report-store";
import { CommerceQueryError } from "../../../Source/Features/Reporting/commerce-query";
import type { CompiledQuery } from "../../../Source/Features/Reporting/query-contract";

jest.mock("server-only", () => ({}), { virtual: true });
test.each(
  ["invalid-response", "invalid-aggregate", "invalid-summary"].flatMap((fault) =>
    [false, true].map((transientFirst) => ({ fault, transientFirst })),
  ),
)(
  "multiple required outcomes are decisive regardless of order: $fault, transient first $transientFirst",
  async ({ fault, transientFirst }) => {
    const { deps, tick } = setup();

    const r = request("sales");
    expect((await loadAnalyticsReport(r, deps)).data).not.toBeNull();
    tick(301);
    const transient = Promise.withResolvers<unknown>(),
      invalid = Promise.withResolvers<unknown>();
    const both = Promise.withResolvers<void>();
    let calls = 0;
    deps.direct.executeCommerce = (q) => {
      if (++calls === 2) both.resolve();
      return (q.endpoint === "sole_analytics_sales_series") ===
        (fault === "invalid-summary")
        ? transient.promise
        : invalid.promise;
    };
    const pending = loadAnalyticsReport(r, deps);
    await both.promise;
    const failTransient = () =>
      transient.reject(
        new PostHogQueryError({ status: "retryable", reason: "provider-unavailable" }),
      );
    const failOther = () =>
      fault === "invalid-response"
        ? invalid.reject(
            new PostHogQueryError({ status: "retryable", reason: "invalid-response" }),
          )
        : invalid.resolve({ columns: ["bad"], results: [[1]], hasMore: false });
    (transientFirst ? failTransient : failOther)();
    await new Promise((resolve) => setImmediate(resolve));
    (transientFirst ? failOther : failTransient)();
    expect(await pending).toMatchObject({ state: "unavailable", data: null });
    expect(calls).toBe(2);
  },
);
test.each(["acknowledged", "timeout"])(
  "subsecond initial shared 429 transition is attempted within deadline: %s",
  async (outcome) => {
    const { deps } = setup(),
      store = deps.store!;
    const timeout = outcome === "timeout" ? 45 : 800;
    const original = global.fetch;
    const aborted = jest.fn();
    const received = jest.fn();
    global.fetch = jest.fn((input, init) => {
      received(input);
      if (outcome === "acknowledged")
        return Promise.resolve(Response.json({ result: 1 }));
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => {
            aborted();
            reject(Error("stopped"));
          },
          { once: true },
        );
      });
    });
    try {
      const live = createReportStore();
      store.cooldown = jest.fn(live.cooldown);
      const gate = reserveReportProject(
        "short-budget-" + outcome,
        store,
        performance.now() + timeout,
      )!;
      const start = performance.now();
      try {
        await gate.rateLimited("permit", 30000);
        expect(gate.isBlocked()).toBe(true);
      } finally {
        gate.close();
      }
      expect(received).toHaveBeenCalledTimes(1);
      expect(store.cooldown).toHaveBeenCalledTimes(1);
      const args = jest.mocked(store.cooldown).mock.calls[0];
      expect(args[3]).toBeGreaterThan(0);
      expect(args[3]).toBeLessThanOrEqual(timeout);
      if (outcome === "timeout") {
        expect(aborted).toHaveBeenCalledTimes(1);
        expect(performance.now() - start).toBeLessThan(700);
      }
    } finally {
      global.fetch = original;
    }
  },
);
let fixtureProject = 0;
function setup() {
  const f = makeAudienceFixture();
  const entries = new Map<string, string>();
  const locks = new Map<string, string>();
  let now = f.deps.now;
  const deps: ReportLoaderDependencies = {
    project: "us:fixture-" + ++fixtureProject,
    dataset: scope,
    clock: () => now,
    service: getReport,
    execute: jest.fn(f.execute),
    direct: {
      ...f.deps.direct,
      privacyEpoch: "none",
      executeCommerce: jest.fn(f.execute),
      route(query, context, { provider, commerce }) {
        return context.through &&
          !/_(sales(_series)?|payments|health|customers|customer_cohorts)$/.test(
            query.endpoint,
          )
          ? provider(query)
          : commerce(query);
      },
    },
    store: {
      read: (key) => Promise.resolve(entries.get(key) ?? null),
      lock: (key, owner) => {
        if (locks.has(key)) return Promise.resolve(false);
        locks.set(key, owner);
        return Promise.resolve(true);
      },
      finish: (key, owner, value) => {
        if (locks.get(key) === owner) {
          if (value) entries.set(key, value);
          locks.delete(key);
        }
        return Promise.resolve();
      },
      admit: () => Promise.resolve("ok"),
      release: async () => {},
      cooldown: async () => {},
    },
  };
  return {
    f,
    deps,
    entries,
    tick: (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    },
  };
}
test("overview keeps verified sales when traffic queries exhaust the query budget", async () => {
  jest.useFakeTimers();
  try {
    const { deps, f } = setup();
    f.sale("guest", "guest");
    deps.direct.executeCommerce = (query) =>
      new Promise((resolve) => setTimeout(() => resolve(f.execute(query)), 6_000));
    deps.execute = (_query, timeoutMs) => {
      return new Promise((_, reject) =>
        setTimeout(
          () => reject(new PostHogQueryError({ status: "retryable", reason: "timeout" })),
          timeoutMs,
        ),
      );
    };
    const completed = jest.fn();
    const pending = loadAnalyticsReport(request("overview"), deps).then(completed);
    try {
      await jest.advanceTimersByTimeAsync(19_500);
      expect(completed).toHaveBeenCalledWith(
        expect.objectContaining({
          state: "ready",
          data: expect.objectContaining({
            summary: expect.objectContaining({
              confirmedOrders: 1,
              sessions: null,
              visitors: null,
            }),
            series: [expect.objectContaining({ sessions: null, visitors: null })],
          }),
          coverage: expect.arrayContaining([
            expect.objectContaining({
              code: "component-unavailable",
              metric: "sessions",
            }),
            expect.objectContaining({
              code: "component-unavailable",
              metric: "visitorSeries",
            }),
          ]),
        }),
      );
    } finally {
      await jest.advanceTimersByTimeAsync(1000);
      await pending;
    }
  } finally {
    jest.useRealTimers();
  }
});

test("the canonical request partitions every scope and joins identical concurrent loaders", async () => {
  const { deps, entries } = setup();
  const r = request("payments");
  expect(reportCacheKey(r, scope)).not.toBe(
    reportCacheKey({ ...r, source: "example" }, scope),
  );
  expect(reportCacheKey(r, scope)).not.toBe(
    reportCacheKey(r, { ...scope, activatedAt: "2026-06-02T00:00:00.000Z" }),
  );
  const [a, b] = await Promise.all([
    loadAnalyticsReport(r, deps),
    loadAnalyticsReport(r, deps),
  ]);
  expect(a.state).toBe("empty");
  expect(b).toEqual(a);
  expect(deps.direct.executeCommerce).toHaveBeenCalledTimes(1);
  await loadAnalyticsReport(r, {
    ...deps,
    direct: { ...deps.direct, privacyEpoch: "1" },
  });
  expect(entries.size).toBe(2);
});
test("a partitioned cooldown transition retains its permit, blocks fresh scopes and coalesces recovery", async () => {
  const { deps, f } = setup();
  deps.dataset = { ...scope, activatedAt: "2026-06-28T00:00:00.000Z" };
  const store = deps.store!;
  store.release = jest.fn().mockResolvedValue(undefined);
  const recovery = Promise.withResolvers<void>();
  const cooldown = jest
    .fn()
    .mockRejectedValueOnce(new Error("partition"))
    .mockRejectedValueOnce(new Error("partition"))
    .mockImplementation(() => recovery.promise);
  store.cooldown = cooldown;
  deps.execute = jest.fn().mockRejectedValue(
    new PostHogQueryError({
      status: "retryable",
      reason: "rate-limited",
      retryAfterMs: 30000,
    }),
  );
  expect((await loadAnalyticsReport(request("customers"), deps)).state).toBe(
    "unavailable",
  );
  expect(store.release).not.toHaveBeenCalled();
  expect(cooldown).toHaveBeenCalledTimes(2);
  // Admission has recovered but a missing distributed record must not reopen this project.
  deps.execute = jest.fn(f.execute);
  const elapsed = performance.now() + 1500;
  const monotonic = jest.spyOn(performance, "now").mockReturnValue(elapsed);
  try {
    const results = Promise.all(
      ["one", "two"].map((source) =>
        loadAnalyticsReport(request("customers", "source=" + source), deps),
      ),
    );
    await new Promise((resolve) => setImmediate(resolve));
    expect(cooldown).toHaveBeenCalledTimes(3);
    const [project, owner, delay] = cooldown.mock.calls[2];
    expect([project, owner]).toEqual(cooldown.mock.calls[0].slice(0, 2));
    expect(delay).toBeLessThan(30000);
    recovery.resolve();
    expect((await results).map((r) => r.state)).toEqual(["unavailable", "unavailable"]);
    expect(deps.execute).not.toHaveBeenCalled();
  } finally {
    recovery.resolve();
    monotonic.mockRestore();
  }
});
test("an already pending second-scope Redis admission cannot reopen the provider after a 429", async () => {
  const { deps } = setup(),
    store = deps.store!;
  deps.dataset = { ...scope, activatedAt: "2026-06-28T00:00:00.000Z" };
  const started = Promise.withResolvers<void>(),
    respond = Promise.withResolvers<unknown>();
  const requested = Promise.withResolvers<void>(),
    admitted = Promise.withResolvers<"ok">();
  deps.execute = jest.fn(() => {
    started.resolve();
    return respond.promise;
  });
  store.admit = jest
    .fn()
    .mockResolvedValueOnce("ok")
    .mockImplementationOnce(() => {
      requested.resolve();
      return admitted.promise;
    });
  store.cooldown = jest.fn().mockRejectedValue(new Error("write uncertain"));
  store.release = jest.fn().mockResolvedValue(undefined);
  const first = loadAnalyticsReport(request("customers"), deps);
  await started.promise;
  const second = loadAnalyticsReport(request("customers", "source=second"), deps);
  await requested.promise;
  respond.reject(
    new PostHogQueryError({
      status: "retryable",
      reason: "rate-limited",
      retryAfterMs: 30000,
    }),
  );
  expect((await first).state).toBe("unavailable");
  admitted.resolve("ok");
  expect((await second).state).toBe("unavailable");
  expect(deps.execute).toHaveBeenCalledTimes(1);
  expect(store.release).toHaveBeenCalledTimes(1);
  expect(jest.mocked(store.release).mock.calls[0]).toEqual(
    jest.mocked(store.admit).mock.calls[1],
  );
});
test("a transient commerce outage after expiry can only serve the matching prior report", async () => {
  const { deps, tick } = setup();
  const r = request("payments");

  const first = await loadAnalyticsReport(r, deps);
  tick(301);
  const limited = {
    ...deps,
    direct: {
      ...deps.direct,
      executeCommerce: () =>
        Promise.reject(new CommerceQueryError("retryable", "database-unavailable")),
    },
  };
  const stale = await loadAnalyticsReport(r, limited);
  expect(stale).toMatchObject({ asOf: first.asOf, data: first.data, state: "stale" });
  expect(await loadAnalyticsReport({ ...r, source: "other" }, limited)).toMatchObject({
    state: "unavailable",
    data: null,
  });
  tick(901);
  expect(await loadAnalyticsReport(r, limited)).toMatchObject({
    state: "unavailable",
    data: null,
  });
});
test.each(["sales", "acquisition"])(
  "historical activity-basis %s can reuse a heavy result for 300 seconds",
  async (report) => {
    const { deps, tick } = setup();

    const r = request(report);
    const initial = await loadAnalyticsReport(r, deps);
    tick(299);
    expect((await loadAnalyticsReport(r, deps)).asOf).toBe(initial.asOf);
    tick(2);
    expect((await loadAnalyticsReport(r, deps)).asOf).not.toBe(initial.asOf);
  },
);
test("the provider lanes serialize requests and provider quota does not gate sales", async () => {
  const { f, deps } = setup();
  let active = 0,
    max = 0;
  deps.execute = async (q) => {
    max = Math.max(max, ++active);
    try {
      await new Promise((resolve) => setTimeout(resolve, 3));
      return await f.execute(q);
    } finally {
      active--;
    }
  };
  const r = request("overview", "compare=true");
  expect((await loadAnalyticsReport(r, deps)).data).not.toBeNull();
  expect(max).toBe(2);
  deps.store!.admit = () => Promise.resolve("limited");
  deps.execute = jest.fn(f.execute);
  const limited = await loadAnalyticsReport(request("sales"), deps);
  expect(limited).toMatchObject({ data: { confirmedOrders: 0 }, state: "empty" });
  expect(deps.execute).not.toHaveBeenCalled();
});
test("a cache store failure preserves direct commerce and redacts the failure", async () => {
  const { deps } = setup();
  deps.store!.read = () => Promise.reject(new Error("private-fixture"));
  const result = await loadAnalyticsReport(request("payments"), deps);
  expect(result).toMatchObject({ data: { paidOrders: 0 }, state: "empty" });
  expect(JSON.stringify(result)).not.toContain("private-fixture");
  expect(deps.execute).not.toHaveBeenCalled();
});
test("a stale active window is suppressed even when the prior result remains eligible", async () => {
  const { deps, tick } = setup();
  const r = request("customers");
  const a = await loadAnalyticsReport(r, deps);
  expect(a.data).toMatchObject({ activeFiveMinuteVisitors: 0 });
  tick(301);
  deps.direct.executeCommerce = () =>
    Promise.reject(new CommerceQueryError("retryable", "database-unavailable"));
  deps.execute = () =>
    Promise.reject(
      new PostHogQueryError({
        status: "retryable",
        reason: "rate-limited",
        retryAfterMs: 120000,
      }),
    );
  const b = await loadAnalyticsReport(r, deps);
  expect(b).toMatchObject({
    state: "stale",
    asOf: a.asOf,
    data: { activeWindow: null, activeFiveMinuteVisitors: null },
  });
  expect(b.coverage).toContainEqual(
    expect.objectContaining({ metric: "activeFiveMinuteVisitors" }),
  );
});
test("limited optional behavior preserves newer independently verified product sections", async () => {
  const { deps, f, tick } = setup();
  const r = request("products");
  await loadAnalyticsReport(r, deps);
  tick(61);
  deps.execute = async (q) => {
    if (q.endpoint === "sole_analytics_products")
      throw new PostHogQueryError({ status: "retryable", reason: "network" });
    return f.execute(q);
  };
  const b = await loadAnalyticsReport(r, deps);
  expect(b).toMatchObject({
    data: { products: null, inventory: { recordedVariants: 0 } },
    state: "ready",
  });
});
describe("shared report waits", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test("a cold follower in another worker receives a slow owner's report", async () => {
    const { deps, f } = setup();
    f.sale("guest", "guest");
    // A separate module registry has its own in-memory flights but shares the store.
    let followerLoad!: typeof loadAnalyticsReport;
    jest.isolateModules(() => {
      const worker = jest.requireActual<{
        loadAnalyticsReport: typeof loadAnalyticsReport;
      }>("../../../Source/Features/Reporting/report-cache");
      followerLoad = worker.loadAnalyticsReport;
    });
    expect(followerLoad).not.toBe(loadAnalyticsReport);
    const r = request("sales");
    const ownerExecute = jest.fn(async (compiled: CompiledQuery) => {
      await new Promise((resolve) => setTimeout(resolve, 10_000));
      return f.execute(compiled);
    });
    const owner = loadAnalyticsReport(r, {
      ...deps,
      direct: { ...deps.direct, executeCommerce: ownerExecute },
    });
    await jest.advanceTimersByTimeAsync(0);
    expect(ownerExecute).toHaveBeenCalledTimes(2);
    const follower = followerLoad(r, deps);
    await jest.advanceTimersByTimeAsync(11_000);
    const expected = await owner;
    expect(expected).toMatchObject({ state: "ready", data: { confirmedOrders: 1 } });
    await expect(follower).resolves.toEqual(expected);
    expect(deps.execute).not.toHaveBeenCalled();
  });

  test("a cold follower exhausts its deadline without bypassing the lock", async () => {
    const { deps } = setup();
    deps.store!.lock = jest.fn().mockResolvedValue(false);
    const complete = jest.fn();
    const pending = loadAnalyticsReport(request("sales"), deps).then(complete);
    await jest.advanceTimersByTimeAsync(19_999);
    expect(complete).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await pending;
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ state: "unavailable", data: null }),
    );
    expect(deps.store!.lock).toHaveBeenCalledTimes(1);
    expect(deps.execute).not.toHaveBeenCalled();
  });

  test("an eligible stale report is returned promptly while another worker refreshes", async () => {
    const { deps, tick } = setup();

    const r = request("sales");
    const prior = await loadAnalyticsReport(r, deps);
    tick(301);
    jest.mocked(deps.execute).mockClear();
    deps.store!.lock = jest.fn().mockResolvedValue(false);
    const complete = jest.fn();
    const pending = loadAnalyticsReport(r, deps).then(complete);
    await jest.advanceTimersByTimeAsync(1_250);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ state: "stale", asOf: prior.asOf, data: prior.data }),
    );
    await pending;
    expect(deps.execute).not.toHaveBeenCalled();
  });
});
