import type { LabelAddress } from "./contracts";
const clean = (value: string | null | undefined) =>
  (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
export function canShareShippingDestination(
  a: { recipient: LabelAddress; recipientEmail: string },
  b: { recipient: LabelAddress; recipientEmail: string },
): boolean {
  const keys = [
    "name",
    "line1",
    "line2",
    "city",
    "state",
    "postalCode",
    "country",
  ] as const;
  return (
    Boolean(clean(a.recipientEmail)) &&
    clean(a.recipientEmail) === clean(b.recipientEmail) &&
    keys.every((key) => clean(a.recipient[key]) === clean(b.recipient[key])) &&
    keys.filter((key) => key !== "line2").every((key) => Boolean(clean(a.recipient[key])))
  );
}
