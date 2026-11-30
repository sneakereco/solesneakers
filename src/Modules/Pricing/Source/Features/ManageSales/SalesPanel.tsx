"use client";

import { useState, useEffect, useCallback } from "react";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { ActionButton } from "@/components/ui/ActionButton";
import { useAsyncAction } from "@/components/ui/useAsyncAction";
import { SaleEditor } from "./SaleEditor";
import { SelectedExclusions } from "./SaleExclusions";
import {
  listInventorySales,
  pendingInventorySale,
  resolveInventoryMutation,
  type ClientSaleCommand,
} from "./sale-client";
import { useInventoryDiscountPrices } from "./useInventoryDiscountPrices";
import { type SaleRecord, type SaleScope } from "./sale-contract";

const categoryChoices = ["sneakers", "clothing", "accessories", "electronics"] as const;
const statuses = ["all", "active", "scheduled", "ended", "stopped"] as const;
const date = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  dateStyle: "short",
  timeStyle: "short",
});
type EditorTarget = {
  scope: SaleScope;
  label: string;
  invoker: HTMLElement;
  sale?: SaleRecord;
};
export type InventoryDiscountTarget = { id: string; label: string; invoker: HTMLElement };

export function SalesPanel({
  actorId,
  onChanged,
  initialCategory,
  productTarget,
  onCloseProduct,
}: {
  actorId: string;
  onChanged(): void;
  initialCategory?: string;
  productTarget?: InventoryDiscountTarget | null;
  onCloseProduct?(): void;
}) {
  const filteredCategory = categoryChoices.find((option) => option === initialCategory);
  const [selection, setSelection] = useState({
    filter: initialCategory,
    category: filteredCategory,
  });
  if (selection.filter !== initialCategory) {
    setSelection({
      filter: initialCategory,
      category: filteredCategory ?? selection.category,
    });
  }
  const category = selection.category;
  const [status, setStatus] = useState<(typeof statuses)[number]>("all");
  const [page, setPage] = useState(1);
  const [version, refresh] = useState(0);
  const listKey = [actorId, status, page, version].join(":");
  const [snapshot, setSnapshot] = useState<{
    key: string;
    data?: Awaited<ReturnType<typeof listInventorySales>>;
    error?: string;
  } | null>(null);
  const list = snapshot?.key === listKey ? snapshot.data : undefined;
  const listError = snapshot?.key === listKey && snapshot.error;
  const [feedback, setFeedback] = useState("");
  const [editor, setEditor] = useState<EditorTarget | null>(null);
  const [stop, setStop] = useState<{ sale: SaleRecord; invoker: HTMLElement } | null>(
    null,
  );
  const [inspect, setInspect] = useState<{
    sale: SaleRecord;
    invoker: HTMLElement;
  } | null>(null);
  const [pendingCommand, setPendingCommand] = useState<ClientSaleCommand | null>(null);
  const mutation = useAsyncAction();
  const products = useInventoryDiscountPrices(
    list?.sales.flatMap((s) => (s.scope.kind === "product" ? [s.scope.productId] : [])) ??
      [],
    version,
  );

  const readPending = useCallback(() => {
    try {
      setPendingCommand(pendingInventorySale(actorId));
    } catch {
      setFeedback(
        "Browser session storage is unavailable. Restore access before changing a discount.",
      );
    }
  }, [actorId]);
  useEffect(() => {
    const controller = new AbortController();
    void listInventorySales(status, page, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (page > 1 && page > Math.ceil(data.total / 25)) {
          setPage(Math.max(1, Math.ceil(data.total / 25)));
          return;
        }
        setSnapshot({ key: listKey, data });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setSnapshot({
            key: listKey,
            error: error instanceof Error ? error.message : "Could not load sales.",
          });
      })
      .finally(() => {
        if (!controller.signal.aborted) readPending();
      });
    return () => controller.abort();
  }, [status, page, listKey, readPending]);
  function scopeLabel(scope: SaleScope) {
    return scope.kind === "category"
      ? scope.category
      : (products?.products.find((p) => p.id === scope.productId)?.name ??
          scope.productId);
  }
  function closeEditor() {
    setEditor(null);
    onCloseProduct?.();
    readPending();
  }
  function changed(sale: SaleRecord) {
    closeEditor();
    setStop(null);
    setFeedback(sale.name + " · " + sale.status + " · revision " + sale.revision);
    refresh((n) => n + 1);
    onChanged();
  }
  async function confirmCommand(command: ClientSaleCommand) {
    try {
      changed(await resolveInventoryMutation(actorId, command));
    } catch (error) {
      readPending();
      setStop(null);
      refresh((n) => n + 1);
      setFeedback(
        error instanceof Error ? error.message : "Could not confirm the sale change.",
      );
    }
  }
  const target: EditorTarget | null = productTarget
    ? {
        scope: { kind: "product", productId: productTarget.id },
        label: productTarget.label,
        invoker: productTarget.invoker,
      }
    : editor;
  return (
    <section
      aria-label="Inventory sales"
      className="grid gap-3 border border-zinc-800 bg-zinc-900 p-4 text-white"
    >
      <h2 className="text-xl font-semibold">Inventory sales</h2>
      <div className="flex flex-wrap items-end gap-2">
        <label>
          Discount category scope
          <select
            className="block border border-zinc-600 bg-zinc-950 p-2"
            value={category ?? ""}
            onChange={(e) =>
              setSelection({
                filter: initialCategory,
                category: categoryChoices.find((option) => option === e.target.value),
              })
            }
          >
            <option value="">Choose a category</option>
            {categoryChoices.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <button
          className="admin-button-primary"
          disabled={!category || !!pendingCommand}
          onClick={(e) => {
            if (category)
              setEditor({
                scope: { kind: "category", category },
                label: category,
                invoker: e.currentTarget,
              });
          }}
        >
          Discount category
        </button>
        <label>
          Sale status
          <select
            className="block border border-zinc-600 bg-zinc-950 p-2"
            value={status}
            onChange={(e) => {
              setStatus(statuses.find((s) => s === e.target.value) ?? "all");
              setPage(1);
            }}
          >
            {statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
      </div>
      {feedback && <p role="status">{feedback}</p>}
      {pendingCommand && (
        <div role="status">
          A previous sale request needs confirmation.{" "}
          <ActionButton
            pending={mutation.pending}
            onClick={() => void mutation.run(() => confirmCommand(pendingCommand))}
          >
            Check pending request
          </ActionButton>
        </div>
      )}
      {listError ? (
        <p role="status">
          {listError} <button onClick={() => refresh((n) => n + 1)}>Reload sales</button>
        </p>
      ) : !list ? (
        <p role="status">Loading sales…</p>
      ) : (
        list.sales.length === 0 && <p>No matching sales.</p>
      )}
      {list?.sales.map((sale) => (
        <article
          key={sale.id}
          className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-700 py-2"
        >
          <div>
            <h3>
              {sale.name} · {sale.percentage}%
            </h3>
            <p>
              {sale.status} · {sale.scope.kind} · {scopeLabel(sale.scope)} · revision{" "}
              {sale.revision}
            </p>
            <p className="text-sm">
              {date.format(new Date(sale.startsAt))} Eastern
              {sale.endsAt && " to " + date.format(new Date(sale.endsAt)) + " Eastern"}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {sale.scope.kind === "category" && (
              <button
                className="admin-button-secondary"
                onClick={(e) => setInspect({ sale, invoker: e.currentTarget })}
              >
                Exclusions ({sale.excludedProductIds.length})
              </button>
            )}
            {(sale.status === "active" || sale.status === "scheduled") && (
              <>
                <button
                  className="admin-button-secondary"
                  disabled={!!pendingCommand}
                  onClick={(e) =>
                    setEditor({
                      scope: sale.scope,
                      label: scopeLabel(sale.scope),
                      sale,
                      invoker: e.currentTarget,
                    })
                  }
                >
                  Edit discount
                </button>
                <button
                  className="admin-button-secondary"
                  disabled={!!pendingCommand}
                  onClick={(e) => setStop({ sale, invoker: e.currentTarget })}
                >
                  Stop
                </button>
              </>
            )}
          </div>
        </article>
      ))}
      {list && (page > 1 || page * 25 < list.total) && (
        <div className="flex flex-wrap gap-3">
          <button disabled={page === 1} onClick={() => setPage(page - 1)}>
            Previous sales
          </button>
          <span>
            Page {page} of {Math.ceil(list.total / 25)}
          </span>
          <button disabled={page * 25 >= list.total} onClick={() => setPage(page + 1)}>
            Next sales
          </button>
        </div>
      )}
      {target && (
        <SaleEditor
          {...target}
          actorId={actorId}
          onClose={closeEditor}
          onSaved={changed}
        />
      )}
      {stop && (
        <ModalPortal
          open
          label="Stop discount"
          invoker={stop.invoker}
          onClose={() => {
            if (!mutation.pending) setStop(null);
          }}
          contentClassName="w-[min(26rem,95vw)] bg-zinc-900 p-5 text-white"
        >
          <h2>Stop {stop.sale.name}?</h2>
          <p>Stopping is permanent. Other discounts can still apply.</p>
          <div className="mt-3 flex gap-2">
            <ActionButton
              className="admin-button-primary"
              pending={mutation.pending}
              onClick={() =>
                void mutation.run(() =>
                  confirmCommand({
                    kind: "stop",
                    mutationId: crypto.randomUUID(),
                    saleId: stop.sale.id,
                    expectedRevision: stop.sale.revision,
                  }),
                )
              }
            >
              Stop discount
            </ActionButton>
            <button disabled={mutation.pending} onClick={() => setStop(null)}>
              Cancel
            </button>
          </div>
        </ModalPortal>
      )}
      {inspect && (
        <ModalPortal
          open
          label="Sale exclusions"
          invoker={inspect.invoker}
          onClose={() => setInspect(null)}
          contentClassName="max-h-[85dvh] w-[min(32rem,95vw)] overflow-auto bg-zinc-900 p-5 text-white"
        >
          <h2>{inspect.sale.name} · Exclusions</h2>
          <SelectedExclusions ids={inspect.sale.excludedProductIds} />
          <button
            className="admin-button-secondary mt-3"
            onClick={() => setInspect(null)}
          >
            Close
          </button>
        </ModalPortal>
      )}
    </section>
  );
}
