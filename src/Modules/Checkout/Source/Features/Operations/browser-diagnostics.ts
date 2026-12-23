import type { BrowserDiagnostic } from "./browser-diagnostic-contract";
import { errorDiagnostics } from "./error-diagnostics";
import { sanitizeLifecycleEvent } from "./lifecycle-event";

export function reportCheckoutDiagnostic(
  input: BrowserDiagnostic & { error?: unknown },
): void {
  try {
    const safe = sanitizeLifecycleEvent({
      ...input,
      ...(Object.hasOwn(input, "error") ? errorDiagnostics(input.error) : {}),
    });
    const body: BrowserDiagnostic = {
      interactionId: safe.interactionId,
      paymentMethod: safe.paymentMethod!,
      phase: safe.phase as BrowserDiagnostic["phase"],
      outcome: safe.outcome as BrowserDiagnostic["outcome"],
      latencyMs: safe.latency_ms ?? 0,
      errorType: safe.errorType,
      errorCode: safe.errorCode,
      sdkStage: safe.sdkStage,
      secureContext: safe.secureContext,
      applePaySessionAvailable: safe.applePaySessionAvailable,
      topLevel: safe.topLevel,
      userActivation: safe.userActivation,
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

function applePayCapabilities() {
  try {
    if (typeof window === "undefined") return {};
    return {
      secureContext: window.isSecureContext === true,
      applePaySessionAvailable:
        typeof (window as Window & { ApplePaySession?: unknown }).ApplePaySession !==
        "undefined",
      topLevel: window.top === window,
      userActivation: navigator.userActivation?.isActive,
    };
  } catch {
    return {};
  }
}

function diagnosticId() {
  try {
    return globalThis.crypto?.randomUUID?.();
  } catch {
    return undefined;
  }
}

export function createApplePayAvailabilityDiagnostics() {
  const interactionId = diagnosticId();
  const started = performance.now();
  let sdkStage: NonNullable<BrowserDiagnostic["sdkStage"]> = "payment_request";
  let finished = false;
  let cleanupReported = false;
  const emit = (
    outcome: BrowserDiagnostic["outcome"],
    error?: unknown,
    stage = sdkStage,
  ) => {
    reportCheckoutDiagnostic({
      interactionId,
      paymentMethod: "applePay",
      phase: "create",
      sdkStage: stage,
      outcome,
      latencyMs: Math.max(0, Math.round(performance.now() - started)),
      ...applePayCapabilities(),
      error,
    });
  };
  emit("observed");
  return {
    stage(next: NonNullable<BrowserDiagnostic["sdkStage"]>) {
      if (!finished) sdkStage = next;
    },
    finish(outcome: "completed" | "failed" | "canceled", error?: unknown) {
      if (finished) return;
      finished = true;
      emit(outcome, error);
    },
    cleanupFailure(error: unknown) {
      if (cleanupReported) return;
      cleanupReported = true;
      emit("failed", error, "cleanup");
    },
  };
}

export function createCheckoutDiagnostics(
  paymentMethod: BrowserDiagnostic["paymentMethod"],
) {
  const interactionId = diagnosticId();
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
      ...(paymentMethod === "applePay"
        ? {
            ...applePayCapabilities(),
            sdkStage: phase === "tokenize" ? ("tokenize" as const) : undefined,
          }
        : {}),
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
      if (next === "tokenize" || next === "submission") emit("observed");
    },
    delayed() {
      if (!finished) emit("delayed");
    },
    finish(outcome: BrowserDiagnostic["outcome"], error?: unknown) {
      if (finished) return;
      finished = true;
      emit(outcome, error);
    },
  };
}
