// Only these literal values may cross the logging boundary. Never emit an
// arbitrary provider message, PostgreSQL detail, stack or nested error cause.
export const errorTypes = [
  "Error",
  "TypeError",
  "RangeError",
  "TimeoutError",
  "AbortError",
  "SquareError",
  "ZodError",
  "BrowserNotSupportedError",
  "PaymentMethodUnsupportedError",
  "FeatureDisabledError",
  "InvalidPaymentRequestError",
  "InvalidPaymentRequestUpdateError",
  "InvalidConfigurationValueError",
  "InvalidEventListenerCallbackError",
  "PaymentMethodAlreadyDestroyedError",
  "UnexpectedError",
  "WebSdkEmbedError",
  "SecurityError",
  "InvalidAccessError",
  "TokenizationError",
  "unknown",
] as const;
export const errorCodes = [
  "unclassified",
  "timeout",
  "aborted",
  "network_unavailable",
  "catalog_range_invalid",
  "auth_session_rejected",
  "auth_unavailable",
  "database_unique_conflict",
  "database_reference_conflict",
  "database_check_conflict",
  "database_serialization",
  "database_deadlock",
  "database_capacity",
  "database_timeout",
  "database_unavailable",
  "checkout_provider_busy",
  "checkout_provider_lease_elapsed",
  "checkout_protection_unavailable",
  "checkout_inventory_unavailable",
  "checkout_resume_inconsistent",
  "checkout_retry_qualification_unavailable",
  "square_configuration_invalid",
  "square_merchant_configuration_invalid",
  "square_browser_unsupported",
  "square_method_unsupported",
  "square_feature_disabled",
  "square_payment_request_invalid",
  "square_event_callback_failed",
  "square_method_destroyed",
  "square_sdk_unexpected",
  "square_insecure_context",
  "browser_security_restriction",
  "browser_invalid_access",
  "square_tokenization_failed",
  "terminal_attempt_outcome",
  "invalid_verified_payment",
  "missing_recovery_attempt",
  "square_checkout_order_not_cancelable",
  "analytics_configuration_unavailable",
  "analytics_dataset_unavailable",
  "analytics_claim_unavailable",
] as const;
export const diagnosticPhases = [
  "load",
  "create",
  "attach",
  "tokenize",
  "tenant",
  "configuration",
  "browser_verification",
  "session",
  "identity",
  "existing",
  "access",
  "admission",
  "address_verification",
  "catalog",
  "pricing",
  "provider_calculate",
  "reservation",
  "provider_create",
  "provider_attach",
  "guest_access",
  "original_retry",
  "recovery",
  "analytics_drain",
  "review",
  "submission",
  "verification",
  "prepare",
  "permit",
  "payment",
] as const;
export type DiagnosticPhase = (typeof diagnosticPhases)[number];

const databaseCodes: Record<string, (typeof errorCodes)[number]> = {
  PGRST103: "catalog_range_invalid",
  "23505": "database_unique_conflict",
  "23503": "database_reference_conflict",
  "23514": "database_check_conflict",
  "40001": "database_serialization",
  "40P01": "database_deadlock",
  "53300": "database_capacity",
  "57014": "database_timeout",
  "08006": "database_unavailable",
};
const analyticsMessages: Record<string, (typeof errorCodes)[number]> = {
  UNAUTHORIZED: "auth_session_rejected",
  AUTH_UNAVAILABLE: "auth_unavailable",
  "Analytics configuration unavailable": "analytics_configuration_unavailable",
  "Analytics dataset unavailable": "analytics_dataset_unavailable",
  "Analytics publication claim failed": "analytics_claim_unavailable",
};
const sdkErrorNames: Record<string, (typeof errorCodes)[number]> = {
  BrowserNotSupportedError: "square_browser_unsupported",
  PaymentMethodUnsupportedError: "square_method_unsupported",
  FeatureDisabledError: "square_feature_disabled",
  InvalidPaymentRequestError: "square_payment_request_invalid",
  InvalidPaymentRequestUpdateError: "square_payment_request_invalid",
  InvalidConfigurationValueError: "square_configuration_invalid",
  InvalidEventListenerCallbackError: "square_event_callback_failed",
  PaymentMethodAlreadyDestroyedError: "square_method_destroyed",
  UnexpectedError: "square_sdk_unexpected",
  WebSdkEmbedError: "square_insecure_context",
  SecurityError: "browser_security_restriction",
  InvalidAccessError: "browser_invalid_access",
  TokenizationError: "square_tokenization_failed",
};
function errorField(error: unknown, field: "name" | "message" | "code"): unknown {
  try {
    return error && typeof error === "object"
      ? (error as Record<string, unknown>)[field]
      : undefined;
  } catch {
    return undefined;
  }
}
export function errorDiagnostics(error: unknown) {
  const name = errorField(error, "name");
  const message = errorField(error, "message");
  const providerCode = errorField(error, "code");
  const errorType = errorTypes.find((type) => type === name) ?? "unknown";
  const known = errorCodes.find((code) => code === message);
  const code =
    typeof providerCode === "string" && Object.hasOwn(databaseCodes, providerCode)
      ? databaseCodes[providerCode]
      : undefined;
  const analyticsCode =
    typeof message === "string" && Object.hasOwn(analyticsMessages, message)
      ? analyticsMessages[message]
      : undefined;
  const errorCode =
    (typeof name === "string" && Object.hasOwn(sdkErrorNames, name)
      ? sdkErrorNames[name]
      : undefined) ??
    code ??
    known ??
    analyticsCode ??
    (errorType === "TimeoutError"
      ? "timeout"
      : errorType === "AbortError"
        ? "aborted"
        : message === "fetch failed" || message === "TypeError: fetch failed"
          ? "network_unavailable"
          : "unclassified");
  return { errorType, errorCode };
}
