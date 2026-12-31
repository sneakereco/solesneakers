import { requestAddressValidation } from "@/lib/shipping/validate-shipping-address";
import type { AddressVerdict, LabelAddress } from "./contracts";
import { normalizeLabelAddress, samePostalAddress } from "./address-policy";
import { shippingIssue } from "./provider-errors";

export async function validateAdminLabelAddress(
  address: LabelAddress,
  side: "sender" | "recipient",
  deps: { token: string; fetcher: typeof fetch },
): Promise<AddressVerdict> {
  const complete = normalizeLabelAddress(address, side);
  if (!complete.address) return { status: "invalid", issues: complete.issues };
  const current = complete.address;
  // Completeness above rejects countries outside the existing US-only policy.
  const response = await requestAddressValidation(
    { ...current, country: "US" },
    deps.token,
    deps.fetcher,
  );
  if (!response)
    return {
      status: "unavailable",
      issues: [shippingIssue("validation_unavailable", side)],
    };
  const verdict = response.analysis.validation_result.value;
  if (!["valid", "partially_valid", "invalid"].includes(verdict))
    return {
      status: "unavailable",
      issues: [shippingIssue("validation_unavailable", side)],
    };
  if (verdict !== "valid" && verdict !== "partially_valid")
    return { status: "invalid", issues: [shippingIssue("address_rejected", side)] };
  const recommended = response.recommended_address;
  if (!recommended)
    return verdict === "valid"
      ? { status: "valid", address: current, issues: [] }
      : { status: "invalid", issues: [shippingIssue("address_rejected", side)] };
  if (
    ![
      recommended.address_line_1,
      recommended.city_locality,
      recommended.state_province,
      recommended.postal_code,
      recommended.country_code,
    ].every((value) => typeof value === "string" && value.trim())
  )
    return {
      status: "unavailable",
      issues: [shippingIssue("validation_unavailable", side)],
    };
  if (current.line2 && !recommended.address_line_2?.trim())
    return { status: "invalid", issues: [shippingIssue("unit_missing", side, "line2")] };
  const suggestion = normalizeLabelAddress(
    {
      ...current,
      line1: recommended.address_line_1,
      line2: recommended.address_line_2 ?? null,
      city: recommended.city_locality,
      state: recommended.state_province,
      postalCode: recommended.postal_code,
      country: recommended.country_code,
    },
    side,
  );
  if (!suggestion.address)
    return {
      status: "unavailable",
      issues: [shippingIssue("validation_unavailable", side)],
    };
  if (samePostalAddress(current, suggestion.address))
    return verdict === "valid"
      ? { status: "valid", address: current, issues: [] }
      : { status: "invalid", issues: [shippingIssue("address_rejected", side)] };
  if (recommended.confidence_result?.score !== "high")
    return { status: "invalid", issues: [shippingIssue("address_rejected", side)] };
  return {
    status: "suggestion",
    address: suggestion.address,
    issues: [shippingIssue("address_suggestion", side)],
  };
}
