// Essential, identifier-free preference state survives an offline withdrawal.
export const withdrawalKey = "sole_analytics_withdrawal_pending";
export const MEASUREMENT_REVOKED = "soleMeasurementRevoked";
let withdrawalChannel: BroadcastChannel | undefined;
let inMemory = false;

export function listenForFallbackWithdrawal(onWithdrawal: (pending: boolean) => void) {
  if (typeof window.BroadcastChannel !== "function") return;
  let channel: BroadcastChannel;
  try {
    channel = new window.BroadcastChannel("sole-analytics-withdrawal");
  } catch {
    return;
  }
  // Sending on this same channel excludes this document from its own notification.
  withdrawalChannel = channel;
  channel.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (typeof event.data === "boolean") onWithdrawal(event.data);
  });
  return () => {
    if (withdrawalChannel === channel) withdrawalChannel = undefined;
    channel.close();
  };
}

export function notifyFallbackWithdrawal(pending: boolean) {
  withdrawalChannel?.postMessage(pending);
}

export function withdrawalPending() {
  try {
    if (window.localStorage.getItem(withdrawalKey) === "1") return true;
  } catch {
    /* Cookie fallback. */
  }
  return (
    inMemory ||
    (typeof document !== "undefined" &&
      document.cookie?.split("; ").includes(withdrawalKey + "=1"))
  );
}
export function markWithdrawal(value: boolean) {
  inMemory = value;
  let stored = false;
  try {
    if (value) window.localStorage.setItem(withdrawalKey, "1");
    else window.localStorage.removeItem(withdrawalKey);
    stored = !value || window.localStorage.getItem(withdrawalKey) === "1";
    if (stored) inMemory = false;
  } catch {
    /* Cookie fallback. */
  }
  if (typeof document !== "undefined")
    document.cookie =
      withdrawalKey +
      "=" +
      (value ? "1" : "") +
      "; Path=/; Secure; SameSite=Strict; Max-Age=" +
      (value ? 31536000 : 0);
  return stored;
}
