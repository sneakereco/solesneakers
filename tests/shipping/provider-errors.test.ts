import { expect, it } from "vitest";
import { classifyShippoFailure } from "@/lib/shipping/admin/provider-errors";

it("retains source/type and package field guidance without provider text", () => {
  const issues = classifyShippoFailure({
    messages: [
      {
        source: "address_from",
        type: "address",
        code: "invalid_postal_code",
        text: "private sender",
      },
      {
        source: "parcel",
        type: "parcel",
        code: "invalid_weight",
        text: "private parcel",
      },
    ],
  });
  expect(issues).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ side: "sender", field: "postalCode" }),
      expect.objectContaining({ side: "package", field: "weight" }),
    ]),
  );
  expect(JSON.stringify(issues)).not.toContain("private");
});

it("does not turn unlocated address text into a recipient diagnosis", () => {
  const issues = classifyShippoFailure(
    new Error("invalid address 10 Fixture Road shippo_live_secret"),
  );
  expect(issues[0].side).toBe("unknown");
  expect(JSON.stringify(issues)).not.toMatch(/Fixture Road|shippo_live_secret/);
});
it("uses structured address paths for sender and recipient guidance", () => {
  expect(classifyShippoFailure({ address_from: { zip: ["invalid"] } })).toContainEqual(
    expect.objectContaining({ side: "sender", field: "postalCode" }),
  );
  expect(classifyShippoFailure({ address_to: { phone: ["invalid"] } })).toContainEqual(
    expect.objectContaining({ side: "recipient", field: "phone" }),
  );
});
it("retains multiple safe provider issues rather than raw messages", () => {
  const issues = classifyShippoFailure({
    messages: [
      { code: "rate_expired", text: "private destination" },
      { code: "insufficient_funds", text: "private account" },
    ],
  });
  expect(issues.map((issue) => issue.side)).toEqual(["rate", "provider"]);
  expect(JSON.stringify(issues)).not.toContain("private");
});
