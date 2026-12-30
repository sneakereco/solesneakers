"use client";
import { useCallback, useState } from "react";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { useAdminRead } from "@/components/admin/useAdminRead";
import { useAsyncAction } from "@/components/ui/useAsyncAction";
import { fetchJsonWithDeadline } from "@/lib/http/request-deadline";
import { adminCommand } from "@/components/admin/admin-command";
import type {
  ShippingCandidate,
  ShippingGroupSummary,
} from "@/lib/shipping/admin/contracts";
export function ShipTogetherDialog({
  orderId,
  invoker,
  onClose,
  onChanged,
  canCommand,
}: {
  orderId: string;
  invoker: HTMLElement | null;
  onClose(): void;
  onChanged(): void;
  canCommand?(): boolean;
}) {
  const [query, setQuery] = useState(""),
    [search, setSearch] = useState(""),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState(""),
    [message, setMessage] = useState("");
  const action = useAsyncAction();
  const load = useCallback(
    (signal: AbortSignal) =>
      fetchJsonWithDeadline<{
        group: ShippingGroupSummary;
        orders: ShippingCandidate[];
        hasMore: boolean;
        ambiguous: boolean;
      }>(
        "/api/admin/shipping/companions?" +
          new URLSearchParams({ orderId, query: search, page: String(page) }),
        "Shipping candidates unavailable.",
        signal,
      ),
    [orderId, search, page],
  );
  const read = useAdminRead(load, "shipping candidates");
  const attach = async () => {
    if (
      !selected ||
      !read.data ||
      read.pending ||
      read.error ||
      read.data.ambiguous ||
      (canCommand && !canCommand())
    )
      return;
    setMessage("");
    try {
      const { response, data } = await adminCommand<{
        error?: string;
        group?: ShippingGroupSummary;
      }>("/api/admin/shipping/companions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId,
          primaryOrderId: selected,
          expectedRevision: read.data.group.revision,
        }),
      });
      if (!response.ok || !data?.group) {
        setMessage(data?.error ?? "Shipping selection changed. Refresh and try again.");
        setSelected("");
        read.retry();
        return;
      }
      onChanged();
      onClose();
    } catch {
      setMessage(
        "Shipping change is unconfirmed. Refresh the queue before trying again.",
      );
      setSelected("");
      read.retry();
    }
  };
  return (
    <ModalPortal
      open
      invoker={invoker}
      onClose={() => {
        if (!action.pending) onClose();
      }}
      label="Ship with another order"
    >
      <div className="w-full max-w-xl space-y-4 border border-zinc-700 bg-zinc-950 p-5 text-white">
        <h2>Ship with another order</h2>
        <p>
          This removes this order&apos;s separate label task. Its payment and shipping
          charge remain unchanged. Choose the order whose label will cover this package.
        </p>
        <label className="block">
          Order reference
          <input
            className="ml-2 border border-zinc-600 bg-zinc-900 p-2"
            value={query}
            maxLength={64}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={action.pending}
          className="admin-button-secondary"
          onClick={() => {
            setSelected("");
            setSearch(query.trim());
            setPage(1);
            read.retry();
          }}
        >
          Search orders
        </button>
        {read.error && <p role="alert">{read.error}</p>}
        {read.pending && <p role="status">Loading eligible orders…</p>}
        {read.data?.ambiguous && (
          <p>More than one order matches. Enter a longer reference before confirming.</p>
        )}
        <fieldset
          disabled={read.pending || Boolean(read.error) || action.pending}
          className="space-y-2"
        >
          <legend>Select the order buying the label</legend>
          {read.data?.orders.map((order) => (
            <label key={order.orderId} className="flex min-h-11 items-center gap-2">
              <input
                type="radio"
                name="shipping-primary"
                value={order.orderId}
                checked={selected === order.orderId}
                onChange={() => setSelected(order.orderId)}
              />
              Order #{order.orderId.slice(0, 8)} · {order.itemCount} items ·{" "}
              {new Date(order.createdAt).toLocaleDateString()}
            </label>
          ))}
        </fieldset>
        {read.data && !read.pending && !read.data.orders.length && (
          <p>
            No eligible orders have the same email, recipient and full address, including
            unit.
          </p>
        )}
        <div className="flex gap-3">
          <button
            type="button"
            disabled={page === 1 || read.pending || action.pending}
            onClick={() => {
              setSelected("");
              setPage((value) => value - 1);
            }}
          >
            Previous candidates
          </button>
          <button
            type="button"
            disabled={!read.data?.hasMore || read.pending || action.pending}
            onClick={() => {
              setSelected("");
              setPage((value) => value + 1);
            }}
          >
            More candidates
          </button>
        </div>
        {message && <p role="alert">{message}</p>}
        <button
          type="button"
          className="admin-button-primary"
          disabled={
            !selected ||
            read.pending ||
            Boolean(read.error) ||
            read.data?.ambiguous ||
            action.pending
          }
          onClick={() => void action.run(attach)}
        >
          Ship these orders together
        </button>
        <button
          type="button"
          disabled={action.pending}
          onClick={onClose}
          className="ml-3 min-h-11 underline"
        >
          Cancel
        </button>
      </div>
    </ModalPortal>
  );
}
