import { expect, it } from "vitest";
import {
  saveReviewedAddress,
  requestReviewedRates,
  assertQuoteForOrder,
} from "@/lib/shipping/admin/address-commands";
import type {
  AdminShippingContext,
  AddressVerdict,
  LabelAddress,
  ShippingQuote,
} from "@/lib/shipping/admin/contracts";
import type { AdminShippingRepository } from "@/repositories/admin-shipping-repo";
import { shippingIssue } from "@/lib/shipping/admin/provider-errors";

const orderId = "11111111-1111-4111-8111-111111111111",
  actorId = "22222222-2222-4222-8222-222222222222";
const address: LabelAddress = {
  name: "Fixture Buyer",
  phone: "+19195550123",
  line1: "10 Fixture Road",
  line2: "Apt 2",
  city: "Raleigh",
  state: "NC",
  postalCode: "27601",
  country: "US",
};
const context: AdminShippingContext = {
  primaryOrderId: orderId,
  orderIds: [orderId],
  revision: 0,
  original: address,
  recipient: address,
  origin: { ...address, name: "Fixture Shop", line1: "20 Fixture Road" },
  recipientEmail: "buyer@example.invalid",
  attention: [],
};
function dependencies() {
  const events: Array<{ name: string; value: unknown }> = [];
  const repository: Pick<
    AdminShippingRepository,
    "readContext" | "saveAddress" | "saveQuote" | "recordDiagnostic"
  > = {
    readContext: () => Promise.resolve(structuredClone(context)),
    saveAddress: (input) => {
      events.push({ name: "save", value: input });
      return Promise.resolve({ ...context, recipient: input.address, revision: 1 });
    },
    saveQuote: (input) => {
      events.push({ name: "quote", value: input });
      return Promise.resolve({
        id: "33333333-3333-4333-8333-333333333333",
        context: input.context,
        parcel: input.parcel,
        shipmentId: input.shipmentId,
        rateIds: input.rateIds,
        expiresAt: "2026-12-30T18:10:00Z",
      });
    },
    recordDiagnostic: (input) => {
      events.push({ name: "diagnostic", value: input });
      return Promise.resolve();
    },
  };
  const validate = (value: LabelAddress): Promise<AddressVerdict> =>
    Promise.resolve({ status: "valid", address: value, issues: [] });
  const shippo = {
    createShipment: (from: unknown, to: unknown) => {
      events.push({ name: "provider-shipment", value: { from, to } });
      return Promise.resolve({
        id: "shipment-1",
        rates: [
          {
            id: "rate-1",
            shipmentId: "shipment-1",
            carrier: "USPS",
            service: "Ground",
            rate: "4.50",
            currency: "USD",
            estimated_delivery_days: 3,
          },
        ],
      });
    },
  };
  return { events, repository, validate, shippo, enabledCarriers: ["USPS" as const] };
}
it("identifies a sender rejection and never requests label rates", async () => {
  const deps = dependencies();
  deps.validate = (value) =>
    Promise.resolve({
      status: value.name === "Fixture Shop" ? "invalid" : "valid",
      address: value,
      issues:
        value.name === "Fixture Shop"
          ? [shippingIssue("address_rejected", "sender")]
          : [],
    });
  await expect(
    requestReviewedRates(
      { orderId, actorId, parcel: { weight: 16, length: 12, width: 12, height: 12 } },
      deps,
    ),
  ).rejects.toMatchObject({
    status: 422,
    issues: [expect.objectContaining({ side: "sender" })],
  });
  expect(deps.events.filter((event) => event.name === "provider-shipment")).toHaveLength(
    0,
  );
});
it("does not save a suggested correction until explicitly resubmitted", async () => {
  const deps = dependencies(),
    suggestion = { ...address, line1: "12 Fixture Road" };
  deps.validate = () =>
    Promise.resolve({
      status: "suggestion",
      address: suggestion,
      issues: [shippingIssue("address_suggestion", "recipient")],
    });
  await expect(
    saveReviewedAddress(
      { orderId, actorId, expectedRevision: 0, address, affectedOrderIds: [orderId] },
      deps,
    ),
  ).rejects.toMatchObject({ status: 422, suggestedAddress: suggestion });
  expect(deps.events.filter((event) => event.name === "save")).toHaveLength(0);
  deps.validate = (value) =>
    Promise.resolve({ status: "valid", address: value, issues: [] });
  const saved = await saveReviewedAddress(
    {
      orderId,
      actorId,
      expectedRevision: 0,
      address: suggestion,
      affectedOrderIds: [orderId],
    },
    deps,
  );
  expect(saved.recipient.line1).toBe("12 Fixture Road");
  expect(saved.original.line1).toBe("10 Fixture Road");
});
it("reports temporary verification unavailability without diagnosing an invalid address", async () => {
  const deps = dependencies();
  deps.validate = () =>
    Promise.resolve({
      status: "unavailable",
      issues: [shippingIssue("validation_unavailable", "recipient")],
    });
  await expect(
    saveReviewedAddress(
      { orderId, actorId, expectedRevision: 0, address, affectedOrderIds: [orderId] },
      deps,
    ),
  ).rejects.toMatchObject({ status: 503, code: "shipping_address_unavailable" });
  expect(deps.events.filter((event) => event.name === "save")).toHaveLength(0);
});
it("binds rates to the stored effective recipient and server quote", async () => {
  const deps = dependencies();
  const result = await requestReviewedRates(
    { orderId, actorId, parcel: { weight: 16, length: 12, width: 12, height: 12 } },
    deps,
  );
  expect(result.quote.context.recipient.line1).toBe("10 Fixture Road");
  expect(
    deps.events.find((event) => event.name === "provider-shipment")?.value,
  ).toMatchObject({ to: { street1: "10 Fixture Road", street2: "Apt 2", zip: "27601" } });
});
it("rejects a stale correction before calling the validator or saving", async () => {
  const deps = dependencies();
  deps.validate = () => {
    throw Error("stale correction must not validate");
  };
  await expect(
    saveReviewedAddress(
      { orderId, actorId, expectedRevision: 99, address, affectedOrderIds: [orderId] },
      deps,
    ),
  ).rejects.toMatchObject({ status: 409 });
  expect(deps.events).toHaveLength(0);
});
it("rejects a quote for another order or shipment before reservation", () => {
  const quote: ShippingQuote = {
    id: "33333333-3333-4333-8333-333333333333",
    context,
    parcel: { weight: 16, length: 12, width: 12, height: 12 },
    shipmentId: "shipment-1",
    rateIds: ["rate-1"],
    expiresAt: "2026-12-30T18:10:00Z",
  };
  expect(() =>
    assertQuoteForOrder(
      quote,
      "44444444-4444-4444-8444-444444444444",
      "shipment-1",
      "rate-1",
    ),
  ).toThrow();
  expect(() => assertQuoteForOrder(quote, orderId, "other-shipment", "rate-1")).toThrow();
  expect(() => assertQuoteForOrder(quote, orderId, "shipment-1", "other-rate")).toThrow();
  expect(() => assertQuoteForOrder(quote, orderId, "shipment-1", "rate-1")).not.toThrow();
});

it("reports safe rate-provider issues without blaming the recipient", async () => {
  const deps = dependencies();
  deps.shippo.createShipment = () =>
    Promise.reject({ code: "insufficient_funds", message: "secret customer data" });
  await expect(
    requestReviewedRates(
      { orderId, actorId, parcel: { weight: 16, length: 12, width: 12, height: 12 } },
      deps,
    ),
  ).rejects.toMatchObject({
    status: 422,
    code: "shipping_provider_rejected",
    issues: [expect.objectContaining({ side: "provider", code: "insufficient_funds" })],
  });
});
