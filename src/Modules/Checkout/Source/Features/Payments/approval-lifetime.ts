export type Retirement = "canceled" | "timed_out" | "retired";
type Listeners = {
  delayed(): void;
  retired(reason: Retirement): void;
  valid?(): boolean;
};

export function createApprovalLifetime() {
  let active: { check(): boolean; retire(reason: Retirement): void } | undefined;
  function retire(reason: Retirement) {
    active?.retire(reason);
  }
  function begin(listeners: Listeners) {
    retire("retired");
    const controller = new AbortController();
    const start = Date.now();
    let delayed = false;
    function release() {
      active = undefined;
      clearTimeout(soft);
      clearTimeout(hard);
    }
    function cancel(reason: Retirement) {
      if (active !== generation) return;
      // A provider can deliver a callback synchronously while aborting.
      release();
      try {
        listeners.retired(reason);
      } finally {
        controller.abort(reason);
      }
    }
    function check() {
      if (active !== generation) return false;
      const elapsed = Date.now() - start;
      if (elapsed >= 300_000) cancel("timed_out");
      else if (listeners.valid && !listeners.valid()) cancel("retired");
      else if (!delayed && elapsed >= 15_000) {
        delayed = true;
        listeners.delayed();
      }
      return active === generation;
    }
    const generation = { check, retire: cancel };
    active = generation;
    const soft = setTimeout(check, 15_000);
    const hard = setTimeout(() => cancel("timed_out"), 300_000);
    return {
      signal: controller.signal,
      current: check,
      complete() {
        if (!check()) return false;
        release();
        return true;
      },
    };
  }
  return { begin, retire, check: () => active?.check() };
}
