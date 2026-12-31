import { log } from "@/lib/utils/log";

// Inspect only the response envelope. Never read or log credentials, tokens,
// provider bodies, query strings, or arbitrary response headers.
export function createAuthFetch(supabaseUrl: string, requestId?: string): typeof fetch {
  const origin = new URL(supabaseUrl).origin;
  return async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const response = await globalThis.fetch(input, init);
    if (url.origin !== origin || !url.pathname.startsWith("/auth/v1/")) return response;
    if (response.status === 204) return response;

    const mediaType = response.headers
      .get("content-type")
      ?.split(";")[0]
      .trim()
      .toLowerCase();
    const isJson = mediaType === "application/json" || mediaType?.endsWith("+json");
    if (isJson) return response;

    const operation =
      url.pathname === "/auth/v1/token"
        ? "auth_token"
        : url.pathname === "/auth/v1/verify"
          ? "auth_verify"
          : "auth_other";
    log({
      level: "error",
      layer: "auth",
      event: "auth_provider_response",
      message: "auth_provider_response",
      operation,
      status: response.status,
      requestId,
      responseFormat:
        mediaType === "text/html" ? "html" : mediaType ? "other" : "missing",
      errorCode: "auth_unavailable",
    });
    await response.body?.cancel();
    // Give the SDK a valid error envelope so an upstream HTML page cannot
    // become a parser exception (and lose its HTTP status).
    return Response.json(
      {
        message: "Authentication is temporarily unavailable.",
        code: "unexpected_failure",
      },
      { status: 503 },
    );
  };
}
