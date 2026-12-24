jest.mock("@/lib/http/cron-auth", () => ({
  getCronSecret: () => "private",
  isAuthorizedCronRequest: jest.fn(() => true),
}));
jest.mock("@/Modules/Checkout/Source/Features/Recovery/recovery-worker", () => ({
  recoverySettings: {},
  runCheckoutRecovery: jest.fn(),
}));
jest.mock("@/lib/checkout/expire-checkout-reservations", () => ({
  createCheckoutRecoveryDependencies: () => ({}),
}));
jest.mock("@/Modules/Analytics/Source/Features/EventDelivery/delivery-runtime", () => ({
  scheduleAnalyticsDrain: jest.fn(),
}));
import { GET } from "@/app/api/cron/expire-checkouts/route";
import { runCheckoutRecovery } from "../Recovery/recovery-worker";
import type { NextRequest } from "next/server";
jest.mock("next/server", () => ({ after: jest.fn() }));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: () => ({ rpc: mockRpc }),
}));
import { after } from "next/server";
import { scheduleDiagnosticMaintenance } from "./diagnostic-maintenance";
const mockRpc = jest.fn();
it("defers a single independent maintenance batch and contains stalled cleanup", async () => {
  jest.useFakeTimers();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  try {
    let captured: AbortSignal | undefined;
    mockRpc.mockReturnValue({
      abortSignal: (signal: AbortSignal) => {
        captured = signal;
        return new Promise(() => {});
      },
    });
    scheduleDiagnosticMaintenance();
    expect(mockRpc).not.toHaveBeenCalled();
    const work = (jest.mocked(after).mock.calls[0][0] as () => Promise<void>)();
    await jest.advanceTimersByTimeAsync(2100);
    expect(captured?.aborted).toBe(true);
    await work;
    expect(mockRpc).toHaveBeenCalledWith("maintain_checkout_diagnostic_events");
    expect(warn).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
    warn.mockRestore();
  }
});
it("keeps recovery and its heartbeat independent if maintenance scheduling fails", async () => {
  jest.clearAllMocks();
  const order: string[] = [];
  const outcome = { done: 0, retry: 0, review: 0 };
  jest.mocked(runCheckoutRecovery).mockImplementationOnce(() => {
    order.push("recovery");
    return Promise.resolve(outcome as Awaited<ReturnType<typeof runCheckoutRecovery>>);
  });
  jest.mocked(after).mockImplementationOnce(() => {
    order.push("maintenance");
    throw Error("PRIVATE");
  });
  mockRpc.mockResolvedValue({ error: null });
  const response = await GET({ headers: new Headers() } as NextRequest);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject(outcome);
  expect(order).toEqual(["recovery", "maintenance"]);
  expect(mockRpc).toHaveBeenCalledTimes(1);
  expect(mockRpc).toHaveBeenCalledWith("record_checkout_worker_heartbeat", {
    p_worker: "recovery",
  });
});
