import type { LabelAddress, ShippingIssue } from "./contracts";
import { shippingIssue } from "./provider-errors";

const clean = (value: unknown): string =>
  typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
export function normalizeLabelAddress(
  input: unknown,
  side: "sender" | "recipient",
): { address: LabelAddress | null; issues: ShippingIssue[] } {
  const raw =
    input && typeof input === "object" && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  const company = clean(raw.company);
  const phone = clean(raw.phone);
  const digits = phone.replace(/\D/g, "");
  const address: LabelAddress = {
    name: clean(raw.name) || (side === "sender" ? company : ""),
    ...(company ? { company } : {}),
    phone: digits.length === 10 ? "+1" + digits : "+" + digits,
    line1: clean(raw.line1),
    line2: clean(raw.line2) || null,
    city: clean(raw.city),
    state: clean(raw.state).toUpperCase(),
    postalCode: clean(raw.postalCode ?? raw.postal_code),
    country: clean(raw.country).toUpperCase(),
  };
  const issues: ShippingIssue[] = [];
  if (!address.name) issues.push(shippingIssue("contact_required", side, "name"));
  if (
    !/^[+0-9()\s.-]+$/.test(phone) ||
    !(digits.length === 10 || (digits.length === 11 && digits.startsWith("1")))
  )
    issues.push(shippingIssue("phone_invalid", side, "phone"));
  if (address.line1.length < 3 || address.line1.length > 100)
    issues.push(shippingIssue("address_incomplete", side, "line1"));
  if ((address.line2?.length ?? 0) > 50)
    issues.push(shippingIssue("address_incomplete", side, "line2"));
  if (address.city.length < 2 || address.city.length > 64)
    issues.push(shippingIssue("address_incomplete", side, "city"));
  if (!/^[A-Z]{2}$/.test(address.state))
    issues.push(shippingIssue("address_incomplete", side, "state"));
  if (!/^\d{5}(-\d{4})?$/.test(address.postalCode))
    issues.push(shippingIssue("address_incomplete", side, "postalCode"));
  if (address.country !== "US")
    issues.push(shippingIssue("country_unsupported", side, "country"));
  return { address: issues.length ? null : address, issues };
}
export function samePostalAddress(left: LabelAddress, right: LabelAddress): boolean {
  return (["line1", "line2", "city", "state", "postalCode", "country"] as const).every(
    (field) => clean(left[field]).toUpperCase() === clean(right[field]).toUpperCase(),
  );
}
