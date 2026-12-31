import { beforeEach, expect, it, vi } from "vitest";
const { rpc, actorId } = vi.hoisted(() => ({
  rpc: vi.fn(),
  actorId: "11111111-1111-4111-8111-111111111111",
}));
vi.mock("@/lib/auth/session", () => ({
  requireAdminApi: () => Promise.resolve({ user: { id: actorId } }),
  AuthError: class extends Error {
    status = 403;
  },
}));
vi.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: () => ({ rpc }),
}));
import { GET, POST, DELETE } from "@/app/api/admin/shipping/companions/route";
import { OrdersRepository } from "@/repositories/orders-repo";
import { OrdersService } from "@/services/orders-service";
vi.mock("@/services/order-access-token-service", () => ({
  OrderAccessTokenService: class {
    verifyToken() {
      return Promise.resolve({ order_id: "22222222-2222-4222-8222-222222222222" });
    }
  },
}));
const orderId = "22222222-2222-4222-8222-222222222222",
  primaryOrderId = "33333333-3333-4333-8333-333333333333";
const group = {
  primaryOrderId: orderId,
  orderIds: [orderId],
  revision: 0,
  canRestore: false,
  attention: [],
};
beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation((name: string) =>
    Promise.resolve({
      data:
        name === "list_admin_shipping_candidates"
          ? { orders: [], hasMore: false, ambiguous: true }
          : group,
      error: null,
    }),
  );
});
const request = (method: string, body: unknown) =>
  new Request("https://example.invalid/api/admin/shipping/companions", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }) as Parameters<typeof POST>[0];
it("uses the authenticated actor and returns eligible candidate ambiguity", async () => {
  const response = await GET(
    new Request(
      "https://example.invalid/api/admin/shipping/companions?orderId=" + orderId,
    ) as Parameters<typeof GET>[0],
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ambiguous: true });
  expect(rpc).toHaveBeenCalledWith(
    "list_admin_shipping_candidates",
    expect.objectContaining({ p_actor_id: actorId, p_order_id: orderId }),
  );
});
it("requires an explicit target and refuses a client actor assertion", async () => {
  expect((await POST(request("POST", { orderId, expectedRevision: 0 }))).status).toBe(
    400,
  );
  expect(
    (
      await POST(
        request("POST", {
          orderId,
          primaryOrderId,
          expectedRevision: 0,
          actorId: primaryOrderId,
        }),
      )
    ).status,
  ).toBe(400);
  expect(rpc).not.toHaveBeenCalled();
});
it("attaches and restores only through guarded RPCs", async () => {
  expect(
    (await POST(request("POST", { orderId, primaryOrderId, expectedRevision: 0 })))
      .status,
  ).toBe(200);
  expect(rpc).toHaveBeenCalledWith("attach_admin_shipping_companion", {
    p_actor_id: actorId,
    p_order_id: orderId,
    p_primary_order_id: primaryOrderId,
    p_expected_revision: 0,
  });
  expect((await DELETE(request("DELETE", { orderId, expectedRevision: 0 }))).status).toBe(
    200,
  );
});
it.each(["40001", "PT409"])(
  "stale selection returns conflict without a success response (%s)",
  async (code) => {
    rpc.mockResolvedValue({
      data: null,
      error: { code, message: "shipping_group_changed" },
    });
    const response = await POST(
      request("POST", { orderId, primaryOrderId, expectedRevision: 0 }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty("group");
  },
);
it.each(["individual", "companions"] as const)(
  "filters %s before pagination and counting",
  async (shippingQueue) => {
    const calls: string[] = [];
    const query = {
      select: () => query,
      order: () => query,
      neq: () => query,
      is: () => {
        calls.push("individual");
        return query;
      },
      not: () => {
        calls.push("companions");
        return query;
      },
      range: () => {
        calls.push("range");
        return query;
      },
      then: (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: [], count: 1, error: null }).then(resolve),
    };
    const result = await new OrdersRepository({
      from: () => query,
    } as never).listOrdersPaged({ shippingQueue, limit: 1 });
    expect(calls).toEqual([shippingQueue, "range"]);
    expect(result.count).toBe(1);
  },
);
it("a companion guest token does not authorize its primary receipt", async () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: () =>
      Promise.resolve({
        data: { id: primaryOrderId, user_id: actorId, ships_with_order_id: null },
        error: null,
      }),
  };
  const db = { from: () => query };
  await expect(
    new OrdersService(db as never, db as never).getOrderStatus(
      primaryOrderId,
      null,
      "companion-token",
    ),
  ).rejects.toThrow("Unauthorized");
  await expect(
    new OrdersService(db as never, db as never).getOrderStatus(
      primaryOrderId,
      orderId,
      null,
    ),
  ).rejects.toThrow("Unauthorized");
});
