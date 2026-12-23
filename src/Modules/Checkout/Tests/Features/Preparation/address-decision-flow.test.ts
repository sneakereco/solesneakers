import type { NextRequest } from "next/server";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/types/db/database.types";
import { CheckoutReservationRepository } from "@/repositories/checkout-reservation-repo";
import { createDirectPaymentHandler } from "@/lib/checkout/create-direct-payment";
import { createCheckoutQuoteFingerprint } from "@/lib/checkout/checkout-quote-fingerprint";
import { prepareCheckoutHandler } from "../../../Source/Features/Preparation/prepare-checkout";
import { CheckoutPreparationRepository } from "../../../Source/Features/Preparation/reservation-repository";
import {
  preparationRequest,
  preparationDependencies,
  paymentDependencies,
  cookie,
  DEVICE_ID,
} from "./checkout-flow-fixtures";

const request = (value: unknown) =>
  new Request("https://shop.example/checkout", {
    method: "POST",
    headers: { cookie },
    body: JSON.stringify(value),
  }) as NextRequest;
function repositoryFixture() {
  const orderId = "77777777-7777-4777-8777-777777777777";
  const expiresAt = "2026-09-06T12:15:00.000Z";
  let row: Record<string, unknown>;
  const db = createClient<Database>("https://fixture.invalid", "local-key", {
    global: {
      fetch: async (url, init) => {
        if (String(url).includes("/rpc/reserve_checkout_inventory_v3")) {
          const { r } = await new Response(String(init?.body)).json();
          const addressRow = (value: { postalCode: string }) => ({
            ...value,
            postal_code: value.postalCode,
          });
          row = {
            id: orderId,
            tenant_id: r.tenantId,
            user_id: r.userId,
            guest_email: r.guestEmail,
            checkout_guest_context_hash: r.userId
              ? null
              : r.ownerBinding.slice("guest:".length),
            status: "pending",
            cart_hash: r.cartHash,
            checkout_financial_review: null,
            subtotal: 100,
            shipping: 10,
            tax_amount: 8,
            total: 118,
            expires_at: expiresAt,
            fulfillment: r.fulfillment,
            square_order_id: "square-order-1",
            square_order_version: 1,
            checkout_protection_evidence: r.protectionEvidence,
            order_shipping: addressRow(r.shippingAddress),
            order_billing: addressRow(r.billingAddress),
          };
          return Response.json({ kind: "reserved", orderId, reused: false, expiresAt });
        }
        expect(String(url)).toContain("/orders?");
        return Response.json(row);
      },
    },
  });
  const reservations = new CheckoutPreparationRepository(db);
  const orders = new CheckoutReservationRepository(db);
  return { orderId, reservations, orders, row: () => row };
}

async function finalPayment(
  fixture: ReturnType<typeof repositoryFixture>,
  pay: ReturnType<typeof paymentDependencies>,
  provider: ReturnType<typeof paymentDependencies>["validateShippingAddress"],
  permit: { emailHash?: string; accountId?: string; method?: "card" | "applePay" } = {},
) {
  const { orders, orderId } = fixture;
  const order = await orders.findPaymentCheckout(orderId);
  if (!order) throw new Error("Missing prepared order");
  const method = permit.method ?? "card";
  const attempt = { ...(await pay.readCurrentAttempt()), orderId, method };
  pay.readCurrentAttempt.mockResolvedValue(attempt);
  pay.beginDispatch.mockResolvedValue({ kind: "dispatch", attempt });
  pay.consumePermit.mockResolvedValue({
    ...(await pay.consumePermit()),
    method,
    orderId,
    cartHash: order.cartHash,
    normalizedEmailHash: permit.emailHash ?? "email-hash",
    deviceSessionId: DEVICE_ID,
    attemptId: attempt.id,
    ownerBinding: permit.accountId ? "account:" + permit.accountId : "order:" + orderId,
  });
  return createDirectPaymentHandler(
    request({ permit: "permit-1", sourceId: "cnon:ok" }),
    {
      ...pay,
      loadOrder: (id) => orders.findPaymentCheckout(id),
      validateShippingAddress: provider,
    },
  );
}

it.each([
  "accepted",
  "override",
  "expired override",
  "missing override proof",
  "malformed override proof",
  "changed apartment",
  "changed street",
  "changed permit email",
] as const)(
  "preserves address verification from review through payment for %s",
  async (scenario) => {
    const useOverride = scenario.includes("override");
    const prep = preparationDependencies();
    const pay = paymentDependencies();
    const body = await (preparationRequest() as Request).json();
    const address = { ...body.shippingAddress, line1: "1 Main St", line2: "Apt 4" };
    const fixture = repositoryFixture();
    const { orderId, reservations, orders } = fixture;
    const provider = jest.fn().mockResolvedValue({ status: "suggestion", address });
    prep.validateShippingAddress = provider;
    const review = await prepareCheckoutHandler(
      request({ ...body, shippingAddressOverride: true }),
      prep,
      { reviewOnly: true },
    );
    expect(review.status).toBe(422);
    expect(prep.reserve).not.toHaveBeenCalled();
    const reviewBody = await review.json();
    const suggestedAddress = useOverride
      ? body.shippingAddress
      : reviewBody.suggestedAddress;
    const shippingConfirmation = useOverride
      ? reviewBody.enteredShippingConfirmation
      : reviewBody.shippingConfirmation;
    prep.now.mockReturnValue(new Date("2026-09-06T12:09:00.000Z"));
    pay.now.mockReturnValue(new Date("2026-09-06T12:09:00.000Z"));
    const accepted = {
      ...body,
      shippingConfirmation,
      shippingAddressOverride: useOverride,
      shippingAddress: suggestedAddress,
      quoteFingerprint: createCheckoutQuoteFingerprint({
        items: [
          { variantId: body.items[0].variantId, quantity: 1, unitPriceCents: 10000 },
        ],
        fulfillment: "ship",
        shippingAddress: suggestedAddress,
        totals: await prep.calculateSquareOrder(),
      }),
    };
    expect(
      (await prepareCheckoutHandler(request(accepted), prep, { reviewOnly: true }))
        .status,
    ).toBe(200);
    const prepared = await prepareCheckoutHandler(request(accepted), {
      ...prep,
      reserve: (input) => reservations.reserveCheckout(input),
    });
    expect(prepared.status).toBe(201);
    const order = await orders.findPaymentCheckout(orderId);
    expect(order?.shippingAddress).toEqual(suggestedAddress);
    expect(order?.addressDecision).toMatchObject({
      kind: useOverride ? "explicit_override" : "accepted_suggestion",
      expiresAt: Date.parse("2026-09-06T12:10:00.000Z"),
    });
    if (scenario === "expired override")
      pay.now.mockReturnValue(new Date("2026-09-06T12:10:00.000Z"));
    if (
      scenario === "missing override proof" ||
      scenario === "malformed override proof"
    ) {
      const evidence = fixture.row().checkout_protection_evidence as Record<
        string,
        unknown
      >;
      if (scenario === "missing override proof") delete evidence.address_decision;
      else evidence.address_decision = true;
    }
    if (scenario === "changed apartment")
      (fixture.row().order_shipping as Record<string, unknown>).line2 = null;
    if (scenario === "changed street")
      (fixture.row().order_shipping as Record<string, unknown>).line1 = "2 Other Street";
    const response = await finalPayment(fixture, pay, provider, {
      emailHash: scenario === "changed permit email" ? "other-email-hash" : "email-hash",
    });
    if (scenario !== "accepted" && scenario !== "override") {
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "PAYMENT_NOT_SUBMITTED" });
      expect(provider).toHaveBeenCalledTimes(2);
      expect(pay.createPayment).not.toHaveBeenCalled();
      return;
    }
    expect(await response.json()).toMatchObject({
      status: "COMPLETED",
      paymentId: "payment-1",
    });
    expect(provider).toHaveBeenCalledTimes(1);
    expect(pay.createPayment).toHaveBeenCalledTimes(1);
  },
);

it.each([
  "provider valid",
  "legacy unconfirmed",
  "legacy confirmed",
  "Apple Pay",
] as const)(
  "projects signed-in %s reservation evidence into the final payment",
  async (scenario) => {
    const fixture = repositoryFixture();
    const prep = preparationDependencies();
    const pay = paymentDependencies();
    const user = {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      email: "buyer@example.com",
    };
    prep.getSession.mockResolvedValue({ user });
    pay.getSession.mockResolvedValue({ user });
    const body = await (preparationRequest() as Request).json();
    const wallet = scenario === "Apple Pay";
    const prepared = await prepareCheckoutHandler(
      request({ ...body, paymentMethod: wallet ? "applePay" : "card" }),
      { ...prep, reserve: (input) => fixture.reservations.reserveCheckout(input) },
    );
    expect(prepared.status).toBe(201);
    expect(prep.validateShippingAddress).toHaveBeenCalledTimes(wallet ? 0 : 1);
    const evidence = fixture.row().checkout_protection_evidence as Record<
      string,
      unknown
    >;
    if (scenario.startsWith("legacy")) {
      // Historical v2 orders predate address_decision. Only their server-confirmed
      // override suppresses a fresh address check.
      evidence.version = 2;
      delete evidence.address_decision;
      evidence.shipping_address_override_confirmed = scenario === "legacy confirmed";
    }
    const order = await fixture.orders.findPaymentCheckout(fixture.orderId);
    expect(order?.userId).toBe(user.id);
    if (scenario === "provider valid")
      expect(order?.addressDecision).toMatchObject({ kind: "provider_valid" });
    else expect(order?.addressDecision).toBeUndefined();
    const provider = jest.fn().mockResolvedValue({ status: "invalid" });
    const result = await finalPayment(fixture, pay, provider, {
      accountId: user.id,
      method: wallet ? "applePay" : "card",
    });
    if (scenario === "legacy unconfirmed") {
      expect(result.status).toBe(409);
      expect(await result.json()).toMatchObject({ code: "PAYMENT_NOT_SUBMITTED" });
      expect(provider).toHaveBeenCalledTimes(1);
      expect(pay.createPayment).not.toHaveBeenCalled();
    } else {
      expect(await result.json()).toMatchObject({
        status: "COMPLETED",
        paymentId: "payment-1",
      });
      expect(provider).not.toHaveBeenCalled();
      expect(pay.createPayment).toHaveBeenCalledTimes(1);
      expect(pay.createPayment).toHaveBeenCalledWith(
        expect.objectContaining({ shippingAddress: body.shippingAddress }),
      );
    }
  },
);
