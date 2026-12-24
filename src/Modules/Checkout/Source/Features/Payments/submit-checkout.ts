import type { CheckoutDiagnostic } from "../Operations/diagnostic-store";
import { checkoutBrowserContext } from "../Operations/browser-context";
import { NextRequest } from "next/server";
import { z } from "zod";
import { security } from "@/config/security";
import { prepareCheckoutRequestSchema } from "@/lib/checkout/checkout-request";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { observeCheckoutPhase } from "../Operations/request-metrics";

const submissionSchema = z
  .object({
    preparation: prepareCheckoutRequestSchema.refine((value) => !value.recoveryOnly),
    sourceId: z.string().trim().min(1).max(2048),
    turnstileToken: z.string().trim().min(1).max(2048).nullable().optional(),
  })
  .strict();
export type CheckoutSubmission = z.infer<typeof submissionSchema>;

type SubmissionEvent = Extract<CheckoutDiagnostic, { kind: "submission" }>;
type AddressRefusal = "invalid" | "suggestion" | "unavailable";

function preparationRefusal(code: unknown): AddressRefusal | undefined {
  switch (code) {
    case "SHIPPING_ADDRESS_INVALID":
      return "invalid";
    case "SHIPPING_ADDRESS_SUGGESTION":
      return "suggestion";
    case "SHIPPING_ADDRESS_UNAVAILABLE":
      return "unavailable";
  }
}

function paymentOutcome({
  status,
  body,
}: {
  status: number;
  body: Record<string, unknown>;
}): SubmissionEvent["outcome"] {
  if (body?.code === "PAYMENT_NOT_SUBMITTED") return "not_submitted";
  if (body?.status === "UNKNOWN") return "unknown";
  if (status === 402) return body?.status === "CANCELED" ? "canceled" : "declined";
  if (status >= 400 && status < 500) return "denied";
  if (status >= 500) return "unknown";
  switch (body?.status) {
    case "COMPLETED":
      return "succeeded";
    case "APPROVED":
    case "PENDING":
      return "pending";
    case "CANCELED":
      return "canceled";
    case "FAILED":
      return "declined";
    default:
      return "unknown";
  }
}

export type SubmitCheckoutDependencies = {
  verify(request: NextRequest, submission: CheckoutSubmission): Promise<Response | null>;
  prepare(request: NextRequest): Promise<Response>;
  permit(request: NextRequest): Promise<Response>;
  pay(
    request: NextRequest,
    addressRefusal: (result: AddressRefusal) => void,
  ): Promise<Response>;
  scheduleDiagnostic?(event: Exclude<CheckoutDiagnostic, { kind: "browser" }>): void;
  reportError(error: Error): void;
};

function json(body: Record<string, unknown>, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// Compose the same guarded operations without browser round trips between the
// inventory claim and payment dispatch. Sources and permits never leave memory.
export async function submitCheckoutHandler(
  request: NextRequest,
  deps: SubmitCheckoutDependencies,
  requestId = getRequestIdFromHeaders(request.headers),
): Promise<Response> {
  const parsed = submissionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid checkout submission" }, 400);
  const submission = parsed.data;
  const started = performance.now();
  let phase: SubmissionEvent["phase"] = "verification";
  const record = (
    status: number,
    outcome: SubmissionEvent["outcome"],
    addressResult?: AddressRefusal,
    orderId?: string,
    attemptId?: unknown,
  ) => {
    try {
      deps.scheduleDiagnostic?.({
        kind: "submission",
        requestId,
        phase,
        status,
        outcome,
        ...checkoutBrowserContext(request.headers.get("user-agent") ?? ""),
        paymentMethod: submission.preparation.paymentMethod,
        latencyMs: Math.round(performance.now() - started),
        addressResult,
        orderId,
        attemptId: z.guid().safeParse(attemptId).data,
      });
    } catch {
      /* Reporting cannot change the financial decision or trigger a retry. */
    }
  };
  const observe = <T extends Response | null>(
    stage: SubmissionEvent["phase"],
    handle: () => Promise<T>,
  ) => observeCheckoutPhase(stage, requestId, handle, deps.scheduleDiagnostic);
  const headers = new Headers(request.headers);
  headers.set(security.proxy.requestIdHeader, requestId);
  const internalRequest = (path: string, body: unknown) =>
    new NextRequest(new URL(path, request.url), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  try {
    const refusal = await observe("verification", () => deps.verify(request, submission));
    if (refusal) {
      record(refusal.status, "not_submitted");
      return refusal;
    }
    phase = "prepare";
    const prepared = await observe("prepare", () =>
      deps.prepare(internalRequest("/api/checkout/prepare", submission.preparation)),
    );
    const order = await prepared.json();
    if (!prepared.ok || order?.code === "CHECKOUT_RECOVERY_REQUIRED") {
      const addressResult = preparationRefusal(order?.code);
      record(
        prepared.status,
        order?.code === "CHECKOUT_RECOVERY_REQUIRED"
          ? "unknown"
          : addressResult || order?.paymentState === "not_submitted"
            ? "not_submitted"
            : "denied",
        addressResult,
        z.guid().safeParse(order?.orderId).data,
      );
      return json(order, prepared.status);
    }
    if (!z.uuid().safeParse(order?.orderId).success)
      throw new Error("checkout_submission_order_missing");

    phase = "permit";
    let addressResult: AddressRefusal | undefined;
    let paymentResult: { status: number; body: Record<string, unknown> };
    try {
      const permit = await observe("permit", () =>
        deps.permit(
          internalRequest("/api/checkout/payment-permit", {
            orderId: order.orderId,
            guestAccessToken: order.guestAccessToken,
            deviceSessionId: submission.preparation.deviceSessionId,
            method: submission.preparation.paymentMethod,
            turnstileToken: submission.turnstileToken,
          }),
        ),
      );
      const authorization = await permit.json();
      if (!permit.ok || typeof authorization?.permit !== "string") {
        paymentResult = {
          status: permit.status,
          body: {
            error: authorization?.error || "Payment authorization is unavailable.",
            ...(order.reused || authorization?.code === "CHECKOUT_RECOVERY_REQUIRED"
              ? { status: "UNKNOWN" }
              : { code: "PAYMENT_NOT_SUBMITTED" }),
          },
        };
      } else {
        phase = "payment";
        const payment = await observe("payment", () =>
          deps.pay(
            internalRequest("/api/checkout/pay", {
              permit: authorization.permit,
              sourceId: submission.sourceId,
            }),
            (result) => {
              addressResult = result;
            },
          ),
        );
        paymentResult = { status: payment.status, body: await payment.json() };
      }
    } catch {
      // Even a lost response inside this request can hide a committed dispatch.
      deps.reportError(new Error("checkout_submission_outcome_unavailable"));
      paymentResult = { status: 503, body: { status: "UNKNOWN" } };
    }
    record(
      paymentResult.status,
      paymentOutcome(paymentResult),
      addressResult,
      order.orderId,
      paymentResult.body?.attemptId,
    );
    return json({ ...order, paymentResult });
  } catch {
    record(503, "unknown");
    deps.reportError(new Error("checkout_submission_unavailable"));
    return json(
      {
        error: "Check your original order status before trying another payment.",
        code: "CHECKOUT_RECOVERY_REQUIRED",
      },
      503,
    );
  }
}
