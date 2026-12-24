jest.mock("next/server", () => ({ after: jest.fn() }));
jest.mock("@/lib/supabase/service-role", () => ({
  createSupabaseAdminClient: () => ({ rpc: mockRpc }),
}));
import { after } from "next/server";
import { scheduleCheckoutDiagnostic } from "./diagnostic-store";
const mockRpc = jest.fn();
const enqueue = jest.mocked(after);
const event = {
  kind: "dependency",
  requestId: crypto.randomUUID(),
  phase: "payment",
  dependency: "provider",
  outcome: "completed",
  latencyMs: 11,
} as const;
beforeEach(() => {
  jest.clearAllMocks();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
it("persists an immutable strict snapshot after the response with server-owned metadata", async () => {
  const signal = jest.fn().mockResolvedValue({ data: true, error: null });
  mockRpc.mockReturnValue({ abortSignal: signal });
  const input = { ...event };
  scheduleCheckoutDiagnostic(input);
  Object.assign(input, { phase: "PRIVATE" });
  expect(mockRpc).not.toHaveBeenCalled();
  await (enqueue.mock.calls[0][0] as () => Promise<void>)();
  expect(mockRpc).toHaveBeenCalledWith("record_checkout_diagnostic_event", {
    p_event: expect.objectContaining({ ...event, environment: expect.any(String) }),
  });
  expect(JSON.stringify(mockRpc.mock.calls)).not.toContain("PRIVATE");
});
it("drops forged private fields and browser financial authority at the sink", () => {
  for (const extra of [
    { email: "PRIVATE" },
    { release: "PRIVATE" },
    { latencyMs: 86400001 },
    { dependency: "PRIVATE" },
    { kind: "browser", outcome: "succeeded" },
    { requestId: "PRIVATE" },
  ])
    scheduleCheckoutDiagnostic({ ...event, ...extra } as never);
  expect(enqueue).not.toHaveBeenCalled();
});
it("bounds stalled writes, aborts transport, and suppresses repeated failure warnings", async () => {
  jest.useFakeTimers();
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  const signal = jest.fn(() => new Promise(() => {}));
  mockRpc.mockReturnValue({ abortSignal: signal });
  for (let i = 0; i < 3; i++) scheduleCheckoutDiagnostic(event);
  const results = enqueue.mock.calls.map(([run]) => (run as () => Promise<void>)());
  await jest.advanceTimersByTimeAsync(1100);
  expect(signal.mock.calls).toHaveLength(3);
  expect((signal.mock.calls[0] as unknown as [AbortSignal])[0].aborted).toBe(true);
  await Promise.all(results);
  expect(warn).toHaveBeenCalledTimes(1);
});
it("contains scheduler and RPC exceptions without emitting error details", async () => {
  const warn = jest.spyOn(console, "warn").mockImplementation(() => {});
  enqueue.mockImplementationOnce(() => {
    throw Error("PRIVATE");
  });
  expect(() => scheduleCheckoutDiagnostic(event)).not.toThrow();
  mockRpc.mockImplementation(() => {
    throw Error("PRIVATE");
  });
  scheduleCheckoutDiagnostic(event);
  await (enqueue.mock.calls[1][0] as () => Promise<void>)();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("PRIVATE");
});
