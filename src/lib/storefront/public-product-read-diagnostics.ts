import { log } from "@/lib/utils/log";

type CacheReadStage = "before_headers" | "after_headers" | "complete";
type AbortSource = "deadline" | "parent" | "none";
export interface ProductReadTraceFields {
  cacheReadId: string;
  cacheReadStage: CacheReadStage;
  abortSource: AbortSource;
}
export interface PublicProductReadTrace {
  fields(): ProductReadTraceFields;
  complete(): void;
  dispose(): void;
}
interface ReadState {
  id: string;
  signal: AbortSignal;
  parentSignal?: AbortSignal;
  stage: CacheReadStage;
  startedAt: number;
  active: boolean;
  observations: number;
}
const activeReads = new WeakMap<AbortSignal, ReadState>();
const admissions: number[] = [];
const windowMs = 600000;

function fields(state: ReadState): ProductReadTraceFields {
  return {
    cacheReadId: state.id,
    cacheReadStage: state.stage,
    // This signal is owned by withRequestDeadline: only its timer or parent aborts it.
    abortSource: state.parentSignal?.aborted
      ? "parent"
      : state.signal.aborted
        ? "deadline"
        : "none",
  };
}
function observe(state: ReadState, outcome: "observe" | "completed") {
  // Reserve the fourth observation for settlement. Failure uses the existing error event.
  if (state.observations >= (outcome === "completed" ? 4 : 3)) return;
  state.observations++;
  log(() => ({
    level: "info",
    layer: "cache",
    event: "public_product_read",
    message: "public_product_read",
    route: "/store/:productId",
    phase: "catalog",
    outcome,
    latencyMs: Math.min(
      86400000,
      Math.max(0, Math.round(performance.now() - state.startedAt)),
    ),
    ...fields(state),
  }));
}

/** Optional per-fill state; admission and observation must never affect the catalog result. */
export function beginPublicProductReadTrace(
  signal: AbortSignal,
  parentSignal?: AbortSignal,
): PublicProductReadTrace | undefined {
  try {
    if (process.env.PUBLIC_PRODUCT_READ_TRACE !== "1" || activeReads.has(signal)) return;
    const now = Date.now();
    while (admissions.length && admissions[0] <= now - windowMs) admissions.shift();
    if (admissions.length >= 100) return;
    admissions.push(now);
    const state: ReadState = {
      id: crypto.randomUUID(),
      signal,
      parentSignal,
      stage: "before_headers",
      startedAt: performance.now(),
      active: true,
      observations: 0,
    };
    activeReads.set(signal, state);
    observe(state, "observe");
    return {
      fields: () => fields(state),
      complete() {
        if (!state.active || signal.aborted) return;
        state.stage = "complete";
        observe(state, "completed");
        state.active = false;
      },
      dispose() {
        state.active = false;
        activeReads.delete(signal);
      },
    };
  } catch {
    return undefined;
  }
}

/** Observe headers only; return the original response for the SDK to consume. */
export function observePublicProductFetch(fetchImpl: typeof fetch): typeof fetch {
  return async (input, init) => {
    const signal =
      init?.signal === undefined &&
      typeof Request !== "undefined" &&
      input instanceof Request
        ? input.signal
        : init?.signal;
    const state = signal ? activeReads.get(signal) : undefined;
    if (state?.active) state.stage = "before_headers";
    const response = await fetchImpl(input, init);
    if (state?.active) {
      state.stage = "after_headers";
      observe(state, "observe");
    }
    return response;
  };
}
