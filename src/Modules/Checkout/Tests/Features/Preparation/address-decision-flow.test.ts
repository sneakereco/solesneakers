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
} from "./checkout-flow-fixtures";

it.each([
  "accepted",
  "override",
  "expired override",
  "missing override proof",
  "malformed override proof",
  "changed apartment",
  "changed permit email",
] as const)(
  "preserves address verification from review through payment for %s",
  async (scenario) => {
    const useOverride = scenario.includes("override");
    const prep = preparationDependencies();
    const pay = paymentDependencies();
    const body = await (preparationRequest() as Request).json();
    const address = { ...body.shippingAddress, line1: "1 Main St", line2: "Apt 4" };
    const orderId = "77777777-7777-4777-8777-777777777777";
    const expiresAt = "2026-09-06T12:15:00.000Z";
    const provider = jest.fn().mockResolvedValue({ status: "suggestion", address });
    prep.validateShippingAddress = provider;
    const request = (value: unknown) =>
      new Request("https://shop.example/checkout", {
        method: "POST",
        headers: { cookie },
        body: JSON.stringify(value),
      }) as NextRequest;
    let row: Record<string, unknown>;
    const db = createClient<Database>("https://fixture.invalid", "local-key", {
      global: {
        fetch: async (url, init) => {
          if (String(url).includes("/rpc/reserve_checkout_inventory_v3")) {
            const { r } = await new Response(String(init?.body)).json();
            const addressRow = (value: typeof address) => ({
              ...value,
              postal_code: value.postalCode,
            });
            row = {
              id: orderId,
              tenant_id: r.tenantId,
              user_id: r.userId,
              guest_email: r.guestEmail,
              checkout_guest_context_hash: r.ownerBinding.slice("guest:".length),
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
      const evidence = row!.checkout_protection_evidence as Record<string, unknown>;
      if (scenario === "missing override proof") delete evidence.address_decision;
      else evidence.address_decision = true;
    }
    if (scenario === "changed apartment")
      (row!.order_shipping as Record<string, unknown>).line2 = null;
    const attempt = { ...(await pay.readCurrentAttempt()), orderId };
    pay.readCurrentAttempt.mockResolvedValue(attempt);
    pay.beginDispatch.mockResolvedValue({ kind: "dispatch", attempt });
    pay.consumePermit.mockResolvedValue({
      ...(await pay.consumePermit()),
      orderId,
      cartHash: order!.cartHash,
      normalizedEmailHash:
        scenario === "changed permit email" ? "other-email-hash" : "email-hash",
      deviceSessionId: body.deviceSessionId,
      attemptId: attempt.id,
      ownerBinding: "order:" + orderId,
    });
    const response = await createDirectPaymentHandler(
      request({ permit: "permit-1", sourceId: "cnon:ok" }),
      {
        ...pay,
        loadOrder: (id) => orders.findPaymentCheckout(id),
        validateShippingAddress: provider,
      },
    );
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
