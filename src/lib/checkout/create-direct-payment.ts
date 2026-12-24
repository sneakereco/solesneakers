import { readCurrentAddressDecision } from "@/Modules/Checkout/Source/Features/Preparation/address-decision";
import { randomUUID } from "node:crypto";
import {
  paymentAttemptId,
  type OperationalOutcome,
} from "@/Modules/Analytics/Source/Features/CommerceFacts/operational-outcome";
import type { PaymentAttempt } from "@/Modules/Checkout/Source/Features/Payments/attempt-contract";
import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  dispatchPayment,
  type DispatchOperations,
} from "@/Modules/Checkout/Source/Features/Payments/dispatch-payment";
import {
  permitMatchesLegacyTenant,
  type ConsumedPaymentPermit,
} from "@/Modules/Checkout/Source/Features/ContractCompatibility/payment-permit-reader";
import {
  checkoutBillingAddressSchema,
  checkoutPickupContactSchema,
  checkoutShippingAddressSchema,
  directPaymentRequestSchema,
} from "./checkout-request";
import type { CheckoutAccessDecision } from "./checkout-access";
import type { CheckoutAttemptDecision } from "./checkout-attempt-limit";
import type { DirectPaymentResult } from "@/lib/square/payments";
import type {
  ShippingAddress,
  ShippingValidationResult,
} from "./shipping-address-validation";
import type { PaymentCheckout } from "@/repositories/checkout-reservation-repo";

export type CreateDirectPaymentDependencies = DispatchOperations & {
  outcome?(value: OperationalOutcome): void;
  addressRefusal?(result: AddressRefusal): void;
  validateShippingAddress(address: ShippingAddress): Promise<ShippingValidationResult>;
  consumePermit(token: string): Promise<ConsumedPaymentPermit | null>;
  loadOrder(orderId: string): Promise<PaymentCheckout | null>;
  getSession(): Promise<{ user: { id: string } } | null>;
  getAccess(tenantId: string): Promise<CheckoutAccessDecision>;
  enqueueLegacyInquiry(orderId: string): Promise<void>;
  savePaymentId(
    orderId: string,
    paymentId: string,
    payment: DirectPaymentResult,
    method: ConsumedPaymentPermit["method"],
  ): Promise<void>;
  canReportNegative(order: PaymentCheckout, attempt: PaymentAttempt): Promise<boolean>;
  getClientIp(request: NextRequest): string | null;
  acquireGateway(input: {
    shopperBinding: string;
    orderId: string;
    ip: string;
  }): Promise<
    | { allowed: true; release: () => Promise<void> }
    | { allowed: false; retryAfterSeconds: number | null }
  >;
  recordDecline(input: {
    shopperBinding: string;
    orderId: string;
    ip: string;
  }): Promise<CheckoutAttemptDecision>;
  reportError(error: unknown): void;
  now(): Date;
};

function json(body: Record<string, unknown>, status: number) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function observedStatus(attempt: PaymentAttempt) {
  switch (attempt.state) {
    case "succeeded":
      return "COMPLETED";
    case "pending":
      return "PENDING";
    case "declined":
      return "FAILED";
    case "canceled":
      return attempt.providerPaymentId ? "CANCELED" : "UNKNOWN";
    default:
      return "UNKNOWN";
  }
}

function hasCurrentAddressDecision(
  order: PaymentCheckout,
  permit: ConsumedPaymentPermit,
  address: ShippingAddress,
  ownerBinding: string | null,
  now: Date,
): boolean {
  if (
    !order.addressDecision ||
    order.preparedEmailHash !== permit.normalizedEmailHash ||
    order.preparedPaymentMethod !== permit.method
  )
    return false;
  return (
    ownerBinding !== null &&
    readCurrentAddressDecision(order.addressDecision, {
      address,
      tenantId: order.tenantId,
      ownerBinding,
      deviceSessionId: order.deviceSessionId,
      normalizedEmailHash: permit.normalizedEmailHash,
      paymentMethod: permit.method,
      cartHash: order.cartHash,
      orderExpiresAt: new Date(order.expiresAt),
      now,
    }) !== null
  );
}

type AddressRefusal = Exclude<ShippingValidationResult["status"], "valid">;
type Invalid = { status: number; message: string; addressResult?: AddressRefusal };
const billing = checkoutBillingAddressSchema.omit({
  givenName: true,
  familyName: true,
  phone: true,
});
async function validate(
  order: PaymentCheckout,
  permit: ConsumedPaymentPermit,
  deps: CreateDirectPaymentDependencies,
  shopperBinding: string | null,
): Promise<Invalid | null> {
  if (
    order.status !== "pending" ||
    !(Date.parse(order.expiresAt) > deps.now().getTime()) ||
    !order.squareOrderId ||
    order.squareOrderVersion === null ||
    !billing.safeParse(order.billingAddress).success
  )
    return {
      status: 409,
      message: "Checkout details changed. Return to checkout and review them.",
    };
  if (
    order.fulfillment === "pickup" &&
    !checkoutPickupContactSchema.safeParse(order.pickupContact).success
  )
    return {
      status: 409,
      message: "Pickup contact is incomplete. Return to checkout and review it.",
    };
  const access = await deps.getAccess(order.tenantId);
  if (!access.open) return { status: 503, message: access.message };
  if (order.fulfillment === "ship") {
    const address = checkoutShippingAddressSchema.safeParse(order.shippingAddress);
    const invalid: Invalid = {
      status: 409,
      addressResult: "invalid",
      message: "Shipping address needs verification. Return to checkout and review it.",
    };
    if (!address.success) return invalid;
    if (
      permit.method !== "applePay" &&
      !order.shippingAddressOverrideConfirmed &&
      !hasCurrentAddressDecision(order, permit, address.data, shopperBinding, deps.now())
    ) {
      const result = await deps
        .validateShippingAddress(address.data)
        .catch(() => ({ status: "unavailable" as const }));
      if (result.status === "unavailable")
        return {
          status: 503,
          addressResult: "unavailable",
          message: "Address verification is temporarily unavailable. Please retry.",
        };
      if (result.status !== "valid") return { ...invalid, addressResult: result.status };
    }
  }
  return null;
}

// A valid bearer can still resolve an already submitted attempt after its source has expired.
const envelope = directPaymentRequestSchema.extend({ sourceId: z.unknown().optional() });
export async function createDirectPaymentHandler(
  request: NextRequest,
  deps: CreateDirectPaymentDependencies,
): Promise<Response> {
  const body = envelope.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: "Invalid payment request" }, 400);
  const effectiveAt = deps.now().toISOString();
  const report = (
    outcome: OperationalOutcome["outcome"],
    reason: OperationalOutcome["reason"],
    attempt?: PaymentAttempt,
  ) => {
    try {
      deps.outcome?.({
        attemptId: attempt
          ? paymentAttemptId(attempt.squareIdempotencyKey)
          : randomUUID(),
        effectiveAt,
        resolvedAt:
          outcome === "unknown" || outcome === "pending"
            ? null
            : deps.now().toISOString(),
        orderId: attempt?.orderId ?? null,
        method: attempt?.method ?? null,
        stage: attempt ? "payment" : "verification",
        outcome,
        reason,
      });
    } catch {
      /* Optional reporting cannot affect payment. */
    }
  };
  let observation: Record<string, unknown> | null = null;
  try {
    const permit = await deps.consumePermit(body.data.permit);
    if (!permit) {
      report("expired", "expired");
      return json({ error: "Payment authorization expired" }, 403);
    }
    const order = await deps.loadOrder(permit.orderId);
    if (
      !order ||
      order.orderId !== permit.orderId ||
      !permitMatchesLegacyTenant(permit, order.tenantId) ||
      order.deviceSessionId !== permit.deviceSessionId ||
      order.cartHash !== permit.cartHash ||
      order.totalCents !== permit.totalCents
    ) {
      report("failed", "invalid");
      return json({ error: "Checkout details changed; start again" }, 409);
    }

    let ownerBinding: string;
    if (order.userId !== null) {
      const session = await deps.getSession();
      if (!session || session.user.id !== order.userId)
        return json({ error: "Order access denied" }, 403);
      ownerBinding = `account:${session.user.id}`;
    } else {
      // Only the grant-verifying issuer may mint this two-minute, one-use guest bearer.
      if (!("ownerBinding" in permit) || permit.ownerBinding !== `order:${order.orderId}`)
        return json({ error: "Order access denied" }, 403);
      ownerBinding = permit.ownerBinding;
    }
    if ("ownerBinding" in permit && permit.ownerBinding !== ownerBinding)
      return json({ error: "Order access denied" }, 403);
    observation = {
      orderId: order.orderId,
      paymentId: null,
      status: "UNKNOWN",
      statusUrl: `/checkout/processing?orderId=${encodeURIComponent(order.orderId)}`,
    };
    if (order.financialReview) return json(observation, 202);
    const attempt = await deps.readCurrentAttempt(order.orderId);
    if (!attempt) {
      try {
        await deps.enqueueLegacyInquiry(order.orderId);
      } catch {
        deps.reportError(new Error("checkout_legacy_inquiry_unavailable"));
        return json(
          { ...observation, error: "Payment status is temporarily unavailable" },
          503,
        );
      }
      return json(observation, 202);
    }
    observation.attemptId = attempt.id;
    let failureStatus = 409;
    let addressRefusal: AddressRefusal | undefined;
    const projection: { payment?: DirectPaymentResult; observed: PaymentAttempt } = {
      observed: attempt,
    };
    const source = directPaymentRequestSchema.shape.sourceId.safeParse(
      body.data.sourceId,
    );
    let release: (() => Promise<void>) | undefined;
    let retryAfterSeconds: number | null = null;
    const shopperBinding = order.userId
      ? "account:" + order.userId
      : order.guestContextHash
        ? "guest:" + order.guestContextHash
        : null;
    const ip = deps.getClientIp(request);
    const result = await dispatchPayment(
      { permit, sourceId: source.success ? source.data : "" },
      {
        ...deps,
        order,
        attempt,
        ownerBinding,
        onAttemptObserved: (observed) => {
          projection.observed = observed;
        },
        recordAttemptOutcome: async (input) => {
          const saved = await deps.recordAttemptOutcome(input);
          if (saved.state === input.state) {
            switch (saved.state) {
              case "succeeded":
                report("succeeded", "none", saved);
                break;
              case "pending":
                report("pending", "none", saved);
                break;
              case "declined":
                report("failed", "declined", saved);
                break;
              case "canceled":
                report("canceled", "canceled", saved);
                break;
              case "unknown":
                report("unknown", "unavailable", saved);
                break;
            }
          }
          if (input.state === "declined" && shopperBinding) {
            // PostgreSQL already committed the financial fact. Admission reads that history.
            await deps
              .recordDecline({
                shopperBinding,
                orderId: order.orderId,
                ip: ip ?? "",
              })
              .catch(() =>
                deps.reportError(new Error("checkout_decline_counter_unavailable")),
              );
          }
          return saved;
        },
        validate: async () => {
          const invalid = await validate(order, permit, deps, shopperBinding);
          if (invalid) {
            failureStatus = invalid.status;
            addressRefusal = invalid.addressResult;
            return invalid.message;
          }
          failureStatus = 503;
          if (!shopperBinding || !ip)
            return "Checkout protection is temporarily unavailable.";
          const capacity = await deps.acquireGateway({
            shopperBinding,
            orderId: order.orderId,
            ip,
          });
          if (!capacity.allowed) {
            failureStatus = 429;
            retryAfterSeconds = capacity.retryAfterSeconds;
            return "Too many payment attempts. Please try again later.";
          }
          release = capacity.release;
          return null;
        },
        save: async (payment) => {
          await deps.savePaymentId(order.orderId, payment.id, payment, permit.method);
          projection.payment = payment;
        },
      },
    ).finally(async () => {
      if (release) await release();
    });
    if (
      result.kind !== "observe" &&
      !(await deps.canReportNegative(order, projection.observed))
    )
      return json(observation, 202);
    if (result.kind === "not_submitted") {
      const status = result.httpStatus ?? failureStatus;
      if (addressRefusal) {
        try {
          deps.addressRefusal?.(addressRefusal);
        } catch {
          /* Optional diagnostic only. */
        }
      }
      report(
        "failed",
        status === 429 ? "blocked" : status === 503 ? "unavailable" : "invalid",
      );
      const response = json(
        { error: result.message, code: result.code },
        result.httpStatus ?? failureStatus,
      );
      if (retryAfterSeconds)
        response.headers.set("Retry-After", String(retryAfterSeconds));
      return response;
    }
    if (result.kind === "declined") {
      return json(
        {
          error: "Payment was declined. Check your details and try again.",
          attemptId: result.attemptId,
          paymentId: projection.observed.providerPaymentId,
          status: observedStatus(projection.observed),
        },
        402,
      );
    }
    return json(
      {
        ...observation,
        attemptId: result.attemptId,
        paymentId: projection.payment?.id ?? projection.observed.providerPaymentId,
        status: projection.payment?.status ?? observedStatus(projection.observed),
      },
      202,
    );
  } catch {
    if (!observation) report("failed", "unavailable");
    deps.reportError(new Error("checkout_payment_unavailable"));
    return observation
      ? json(observation, 202)
      : json({ error: "Checkout protection is temporarily unavailable" }, 503);
  }
}
