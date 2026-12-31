import {
  AdminShippingError,
  adminShippingContextSchema,
  type AdminShippingRepository,
} from "@/repositories/admin-shipping-repo";
import { normalizeLabelAddress } from "./address-policy";
import { classifyShippoFailure } from "./provider-errors";
import {
  normalizeCarrier,
  parseStoredCarrierSelection,
  type CarrierKey,
} from "@/lib/shipping/carriers";
import type { ShippoService } from "@/services/shipping-label-service";
import type {
  AdminShippingContext,
  AddressVerdict,
  LabelAddress,
  Parcel,
  ShippingQuote,
} from "./contracts";

export class AdminShippingProviderError extends AdminShippingError {
  readonly issues;
  constructor(error: unknown) {
    super("shipping_provider_rejected", 422);
    this.issues = classifyShippoFailure(error);
  }
}

type Dependencies = {
  repository: Pick<
    AdminShippingRepository,
    "readContext" | "saveAddress" | "saveQuote" | "recordDiagnostic"
  >;
  validate(address: LabelAddress, side: "sender" | "recipient"): Promise<AddressVerdict>;
};
export class AdminShippingReviewError extends AdminShippingError {
  readonly issues;
  readonly suggestedAddress;
  constructor(verdict: AddressVerdict) {
    super(
      "shipping_address_" + verdict.status,
      verdict.status === "unavailable" ? 503 : 422,
    );
    this.issues = verdict.issues;
    this.suggestedAddress = verdict.status === "suggestion" ? verdict.address : undefined;
  }
}
export async function reviewLabelAddress(
  raw: unknown,
  side: "sender" | "recipient",
  validate: Dependencies["validate"],
) {
  const normalized = normalizeLabelAddress(raw, side);
  if (!normalized.address)
    throw new AdminShippingReviewError({ status: "invalid", issues: normalized.issues });
  const verdict = await validate(normalized.address, side);
  if (verdict.status !== "valid") throw new AdminShippingReviewError(verdict);
  return normalized.address;
}
function ready(context: { attention: string[] }) {
  if (context.attention.includes("shipping_address_not_square_synced"))
    throw new AdminShippingError("shipping_address_not_square_synced", 400);
  if (context.attention.length)
    throw new AdminShippingError("shipping_order_not_ready", 409);
}
export async function saveReviewedAddress(
  input: {
    orderId: string;
    actorId: string;
    expectedRevision: number;
    address: unknown;
    affectedOrderIds: string[];
    reviewedContext: AdminShippingContext;
  },
  deps: Dependencies,
) {
  const context = await deps.repository.readContext(input.orderId, input.actorId);
  ready({
    attention: context.attention.filter(
      (code) => code !== "companion_destination_mismatch",
    ),
  });
  if (context.revision !== input.expectedRevision)
    throw new AdminShippingError("shipping_context_changed", 409);
  if (
    JSON.stringify(adminShippingContextSchema.parse(input.reviewedContext)) !==
    JSON.stringify(adminShippingContextSchema.parse(context))
  )
    throw new AdminShippingError("shipping_context_changed", 409);
  try {
    const address = await reviewLabelAddress(input.address, "recipient", deps.validate);
    return await deps.repository.saveAddress({ ...input, address });
  } catch (error) {
    if (error instanceof AdminShippingReviewError)
      await deps.repository.recordDiagnostic({
        ...input,
        stage: "validation",
        issues: error.issues,
      });
    throw error;
  }
}
export function assertQuoteForOrder(
  quote: ShippingQuote,
  orderId: string,
  shipmentId: string,
  rateId: string,
) {
  if (
    quote.context.primaryOrderId !== orderId ||
    quote.shipmentId !== shipmentId ||
    !quote.rateIds.includes(rateId)
  )
    throw new AdminShippingError("shipping_quote_stale", 409);
}
export const toShippoLabelAddress = (address: LabelAddress) => ({
  name: address.name,
  company: address.company,
  phone: address.phone,
  street1: address.line1,
  street2: address.line2,
  city: address.city,
  state: address.state,
  zip: address.postalCode,
  country: address.country,
});
export async function requestReviewedRates(
  input: {
    orderId: string;
    actorId: string;
    parcel: Parcel;
    reviewedContext: AdminShippingContext;
  },
  deps: Dependencies & {
    shippo: Pick<ShippoService, "createShipment">;
    enabledCarriers: readonly CarrierKey[];
  },
) {
  const context = await deps.repository.readContext(input.orderId, input.actorId);
  ready(context);
  if (
    JSON.stringify(adminShippingContextSchema.parse(input.reviewedContext)) !==
      JSON.stringify(adminShippingContextSchema.parse(context)) ||
    JSON.stringify(parseStoredCarrierSelection(context.carrierConfig)) !==
      JSON.stringify([...deps.enabledCarriers])
  )
    throw new AdminShippingError("shipping_context_changed", 409);
  if (!deps.enabledCarriers.length)
    throw new AdminShippingError("shipping_carriers_disabled", 400);
  try {
    const [sender, recipient] = await Promise.all([
      reviewLabelAddress(context.origin, "sender", deps.validate),
      reviewLabelAddress(context.recipient, "recipient", deps.validate),
    ]);
    const shipment = await deps.shippo
      .createShipment(
        toShippoLabelAddress(sender),
        toShippoLabelAddress(recipient),
        input.parcel,
      )
      .catch((error) => {
        throw new AdminShippingProviderError(error);
      });
    const rates = shipment.rates.filter(
      (rate) =>
        rate.shipmentId === shipment.id &&
        deps.enabledCarriers.some(
          (carrier) => carrier === normalizeCarrier(rate.carrier),
        ),
    );
    if (!shipment.id || !rates.length) {
      if (shipment.issues?.length)
        throw new AdminShippingProviderError({ safeIssues: shipment.issues });
      throw new AdminShippingError("shipping_rates_unavailable", 422);
    }
    const quote = await deps.repository.saveQuote({
      actorId: input.actorId,
      context,
      parcel: input.parcel,
      shipmentId: shipment.id,
      rateIds: rates.map((rate) => rate.id),
    });
    return { quote, rates };
  } catch (error) {
    await deps.repository.recordDiagnostic({
      ...input,
      stage: error instanceof AdminShippingReviewError ? "validation" : "rates",
      issues:
        error instanceof AdminShippingReviewError ||
        error instanceof AdminShippingProviderError
          ? error.issues
          : classifyShippoFailure(error),
    });
    throw error;
  }
}
