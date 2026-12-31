jest.mock("@/lib/auth/session", () => ({ requireAdminApi: jest.fn() }));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: jest.fn(),
}));
jest.mock("@/services/order-email-service");
jest.mock("@/services/order-access-token-service");
import { requireAdminApi } from "@/lib/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { OrderEmailService } from "@/services/order-email-service";
import { OrderAccessTokenService } from "@/services/order-access-token-service";
import { POST } from "@/app/api/admin/orders/[orderId]/resend-email/route";
const root = "11111111-1111-4111-8111-111111111111",
  child = "22222222-2222-4222-8222-222222222222",
  actor = "33333333-3333-4333-8333-333333333333";
const snapshot = {
  primaryOrderId: root,
  orderIds: [root, child],
  recipientEmail: "buyer@example.invalid",
  transactionId: "txn-1",
  trackingNumber: "track-1",
  carrier: "USPS",
  trackingUrl: null,
};
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(requireAdminApi).mockResolvedValue({ user: { id: actor } } as never);
  jest
    .mocked(OrderAccessTokenService.prototype.createShippingToken)
    .mockResolvedValue({ token: "synthetic" });
});
it.each([false, true])(
  "resends the complete frozen package from a companion after recipient change=%s",
  async (changed) => {
    const rpc = jest.fn(() =>
      Promise.resolve({
        data: {
          primaryOrderId: root,
          orderIds: [root, child],
          revision: 1,
          canRestore: false,
          attention: [],
        },
        error: null,
      }),
    );
    const from = (table: string) => {
      let id = child;
      const query = {
        select: () => query,
        eq: (field: string, value: string) => {
          if (field === "id") id = value;
          return query;
        },
        maybeSingle: () =>
          Promise.resolve({
            data:
              table === "admin_shipping_label_attempts"
                ? { mail_snapshot: snapshot }
                : table === "checkout_notification_outbox"
                  ? { id: actor }
                  : {
                      id,
                      user_id: null,
                      ships_with_order_id: id === child ? root : null,
                      tenant_id: actor,
                      guest_email: changed
                        ? "changed@example.invalid"
                        : "buyer@example.invalid",
                      profiles: null,
                    },
            error: null,
          }),
      };
      return query;
    };
    jest.mocked(createSupabaseAdminClient).mockReturnValue({ from, rpc } as never);
    const response = await POST(
      new Request("https://example.invalid", {
        method: "POST",
        body: JSON.stringify({ emailType: "label_created" }),
      }) as never,
      { params: Promise.resolve({ orderId: child }) },
    );
    expect(response.status).toBe(200);
    expect(OrderEmailService).toHaveBeenCalledWith(expect.anything(), actor, actor);
    expect(OrderEmailService.prototype.sendOrderLabelCreated).toHaveBeenCalledTimes(1);
    expect(OrderEmailService.prototype.sendOrderLabelCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        orderId: root,
        to: "buyer@example.invalid",
        shippingTogether: expect.objectContaining({ orderIds: [root, child] }),
      }),
    );
    expect(OrderAccessTokenService.prototype.createToken).not.toHaveBeenCalled();
    expect(OrderAccessTokenService.prototype.createShippingToken).toHaveBeenCalledTimes(
      changed ? 0 : 2,
    );
    expect(rpc).toHaveBeenCalledWith("read_admin_shipping_group", {
      p_order_id: child,
      p_actor_id: actor,
    });
  },
);
