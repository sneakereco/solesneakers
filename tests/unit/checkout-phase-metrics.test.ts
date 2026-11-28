import { observeCheckoutPhase } from "@/Modules/Checkout/Source/Features/Operations/request-metrics";
afterEach(() => jest.restoreAllMocks());
it("records actual nested payment status and preserves response identity", async () => {
  const info = jest.spyOn(console, "info").mockImplementation(() => {});
  const declined = Response.json({ error: "PRIVATE" }, { status: 402 });
  expect(
    await observeCheckoutPhase("payment", "10000000-0000-4000-8000-000000000001", () =>
      Promise.resolve(declined),
    ),
  ).toBe(declined);
  expect(JSON.parse(info.mock.calls[0][0])).toMatchObject({
    event: "checkout_phase",
    phase: "payment",
    status: 402,
    outcome: "denied",
  });
  expect(JSON.stringify(info.mock.calls)).not.toContain("PRIVATE");
});
it("records exceptions without changing them, even when the sink fails", async () => {
  jest.spyOn(console, "info").mockImplementation(() => {
    throw Error("sink offline");
  });
  const original = Error("PRIVATE");
  await expect(
    observeCheckoutPhase("prepare", "fixture", () => Promise.reject(original)),
  ).rejects.toBe(original);
});
