import {
  createAddressDecision,
  readCurrentAddressDecision,
} from "../../../Source/Features/Preparation/address-decision";

const now = new Date("2026-12-23T12:00:00.000Z");
const context = {
  address: {
    name: "Buyer",
    phone: "5555555555",
    line1: "1 Main St",
    line2: "Apt 4",
    city: "Charleston",
    state: "SC",
    postalCode: "29401",
    country: "US" as const,
  },
  tenantId: "tenant",
  ownerBinding: "account:buyer",
  normalizedEmailHash: "buyer-email-hash",
  deviceSessionId: "device",
  paymentMethod: "card" as const,
  cartHash: "cart",
  now,
  orderExpiresAt: new Date(now.getTime() + 900000),
};
const decision = createAddressDecision({ ...context, kind: "provider_valid" });
it("accepts the original canonical delivery address through JSON until its ten-minute deadline", () => {
  const saved = JSON.parse(JSON.stringify(decision));
  expect(
    readCurrentAddressDecision(saved, {
      ...context,
      address: { ...context.address, line1: " 1  MAIN St " },
      now: new Date(now.getTime() + 599999),
    }),
  ).toEqual(decision);
  expect(
    readCurrentAddressDecision(saved, {
      ...context,
      now: new Date(now.getTime() + 600000),
    }),
  ).toBeNull();
});
it.each([
  { address: { ...context.address, line2: null } },
  { address: { ...context.address, line2: "Apt 5" } },
  { address: { ...context.address, line1: "2 Main St" } },
  { tenantId: "other" },
  { ownerBinding: "guest:other" },
  { deviceSessionId: "other" },
  { normalizedEmailHash: "other" },
  { paymentMethod: "afterpay" as const },
  { cartHash: "other" },
  { orderExpiresAt: now },
])("requires original order bindings and eligibility %j", (change) => {
  expect(readCurrentAddressDecision(decision, { ...context, ...change })).toBeNull();
});
it.each([
  null,
  true,
  {},
  { ...decision, version: 2 },
  { ...decision, kind: "unverified" },
  { ...decision, expiresAt: now.getTime() + 600001 },
  { ...decision, decidedAt: now.getTime() + 1 },
  { ...decision, expiresAt: "tomorrow" },
  { ...decision, addressDigest: "invalid" },
])("ignores missing, malformed, or unsupported proof %j", (value) => {
  expect(readCurrentAddressDecision(value, context)).toBeNull();
});
it.each(["accepted_suggestion", "explicit_override"] as const)(
  "caps %s to the signed confirmation and order deadlines",
  (kind) => {
    const confirmationExpiresAt = new Date(now.getTime() + 5000);
    const inherited = createAddressDecision({ ...context, kind, confirmationExpiresAt });
    expect(inherited.expiresAt).toBe(confirmationExpiresAt.getTime());
    expect(
      readCurrentAddressDecision(inherited, { ...context, now: confirmationExpiresAt }),
    ).toBeNull();
    expect(
      createAddressDecision({
        ...context,
        kind,
        confirmationExpiresAt,
        orderExpiresAt: new Date(now.getTime() + 2500),
      }).expiresAt,
    ).toBe(now.getTime() + 2500);
  },
);
