"use client";
import { CURRENT_ANALYTICS_CONSENT_VERSION, isUuid, type ConsentState } from "./contract";
import { revokeMeasurement } from "./client";
import {
  markWithdrawal,
  notifyFallbackWithdrawal,
  withdrawalPending,
} from "./preference-marker";

async function requestChoice(
  choice?: "accepted" | "declined",
  signal?: AbortSignal,
): Promise<ConsentState> {
  const response = await fetch("/api/analytics/preferences", {
    cache: "no-store",
    ...(signal ? { signal } : {}),
    credentials: "same-origin",
    ...(choice
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            choice === "accepted"
              ? { choice, consentVersion: CURRENT_ANALYTICS_CONSENT_VERSION }
              : { choice },
          ),
        }
      : {}),
  });
  if (!response.ok) throw new Error("Preference unavailable");
  const data = await response.json();
  if (data?.choice === "accepted" && (!choice || choice === "accepted")) {
    if (
      data.consentVersion === CURRENT_ANALYTICS_CONSENT_VERSION &&
      isUuid(data.receiptId)
    )
      return {
        choice: "accepted",
        receiptId: data.receiptId,
        consentVersion: CURRENT_ANALYTICS_CONSENT_VERSION,
      };
    if (!choice) return { choice: "unknown" };
  }
  if (data?.choice === "declined" && (!choice || choice === "declined"))
    return { choice: "declined" };
  if (!choice && data?.choice === "unknown") return { choice: "unknown" };
  throw new Error("Invalid preference response");
}
export async function readCheckoutReceipt(signal: AbortSignal): Promise<string | null> {
  if (withdrawalPending()) return null;
  try {
    const state = await requestChoice(undefined, signal);
    return state.choice === "accepted" && !withdrawalPending() ? state.receiptId : null;
  } catch {
    return null;
  }
}
async function writeChoice(choice: "accepted" | "declined"): Promise<ConsentState> {
  const write = (): Promise<ConsentState> =>
    choice === "accepted" && withdrawalPending()
      ? Promise.resolve({ choice: "declined", pending: true })
      : requestChoice(choice);
  // Serialized HTTP responses let simultaneous tabs reuse the same HttpOnly grant cookie.
  if (window.navigator?.locks) {
    const result = await window.navigator.locks.request(
      "sole-analytics-preference",
      write,
    );
    return result;
  }
  if (choice === "accepted")
    throw new Error("Browser cannot coordinate an analytics grant");
  return write();
}
export async function setAnalyticsConsent(
  choice: "accepted" | "declined",
): Promise<ConsentState> {
  if (choice === "declined") {
    const stored = markWithdrawal(true);
    revokeMeasurement();
    if (!stored) notifyFallbackWithdrawal(true);
    try {
      const state = await writeChoice(choice);
      markWithdrawal(false);
      if (!stored) notifyFallbackWithdrawal(false);
      return state;
    } catch {
      return { choice: "declined", pending: true };
    }
  }
  if (withdrawalPending()) return { choice: "declined", pending: true };
  const state = await writeChoice(choice);
  return withdrawalPending() ? { choice: "declined", pending: true } : state;
}
export async function getAnalyticsConsent(): Promise<ConsentState> {
  if (withdrawalPending()) return setAnalyticsConsent("declined");
  const state = await requestChoice();
  return withdrawalPending() ? { choice: "declined", pending: true } : state;
}
