jest.mock("next/server", () => ({
  ...jest.requireActual("next/server"),
  after: jest.fn(),
}));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: () => ({ rpc: mockRpc }),
}));
const mockRpc = jest.fn();
import { NextRequest, after } from "next/server";
import { POST } from "@/app/api/checkout/diagnostics/route";
import {
  createCheckoutDiagnostics,
  createApplePayAvailabilityDiagnostics,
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
  const info = jest.spyOn(console, "warn").mockImplementation(() => {});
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
    ["tokenize", "observed"],
    ["tokenize", "canceled"],
  ]);
  expect(new Set(rows.map((row) => row.interactionId)).size).toBe(1);
});

it.each(["timed_out", "retired"] as const)(
  "retains %s through the endpoint and sink",
  async (outcome) => {
    const fetcher = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const info = jest.spyOn(console, "info").mockImplementation(() => {});
    const tracker = createCheckoutDiagnostics("cashAppPay");
    tracker.phase("tokenize");
    tracker.delayed();
    tracker.finish(outcome);
    for (const [index, expected] of ["observed", "delayed", outcome].entries()) {
      const body = fetcher.mock.calls[index + 2][1]!.body as string;
      expect(
        (
          await POST(
            new NextRequest("https://shop.test/api/checkout/diagnostics", {
              method: "POST",
              body,
            }),
          )
        ).status,
      ).toBe(204);
      expect(JSON.parse(info.mock.calls.at(-1)![0])).toMatchObject({
        phase: "tokenize",
        outcome: expected,
      });
    }
  },
);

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
  ["PaymentMethodUnsupportedError", "square_method_unsupported"],
  ["FeatureDisabledError", "square_feature_disabled"],
  ["InvalidPaymentRequestError", "square_payment_request_invalid"],
  ["InvalidConfigurationValueError", "square_configuration_invalid"],
  ["UnexpectedError", "square_sdk_unexpected"],
  ["WebSdkEmbedError", "square_insecure_context"],
  ["SecurityError", "browser_security_restriction"],
  ["InvalidAccessError", "browser_invalid_access"],
  ["TokenizationError", "square_tokenization_failed"],
])("retains the documented %s category without private SDK details", (name, code) => {
  expect(
    errorDiagnostics({ name, message: "PRIVATE_TOKEN_ADDRESS", code: "PRIVATE" }),
  ).toEqual({ errorType: name, errorCode: code });
});

it.each(["name", "message", "code"])(
  "safely classifies a throwing %s accessor",
  (field) => {
    const error = Object.defineProperty({}, field, {
      get() {
        throw Error("PRIVATE");
      },
    });
    expect(errorDiagnostics(error)).toEqual({
      errorType: "unknown",
      errorCode: "unclassified",
    });
  },
);

it("prefers the SDK exception category over a generic message classification", () => {
  expect(
    errorDiagnostics({ name: "PaymentMethodUnsupportedError", message: "timeout" }),
  ).toEqual({
    errorType: "PaymentMethodUnsupportedError",
    errorCode: "square_method_unsupported",
  });
});

it.each([undefined, null, false, ""])(
  "classifies a failed setup without a usable rejection reason",
  (error) => {
    const fetcher = jest
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    const tracker = createApplePayAvailabilityDiagnostics();
    tracker.finish("failed", error);
    const body = JSON.parse(fetcher.mock.calls.at(-1)![1]!.body as string);
    expect(body).toMatchObject({
      errorType: "unknown",
      errorCode: "unclassified",
      outcome: "failed",
    });
  },
);

it("serializes TokenizationError without nested provider details", async () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const tracker = createCheckoutDiagnostics("applePay");
  tracker.phase("tokenize");
  tracker.finish("failed", {
    name: "TokenizationError",
    message: "PRIVATE",
    errors: [{ code: "PRIVATE" }],
  });
  const body = fetcher.mock.calls.at(-1)![1]!.body as string;
  expect(body).not.toContain("PRIVATE");
  expect(
    (
      await POST(
        new NextRequest("https://shop.test/api/checkout/diagnostics", {
          method: "POST",
          body,
        }),
      )
    ).status,
  ).toBe(204);
  expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({
    errorType: "TokenizationError",
    errorCode: "square_tokenization_failed",
    sdkStage: "tokenize",
  });
});

it("retains safe Apple Pay failure details through browser, endpoint and warning sink", async () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  reportCheckoutDiagnostic({
    paymentMethod: "applePay",
    phase: "create",
    outcome: "failed",
    latencyMs: 12,
    sdkStage: "initialize",
    secureContext: true,
    applePaySessionAvailable: false,
    topLevel: true,
    userActivation: false,
    error: {
      name: "PaymentMethodUnsupportedError",
      message: "PRIVATE",
      stack: "PRIVATE",
    },
    providerMessage: "PRIVATE",
    userAgent: "PRIVATE",
  } as never);
  const body = fetcher.mock.calls[0][1]!.body as string;
  expect(body).not.toContain("PRIVATE");
  expect(JSON.parse(body)).toMatchObject({
    sdkStage: "initialize",
    secureContext: true,
    applePaySessionAvailable: false,
    topLevel: true,
    userActivation: false,
    errorType: "PaymentMethodUnsupportedError",
    errorCode: "square_method_unsupported",
  });
  const response = await POST(
    new NextRequest("https://shop.test/api/checkout/diagnostics", {
      method: "POST",
      body,
      headers: { "user-agent": "Version/18.0 Mobile Safari/604.1 Instagram 350 PRIVATE" },
    }),
  );
  expect(response.status).toBe(204);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({
    level: "warn",
    browserContainer: "instagram",
    sdkStage: "initialize",
    secureContext: true,
    applePaySessionAvailable: false,
    errorType: "PaymentMethodUnsupportedError",
    errorCode: "square_method_unsupported",
  });
  expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE");
});

it("correlates setup with separately identified cleanup failures and emits one terminal outcome", () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const tracker = createApplePayAvailabilityDiagnostics();
  tracker.stage("initialize");
  tracker.finish("completed");
  tracker.finish("failed", Error("PRIVATE"));
  tracker.cleanupFailure({
    name: "PaymentMethodAlreadyDestroyedError",
    message: "PRIVATE",
  });
  tracker.cleanupFailure(Error("PRIVATE"));
  const rows = fetcher.mock.calls.map(([, options]) =>
    JSON.parse(options!.body as string),
  );
  expect(rows.map((row) => [row.sdkStage, row.outcome])).toEqual([
    ["payment_request", "observed"],
    ["initialize", "completed"],
    ["cleanup", "failed"],
  ]);
  expect(rows[0].interactionId).toMatch(/^[a-f0-9-]{36}$/i);
  expect(new Set(rows.map((row) => row.interactionId)).size).toBe(1);
  expect(JSON.stringify(rows)).not.toContain("PRIVATE");
});

it("records entry to Apple Pay tokenization even if the provider never settles", () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const tracker = createCheckoutDiagnostics("applePay");
  tracker.phase("tokenize");
  const rows = fetcher.mock.calls.map(([, options]) =>
    JSON.parse(options!.body as string),
  );
  expect(rows.at(-1)).toMatchObject({ sdkStage: "tokenize", outcome: "observed" });
});

it("keeps an initialization error distinct when cleanup also fails", () => {
  const fetcher = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response(null, { status: 204 }));
  const tracker = createApplePayAvailabilityDiagnostics();
  tracker.stage("initialize");
  tracker.cleanupFailure(Error("cleanup failed"));
  tracker.finish("failed", { name: "TimeoutError" });
  const rows = fetcher.mock.calls.map(([, options]) =>
    JSON.parse(options!.body as string),
  );
  expect(
    rows.filter((row) => row.outcome === "failed").map((row) => row.sdkStage),
  ).toEqual(["cleanup", "initialize"]);
});

it("keeps Apple Pay setup usable when diagnostic transport throws or rejects", async () => {
  jest
    .spyOn(globalThis, "fetch")
    .mockImplementationOnce(() => {
      throw Error("offline");
    })
    .mockRejectedValue(Error("offline"));
  expect(() => {
    const tracker = createApplePayAvailabilityDiagnostics();
    tracker.stage("initialize");
    tracker.finish("failed", { name: "UnknownPrivateName", message: "PRIVATE" });
    tracker.cleanupFailure(Error("PRIVATE"));
  }).not.toThrow();
  await Promise.resolve();
});

it.each([
  { sdkStage: "PRIVATE" },
  { secureContext: "PRIVATE" },
  { applePaySessionAvailable: "PRIVATE" },
  { topLevel: "PRIVATE" },
  { userActivation: "PRIVATE" },
  { errorType: "PRIVATE" },
  { providerMessage: "PRIVATE" },
])("rejects unbounded SDK evidence at the diagnostic endpoint", async (extra) => {
  expect(
    (
      await POST(
        new NextRequest("https://shop.test/api/checkout/diagnostics", {
          method: "POST",
          body: JSON.stringify({ ...observation, ...extra }),
        }),
      )
    ).status,
  ).toBe(400);
});

it.each([
  ["Version/18.0 Mobile Safari/604.1 Instagram 350.0", "safari", "instagram"],
  ["Android Chrome/130.0 Mobile Safari/537.36 Instagram 350.0", "chromium", "instagram"],
  ["Version/18.0 Mobile Safari/604.1", "safari", "unidentified"],
])(
  "classifies the container from request headers without storing the user agent",
  async (agent, browserFamily, browserContainer) => {
    const info = jest.spyOn(console, "warn").mockImplementation(() => {});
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

it("drops untrusted outcome claims, availability starts and floods before durable work", async () => {
  jest.spyOn(Date, "now").mockReturnValue(180000);
  const enqueue = jest.mocked(after);
  enqueue.mockClear();
  const send = (extra: object = {}, ip = "203.0.113.40") =>
    POST(
      new NextRequest("https://shop.test/api/checkout/diagnostics", {
        method: "POST",
        headers: { "x-vercel-forwarded-for": ip },
        body: JSON.stringify({
          ...observation,
          interactionId: crypto.randomUUID(),
          ...extra,
        }),
      }),
    );
  expect((await send({ kind: "submission", outcome: "succeeded" })).status).toBe(400);
  expect((await send({ phase: "create", outcome: "observed" })).status).toBe(204);
  expect((await send({}, "")).status).toBe(204);
  expect(enqueue).not.toHaveBeenCalled();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  for (let i = 0; i < 60; i++) expect((await send()).status).toBe(204);
  expect(enqueue).toHaveBeenCalledTimes(24);
  expect((await send({}, "203.0.113.41")).status).toBe(204);
  expect(enqueue).toHaveBeenCalledTimes(25);
});
it("bounds a stalled body read even when cancellation stalls", async () => {
  jest.useFakeTimers();
  try {
    const cancel = jest.fn(() => new Promise<void>(() => {}));
    const req = {
      body: new ReadableStream({ cancel }),
      headers: new Headers(),
    } as NextRequest;
    const result = POST(req);
    await jest.advanceTimersByTimeAsync(1100);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect((await result).status).toBe(408);
  } finally {
    jest.useRealTimers();
  }
});
it("persists browser evidence only as an observation without raw headers or supplied authority", async () => {
  jest.mocked(after).mockClear();
  jest.spyOn(console, "warn").mockImplementation(() => {});
  const interactionId = crypto.randomUUID();
  const body = {
    ...observation,
    interactionId,
    sdkStage: "tokenize",
    addressResult: "suggestion",
    addressAction: "accepted_suggestion",
  };
  mockRpc.mockReturnValue({
    abortSignal: () => Promise.resolve({ data: true, error: null }),
  });
  const response = await POST(
    new NextRequest("https://shop.test/api/checkout/diagnostics", {
      method: "POST",
      headers: {
        "x-vercel-forwarded-for": "203.0.113.86",
        "user-agent": "Safari/18 Instagram PRIVATE",
        cookie: "PRIVATE",
      },
      body: JSON.stringify(body),
    }),
  );
  expect(response.status).toBe(204);
  expect(mockRpc).not.toHaveBeenCalled();
  await (jest.mocked(after).mock.calls[0][0] as () => Promise<void>)();
  expect(mockRpc).toHaveBeenCalledWith("record_checkout_diagnostic_event", {
    p_event: expect.objectContaining({
      ...body,
      kind: "browser",
      browserFamily: "safari",
      browserContainer: "instagram",
    }),
  });
  expect(JSON.stringify(mockRpc.mock.calls)).not.toMatch(
    /PRIVATE|203\.0\.113|orderId|attemptId/,
  );
});
it("bounds runtime-only evidence when interaction IDs or trusted IPs are missing", async () => {
  jest.spyOn(Date, "now").mockReturnValue(240000);
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  for (let i = 0; i < 60; i++) {
    const result = await POST(
      new NextRequest("https://shop.test/api/checkout/diagnostics", {
        method: "POST",
        body: JSON.stringify(observation),
      }),
    );
    expect(result.status).toBe(204);
  }
  expect(warn).toHaveBeenCalledTimes(24);
});
