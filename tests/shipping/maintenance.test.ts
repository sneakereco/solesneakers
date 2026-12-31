import { expect, it, vi } from "vitest";
import { runAdminShippingMaintenance } from "@/lib/shipping/admin/maintenance";
it("checkout maintenance still runs when shipping pruning fails", async () => {
  const calls: string[] = [];
  const rpc = vi.fn((name: string) => {
    calls.push(name);
    return {
      abortSignal: () =>
        name === "prune_admin_shipping_diagnostics"
          ? Promise.reject(Error("offline"))
          : Promise.resolve({ error: null }),
    };
  });
  const result = await runAdminShippingMaintenance(
    { rpc } as never,
    new AbortController().signal,
  );
  expect(calls).toEqual([
    "maintain_checkout_diagnostic_events",
    "prune_admin_shipping_diagnostics",
  ]);
  expect(result.error).toBeTruthy();
});
