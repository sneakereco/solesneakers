import { expect, it, vi } from "vitest";
import {
  purchaseAdminLabel,
  recoverAdminLabel,
} from "@/lib/shipping/admin/label-purchase";
import { AdminShippingError } from "@/repositories/admin-shipping-repo";
import type {
  AdminShippingContext,
  LabelPurchaseResult,
  ShippingQuote,
  PurchaseEvidence,
} from "@/lib/shipping/admin/contracts";

const orderId = "11111111-1111-4111-8111-111111111111",
  attemptId = "22222222-2222-4222-8222-222222222222";
const address = {
  name: "Fixture Buyer",
  phone: "+19195550123",
  line1: "10 Fixture Road",
  line2: null,
  city: "Raleigh",
  state: "NC",
  postalCode: "27601",
  country: "US",
};
const context: AdminShippingContext = {
  primaryOrderId: orderId,
  orderIds: [orderId],
  revision: 0,
  original: address,
  recipient: address,
  origin: address,
  recipientEmail: "buyer@example.invalid",
  carrierConfig: ["USPS"],
  attention: [],
};
const quote: ShippingQuote = {
  id: "33333333-3333-4333-8333-333333333333",
  context,
  shipmentId: "shipment-1",
  rateIds: ["rate-1"],
  expiresAt: "2026-12-30T18:10:00Z",
  parcel: { weight: 16, length: 12, width: 12, height: 12 },
};
const transaction = {
  id: "transaction-1",
  rateId: "rate-1",
  metadata: "adminlabel:" + attemptId,
  status: "SUCCESS",
  carrier: null,
  rate: null,
  currency: null,
  trackingNumber: "tracking-1",
  trackingUrl: "https://example.invalid/tracking",
  labelUrl: "https://example.invalid/label.pdf",
  issues: [],
};
const input = {
  actorId: orderId,
  orderId,
  shipmentId: "shipment-1",
  quoteId: quote.id,
  rateId: "rate-1",
  expectedRevision: 0,
};
function dependencies() {
  let attempt: LabelPurchaseResult | null = null;
  const repository = {
    readQuote: vi.fn(() => Promise.resolve(quote)),
    beginPurchase: vi.fn(() => {
      if (attempt)
        return Promise.reject(new AdminShippingError("shipping_order_not_ready", 409));
      attempt = { attemptId, state: "submitting", evidence: null };
      return Promise.resolve({ attemptId, quote });
    }),
    readAttempt: vi.fn(() =>
      Promise.resolve(
        attempt ? { ...attempt, quoteId: quote.id, rateId: "rate-1" } : null,
      ),
    ),
    recordEvidence: vi.fn(
      (_id: string, state: LabelPurchaseResult["state"], evidence: PurchaseEvidence) => {
        attempt = { attemptId, state, evidence };
        return Promise.resolve(attempt);
      },
    ),
    finalizePurchase: vi.fn((_id: string, evidence: PurchaseEvidence) => {
      attempt = { attemptId, state: "succeeded", evidence };
      return Promise.resolve(attempt);
    }),
    recordDiagnostic: vi.fn(() => Promise.resolve()),
  };
  const provider = {
    getRate: vi.fn(() =>
      Promise.resolve({
        id: "rate-1",
        shipmentId: "shipment-1",
        carrier: "USPS",
        rate: "4.50",
        currency: "USD",
        service: "Ground",
        estimated_delivery_days: 3,
      }),
    ),
    purchaseLabel: vi.fn(() => Promise.resolve({ ...transaction })),
    getTransaction: vi.fn(() => Promise.resolve({ ...transaction })),
  };
  return { repository, provider };
}
it("timeout blocks a second purchase", async () => {
  const deps = dependencies();
  deps.provider.purchaseLabel.mockRejectedValue(new Error("timeout"));
  expect((await purchaseAdminLabel(input, deps)).state).toBe("unknown");
  await expect(purchaseAdminLabel(input, deps)).rejects.toMatchObject({ status: 409 });
  expect(deps.provider.purchaseLabel).toHaveBeenCalledTimes(1);
  expect(deps.provider.purchaseLabel).toHaveBeenCalledWith(
    "rate-1",
    "adminlabel:" + attemptId,
  );
});

it("rejects an authoritative rate from a disabled carrier before reservation", async () => {
  const deps = dependencies();
  deps.provider.getRate.mockResolvedValue({
    ...(await deps.provider.getRate()),
    carrier: "UPS",
  });
  await expect(purchaseAdminLabel(input, deps)).rejects.toMatchObject({ status: 409 });
  expect(deps.repository.beginPurchase).not.toHaveBeenCalled();
  expect(deps.provider.purchaseLabel).not.toHaveBeenCalled();
});

it("finalizes from the retained merged receipt after a partial recovery", async () => {
  const deps = dependencies();
  deps.provider.purchaseLabel.mockResolvedValue({
    ...transaction,
    trackingNumber: null,
  } as never);
  await purchaseAdminLabel(input, deps);
  const previous = (await deps.repository.readAttempt())!.evidence!;
  deps.provider.getRate.mockRejectedValue(Error("provider unavailable"));
  deps.provider.getTransaction.mockResolvedValue({
    ...transaction,
    carrier: null,
    rate: null,
    currency: null,
  });
  deps.repository.recordEvidence.mockImplementation((_id, state, evidence) =>
    Promise.resolve({
      attemptId,
      state,
      evidence: {
        ...evidence,
        carrier: evidence.carrier ?? previous.carrier,
        costCents: evidence.costCents ?? previous.costCents,
      },
    }),
  );
  const result = await recoverAdminLabel({ orderId, actorId: orderId }, deps);
  expect(result?.evidence).toMatchObject({ carrier: "USPS", costCents: 450 });
});
it("success without tracking is purchased", async () => {
  const deps = dependencies();
  deps.provider.purchaseLabel.mockResolvedValue({
    ...transaction,
    trackingNumber: null,
  } as never);
  const result = await purchaseAdminLabel(input, deps);
  expect(result.state).toBe("purchased");
  expect(result.evidence?.transactionId).toBe("transaction-1");
  expect(deps.repository.finalizePurchase).not.toHaveBeenCalled();
});
it("provider success then database failure stays blocked", async () => {
  const deps = dependencies();
  deps.repository.finalizePurchase.mockRejectedValue(Error("database unavailable"));
  await expect(purchaseAdminLabel(input, deps)).rejects.toThrow();
  expect((await deps.repository.readAttempt())?.state).toBe("purchased");
  await expect(purchaseAdminLabel(input, deps)).rejects.toMatchObject({ status: 409 });
  expect(deps.provider.purchaseLabel).toHaveBeenCalledTimes(1);
});
it("a string rate retains authoritative carrier and cost", async () => {
  const deps = dependencies();
  const result = await purchaseAdminLabel(input, deps);
  expect(result.state).toBe("succeeded");
  expect(result.evidence).toMatchObject({
    carrier: "USPS",
    costCents: 450,
    rateId: "rate-1",
  });
});
it.each(["WAITING", "UNKNOWN", "ERROR"])(
  "%s without a confirmed rejection transaction stays unknown",
  async (status) => {
    const deps = dependencies();
    deps.provider.purchaseLabel.mockResolvedValue({
      ...transaction,
      id: null,
      status,
    } as never);
    expect((await purchaseAdminLabel(input, deps)).state).toBe("unknown");
  },
);
it("only explicit ERROR with a transaction id is a definite no-purchase failure", async () => {
  const deps = dependencies();
  deps.provider.purchaseLabel.mockResolvedValue({
    ...transaction,
    status: "ERROR",
    trackingNumber: null,
    labelUrl: null,
  } as never);
  expect((await purchaseAdminLabel(input, deps)).state).toBe("failed");
});
it("a contradictory error containing label evidence never permits another purchase", async () => {
  const deps = dependencies();
  deps.provider.purchaseLabel.mockResolvedValue({ ...transaction, status: "ERROR" });
  expect((await purchaseAdminLabel(input, deps)).state).toBe("unknown");
});
it.each([
  ["0.00", "USD", 0],
  ["8.25", "USD", 825],
  ["1.00", "EUR", null],
  ["invalid", "USD", null],
] as const)("preserves actual amount %s %s", async (amount, currency, expected) => {
  const deps = dependencies();
  deps.provider.purchaseLabel.mockResolvedValue({
    ...transaction,
    rate: amount,
    currency,
  } as never);
  expect((await purchaseAdminLabel(input, deps)).evidence?.costCents).toBe(expected);
});
it("rejects a forged order before reservation or purchase", async () => {
  const deps = dependencies();
  await expect(
    purchaseAdminLabel({ ...input, orderId: attemptId }, deps),
  ).rejects.toMatchObject({ status: 409 });
  expect(deps.repository.beginPurchase).not.toHaveBeenCalled();
  expect(deps.provider.purchaseLabel).not.toHaveBeenCalled();
});
it("read-only recovery requires matching metadata and never purchases", async () => {
  const deps = dependencies();
  deps.provider.purchaseLabel.mockRejectedValue(Error("lost response"));
  await purchaseAdminLabel(input, deps);
  deps.provider.getTransaction.mockResolvedValue({
    ...transaction,
    metadata: "adminlabel:other",
  });
  await expect(
    recoverAdminLabel(
      { orderId, actorId: orderId, transactionId: "transaction-1" },
      deps,
    ),
  ).rejects.toMatchObject({ status: 409 });
  deps.provider.getTransaction.mockResolvedValue({ ...transaction });
  expect(
    (
      await recoverAdminLabel(
        { orderId, actorId: orderId, transactionId: "transaction-1" },
        deps,
      )
    )?.state,
  ).toBe("succeeded");
  expect(deps.provider.purchaseLabel).toHaveBeenCalledTimes(1);
});
