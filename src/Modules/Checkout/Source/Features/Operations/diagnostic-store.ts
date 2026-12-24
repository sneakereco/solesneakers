import "server-only";
import { after } from "next/server";
import { z } from "zod";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { log } from "@/lib/utils/log";
import { browserDiagnosticSchema, addressResults } from "./browser-diagnostic-contract";

const browserContext = {
  browserFamily: z.enum(["safari", "chromium", "firefox", "other"]),
  browserContainer: z.enum(["instagram", "unidentified"]),
};
const timing = { requestId: z.guid(), latencyMs: z.number().int().min(0).max(86400000) };
const phase = z.enum(["verification", "prepare", "permit", "payment"]);
const status = z.number().int().min(100).max(599);
const schema = z.discriminatedUnion("kind", [
  browserDiagnosticSchema
    .extend({
      ...browserContext,
      kind: z.literal("browser"),
      interactionId: z.uuid(),
      requestId: z.guid(),
    })
    .strict(),
  z.strictObject({
    ...timing,
    kind: z.literal("dependency"),
    dependency: z.enum(["database", "provider"]),
    phase: z.enum(["prepare", "permit", "payment"]),
    outcome: z.enum(["completed", "failed"]),
  }),
  z.strictObject({
    ...timing,
    kind: z.literal("phase"),
    phase,
    status,
    outcome: z.enum(["completed", "failed", "denied"]),
  }),
  z.strictObject({
    ...timing,
    ...browserContext,
    kind: z.literal("submission"),
    phase,
    status,
    orderId: z.guid().optional(),
    attemptId: z.guid().optional(),
    paymentMethod: browserDiagnosticSchema.shape.paymentMethod,
    addressResult: z.enum(addressResults).optional(),
    outcome: z.enum([
      "not_submitted",
      "unknown",
      "pending",
      "succeeded",
      "declined",
      "canceled",
      "denied",
    ]),
  }),
]);
export type CheckoutDiagnostic = z.infer<typeof schema>;

// Keep a stalled transport or a failed scheduler from becoming a second
// outage. Financial outcomes and maintenance have independent capacity.
const limits = { browser: 8, timing: 24, submission: 12, maintenance: 1 };
const inFlight = { browser: 0, timing: 0, submission: 0, maintenance: 0 };
const nextWarning = { browser: 0, timing: 0, submission: 0, maintenance: 0 };
type Lane = keyof typeof limits;
function warn(lane: Lane) {
  const now = Date.now();
  if (now < nextWarning[lane]) return;
  nextWarning[lane] = now + 60000;
  log({
    level: "warn",
    layer: "observability",
    message:
      lane === "maintenance"
        ? "checkout_diagnostic_maintenance_failed"
        : "checkout_diagnostic_write_failed",
  });
}

export function afterDiagnosticResponse(
  lane: Lane,
  run: (signal: AbortSignal) => PromiseLike<{ error: unknown }>,
): void {
  try {
    after(async () => {
      if (inFlight[lane] >= limits[lane]) return;
      inFlight[lane]++;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const controller = new AbortController();
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => {
              controller.abort();
              reject(new Error("diagnostic_deadline"));
            },
            lane === "maintenance" ? 2000 : 1000,
          );
        });
        const result = await Promise.race([run(controller.signal), deadline]);
        if (result.error) warn(lane);
      } catch {
        warn(lane);
      } finally {
        clearTimeout(timer);
        inFlight[lane]--;
      }
    });
  } catch {
    warn(lane);
  }
}

export function scheduleCheckoutDiagnostic(input: CheckoutDiagnostic): void {
  try {
    const parsed = schema.safeParse(input);
    if (!parsed.success) return;
    const event = parsed.data;
    if (
      event.kind === "browser" &&
      event.outcome === "observed" &&
      ["load", "create", "attach"].includes(event.phase)
    )
      return;
    const release = process.env.VERCEL_GIT_COMMIT_SHA;
    const environment = process.env.VERCEL_ENV;
    const payload = {
      ...event,
      environment:
        environment === "production" ||
        environment === "preview" ||
        environment === "development"
          ? environment
          : "unknown",
      ...(release && /^[a-f0-9]{40}$/i.test(release) ? { release } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(payload)) > 1536) return;
    const lane =
      event.kind === "browser" || event.kind === "submission" ? event.kind : "timing";
    afterDiagnosticResponse(lane, (signal) =>
      createSupabaseAdminClient()
        .rpc("record_checkout_diagnostic_event", { p_event: payload })
        .abortSignal(signal),
    );
  } catch {
    // Invalid telemetry, including throwing accessors, cannot affect payment.
  }
}
