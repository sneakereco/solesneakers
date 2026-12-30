import { expect, it } from "vitest";
import { canShareShippingDestination } from "@/lib/shipping/admin/group-policy";
const address = {
  name: "Fixture Buyer",
  phone: "123",
  line1: "10 Fixture Road",
  line2: "Apt 2",
  city: "Raleigh",
  state: "NC",
  postalCode: "27601",
  country: "US",
};
it("matches case and whitespace while preserving unit and recipient identity", () => {
  expect(
    canShareShippingDestination(
      { recipient: address, recipientEmail: "Buyer@example.invalid" },
      {
        recipient: { ...address, name: " fixture  buyer ", phone: "other" },
        recipientEmail: " buyer@example.invalid ",
      },
    ),
  ).toBe(true);
  for (const change of [
    { line2: "Apt 3" },
    { name: "Other Buyer" },
    { postalCode: "27602" },
  ])
    expect(
      canShareShippingDestination(
        { recipient: address, recipientEmail: "buyer@example.invalid" },
        { recipient: { ...address, ...change }, recipientEmail: "buyer@example.invalid" },
      ),
    ).toBe(false);
  expect(
    canShareShippingDestination(
      { recipient: address, recipientEmail: "" },
      { recipient: address, recipientEmail: "" },
    ),
  ).toBe(false);
});
