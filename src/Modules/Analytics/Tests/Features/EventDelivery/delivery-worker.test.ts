import { randomUUID } from "node:crypto";
import type { PrivateTrackingContext } from "../../../Source/Features/CommerceFacts/repository";
import { readServerAnalyticsConfig } from "../../../Source/Features/Configuration/server-config";
import type { LeasedPublication } from "../../../Source/Features/EventDelivery/delivery-repository";
import { deliverAnalyticsBatch } from "../../../Source/Features/EventDelivery/delivery-worker";
import payloads from "../CommerceFacts/payloads.json";
import { mockFetch, validEnv, now } from "../Configuration/config-fixture";

jest.mock("server-only", () => ({}), { virtual: true });
const timestamp = "2026-09-09T00:00:00Z";

function job(revision = 1): LeasedPublication {
  const orderId = randomUUID();
  return {
    id: randomUUID(),
    leaseToken: randomUUID(),
    leaseExpiresAt: "2026-12-01T00:00:00Z",
    attempt: 1,
    environment: "staging",
    fact: {
      datasetId: "sole-staging",
      factId: "order:" + orderId,
      orderId,
      revision,
      kind: "order",
      currency: "USD",
      effectiveAt: timestamp,
      recordedAt: timestamp,
      buyerKey: `sole-buyer:v1:${"f".repeat(64)}`,
      payload: {
        ...payloads.order,
        paymentMethod: "card",
        fulfillment: "ship",
        status: "paid",
      },
    },
  };
}

function activeContext(visitorId: string = randomUUID()) {
  return {
    publicationId: randomUUID(),
    tracking: {
      receiptId: randomUUID(),
      visitorId,
      sessionId: randomUUID(),
      device: "desktop",
      discovery: { source: "newsletter" },
      purchaseSession: { source: "instagram" },
    } satisfies PrivateTrackingContext,
  };
}

function setup(jobs: LeasedPublication[]) {
  const pending = [...jobs];
  return {
    fetch: mockFetch().mockImplementation(() =>
      Promise.resolve(Response.json({ status: 1 })),
    ),
    config: readServerAnalyticsConfig(validEnv)!,
    now,
    claimPublications: jest.fn((n: number) => Promise.resolve(pending.splice(0, n))),
    completePublication: jest.fn(() => Promise.resolve(true)),
    failPublication: jest.fn(() => Promise.resolve(true)),
    getActivePurchaseContext: jest
      .fn<Promise<ReturnType<typeof activeContext> | null>, [string, string]>()
      .mockResolvedValue(null),
  };
}

const opts = { limit: 200, deadlineMs: 8000 };

it.each([
  { actor: "guest", visitor: randomUUID(), status: 408 },
  { actor: "signed-in", visitor: `sole-buyer:v1:${"e".repeat(64)}`, status: 429 },
  { actor: "guest", visitor: randomUUID(), status: 503 },
])(
  "retries a $actor purchase with the same event UUID after a $status provider loss",
  async ({ visitor, status }) => {
    const original = job();
    const link = activeContext(visitor);
    const first = setup([original]);
    const retry = setup([{ ...original, attempt: 2, leaseToken: randomUUID() }]);
    const received = new Map<string, unknown>();
    function ingest(body: unknown) {
      const { batch } = JSON.parse(String(body));
      expect(batch).toHaveLength(1);
      received.set(batch[0].uuid, batch[0]);
    }
    first.getActivePurchaseContext.mockResolvedValue(link);
    retry.getActivePurchaseContext.mockResolvedValue(link);
    first.fetch.mockImplementationOnce((_, init) => {
      ingest(init?.body);
      return Promise.resolve(new Response(null, { status }));
    });
    retry.fetch.mockImplementationOnce((_, init) => {
      ingest(init?.body);
      return Promise.resolve(Response.json({ status: 1 }));
    });
    expect(await deliverAnalyticsBatch(first, opts)).toEqual({
      claimed: 1,
      delivered: 0,
      failed: 0,
      deferred: 1,
    });
    expect(await deliverAnalyticsBatch(retry, opts)).toEqual({
      claimed: 1,
      delivered: 1,
      failed: 0,
      deferred: 0,
    });
    expect(received.size).toBe(1);
    expect(received.get(link.publicationId)).toEqual({
      event: "purchase_confirmed",
      timestamp,
      uuid: link.publicationId,
      distinct_id: visitor,
      properties: {
        $session_id: link.tracking.sessionId,
        $geoip_disable: true,
        $process_person_profile: false,
        schema_version: 2,
        storefront: "sole",
        dataset_id: "sole-staging",
        environment: "staging",
        device: "desktop",
        discovery_source: "newsletter",
        session_source: "instagram",
      },
    });
    const body = String(retry.fetch.mock.calls[0][1]?.body);
    for (const privateValue of [
      original.fact.orderId!,
      original.fact.buyerKey!,
      link.tracking.receiptId,
      "totalCollectedCents",
      "sole_analytics_fact_v2",
    ])
      expect(body).not.toContain(privateValue);
    expect(first.completePublication).not.toHaveBeenCalled();
  },
);

it("emits no provider traffic when the purchase queue is empty", async () => {
  const deps = setup([]);
  expect(await deliverAnalyticsBatch(deps, opts)).toEqual({
    claimed: 0,
    delivered: 0,
    failed: 0,
    deferred: 0,
  });
  expect(deps.fetch).not.toHaveBeenCalled();
  expect(deps.completePublication).not.toHaveBeenCalled();
});

it("does not publish or falsely complete a later order revision", async () => {
  const deps = setup([job(2)]);
  expect((await deliverAnalyticsBatch(deps, opts)).failed).toBe(1);
  expect(deps.fetch).not.toHaveBeenCalled();
  expect(deps.completePublication).not.toHaveBeenCalled();
});

it("rechecks the grant on retry and sends nothing when consent was revoked", async () => {
  const original = job();
  const first = setup([original]);
  first.getActivePurchaseContext.mockResolvedValue(activeContext());
  first.fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await deliverAnalyticsBatch(first, opts)).deferred).toBe(1);
  const revoked = setup([{ ...original, attempt: 2 }]);
  expect((await deliverAnalyticsBatch(revoked, opts)).delivered).toBe(1);
  expect(revoked.getActivePurchaseContext).toHaveBeenCalledTimes(1);
  expect(revoked.fetch).not.toHaveBeenCalled();
});

it("keeps single claim and drain limits while settling absent grants locally", async () => {
  const deps = setup(Array.from({ length: 205 }, () => job()));
  expect(await deliverAnalyticsBatch(deps, { limit: 1000, deadlineMs: 10000 })).toEqual({
    claimed: 200,
    delivered: 200,
    failed: 0,
    deferred: 0,
  });
  expect(deps.claimPublications.mock.calls).toEqual([
    [50, 30, expect.any(Function)],
    [50, 30, expect.any(Function)],
    [50, 30, expect.any(Function)],
    [50, 30, expect.any(Function)],
  ]);
  expect(deps.fetch).not.toHaveBeenCalled();
});

it.each([429, 401, 503])(
  "stops provider calls after a shared %i failure and still reads each grant",
  async (status) => {
    const [consented, absent, exhausted] = [job(), job(), { ...job(), attempt: 8 }];
    const deps = setup([consented, absent, exhausted]);
    deps.getActivePurchaseContext.mockImplementation((_, id) =>
      Promise.resolve(id === absent.fact.orderId ? null : activeContext()),
    );
    deps.fetch.mockResolvedValueOnce(
      new Response(null, { status, headers: { "Retry-After": "90" } }),
    );
    expect(await deliverAnalyticsBatch(deps, opts)).toEqual({
      claimed: 3,
      delivered: 1,
      failed: 1,
      deferred: 1,
    });
    expect(deps.fetch).toHaveBeenCalledTimes(1);
    expect(deps.getActivePurchaseContext).toHaveBeenCalledTimes(3);
    expect(deps.completePublication).toHaveBeenCalledWith(absent.id, absent.leaseToken);
    expect(deps.failPublication).toHaveBeenCalledTimes(2);
  },
);

it("bounds a stalled claim before any provider call", async () => {
  const deps = setup([]);
  deps.claimPublications.mockImplementation(() => new Promise(() => {}));
  await expect(
    deliverAnalyticsBatch(deps, { limit: 50, deadlineMs: 15 }),
  ).rejects.toThrow();
  expect(deps.fetch).not.toHaveBeenCalled();
});

it("does not start capture if consent lookup resolves after the delivery deadline", async () => {
  const deps = setup([job()]);
  let resolveLookup!: (value: ReturnType<typeof activeContext>) => void;
  deps.getActivePurchaseContext.mockImplementation(
    () =>
      new Promise((resolve) => {
        resolveLookup = resolve;
      }),
  );
  expect(
    (await deliverAnalyticsBatch(deps, { limit: 50, deadlineMs: 30 })).deferred,
  ).toBe(1);
  resolveLookup(activeContext());
  await Promise.resolve();
  expect(deps.fetch).not.toHaveBeenCalled();
  expect(deps.completePublication).not.toHaveBeenCalled();
});
