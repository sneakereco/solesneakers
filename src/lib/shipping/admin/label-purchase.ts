import {
  AdminShippingError,
  type AdminShippingRepository,
} from "@/repositories/admin-shipping-repo";
import type {
  NormalizedRate,
  NormalizedTransaction,
  ShippoService,
} from "@/services/shipping-label-service";
import type { LabelPurchaseResult, PurchaseEvidence } from "./contracts";
import { assertQuoteForOrder } from "./address-commands";
import { classifyShippoFailure } from "./provider-errors";
import { normalizeCarrier, parseStoredCarrierSelection } from "@/lib/shipping/carriers";

export type AdminLabelPurchaseDependencies = {
  repository: Pick<
    AdminShippingRepository,
    | "readQuote"
    | "readAttempt"
    | "beginPurchase"
    | "recordEvidence"
    | "finalizePurchase"
    | "recordDiagnostic"
  >;
  provider: Pick<ShippoService, "getRate" | "purchaseLabel" | "getTransaction">;
};
export function shippingCostCents(
  amount: string | null,
  currency: string | null,
): number | null {
  if (currency !== "USD" || !amount || !/^[0-9]+(?:[.][0-9]{1,2})?$/.test(amount))
    return null;
  const [whole, fraction = ""] = amount.split(".");
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : null;
}
async function retainTransaction(
  attemptId: string,
  rateId: string,
  transaction: NormalizedTransaction,
  rate: NormalizedRate | null,
  deps: AdminLabelPurchaseDependencies,
): Promise<LabelPurchaseResult> {
  const evidence: PurchaseEvidence = {
    transactionId: transaction.id,
    rateId,
    providerStatus: transaction.status,
    trackingNumber: transaction.trackingNumber,
    trackingUrl: transaction.trackingUrl,
    labelUrl: transaction.labelUrl,
    carrier: transaction.carrier ?? rate?.carrier ?? null,
    costCents:
      transaction.rate !== null
        ? shippingCostCents(transaction.rate, transaction.currency)
        : shippingCostCents(rate?.rate ?? null, rate?.currency ?? null),
    issues: transaction.issues,
  };
  const state =
    transaction.id && transaction.status === "SUCCESS"
      ? "purchased"
      : transaction.id &&
          transaction.status === "ERROR" &&
          !transaction.trackingNumber &&
          !transaction.labelUrl
        ? "failed"
        : "unknown";
  const result = await deps.repository.recordEvidence(attemptId, state, evidence);
  if (
    result.state === "purchased" &&
    result.evidence?.trackingNumber &&
    result.evidence.labelUrl
  )
    return deps.repository.finalizePurchase(attemptId, result.evidence);
  return result;
}
export async function purchaseAdminLabel(
  input: {
    actorId: string;
    orderId: string;
    shipmentId: string;
    quoteId: string;
    rateId: string;
    expectedRevision: number;
  },
  deps: AdminLabelPurchaseDependencies,
): Promise<LabelPurchaseResult> {
  const quote = await deps.repository.readQuote(input.quoteId, input.actorId);
  assertQuoteForOrder(quote, input.orderId, input.shipmentId, input.rateId);
  const rate = await deps.provider.getRate(input.rateId);
  if (
    rate.id !== input.rateId ||
    rate.shipmentId !== quote.shipmentId ||
    !parseStoredCarrierSelection(quote.context.carrierConfig).some(
      (carrier) => carrier === normalizeCarrier(rate.carrier),
    )
  )
    throw new AdminShippingError("shipping_quote_stale", 409);
  const { attemptId } = await deps.repository.beginPurchase(input);
  let transaction: NormalizedTransaction;
  try {
    transaction = await deps.provider.purchaseLabel(
      input.rateId,
      "adminlabel:" + attemptId,
    );
  } catch (error) {
    const issues = classifyShippoFailure(error);
    // A lost response is never evidence that postage was not charged.
    const result = await deps.repository.recordEvidence(attemptId, "unknown", {
      transactionId: null,
      rateId: input.rateId,
      providerStatus: "UNKNOWN",
      trackingNumber: null,
      trackingUrl: null,
      labelUrl: null,
      carrier: null,
      costCents: null,
      issues,
    });
    await deps.repository.recordDiagnostic({
      ...input,
      attemptId,
      stage: "purchase",
      issues,
    });
    return result;
  }
  if (transaction.rateId && transaction.rateId !== input.rateId) {
    // Retain positive purchase evidence, but do not project a different rate's label.
    return deps.repository.recordEvidence(
      attemptId,
      transaction.id && transaction.status === "SUCCESS" ? "purchased" : "unknown",
      {
        transactionId: transaction.id,
        rateId: input.rateId,
        providerStatus: transaction.status,
        trackingNumber: null,
        trackingUrl: null,
        labelUrl: null,
        carrier: null,
        costCents: null,
        issues: classifyShippoFailure(null),
      },
    );
  }
  const result = await retainTransaction(
    attemptId,
    input.rateId,
    transaction,
    rate,
    deps,
  );
  await deps.repository.recordDiagnostic({
    ...input,
    attemptId,
    stage: "purchase",
    issues: transaction.issues,
    transactionId: transaction.id ?? undefined,
  });
  return result;
}
export async function recoverAdminLabel(
  input: { orderId: string; actorId: string; transactionId?: string },
  deps: AdminLabelPurchaseDependencies,
): Promise<LabelPurchaseResult | null> {
  const attempt = await deps.repository.readAttempt(input.orderId, input.actorId);
  if (!attempt || attempt.state === "succeeded" || attempt.state === "failed")
    return attempt;
  const transactionId = input.transactionId ?? attempt.evidence?.transactionId;
  if (!transactionId) return attempt;
  const transaction = await deps.provider.getTransaction(transactionId);
  if (
    transaction.id !== transactionId ||
    transaction.metadata !== "adminlabel:" + attempt.attemptId ||
    transaction.rateId !== attempt.rateId
  )
    throw new AdminShippingError("shipping_recovery_mismatch", 409);
  const quote = await deps.repository.readQuote(attempt.quoteId, input.actorId);
  let rate: NormalizedRate | null = null;
  try {
    const candidate = await deps.provider.getRate(attempt.rateId);
    if (candidate.id === attempt.rateId && candidate.shipmentId === quote.shipmentId)
      rate = candidate;
  } catch {
    /* Positive purchase evidence remains usable with unknown cost. */
  }
  const result = await retainTransaction(
    attempt.attemptId,
    attempt.rateId,
    transaction,
    rate,
    deps,
  );
  await deps.repository.recordDiagnostic({
    ...input,
    attemptId: attempt.attemptId,
    stage: "recovery",
    issues: transaction.issues,
    transactionId,
  });
  return result;
}
