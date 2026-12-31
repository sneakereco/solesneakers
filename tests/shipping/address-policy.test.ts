import { describe, expect, it } from "vitest";
import { normalizeLabelAddress } from "@/lib/shipping/admin/address-policy";
import { validateAdminLabelAddress } from "@/lib/shipping/admin/address-validation";

const address = {
  name: "Fixture Customer",
  phone: "(919) 555-0123",
  line1: "10 Fixture Road",
  line2: "Apt 2",
  city: "Raleigh",
  state: "NC",
  postalCode: "27601",
  country: "US",
};
const checked = { ...address, phone: "+19195550123" };
const response = (value: string, recommended?: Record<string, unknown>) =>
  new Response(
    JSON.stringify({
      analysis: { validation_result: { value } },
      ...(recommended ? { recommended_address: recommended } : {}),
    }),
  );

describe("label address completeness", () => {
  it("rejects a short phone independently of street validity", () => {
    expect(
      normalizeLabelAddress({ ...address, phone: "91955501" }, "recipient"),
    ).toMatchObject({
      address: null,
      issues: [expect.objectContaining({ side: "recipient", field: "phone" })],
    });
  });
  it("normalizes domestic contact and preserves the apartment", () => {
    expect(normalizeLabelAddress(address, "recipient")).toEqual({
      address: checked,
      issues: [],
    });
  });
  it("does not accept letters as phone punctuation", () => {
    expect(
      normalizeLabelAddress({ ...address, phone: "919ABC5550123" }, "recipient").address,
    ).toBeNull();
  });
  it("requires a recipient name but permits sender company fallback", () => {
    expect(
      normalizeLabelAddress({ ...address, name: "" }, "recipient").address,
    ).toBeNull();
    expect(
      normalizeLabelAddress({ ...address, name: "", company: "Fixture Shop" }, "sender")
        .address?.name,
    ).toBe("Fixture Shop");
  });
  it("does not convert a foreign address into a US destination", () => {
    expect(
      normalizeLabelAddress({ ...address, country: "CA" }, "recipient").issues,
    ).toContainEqual(expect.objectContaining({ field: "country" }));
  });
});
describe("provider verdicts", () => {
  it.each(["", "unknown", "provider_error"])(
    "treats unrecognized verdict %s as unavailable",
    async (value) => {
      expect(
        await validateAdminLabelAddress(checked, "recipient", {
          token: "fixture",
          fetcher: () => Promise.resolve(response(value)),
        }),
      ).toMatchObject({
        status: "unavailable",
        issues: [expect.objectContaining({ code: "validation_unavailable" })],
      });
    },
  );
  it("does not blame an entered address for a malformed recommendation", async () => {
    expect(
      await validateAdminLabelAddress(checked, "recipient", {
        token: "fixture",
        fetcher: () =>
          Promise.resolve(response("valid", { address_line_1: "", country_code: "US" })),
      }),
    ).toMatchObject({ status: "unavailable" });
  });
  it("keeps a verified unchanged address valid", async () => {
    const result = await validateAdminLabelAddress(checked, "recipient", {
      token: "fixture",
      fetcher: () => Promise.resolve(response("valid")),
    });
    expect(result).toMatchObject({ status: "valid", address: checked });
  });
  it("reports provider timeouts and malformed responses as unavailable", async () => {
    for (const fetcher of [
      () => Promise.reject(new Error("private provider payload")),
      () => Promise.resolve(new Response("{}")),
    ]) {
      expect(
        await validateAdminLabelAddress(checked, "recipient", {
          token: "fixture",
          fetcher,
        }),
      ).toMatchObject({ status: "unavailable" });
    }
  });
  it("reports a sender rejection as a sender issue", async () => {
    const result = await validateAdminLabelAddress(checked, "sender", {
      token: "fixture",
      fetcher: () => Promise.resolve(response("invalid")),
    });
    expect(result).toMatchObject({
      status: "invalid",
      issues: [expect.objectContaining({ side: "sender" })],
    });
  });
  it("offers a correction instead of silently accepting a changed street", async () => {
    const result = await validateAdminLabelAddress(checked, "recipient", {
      token: "fixture",
      fetcher: () =>
        Promise.resolve(
          response("valid", {
            address_line_1: "12 Fixture Road",
            address_line_2: "Apt 2",
            city_locality: "Raleigh",
            state_province: "NC",
            postal_code: "27601",
            country_code: "US",
            confidence_result: { score: "high" },
          }),
        ),
    });
    expect(result).toMatchObject({
      status: "suggestion",
      address: { line1: "12 Fixture Road", line2: "Apt 2" },
    });
  });
  it("rejects a recommendation that loses the apartment", async () => {
    const result = await validateAdminLabelAddress(checked, "recipient", {
      token: "fixture",
      fetcher: () =>
        Promise.resolve(
          response("valid", {
            address_line_1: "10 Fixture Road",
            city_locality: "Raleigh",
            state_province: "NC",
            postal_code: "27601",
            country_code: "US",
            confidence_result: { score: "high" },
          }),
        ),
    });
    expect(result).toMatchObject({ status: "invalid" });
  });
});
