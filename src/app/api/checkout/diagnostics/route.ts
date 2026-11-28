import type { NextRequest } from "next/server";
import { browserDiagnosticSchema } from "@/Modules/Checkout/Source/Features/Operations/browser-diagnostic-contract";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { log } from "@/lib/utils/log";

export async function POST(request: NextRequest): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400, headers });
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 2048) {
        await reader.cancel();
        return new Response(null, { status: 413, headers });
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    const parsed = browserDiagnosticSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
    if (!parsed.success) return new Response(null, { status: 400, headers });
    const agent = request.headers.get("user-agent") ?? "";
    const browserFamily = /CriOS|Chrome|Chromium|Edg\//i.test(agent)
      ? "chromium"
      : /Firefox|FxiOS/i.test(agent)
        ? "firefox"
        : /Safari/i.test(agent)
          ? "safari"
          : "other";
    log({
      ...parsed.data,
      level: "info",
      layer: "frontend",
      event: "checkout_browser",
      message: "checkout_browser",
      route: "/api/checkout/diagnostics",
      requestId: getRequestIdFromHeaders(request.headers),
      browserFamily,
    });
    return new Response(null, { status: 204, headers });
  } catch {
    return new Response(null, { status: 400, headers });
  } finally {
    reader.releaseLock();
  }
}
