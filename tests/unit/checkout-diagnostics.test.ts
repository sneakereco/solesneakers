import { NextRequest } from "next/server";
import { POST } from "@/app/api/checkout/diagnostics/route";
import {
  createCheckoutDiagnostics,
  reportCheckoutDiagnostic,
} from "@/Modules/Checkout/Source/Features/Operations/browser-diagnostics";
import { getRateLimitPolicyForRequest } from "@/proxy/rate-limit";
import { errorDiagnostics } from "@/Modules/Checkout/Source/Features/Operations/error-diagnostics";

const observation = {
  paymentMethod: "card",
  phase: "tokenize",
  outcome: "failed",
  latencyMs: 25,
  errorCode: "unclassified",
  errorType: "Error",
};
afterEach(() => jest.restoreAllMocks());
it("sends only bounded classifications, never provider messages or private inputs", async () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  reportCheckoutDiagnostic({
    ...observation,
    error: Error("PRIVATE_CARD_TOKEN_EMAIL"),
    email: "PRIVATE",
  } as never);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(fetcher.mock.calls)).not.toContain("PRIVATE");
  const request = new NextRequest("https://shop.test/api/checkout/diagnostics", {
    method: "POST",
    body: fetcher.mock.calls[0][1]!.body as string,
    headers: { "user-agent": "Version/18.0 Mobile Safari/604.1" },
  });
  const info = jest.spyOn(console, "info").mockImplementation(() => {});
  expect((await POST(request)).status).toBe(204);
  expect(JSON.parse(info.mock.calls[0][0])).toMatchObject({
    event: "checkout_browser",
    phase: "tokenize",
    browserFamily: "safari",
    outcome: "failed",
  });
});
it.each([
  { ...observation, sourceId: "PRIVATE" },
  { ...observation, phase: "PRIVATE" },
  { ...observation, latencyMs: Infinity },
  { ...observation, addressResult: "PRIVATE" },
  { ...observation, addressAction: "PRIVATE" },
  { ...observation, browserContainer: "instagram" },
])("rejects unbounded client observations", async (body) => {
  expect(
    (
      await POST(
        new NextRequest("https://shop.test/api/checkout/diagnostics", {
          method: "POST",
          body: JSON.stringify(body),
        }),
      )
    ).status,
  ).toBe(400);
});
it("rejects oversized bodies even without a content-length header", async () => {
  expect(
    (
      await POST(
        new NextRequest("https://shop.test/api/checkout/diagnostics", {
          method: "POST",
          body: "x".repeat(2049),
        }),
      )
    ).status,
  ).toBe(413);
});
it("does not disturb payment when diagnostics fetch throws synchronously or rejects", async () => {
  jest
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(() => {
      throw Error("offline");
    })
    .mockRejectedValueOnce(Error("offline"));
  expect(() => {
    reportCheckoutDiagnostic(observation as never);
    reportCheckoutDiagnostic(observation as never);
  }).not.toThrow();
  await Promise.resolve();
});
it("keeps diagnostic traffic out of the general payment/write quota", () => {
  expect(getRateLimitPolicyForRequest("/api/checkout/diagnostics", "POST")?.bucket).toBe(
    "checkout_diagnostics",
  );
});
it("retains phase and cancellation evidence once per interaction", () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const tracker = createCheckoutDiagnostics("afterpay");
  tracker.phase("review");
  tracker.phase("tokenize");
  tracker.finish("canceled");
  tracker.finish("failed", Error("PRIVATE"));
  const rows = fetcher.mock.calls.map(([, options]) =>
    JSON.parse(options!.body as string),
  );
  expect(rows.map((row) => [row.phase, row.outcome])).toEqual([
    ["identity", "observed"],
    ["identity", "completed"],
    ["review", "completed"],
    ["tokenize", "canceled"],
  ]);
  expect(new Set(rows.map((row) => row.interactionId)).size).toBe(1);
});

it("records bounded address choices and reserves a terminal event after repeated reviews", () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const tracker = createCheckoutDiagnostics("card");
  tracker.phase("review");
  for (let i = 0; i < 20; i++) tracker.addressReview("invalid", "shown");
  tracker.finish("canceled");
  const rows = fetcher.mock.calls.map(([, options]) =>
    JSON.parse(options!.body as string),
  );
  expect(rows.length).toBeLessThanOrEqual(12);
  expect(rows).toContainEqual(
    expect.objectContaining({ addressResult: "invalid", addressAction: "shown" }),
  );
  expect(rows.at(-1)).toMatchObject({ outcome: "canceled" });
});

it("classifies Square's unsupported browser error without keeping its message", () => {
  expect(
    errorDiagnostics({ name: "BrowserNotSupportedError", message: "PRIVATE" }),
  ).toMatchObject({ errorCode: "square_browser_unsupported" });
});

it.each([
  ["Version/18.0 Mobile Safari/604.1 Instagram 350.0", "safari", "instagram"],
  ["Android Chrome/130.0 Mobile Safari/537.36 Instagram 350.0", "chromium", "instagram"],
  ["Version/18.0 Mobile Safari/604.1", "safari", "unidentified"],
])(
  "classifies the container from request headers without storing the user agent",
  async (agent, browserFamily, browserContainer) => {
    const info = jest.spyOn(console, "info").mockImplementation(() => {});
    const response = await POST(
      new NextRequest("https://shop.test/api/checkout/diagnostics", {
        method: "POST",
        body: JSON.stringify({
          ...observation,
          addressResult: "suggestion",
          addressAction: "accepted_suggestion",
        }),
        headers: { "user-agent": agent + " PRIVATE_MARKER" },
      }),
    );
    expect(response.status).toBe(204);
    expect(JSON.parse(info.mock.calls[0][0])).toMatchObject({
      browserFamily,
      browserContainer,
      addressResult: "suggestion",
      addressAction: "accepted_suggestion",
    });
    expect(JSON.stringify(info.mock.calls)).not.toContain("PRIVATE_MARKER");
  },
);
