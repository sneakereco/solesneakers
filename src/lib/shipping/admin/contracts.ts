export type LabelAddress = {
  name: string;
  company?: string | null;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};
export type Parcel = { weight: number; length: number; width: number; height: number };
export type ShippingIssueCode =
  | "contact_required"
  | "phone_invalid"
  | "address_incomplete"
  | "country_unsupported"
  | "address_rejected"
  | "unit_missing"
  | "address_suggestion"
  | "validation_unavailable"
  | "rate_expired"
  | "insufficient_funds"
  | "carrier_unavailable"
  | "provider_rejected";
export type ShippingIssue = {
  side: "sender" | "recipient" | "package" | "rate" | "carrier" | "provider" | "unknown";
  field?: keyof LabelAddress;
  code: ShippingIssueCode;
  message: string;
};
export type AddressVerdict = {
  status: "valid" | "suggestion" | "invalid" | "unavailable";
  address?: LabelAddress;
  issues: ShippingIssue[];
};
export type AdminShippingContext = {
  primaryOrderId: string;
  orderIds: string[];
  revision: number;
  original: LabelAddress;
  recipient: LabelAddress;
  origin: LabelAddress;
  recipientEmail: string;
  attention: string[];
};
export type ShippingQuote = {
  id: string;
  context: AdminShippingContext;
  parcel: Parcel;
  shipmentId: string;
  rateIds: string[];
  expiresAt: string;
};
export type PurchaseEvidence = {
  transactionId: string | null;
  rateId: string | null;
  providerStatus: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  carrier: string | null;
  costCents: number | null;
  issues: ShippingIssue[];
};
export type AttemptState =
  | "submitting"
  | "failed"
  | "unknown"
  | "purchased"
  | "succeeded";
export type LabelPurchaseResult = {
  attemptId: string;
  state: AttemptState;
  evidence: PurchaseEvidence | null;
};
export type StoredLabelPurchaseResult = LabelPurchaseResult & {
  quoteId: string;
  rateId: string;
};
