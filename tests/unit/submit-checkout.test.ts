jest.mock("@/Modules/Checkout/Source/Features/Operations/diagnostic-store", () => ({
  scheduleCheckoutDiagnostic: (event: unknown) => mockDiagnostic(event),
}));
const mockDiagnostic = jest.fn();
beforeEach(() => {
  mockDiagnostic.mockClear();
});
jest.mock("@/lib/checkout/prepare-checkout-dependencies", () => ({
  createPrepareCheckoutDependencies: jest.fn(),
}));
jest.mock("@/lib/checkout/payment-api-dependencies", () => ({
  createIssuePaymentPermitDependencies: jest.fn(),
  createDirectPaymentDependencies: jest.fn(),
}));

import { prepareCheckoutHandler } from "@/lib/checkout/prepare-checkout";
import { POST as submit } from "../../src/app/api/checkout/submit/route";
import { createPrepareCheckoutDependencies } from "@/lib/checkout/prepare-checkout-dependencies";
import {
  createDirectPaymentDependencies,
  createIssuePaymentPermitDependencies,
} from "@/lib/checkout/payment-api-dependencies";
import {
  preparationDependencies,
  preparationRequest,
  paymentDependencies,
  DEVICE_ID,
} from "@/Modules/Checkout/Tests/Features/Preparation/checkout-flow-fixtures";
import { sanitizeLifecycleEvent } from "@/Modules/Checkout/Source/Features/Operations/lifecycle-event";
import { submitCheckoutHandler } from "@/Modules/Checkout/Source/Features/Payments/submit-checkout";
import { NextRequest } from "next/server";

const preparation = {
  items: [
    {
      productId: "11111111-1111-4111-8111-111111111111",
      variantId: "22222222-2222-4222-8222-222222222222",
      quantity: 1,
    },
  ],
  fulfillment: "pickup",
  idempotencyKey: "33333333-3333-4333-8333-333333333333",
  deviceSessionId: "44444444-4444-4444-8444-444444444444",
  paymentMethod: "afterpay",
  quoteFingerprint: "a".repeat(64),
  buyerEmail: "buyer@example.com",
  shippingAddress: null,
  pickupContact: { name: "Buyer", phone: "5555555555" },
  billingAddress: {
    givenName: "Buyer",
    familyName: "Example",
    line1: "1 Main St",
    city: "Charleston",
    state: "SC",
    postalCode: "29401",
    country: "US",
  },
};
const order = {
  orderId: "55555555-5555-4555-8555-555555555555",
  totals: { subtotalCents: 1000, shippingCents: 0, taxCents: 0, totalCents: 1000 },
  guestAccessToken: "private-guest-token",
};
function request(extra = {}) {
  return new NextRequest("https://shop.example/api/checkout/submit", {
    method: "POST",
    headers: { cookie: "guest=bound", "x-forwarded-for": "203.0.113.2" },
    body: JSON.stringify({
      preparation,
      sourceId: "private-source",
      turnstileToken: "verified",
      ...extra,
    }),
  });
}
function fixture() {
  const events: string[] = [];
  const deps = {
    verify: jest.fn(() => {
      events.push("verify");
      return Promise.resolve(null);
    }),
    prepare: jest.fn((_req: NextRequest) => {
      events.push("claim");
      return Promise.resolve(Response.json(order, { status: 201 }));
    }),
    permit: jest.fn((_req: NextRequest) => {
      events.push("permit");
      return Promise.resolve(
        Response.json({ permit: "private-permit" }, { status: 201 }),
      );
    }),
    pay: jest.fn((_req: NextRequest) => {
      events.push("pay");
      return Promise.resolve(Response.json({ status: "COMPLETED" }));
    }),
    reportError: jest.fn(),
    scheduleDiagnostic: mockDiagnostic,
  };
  return { deps, events };
}
it("records each submission phase without retaining source or customer data", async () => {
  const info = jest.spyOn(console, "info").mockImplementation(() => {});
  try {
    const { deps } = fixture();
    await submitCheckoutHandler(request(), deps);
    expect(info.mock.calls.map(([line]) => JSON.parse(line).phase)).toEqual([
      "verification",
      "prepare",
      "permit",
      "payment",
    ]);
    expect(JSON.stringify(info.mock.calls)).not.toMatch(/private-|buyer@example|Main St/);
  } finally {
    info.mockRestore();
  }
});
it("claims stock, issues a fresh permit, and dispatches in one request after verification", async () => {
  const { deps, events } = fixture();
  const result = await submitCheckoutHandler(request(), deps);
  expect(events).toEqual(["verify", "claim", "permit", "pay"]);
  expect(await deps.prepare.mock.calls[0][0].json()).toEqual(preparation);
  expect(deps.prepare.mock.calls[0][0].headers.get("cookie")).toBe("guest=bound");
  expect(await deps.permit.mock.calls[0][0].json()).toMatchObject({
    orderId: order.orderId,
    method: "afterpay",
    turnstileToken: "verified",
  });
  expect(await deps.pay.mock.calls[0][0].json()).toEqual({
    permit: "private-permit",
    sourceId: "private-source",
  });
  const body = await result.json();
  expect(body).toMatchObject({
    ...order,
    paymentResult: { status: 200, body: { status: "COMPLETED" } },
  });
  expect(JSON.stringify(body)).not.toMatch(/private-source|private-permit/);
});
it("reviews successfully, refuses a final shipping outage before reservation and dispatches only on an explicit retry", async () => {
  const first = await submissionFixture("tenant-a", order.orderId);
  const review = await prepareCheckoutHandler(
    preparationRequest() as NextRequest,
    first.prep,
    { reviewOnly: true },
  );
  expect(review.status).toBe(200);
  first.prep.validateShippingAddress.mockResolvedValueOnce({ status: "unavailable" });
  const result = await first.execute();
  expect(result.status).toBe(503);
  expect(await result.json()).toMatchObject({
    code: "SHIPPING_ADDRESS_UNAVAILABLE",
    paymentState: "not_submitted",
  });
  expect(first.prep.reserve).not.toHaveBeenCalled();
  expect(first.permit.issuePermit).not.toHaveBeenCalled();
  expect(first.pay.beginDispatch).not.toHaveBeenCalled();
  expect(first.pay.createPayment).not.toHaveBeenCalled();
  const retry = await submissionFixture("tenant-a", order.orderId);
  expect(await (await retry.execute()).json()).toMatchObject({
    paymentResult: { body: { status: "COMPLETED" } },
  });
  expect(retry.pay.beginDispatch).toHaveBeenCalledTimes(1);
  expect(retry.pay.createPayment).toHaveBeenCalledTimes(1);
});
it("refuses an unavailable unit before issuing a permit or charging", async () => {
  const { deps } = fixture();
  deps.prepare.mockResolvedValueOnce(
    Response.json(
      { code: "INVENTORY_CONFLICT", paymentState: "not_submitted" },
      { status: 409 },
    ),
  );
  expect((await submitCheckoutHandler(request(), deps)).status).toBe(409);
  expect(deps.pay).not.toHaveBeenCalled();
  expect(deps.permit).not.toHaveBeenCalled();
});
it("refuses expired guest verification before claiming stock", async () => {
  const { deps } = fixture();
  deps.verify.mockResolvedValueOnce(
    Response.json({ error: "Checkout verification failed" }, { status: 403 }) as never,
  );
  expect((await submitCheckoutHandler(request(), deps)).status).toBe(403);
  expect(deps.prepare).not.toHaveBeenCalled();
});
it("preserves the order reference when permit issuance fails without dispatch", async () => {
  const { deps } = fixture();
  deps.permit.mockResolvedValueOnce(
    Response.json({ error: "Unavailable" }, { status: 503 }),
  );
  const body = await (await submitCheckoutHandler(request(), deps)).json();
  expect(body).toMatchObject({
    orderId: order.orderId,
    paymentResult: { status: 503, body: { code: "PAYMENT_NOT_SUBMITTED" } },
  });
  expect(deps.pay).not.toHaveBeenCalled();
});
it("keeps a dispatched ambiguous result for original-order recovery", async () => {
  const { deps } = fixture();
  deps.pay.mockRejectedValueOnce(new Error("PRIVATE provider data"));
  const body = await (await submitCheckoutHandler(request(), deps)).json();
  expect(body).toMatchObject({
    orderId: order.orderId,
    paymentResult: { status: 503, body: { status: "UNKNOWN" } },
  });
  expect(JSON.stringify(body)).not.toContain("PRIVATE");
});
it("never dispatches when preparation requires observation of the original order", async () => {
  const { deps } = fixture();
  deps.prepare.mockResolvedValueOnce(
    Response.json({ ...order, code: "CHECKOUT_RECOVERY_REQUIRED" }),
  );
  const body = await (await submitCheckoutHandler(request(), deps)).json();
  expect(body.code).toBe("CHECKOUT_RECOVERY_REQUIRED");
  expect(deps.permit).not.toHaveBeenCalled();
  expect(deps.pay).not.toHaveBeenCalled();
});
it("rejects recovery-only and malformed submissions before claiming", async () => {
  const { deps } = fixture();
  expect(
    (
      await submitCheckoutHandler(
        request({ preparation: { ...preparation, recoveryOnly: true } }),
        deps,
      )
    ).status,
  ).toBe(400);
  expect((await submitCheckoutHandler(request({ sourceId: "" }), deps)).status).toBe(400);
  expect(deps.prepare).not.toHaveBeenCalled();
});

it("treats a permit outage for a reused order as an unknown original payment", async () => {
  const { deps } = fixture();
  deps.prepare.mockResolvedValueOnce(Response.json({ ...order, reused: true }));
  deps.permit.mockResolvedValueOnce(
    Response.json({ error: "Unavailable" }, { status: 503 }),
  );
  const body = await (await submitCheckoutHandler(request(), deps)).json();
  expect(body.paymentResult).toEqual({
    status: 503,
    body: { error: "Unavailable", status: "UNKNOWN" },
  });
  expect(deps.pay).not.toHaveBeenCalled();
});

async function submissionFixture(tenantId: string, orderId: string) {
  const prep = preparationDependencies();
  const pay = paymentDependencies();
  const body = await (preparationRequest() as Request).json();
  const user = { id: tenantId + "-account", email: body.buyerEmail };
  const stored = {
    ...(await pay.loadOrder()),
    userId: user.id,
    orderId,
    tenantId,
    deviceSessionId: DEVICE_ID,
    fulfillment: "ship",
    shippingAddress: body.shippingAddress,
    preparedEmailHash: "email-hash",
    preparedPaymentMethod: "card",
  };
  const attempt = { ...(await pay.readCurrentAttempt()), orderId };
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const lookup = jest.fn(async () => {
    await wait(5);
    return tenantId;
  });
  prep.getSession.mockResolvedValue({ user });
  prep.findTenantId = lookup;
  prep.reserve.mockImplementation(async (input) => {
    await wait(7);
    Object.assign(stored, {
      cartHash: input.cartHash,
      addressDecision: input.protectionEvidence.address_decision,
    });
    return { kind: "reserved", orderId, reused: false, expiresAt: stored.expiresAt };
  });
  pay.readCurrentAttempt.mockResolvedValue(attempt);
  pay.beginDispatch.mockResolvedValue({ kind: "dispatch", attempt });
  pay.loadOrder.mockClear().mockResolvedValue(stored);
  const result = await pay.createPayment();
  pay.createPayment.mockClear().mockImplementation(async () => {
    await wait(11);
    return result;
  });
  const permit = {
    findTenantId: lookup,
    getAccess: jest.fn().mockResolvedValue({ open: true }),
    loadOrder: jest.fn().mockResolvedValue(stored),
    getClientIp: prep.getClientIp,
    verifyBrowser: prep.verifyBrowser,
    getSession: prep.getSession,
    hashEmail: prep.hashEmail,
    getOrCreateAttempt: jest.fn().mockResolvedValue(attempt),
    issuePermit: jest.fn((payload) => {
      pay.consumePermit.mockResolvedValue(payload);
      return Promise.resolve({ token: "permit", expiresInSeconds: 120 });
    }),
    verifyTurnstile: jest.fn(),
    validateGuestAccess: jest.fn(),
    checkPaymentAttempt: prep.checkAttempt,
    refusalDisposition: jest.fn().mockResolvedValue("refuse"),
    reportError: jest.fn(),
    now: prep.now,
  };
  jest.mocked(createPrepareCheckoutDependencies).mockReturnValueOnce(prep);
  jest.mocked(createIssuePaymentPermitDependencies).mockReturnValueOnce(permit);
  jest.mocked(createDirectPaymentDependencies).mockReturnValueOnce(pay);
  const execute = (requestId: string | null = orderId) =>
    submit(
      new NextRequest("https://shop.example/api/checkout/submit", {
        method: "POST",
        headers: requestId ? { "x-request-id": requestId } : {},
        body: JSON.stringify({ preparation: body, sourceId: "private-source" }),
      }),
    );
  return { execute, prep, permit, pay, stored, lookup };
}

it.each(["paused", "stock", "price", "financial"] as const)(
  "isolates concurrent submissions with a %s change",
  async (change) => {
    jest.useFakeTimers();
    const info = jest.spyOn(console, "info").mockImplementation(() => {});
    try {
      const ok = await submissionFixture(
        "tenant-a",
        "55555555-5555-4555-8555-555555555555",
      );
      const other = await submissionFixture(
        "tenant-b",
        "66666666-6666-4666-8666-666666666666",
      );
      if (change === "paused")
        other.permit.getAccess.mockResolvedValue({ open: false, message: "paused" });
      if (change === "stock")
        other.prep.reserve.mockResolvedValue({ kind: "conflict", conflicts: [] });
      if (change === "price")
        other.prep.calculateSquareOrder.mockResolvedValue({
          subtotalCents: 10100,
          shippingCents: 1000,
          taxCents: 800,
          totalCents: 11900,
        });
      if (change === "financial")
        other.pay.loadOrder.mockImplementation(() =>
          Promise.resolve({
            ...other.stored,
            financialReview: "square_terminal_capture_conflict",
          }),
        );
      const submissions = Promise.all([ok.execute(), other.execute()]);
      await jest.runAllTimersAsync();
      const [succeeded, stopped] = await submissions;
      expect(await succeeded.json()).toMatchObject({
        paymentResult: { body: { status: "COMPLETED" } },
      });
      const refused = await stopped.json();
      if (change === "paused") expect(refused.paymentResult.status).toBe(503);
      if (change === "stock" || change === "price") {
        expect(stopped.status).toBe(409);
        expect(refused.code).toBe(
          change === "stock" ? "INVENTORY_CONFLICT" : "CHECKOUT_TOTALS_CHANGED",
        );
      }
      if (change === "financial") {
        expect(refused.paymentResult.body.status).toBe("UNKNOWN");
        expect(other.pay.loadOrder).toHaveBeenCalledWith(other.stored.orderId);
        expect(other.pay.beginDispatch).not.toHaveBeenCalled();
      }
      expect(other.pay.createPayment).not.toHaveBeenCalled();
      expect(ok.prep.validateShippingAddress).toHaveBeenCalledTimes(1);
      expect(ok.pay.validateShippingAddress).not.toHaveBeenCalled();
      const logs = info.mock.calls
        .map(([line]) => JSON.parse(line))
        .filter((event) => event.requestId === "55555555-5555-4555-8555-555555555555");
      const duration = logs.find(
        (event) => event.event === "checkout_request",
      )?.latency_ms;
      expect({ reads: ok.lookup.mock.calls.length, elapsedMs: duration }).toEqual({
        reads: 1,
        elapsedMs: 23,
      });
      expect(other.lookup).toHaveBeenCalledTimes(1);
      expect(ok.prep.getSession).toHaveBeenCalledTimes(1);
      const dependencies = logs.filter((event) => event.event === "checkout_dependency");
      expect(dependencies).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            phase: "prepare",
            dependency: "database",
            latency_ms: 7,
          }),
          expect.objectContaining({ phase: "permit", dependency: "database" }),
          expect.objectContaining({
            phase: "payment",
            dependency: "provider",
            latency_ms: 11,
          }),
        ]),
      );
      expect(JSON.stringify(logs)).not.toMatch(
        /private-source|tenant-a|Main Street|buyer@example/,
      );
      expect(
        sanitizeLifecycleEvent({
          event: "checkout_dependency",
          dependency: "private-source",
        }),
      ).not.toHaveProperty("dependency", "private-source");
    } finally {
      info.mockRestore();
      jest.useRealTimers();
    }
  },
);

it("correlates a failing dependency with its submission phase when the incoming request lacks an ID", async () => {
  jest.useFakeTimers();
  const info = jest.spyOn(console, "info").mockImplementation(() => {});
  try {
    const flow = await submissionFixture(
      "tenant-a",
      "55555555-5555-4555-8555-555555555555",
    );
    flow.prep.reserve.mockRejectedValue(new Error("private-provider-response"));
    const submission = flow.execute(null);
    await jest.runAllTimersAsync();
    expect((await submission).status).toBe(503);
    const events = info.mock.calls.map(([line]) => JSON.parse(line));
    const requestId = events.find(
      (event) => event.event === "checkout_request",
    ).requestId;
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: "checkout_phase",
          phase: "prepare",
          outcome: "failed",
          requestId,
        }),
        expect.objectContaining({
          event: "checkout_dependency",
          dependency: "database",
          phase: "prepare",
          outcome: "failed",
          requestId,
        }),
      ]),
    );
    expect(JSON.stringify(events)).not.toMatch(/private-|Main Street|buyer@example/);
  } finally {
    info.mockRestore();
    jest.useRealTimers();
  }
});
it("records the inner refusal despite an outer 200 without repeating payment", async () => {
  const { deps } = fixture();
  deps.pay.mockResolvedValueOnce(
    Response.json({ code: "PAYMENT_NOT_SUBMITTED", error: "PRIVATE" }, { status: 409 }),
  );
  const response = await submitCheckoutHandler(request(), deps, order.orderId);
  expect(response.status).toBe(200);
  expect((await response.json()).paymentResult.status).toBe(409);
  expect(deps.pay).toHaveBeenCalledTimes(1);
  expect(mockDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "submission",
      phase: "payment",
      status: 409,
      outcome: "not_submitted",
      orderId: order.orderId,
    }),
  );
  expect(JSON.stringify(mockDiagnostic.mock.calls)).not.toMatch(
    /PRIVATE|private-|buyer@example|Main St/,
  );
});
it("keeps address refusal categories without suggestion details", async () => {
  const { deps } = fixture();
  deps.prepare.mockResolvedValueOnce(
    Response.json(
      {
        code: "SHIPPING_ADDRESS_SUGGESTION",
        suggestedAddress: { line1: "PRIVATE" },
        shippingConfirmation: "PRIVATE",
      },
      { status: 409 },
    ),
  );
  expect((await submitCheckoutHandler(request(), deps)).status).toBe(409);
  expect(deps.pay).not.toHaveBeenCalled();
  expect(mockDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "submission",
      phase: "prepare",
      outcome: "not_submitted",
      addressResult: "suggestion",
    }),
  );
  expect(JSON.stringify(mockDiagnostic.mock.calls)).not.toContain("PRIVATE");
});
it("identifies a final address refusal using the validator result and never dispatches", async () => {
  const flow = await submissionFixture("tenant-a", order.orderId);
  flow.pay.loadOrder.mockImplementation(() =>
    Promise.resolve({ ...flow.stored, addressDecision: null }),
  );
  flow.pay.validateShippingAddress.mockResolvedValue({ status: "invalid" });
  const response = await flow.execute();
  expect((await response.json()).paymentResult.status).toBe(409);
  expect(flow.pay.createPayment).not.toHaveBeenCalled();
  expect(mockDiagnostic).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "submission",
      phase: "payment",
      outcome: "not_submitted",
      addressResult: "invalid",
    }),
  );
});
it.each([
  [202, "UNKNOWN", "unknown"],
  [202, "PENDING", "pending"],
  [202, "COMPLETED", "succeeded"],
  [402, "FAILED", "declined"],
  [402, "CANCELED", "canceled"],
] as const)(
  "records %i %s independently of transport success",
  async (status, state, outcome) => {
    const { deps } = fixture();
    deps.pay.mockResolvedValueOnce(Response.json({ status: state }, { status }));
    await submitCheckoutHandler(request(), deps);
    expect(mockDiagnostic).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "submission", phase: "payment", status, outcome }),
    );
    expect(deps.pay).toHaveBeenCalledTimes(1);
  },
);
it("keeps a successful dispatch when the injected diagnostic sink throws", async () => {
  const { deps, events } = fixture();
  const sink = jest.fn(() => {
    throw Error("diagnostic unavailable");
  });
  const response = await submitCheckoutHandler(request(), {
    ...deps,
    scheduleDiagnostic: sink,
  });
  expect(response.status).toBe(200);
  expect((await response.json()).paymentResult).toEqual({
    status: 200,
    body: { status: "COMPLETED" },
  });
  expect(events).toEqual(["verify", "claim", "permit", "pay"]);
  expect(deps.reportError).not.toHaveBeenCalled();
  expect(sink).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "phase", phase: "payment" }),
  );
  expect(sink).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "submission", outcome: "succeeded" }),
  );
});
