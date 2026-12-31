import type { LabelAddress, ShippingIssue, ShippingIssueCode } from "./contracts";

export const shippingIssueMessages: Record<ShippingIssueCode, string> = {
  contact_required: "Recipient name or shipping company is required.",
  phone_invalid: "Enter a complete US phone number with ten digits.",
  address_incomplete: "Complete this address field before requesting rates.",
  country_unsupported: "This label workflow supports US shipping addresses.",
  address_rejected:
    "The address could not be verified. Review the street, unit, city, state and ZIP.",
  unit_missing:
    "The address suggestion does not preserve the apartment or unit. Review it before continuing.",
  address_suggestion:
    "Review the suggested address, then validate and save it explicitly.",
  validation_unavailable:
    "Address verification is temporarily unavailable. Try verification again.",
  rate_expired: "This shipping rate has expired. Request fresh rates.",
  insufficient_funds:
    "Shippo could not purchase the label because account funding is required.",
  carrier_unavailable:
    "The carrier could not provide this service. Request fresh rates or choose another carrier.",
  package_invalid: "Review the packed weight and dimensions before requesting rates.",
  provider_rejected:
    "Shippo could not complete this request. Review its reference before trying again.",
};
export function shippingIssue(
  code: ShippingIssueCode,
  side: ShippingIssue["side"],
  field?: ShippingIssue["field"],
): ShippingIssue {
  return {
    code,
    side,
    ...(field ? { field } : {}),
    message: shippingIssueMessages[code],
  };
}

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const fields: Record<string, keyof LabelAddress> = {
  name: "name",
  phone: "phone",
  street1: "line1",
  street2: "line2",
  city: "city",
  state: "state",
  zip: "postalCode",
  country: "country",
};
export function classifyShippoFailure(input: unknown): ShippingIssue[] {
  const data = record(input);
  const issues: ShippingIssue[] = [];
  if (Array.isArray(data?.safeIssues))
    for (const item of data.safeIssues.slice(0, 12)) {
      const value = record(item),
        code = value?.code;
      const sides = [
        "sender",
        "recipient",
        "package",
        "rate",
        "carrier",
        "provider",
        "unknown",
      ];
      if (
        typeof code === "string" &&
        Object.hasOwn(shippingIssueMessages, code) &&
        sides.includes(String(value?.side))
      ) {
        const field = String(value?.field ?? "");
        issues.push(
          shippingIssue(
            code as ShippingIssueCode,
            value!.side as ShippingIssue["side"],
            [
              ...Object.values(fields),
              "company",
              "weight",
              "length",
              "width",
              "height",
            ].includes(field)
              ? (field as ShippingIssue["field"])
              : undefined,
          ),
        );
      }
    }
  for (const [key, side] of [
    ["address_from", "sender"],
    ["addressFrom", "sender"],
    ["address_to", "recipient"],
    ["addressTo", "recipient"],
  ] as const) {
    const address = record(data?.[key]);
    if (address)
      for (const [field, target] of Object.entries(fields)) {
        if (address[field] !== undefined)
          issues.push(
            shippingIssue(
              target === "phone" ? "phone_invalid" : "address_incomplete",
              side,
              target,
            ),
          );
      }
  }
  const messages = Array.isArray(data?.messages)
    ? data.messages
    : data?.code
      ? [data]
      : [];
  for (const message of messages.slice(0, 12)) {
    const structured = record(message);
    const source = [structured?.source, structured?.type].map((value) =>
      String(value ?? "").toLowerCase(),
    );
    const side: ShippingIssue["side"] = source.some((value) =>
      ["address_from", "addressfrom", "sender"].includes(value),
    )
      ? "sender"
      : source.some((value) => ["address_to", "addressto", "recipient"].includes(value))
        ? "recipient"
        : source.some((value) => ["parcel", "parcels", "package"].includes(value))
          ? "package"
          : "unknown";
    const code = String(record(message)?.code ?? "")
      .toLowerCase()
      .replaceAll(" ", "_");
    if (code === "rate_expired") issues.push(shippingIssue("rate_expired", "rate"));
    else if (code === "insufficient_funds")
      issues.push(shippingIssue("insufficient_funds", "provider"));
    else if (code === "carrier_unavailable")
      issues.push(shippingIssue("carrier_unavailable", "carrier"));
    else if (["sub_premise_number_missing", "sub_premise_number_invalid"].includes(code))
      issues.push(shippingIssue("unit_missing", side, "line2"));
    else if (code === "invalid_postal_code")
      issues.push(shippingIssue("address_rejected", side, "postalCode"));
    else if (code === "invalid_phone")
      issues.push(shippingIssue("phone_invalid", side, "phone"));
    else if (
      [
        "invalid_weight",
        "weight_required",
        "invalid_length",
        "invalid_width",
        "invalid_height",
      ].includes(code)
    )
      issues.push(
        shippingIssue(
          "package_invalid",
          "package",
          code.includes("weight") ? "weight" : (code.slice(8) as ShippingIssue["field"]),
        ),
      );
    else if (side === "sender" || side === "recipient")
      issues.push(shippingIssue("address_rejected", side));
    else if (side === "package") issues.push(shippingIssue("package_invalid", "package"));
  }
  return issues.length
    ? issues.slice(0, 12)
    : [shippingIssue("provider_rejected", "unknown")];
}

export function formatShippingIssues(issues: readonly ShippingIssue[]): string {
  const labels: Record<ShippingIssue["side"], string> = {
    sender: "Shipping origin",
    recipient: "Recipient",
    package: "Package",
    rate: "Rate",
    carrier: "Carrier",
    provider: "Shippo",
    unknown: "Shipping service",
  };
  return issues
    .map(
      (issue) =>
        `${labels[issue.side]}${issue.field ? " (" + issue.field + ")" : ""}: ${issue.message}`,
    )
    .join(" ");
}
