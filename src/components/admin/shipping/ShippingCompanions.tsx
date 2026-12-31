"use client";
import { useCallback, useState } from "react";
import { useAdminRead } from "@/components/admin/useAdminRead";
import { fetchJsonWithDeadline } from "@/lib/http/request-deadline";
import { adminCommand } from "@/components/admin/admin-command";
import { useAsyncAction } from "@/components/ui/useAsyncAction";
import { ShipTogetherDialog } from "./ShipTogetherDialog";
import type { ShippingGroupSummary } from "@/lib/shipping/admin/contracts";
export function ShippingCompanions({
  orderId,
  financialStatus,
  onChanged,
  canCommand,
  allowActions = true,
  snapshot,
}: {
  orderId: string;
  financialStatus?: string | null;
  onChanged?(): void;
  canCommand?(): boolean;
  allowActions?: boolean;
  snapshot?: ShippingGroupSummary | null;
}) {
  const [invoker, setInvoker] = useState<HTMLElement | null>(null),
    [message, setMessage] = useState("");
  const load = useCallback(
    (signal: AbortSignal) =>
      snapshot !== undefined
        ? Promise.resolve({ group: snapshot })
        : fetchJsonWithDeadline<{ group: ShippingGroupSummary | null }>(
            "/api/admin/shipping/companions?orderId=" + orderId,
            "Shipping group unavailable.",
            signal,
          ),
    [orderId, snapshot],
  );
  const read = useAdminRead(load, "shipping group"),
    action = useAsyncAction(),
    group = snapshot !== undefined ? snapshot : read.data?.group;
  const changed = () => {
    read.retry();
    onChanged?.();
  };
  const restore = async () => {
    if (!group?.canRestore || (canCommand && !canCommand())) return;
    setMessage("");
    try {
      const { response, data } = await adminCommand<{
        group?: ShippingGroupSummary;
        error?: string;
      }>("/api/admin/shipping/companions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, expectedRevision: group.revision }),
      });
      if (!response.ok || !data?.group) {
        setMessage(data?.error ?? "Shipping details changed. Refresh and try again.");
        read.retry();
        return;
      }
      changed();
    } catch {
      setMessage(
        "Shipping change is unconfirmed. Refresh the queue to check its current link.",
      );
      read.retry();
    }
  };
  return (
    <section
      aria-label="Orders shipping together"
      className="space-y-2 text-sm"
      onClick={(event) => event.stopPropagation()}
    >
      {read.error && (
        <p role="alert">
          {read.error}
          <button type="button" className="ml-2 underline" onClick={read.retry}>
            Retry shipping details
          </button>
        </p>
      )}
      {group && (
        <>
          {group.orderIds.length > 1 && (
            <div>
              <p>
                Orders shipping together:{" "}
                {group.orderIds.map((id) => "#" + id.slice(0, 8)).join(", ")}
              </p>
              {group.primaryOrderId !== orderId && (
                <a
                  className="underline"
                  href={"/admin/transactions/" + group.primaryOrderId}
                >
                  Label managed on order #{group.primaryOrderId.slice(0, 8)}
                </a>
              )}
              <ul>
                {group.items?.map((item, index) => (
                  <li key={item.orderId + ":" + index}>
                    #{item.orderId.slice(0, 8)}: {item.name} {item.sizeLabel ?? ""} ×{" "}
                    {item.quantity}
                  </li>
                ))}
              </ul>
              <p>
                Pack all included items. Enter the total packed weight and dimensions
                yourself.
              </p>
            </div>
          )}
          {group.attention.some(
            (code) => code === "order_not_paid" || code === "companion_requires_review",
          ) && (
            <p role="status">
              Review the payment and shipping status of every included order before
              dispatch. Remove any refunded or canceled companion&apos;s shipping link
              before purchasing.
            </p>
          )}
          {allowActions && group.canRestore && (
            <>
              {financialStatus && financialStatus !== "paid" && (
                <p>
                  Removing this link does not return this order to the paid label queue.
                </p>
              )}
              <button
                type="button"
                className="min-h-11 underline"
                disabled={read.pending || Boolean(read.error) || action.pending}
                onClick={() => void action.run(restore)}
              >
                {financialStatus && financialStatus !== "paid"
                  ? "Remove shipping link"
                  : "Restore to label queue"}
              </button>
            </>
          )}
          {allowActions &&
            group.primaryOrderId === orderId &&
            group.orderIds.length === 1 &&
            !group.attention.length && (
              <button
                type="button"
                className="min-h-11 underline"
                disabled={read.pending || Boolean(read.error) || action.pending}
                onClick={(event) => {
                  if (canCommand && !canCommand()) return;
                  setInvoker(event.currentTarget);
                }}
              >
                Ship with another order
              </button>
            )}
        </>
      )}
      {message && <p role="alert">{message}</p>}
      {invoker && (
        <ShipTogetherDialog
          orderId={orderId}
          invoker={invoker}
          onClose={() => setInvoker(null)}
          onChanged={changed}
          canCommand={canCommand}
        />
      )}
    </section>
  );
}
