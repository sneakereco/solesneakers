import { randomUUID } from "node:crypto";
import { readServerAnalyticsConfig } from "../../../Source/Features/Configuration/server-config";
import { captureTrackedPurchase } from "../../../Source/Features/EventDelivery/posthog-capture";
import {
  mockFetch,
  now,
  privateQueryKey,
  publicProjectKey,
  validEnv,
} from "../Configuration/config-fixture";

jest.mock("server-only", () => ({}), { virtual: true });

const purchase = {
  uuid: randomUUID(),
  timestamp: "2026-11-24T22:05:46.000Z",
  datasetId: "sole-staging",
  visitorId: randomUUID(),
  sessionId: randomUUID(),
  device: "mobile" as const,
  discovery: { source: "email" },
  purchaseSession: null,
};
const config = readServerAnalyticsConfig(validEnv)!;

it.each([1, "Ok"])(
  "accepts provider acknowledgement %s and uses only the capture key",
  async (status) => {
    const fetch = mockFetch().mockResolvedValue(Response.json({ status }));
    expect(await captureTrackedPurchase(purchase, { config, fetch, now })).toEqual({
      status: "accepted",
      count: 1,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    const [[url, request]] = fetch.mock.calls;
    expect(url).toBe("https://us.i.posthog.com/batch/");
    expect(request).toMatchObject({
      method: "POST",
      redirect: "manual",
      cache: "no-store",
    });
    expect(new Headers(request?.headers).has("authorization")).toBe(false);
    expect(JSON.parse(String(request?.body))).toMatchObject({
      api_key: publicProjectKey,
      batch: [{ uuid: purchase.uuid, event: "purchase_confirmed" }],
    });
    expect(String(request?.body)).not.toContain(privateQueryKey);
  },
);

it("rejects a custom injected host before sending", async () => {
  const fetch = mockFetch();
  expect(
    await captureTrackedPurchase(purchase, {
      config: {
        ...config,
        host: "https://custom.example.com",
      } as unknown as typeof config,
      fetch,
      now,
    }),
  ).toEqual({ status: "configuration-failure", reason: "not-configured" });
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  { orderId: randomUUID() },
  { buyerId: randomUUID() },
  { totalCollectedCents: 100 },
  { datasetId: "sole-production" },
  { discovery: { source: "buyer@example.com" } },
  { sessionId: "invalid-session" },
])(
  "rejects a malformed or oversized purchase contract %# before sending",
  async (override) => {
    const fetch = mockFetch();
    const candidate = { ...purchase, ...override };
    expect(await captureTrackedPurchase(candidate, { config, fetch, now })).toEqual({
      status: "permanent-failure",
      reason: "invalid-events",
    });
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each([
  [{ status: 1, quota_limited: ["events"] }, "rate-limited"],
  [{ unexpected: true }, "invalid-response"],
])(
  "preserves retry classification for provider acknowledgements %#",
  async (packet, reason) => {
    const fetch = mockFetch().mockResolvedValue(Response.json(packet));
    expect(await captureTrackedPurchase(purchase, { config, fetch, now })).toEqual({
      status: "retryable",
      reason,
    });
  },
);
