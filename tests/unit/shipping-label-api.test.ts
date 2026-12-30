jest.mock("@/lib/checkout/checkout-notification-scheduler", () => ({
  scheduleCheckoutNotifications: jest.fn(),
}));
jest.mock("@/lib/auth/session", () => ({
  AuthError: class extends Error {},
  requireAdminApi: jest.fn(),
}));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: jest.fn(),
}));
jest.mock("@/repositories/admin-shipping-repo", () => ({
  ...jest.requireActual("@/repositories/admin-shipping-repo"),
  AdminShippingRepository: jest.fn(),
}));
jest.mock("@/services/shipping-label-service", () => ({ ShippoService: jest.fn() }));
jest.mock("@/lib/shipping/admin/label-purchase", () => ({
  purchaseAdminLabel: jest.fn(),
  recoverAdminLabel: jest.fn(),
}));
import { scheduleCheckoutNotifications } from "@/lib/checkout/checkout-notification-scheduler";
import { requireAdminApi } from "@/lib/auth/session";
import {
  purchaseAdminLabel,
  recoverAdminLabel,
} from "@/lib/shipping/admin/label-purchase";
import { AdminShippingError } from "@/repositories/admin-shipping-repo";
import { POST, GET } from "../../src/app/api/admin/shipping/labels/route";
const orderId = "11111111-1111-4111-8111-111111111111",
  quoteId = "22222222-2222-4222-8222-222222222222";
const evidence = {
  transactionId: "txn-1",
  rateId: "rate-1",
  providerStatus: "SUCCESS",
  trackingNumber: "tracking-1",
  trackingUrl: "https://example.invalid/tracking",
  labelUrl: "https://example.invalid/label",
  carrier: "USPS",
  costCents: 450,
  issues: [],
};
function request(
  body: unknown = {
    orderId,
    quoteId,
    shipmentId: "shipment-1",
    rateId: "rate-1",
    expectedRevision: 0,
  },
) {
  return new Request("https://example.invalid/api/admin/shipping/labels", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
}
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireAdminApi).mockResolvedValue({ user: { id: orderId } } as never);
  jest
    .mocked(purchaseAdminLabel)
    .mockResolvedValue({ attemptId: quoteId, state: "succeeded", evidence });
});
it("schedules the durable label notification without claiming email was sent", async () => {
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(purchaseAdminLabel).toHaveBeenCalledWith(
    expect.objectContaining({ orderId, quoteId, actorId: orderId, expectedRevision: 0 }),
    expect.anything(),
  );
  expect(scheduleCheckoutNotifications).toHaveBeenCalledWith(orderId);
  expect(await response.json()).toMatchObject({
    trackingCode: "tracking-1",
    cost: 450,
    message: expect.stringContaining("queued"),
  });
});
it("refuses legacy purchase requests without server quote authority", async () => {
  const response = await POST(
    request({ orderId, shipmentId: "shipment-1", rateId: "rate-1" }),
  );
  expect(response.status).toBe(400);
  expect(purchaseAdminLabel).not.toHaveBeenCalled();
});
it.each(["unknown", "purchased"] as const)(
  "reports %s as blocked instead of successful shipment",
  async (state) => {
    jest
      .mocked(purchaseAdminLabel)
      .mockResolvedValue({
        attemptId: quoteId,
        state,
        evidence: state === "purchased" ? { ...evidence, trackingNumber: null } : null,
      });
    const response = await POST(request());
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ attempt: { state }, success: false });
    expect(scheduleCheckoutNotifications).not.toHaveBeenCalled();
  },
);
it("returns stale purchase refusal without exposing raw errors", async () => {
  jest
    .mocked(purchaseAdminLabel)
    .mockRejectedValue(new AdminShippingError("shipping_quote_stale", 409));
  expect((await POST(request())).status).toBe(409);
});
it("reads and reconciles authorized durable evidence", async () => {
  jest
    .mocked(recoverAdminLabel)
    .mockResolvedValue({ attemptId: quoteId, state: "succeeded", evidence });
  const response = await GET(
    new Request(
      "https://example.invalid/api/admin/shipping/labels?orderId=" + orderId,
    ) as Parameters<typeof GET>[0],
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ attempt: { state: "succeeded" } });
  expect(purchaseAdminLabel).not.toHaveBeenCalled();
});
