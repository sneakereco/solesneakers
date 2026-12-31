import { isAuthError } from "@supabase/supabase-js";

export function isSignInUnavailable(error: unknown): boolean {
  return (
    isAuthError(error) &&
    (error.name === "AuthUnknownError" ||
      error.name === "AuthRetryableFetchError" ||
      error.status === 429 ||
      (error.status !== undefined && error.status >= 500))
  );
}
