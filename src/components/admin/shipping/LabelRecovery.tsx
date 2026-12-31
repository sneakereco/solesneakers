"use client";
import { useState } from "react";
import { fetchJsonWithDeadline } from "@/lib/http/request-deadline";
import { ActionButton } from "@/components/ui/ActionButton";
import { useAsyncAction } from "@/components/ui/useAsyncAction";
import type { StoredLabelPurchaseResult } from "@/lib/shipping/admin/contracts";
type LabelEvidence = {
  id: string;
  fulfillment_status?: string | null;
  tracking_number?: string | null;
  label_created_at?: string | null;
  label_url?: string | null;
};
export function LabelRecovery({
  orderId,
  evidence,
  isCurrent,
  writable = true,
  onResolve,
}: {
  orderId: string;
  evidence?: string | null;
  isCurrent?(): boolean;
  writable?: boolean;
  onResolve: () => void;
}) {
  const read = useAsyncAction();
  const [order, setOrder] = useState<LabelEvidence | null>(null);
  const [message, setMessage] = useState("");
  const [verified, setVerified] = useState(false);
  const [durable, setDurable] = useState<StoredLabelPurchaseResult | null | undefined>();
  const [transactionId, setTransactionId] = useState("");
  const purchasedWithoutTracking = evidence?.startsWith("purchased_without_tracking:");
  const supportReference = purchasedWithoutTracking
    ? evidence?.slice("purchased_without_tracking:".length)
    : null;
  const existing = evidence === "existing";
  const canResolve = evidence === "unknown";
  const hasLabel = !!(
    order?.label_url ||
    order?.tracking_number ||
    order?.label_created_at ||
    ["ready_to_ship", "shipped", "delivered"].includes(order?.fulfillment_status ?? "")
  );
  const check = async () => {
    if (isCurrent && !isCurrent()) return;
    setVerified(false);
    setOrder(null);
    setMessage("");
    try {
      const result = await fetchJsonWithDeadline<{
        attempt: StoredLabelPurchaseResult | null;
      }>(
        `/api/admin/shipping/labels?orderId=${orderId}${transactionId.trim() ? "&transactionId=" + encodeURIComponent(transactionId.trim()) : ""}`,
        "Purchase status unavailable.",
        new AbortController().signal,
      );
      if (isCurrent && !isCurrent()) return;
      setDurable(result.attempt);
      if (result.attempt) {
        setMessage(
          result.attempt.state === "succeeded"
            ? "Label and tracking recovered. Reload the order."
            : result.attempt.state === "failed"
              ? "Shippo confirmed this transaction did not purchase a label."
              : "This purchase remains blocked until its Shippo transaction is confirmed.",
        );
        return;
      }
      const data = await fetchJsonWithDeadline<{ order: LabelEvidence }>(
        `/api/admin/transactions/${orderId}`,
        "Order status unavailable.",
        new AbortController().signal,
      );
      if (isCurrent && !isCurrent()) return;
      if (data.order?.id !== orderId) throw new Error("Order mismatch");
      setOrder(data.order);
    } catch {
      setMessage("Unable to check this order. Try again.");
    }
  };
  return (
    <section aria-label="Label recovery" className="space-y-3 text-sm">
      <p>
        {purchasedWithoutTracking
          ? "The label was purchased through Shippo without a tracking number. Contact support to recover tracking for this order."
          : existing
            ? "This order already has label or fulfillment evidence."
            : canResolve
              ? "Check the order and the matching Shippo transaction before purchasing another label."
              : "Contact support with the order number to verify this label purchase."}
      </p>
      {supportReference && <p>Support reference: {supportReference}</p>}
      <ActionButton
        type="button"
        pending={read.pending}
        pendingLabel="Checking…"
        onClick={() => void read.run(check)}
      >
        Check order label
      </ActionButton>
      {message && <p role="alert">{message}</p>}
      {durable && (
        <div className="space-y-2">
          <p>
            Purchase status: {durable.state}. Shippo reference: adminlabel:
            {durable.attemptId}
          </p>
          {["submitting", "unknown", "purchased"].includes(durable.state) ? (
            <>
              <p>
                Find the transaction with this reference in Shippo, then enter its
                transaction ID to check it. An empty order record does not prove a label
                was not purchased.
              </p>
              <label className="block">
                Shippo transaction ID
                <input
                  className="ml-2 border border-zinc-600 bg-zinc-900 p-2"
                  value={transactionId}
                  onChange={(event) => setTransactionId(event.target.value)}
                />
              </label>
            </>
          ) : (
            <button
              type="button"
              className="min-h-11 underline"
              disabled={!writable || read.pending}
              onClick={onResolve}
            >
              Reload shipping status
            </button>
          )}
        </div>
      )}
      {order && (
        <p role="status">
          {hasLabel
            ? `Order label or fulfillment recorded.${order.tracking_number ? " Tracking number " + order.tracking_number + "." : ""}`
            : purchasedWithoutTracking
              ? "Tracking is still missing from this order."
              : "No label is recorded on this order. Check Shippo for a purchase."}
        </p>
      )}
      {canResolve && durable === null && order && !hasLabel && (
        <>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={verified}
              onChange={(e) => setVerified(e.target.checked)}
            />
            I verified in Shippo that no label was purchased for this order.
          </label>
          <button
            type="button"
            className="min-h-11 px-2 underline"
            disabled={!writable || !verified || read.pending}
            onClick={onResolve}
          >
            Resolve label check
          </button>
        </>
      )}
    </section>
  );
}
