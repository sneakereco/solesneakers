import { expect, it, vi } from "vitest";
import { AdminShippingRepository } from "@/repositories/admin-shipping-repo";
it("diagnostic transport contains only safe identifiers and issue codes", async () => {
  const rpc = vi.fn(() => Promise.resolve({ error: null }));
  const repository = new AdminShippingRepository({ rpc } as never);
  const input = {
    orderId: "order-1",
    actorId: "actor-1",
    stage: "validation" as const,
    issues: [],
    address: { line1: "private customer address" },
    providerMessage: "private message",
  };
  await repository.recordDiagnostic(input);
  expect(rpc.mock.calls[0]).toEqual([
    "record_admin_shipping_diagnostic",
    {
      p_actor_id: "actor-1",
      p_order_id: "order-1",
      p_stage: "validation",
      p_details: { issues: [] },
    },
  ]);
});
