import type { BrowserDiagnostic } from "./browser-diagnostic-contract";
import { errorDiagnostics } from "./error-diagnostics";
import { sanitizeLifecycleEvent } from "./lifecycle-event";

export function reportCheckoutDiagnostic(
  input: BrowserDiagnostic & { error?: unknown },
): void {
  try {
    const safe = sanitizeLifecycleEvent({
      ...input,
      ...(input.error ? errorDiagnostics(input.error) : {}),
    });
    const body: BrowserDiagnostic = {
      interactionId: safe.interactionId,
      paymentMethod: safe.paymentMethod!,
      phase: safe.phase as BrowserDiagnostic["phase"],
      outcome: safe.outcome as BrowserDiagnostic["outcome"],
      latencyMs: safe.latency_ms ?? 0,
      errorType: safe.errorType,
      errorCode: safe.errorCode,
      addressResult: safe.addressResult,
      addressAction: safe.addressAction,
    };
    void fetch("/api/checkout/diagnostics", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).catch(() => {});
  } catch {
    /* Operational evidence must never change a payment outcome. */
  }
}

export function createCheckoutDiagnostics(
  paymentMethod: BrowserDiagnostic["paymentMethod"],
) {
  let interactionId: string | undefined;
  try {
    interactionId = globalThis.crypto?.randomUUID?.();
  } catch {
    /* Optional correlation. */
  }
  let phase: BrowserDiagnostic["phase"] = "identity";
  let started = performance.now();
  let finished = false;
  let emitted = 0;
  const emit = (
    outcome: BrowserDiagnostic["outcome"],
    error?: unknown,
    address?: Pick<BrowserDiagnostic, "addressResult" | "addressAction">,
  ) => {
    // Reserve the final slot even when repeated address reviews fill the budget.
    if (emitted >= (finished ? 12 : 11)) return;
    emitted++;
    reportCheckoutDiagnostic({
      interactionId,
      paymentMethod,
      phase,
      outcome,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      error,
      ...address,
    });
  };
  emit("observed");
  return {
    addressReview(
      addressResult: NonNullable<BrowserDiagnostic["addressResult"]>,
      addressAction: NonNullable<BrowserDiagnostic["addressAction"]>,
    ) {
      if (!finished) emit("review", undefined, { addressResult, addressAction });
    },
    phase(next: BrowserDiagnostic["phase"]) {
      if (finished || next === phase) return;
      emit("completed");
      phase = next;
      started = performance.now();
    },
    finish(outcome: BrowserDiagnostic["outcome"], error?: unknown) {
      if (finished) return;
      finished = true;
      emit(outcome, error);
    },
  };
}
