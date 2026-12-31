jest.mock("@/lib/auth/session", () => ({
  requireAdminApi: jest.fn(),
  AuthError: class extends Error {},
}));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: jest.fn(),
}));
jest.mock("@/repositories/admin-shipping-repo", () => ({
  ...jest.requireActual("@/repositories/admin-shipping-repo"),
  AdminShippingRepository: jest.fn(),
}));
jest.mock("@/repositories/shipping-carriers-repo", () => ({
  ShippingCarriersRepository: jest.fn(),
}));
jest.mock("@/services/shipping-label-service", () => ({ ShippoService: jest.fn() }));
jest.mock("@/lib/shipping/admin/address-validation", () => ({
  validateAdminLabelAddress: jest.fn(),
}));
import { requireAdminApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { AdminShippingRepository } from "@/repositories/admin-shipping-repo";
import { ShippingCarriersRepository } from "@/repositories/shipping-carriers-repo";
import { ShippoService } from "@/services/shipping-label-service";
import { validateAdminLabelAddress } from "@/lib/shipping/admin/address-validation";
import { POST } from "../../src/app/api/admin/shipping/rates/route";
const mockReadContext = jest.fn(),
  mockCreateShipment = jest.fn();
const orderId = "11111111-1111-4111-8111-111111111111";
const recipient = {
  name: "Square Recipient",
  phone: "+12125550101",
  line1: "2 Square St",
  line2: null,
  city: "New York",
  state: "NY",
  postalCode: "10002",
  country: "US",
};
const context = {
  primaryOrderId: orderId,
  orderIds: [orderId],
  revision: 0,
  original: recipient,
  recipient,
  origin: { ...recipient, name: "Store", line1: "1 Origin St" },
  recipientEmail: "fixture@example.invalid",
  carrierConfig: ["USPS"],
  attention: [],
};
function request() {
  return new Request("https://shop.example.com/api/admin/shipping/rates", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      orderId,
      reviewedContext: context,
      weight: 16,
      length: 12,
      width: 8,
      height: 4,
      recipient: { ...recipient, line1: "999 Wrong St" },
    }),
  }) as Parameters<typeof POST>[0];
}
describe("POST /api/admin/shipping/rates", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(requireAdminApi).mockResolvedValue({ user: { id: orderId } } as never);
    jest.mocked(createSupabaseAdminClient).mockReturnValue({} as never);
    jest.mocked(AdminShippingRepository).mockImplementation(
      () =>
        ({
          readContext: mockReadContext,
          recordDiagnostic: jest.fn(),
          saveQuote: (input: { context: unknown }) =>
            Promise.resolve({
              ...input,
              id: orderId,
              expiresAt: "2026-12-30T18:10:00Z",
            }),
        }) as never,
    );
    jest
      .mocked(ShippingCarriersRepository)
      .mockImplementation(
        () => ({ get: () => Promise.resolve({ enabled_carriers: ["USPS"] }) }) as never,
      );
    jest
      .mocked(ShippoService)
      .mockImplementation(() => ({ createShipment: mockCreateShipment }) as never);
    jest
      .mocked(validateAdminLabelAddress)
      .mockImplementation((address) =>
        Promise.resolve({ status: "valid", address, issues: [] }),
      );
    mockReadContext.mockResolvedValue(context);
    mockCreateShipment.mockResolvedValue({
      id: "shipment-1",
      rates: [
        {
          id: "rate-1",
          shipmentId: "shipment-1",
          carrier: "USPS",
          service: "Ground Advantage",
          rate: "8.25",
          currency: "USD",
          estimated_delivery_days: 3,
        },
      ],
    });
  });
  it("uses the Square-synchronized effective address instead of a submitted recipient", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mockCreateShipment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        name: "Square Recipient",
        street1: "2 Square St",
        zip: "10002",
      }),
      expect.anything(),
    );
    expect((await response.json()).shipment.quoteId).toBe(orderId);
  });
  it("does not request rates without a Square synchronization stamp", async () => {
    mockReadContext.mockResolvedValue({
      ...context,
      attention: ["shipping_address_not_square_synced"],
    });
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(mockCreateShipment).not.toHaveBeenCalled();
    expect(validateAdminLabelAddress).not.toHaveBeenCalled();
  });
});
