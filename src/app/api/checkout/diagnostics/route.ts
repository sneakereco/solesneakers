import { isIP } from "node:net";
import { scheduleCheckoutDiagnostic } from "@/Modules/Checkout/Source/Features/Operations/diagnostic-store";
import { getTrustedClientIp } from "@/lib/http/client-ip";
import type { NextRequest } from "next/server";
import { browserDiagnosticSchema } from "@/Modules/Checkout/Source/Features/Operations/browser-diagnostic-contract";
import { checkoutBrowserContext } from "@/Modules/Checkout/Source/Features/Operations/browser-context";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { log } from "@/lib/utils/log";

// Do not persist addresses or IP-derived keys. Local admission protects the
// after queue before SQL enforces shared interaction and storage budgets.
const requests = new Map<string, number>();
let minute = -1;
let total = 0;
function admit(key: string) {
  const now = Math.floor(Date.now() / 60000);
  if (now !== minute) {
    requests.clear();
    total = 0;
    minute = now;
  }
  const count = requests.get(key) ?? 0;
  if (total >= 240 || count >= 24) return false;
  total++;
  requests.set(key, count + 1);
  return true;
}

export async function POST(request: NextRequest): Promise<Response> {
  const headers = { "Cache-Control": "no-store" };
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400, headers });
  const chunks: Uint8Array[] = [];
  let length = 0;
  let timedOut = false;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  const deadline = setTimeout(() => {
    timedOut = true;
    cancel();
  }, 1000);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (timedOut) return new Response(null, { status: 408, headers });
      if (done) break;
      if (!value.length) {
        cancel();
        return new Response(null, { status: 400, headers });
      }
      length += value.length;
      if (length > 2048) {
        cancel();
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
    const requestId = getRequestIdFromHeaders(request.headers);
    const context = checkoutBrowserContext(agent);
    const { interactionId, phase, outcome } = parsed.data;
    const ip = getTrustedClientIp(request);
    const persist =
      interactionId &&
      ip &&
      isIP(ip) &&
      !(outcome === "observed" && ["load", "create", "attach"].includes(phase));
    // Missing identity and availability starts share a small stdout-only budget.
    if (!admit(persist ? ip : "runtime-only"))
      return new Response(null, { status: 204, headers });
    if (persist) {
      scheduleCheckoutDiagnostic({
        ...parsed.data,
        ...context,
        kind: "browser",
        interactionId,
        requestId,
      });
    }
    log({
      ...parsed.data,
      level: parsed.data.outcome === "failed" ? "warn" : "info",
      layer: "frontend",
      event: "checkout_browser",
      message: "checkout_browser",
      route: "/api/checkout/diagnostics",
      requestId,
      ...context,
    });
    return new Response(null, { status: 204, headers });
  } catch {
    return new Response(null, { status: 400, headers });
  } finally {
    clearTimeout(deadline);
    reader.releaseLock();
  }
}
