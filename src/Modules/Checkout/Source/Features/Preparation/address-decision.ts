import { createHash } from "node:crypto";
import { z } from "zod";
import type { PaymentMethod } from "@/lib/checkout/payment-permit";
import {
  shippingAddressKey,
  type ShippingAddress,
} from "@/lib/checkout/shipping-address-validation";

const lifetimeMs = 10 * 60 * 1000;
const digest = z.string().regex(/^[0-9a-f]{64}$/);
const decisionSchema = z
  .object({
    version: z.literal(1),
    kind: z.enum(["provider_valid", "accepted_suggestion", "explicit_override"]),
    addressDigest: digest,
    scopeDigest: digest,
    decidedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().positive(),
  })
  .strict();

/** Server-owned reservation evidence. Times are Unix milliseconds. */
export type AddressDecision = z.infer<typeof decisionSchema>;
export type AddressDecisionContext = {
  address: ShippingAddress;
  tenantId: string;
  ownerBinding: string;
  deviceSessionId: string;
  normalizedEmailHash: string;
  paymentMethod: PaymentMethod;
  cartHash: string;
  now: Date;
  orderExpiresAt: Date;
};

/** Confirmed selections must carry the already-verified expiry from their signed confirmation. */
export type AddressDecisionInput = AddressDecisionContext &
  (
    | { kind: "provider_valid" }
    | { kind: "accepted_suggestion" | "explicit_override"; confirmationExpiresAt: Date }
  );

function digests(context: AddressDecisionContext) {
  const {
    tenantId,
    ownerBinding,
    deviceSessionId,
    normalizedEmailHash,
    paymentMethod,
    cartHash,
  } = context;
  return {
    addressDigest: createHash("sha256")
      .update(shippingAddressKey(context.address))
      .digest("hex"),
    scopeDigest: createHash("sha256")
      .update(
        JSON.stringify([
          tenantId,
          ownerBinding,
          deviceSessionId,
          normalizedEmailHash,
          paymentMethod,
          cartHash,
        ]),
      )
      .digest("hex"),
  };
}

export function createAddressDecision(input: AddressDecisionInput): AddressDecision {
  const decidedAt = input.now.getTime();
  const expiresAt = Math.min(
    decidedAt + lifetimeMs,
    input.orderExpiresAt.getTime(),
    input.kind === "provider_valid" ? Infinity : input.confirmationExpiresAt.getTime(),
  );
  return { version: 1, kind: input.kind, ...digests(input), decidedAt, expiresAt };
}

/** Only read from the order's stored protection evidence, with independently sourced checkout bindings. */
export function readCurrentAddressDecision(
  value: unknown,
  context: AddressDecisionContext,
): AddressDecision | null {
  const parsed = decisionSchema.safeParse(value);
  if (!parsed.success) return null;
  const decision = parsed.data;
  const now = context.now.getTime();
  if (
    !(
      decision.decidedAt <= now &&
      now < decision.expiresAt &&
      now < context.orderExpiresAt.getTime() &&
      decision.expiresAt - decision.decidedAt <= lifetimeMs
    )
  )
    return null;
  const expected = digests(context);
  return expected.addressDigest === decision.addressDigest &&
    expected.scopeDigest === decision.scopeDigest
    ? decision
    : null;
}
