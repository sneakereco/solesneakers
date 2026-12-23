import { createApprovalLifetime } from "./approval-lifetime";
beforeEach(() => {
  jest.useFakeTimers();
});
afterEach(() => {
  jest.useRealTimers();
});
it("gives guidance once at 15 seconds and accepts a 133 second approval", () => {
  const owner = createApprovalLifetime();
  const delayed = jest.fn();
  const retired = jest.fn();
  const approval = owner.begin({ delayed, retired });
  jest.advanceTimersByTime(14999);
  expect(delayed).not.toHaveBeenCalled();
  jest.advanceTimersByTime(118001);
  expect(delayed).toHaveBeenCalledTimes(1);
  expect(approval.complete()).toBe(true);
  jest.advanceTimersByTime(300000);
  expect(retired).not.toHaveBeenCalled();
  expect(approval.complete()).toBe(false);
});
it("retires before abort and cannot complete or retire a successor", () => {
  const owner = createApprovalLifetime();
  const retired = jest.fn();
  const first = owner.begin({ delayed: jest.fn(), retired });
  const onAbort = jest.fn(() => first.current());
  first.signal.addEventListener("abort", onAbort);
  owner.retire("canceled");
  expect(onAbort).toHaveReturnedWith(false);
  const second = owner.begin({ delayed: jest.fn(), retired });
  expect(first.complete()).toBe(false);
  expect(second.complete()).toBe(true);
  expect(retired).toHaveBeenCalledTimes(1);
});
it.each([true, false])(
  "uses absolute expiry even if timers did not run: %s",
  (suspended) => {
    const owner = createApprovalLifetime();
    const retired = jest.fn();
    const approval = owner.begin({ delayed: jest.fn(), retired });
    if (suspended) jest.setSystemTime(Date.now() + 300000);
    else jest.advanceTimersByTime(300000);
    expect(approval.complete()).toBe(false);
    expect(retired).toHaveBeenCalledWith("timed_out");
    expect(approval.signal.aborted).toBe(true);
  },
);
