"use client";

import { useEffect, useRef, useState } from "react";
import { ModalPortal } from "@/components/ui/ModalPortal";
import { ActionButton } from "@/components/ui/ActionButton";
import { useAsyncAction } from "@/components/ui/useAsyncAction";
import { parseEasternSchedule } from "./schedule";
import {
  saleDraftSchema,
  type SaleDraft,
  type SalePreview,
  type SaleRecord,
  type SaleScope,
} from "./sale-contract";
import {
  previewInventorySale,
  readInventorySale,
  resolveInventoryMutation,
  SaleRequestError,
  type ClientSaleCommand,
} from "./sale-client";
import { useInventoryDiscountPrices } from "./useInventoryDiscountPrices";
import { SaleExclusions } from "./SaleExclusions";

const fieldClass = "mt-1 block w-full border border-zinc-600 bg-zinc-950 p-2 text-white";
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const eastern = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
function wallTime(timestamp?: string | null) {
  return timestamp ? eastern.format(new Date(timestamp)).replace(" ", "T") : "";
}
function instant(value: string, original?: string | null) {
  if (original && wallTime(original) === value) return original;
  if (!value) return null;
  const parsed = parseEasternSchedule(value);
  if (!parsed.ok)
    throw new Error(
      "Choose a valid Eastern time outside a skipped or repeated daylight-saving hour.",
    );
  return parsed.iso;
}

export function SaleEditor({
  scope,
  label,
  actorId,
  sale,
  invoker,
  onClose,
  onSaved,
}: {
  scope: SaleScope;
  label: string;
  actorId: string;
  sale?: SaleRecord;
  invoker: HTMLElement | null;
  onClose(): void;
  onSaved(sale: SaleRecord): void;
}) {
  const [name, setName] = useState(sale?.name ?? "");
  const [percent, setPercent] = useState(String(sale?.percentage ?? ""));
  const [start, setStart] = useState(wallTime(sale?.startsAt));
  const [end, setEnd] = useState(wallTime(sale?.endsAt));
  const [excluded, setExcluded] = useState(sale?.excludedProductIds ?? []);
  const [base, setBase] = useState(sale);
  const [refreshNeeded, setRefreshNeeded] = useState(false);
  const [latest, setLatest] = useState<SaleRecord | null>(null);
  const [preview, setPreview] = useState<{
    draft: SaleDraft;
    result: SalePreview;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [uncertain, setUncertain] = useState<ClientSaleCommand | null>(null);
  const catalog = useInventoryDiscountPrices(
    scope.kind === "product"
      ? [scope.productId]
      : (preview?.result.products.map((product) => product.productId) ?? []),
  );
  const sizeLabels = new Map(
    catalog?.products.flatMap((product) =>
      product.sizes.map((size) => [size.price.variantId, size.size] as const),
    ),
  );
  const product = scope.kind === "product" ? catalog?.products[0] : undefined;
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const { run, pending } = useAsyncAction();
  function draft() {
    const parsed = saleDraftSchema.safeParse({
      name,
      scope,
      percentage: Number(percent),
      startsAt: instant(start, base?.startsAt),
      endsAt: instant(end, base?.endsAt),
      excludedProductIds: excluded,
    });
    if (!parsed.success)
      throw new Error(parsed.error.issues[0]?.message ?? "Check the discount fields.");
    return parsed.data;
  }
  async function showPreview(page = 1) {
    const signal = lifetime.current?.signal;
    setMessage("");
    try {
      const proposed = draft();
      const result = await previewInventorySale(proposed, page, base, signal);
      if (!signal?.aborted) setPreview({ draft: proposed, result });
    } catch (error) {
      if (signal?.aborted) return;
      setPreview(null);
      if (error instanceof SaleRequestError && error.code === "sale_revision_changed")
        setRefreshNeeded(true);
      setMessage(error instanceof Error ? error.message : "Could not preview discount.");
    }
  }
  async function save() {
    if (!preview && !uncertain) return;
    const command: ClientSaleCommand = uncertain ?? {
      kind: "save",
      mutationId: crypto.randomUUID(),
      expectedPricingRevision: preview!.result.pricingRevision,
      draft: preview!.draft,
      ...(base ? { saleId: base.id, expectedRevision: base.revision } : {}),
    };
    const signal = lifetime.current?.signal;
    try {
      const result = await resolveInventoryMutation(actorId, command, signal);
      if (!signal?.aborted) onSaved(result);
    } catch (error) {
      if (signal?.aborted) return;
      if (error instanceof SaleRequestError && [404, 409, 422].includes(error.status)) {
        setUncertain(null);
        setPreview(null);
        if (error.code === "sale_revision_changed") setRefreshNeeded(true);
        setMessage(error.message);
      } else {
        setUncertain(command);
        setMessage(
          "Save result unknown. Check the original request before making further changes.",
        );
      }
    }
  }
  async function refreshSale() {
    if (!base) return;
    const signal = lifetime.current?.signal;
    try {
      const current = await readInventorySale(base.id, signal);
      if (!signal?.aborted) setLatest(current);
    } catch (error) {
      if (!signal?.aborted)
        setMessage(
          error instanceof Error ? error.message : "Could not reload this sale.",
        );
    }
  }
  function acceptLatest(current: SaleRecord) {
    if (!base) return;
    if (name === base.name) setName(current.name);
    if (percent === String(base.percentage)) setPercent(String(current.percentage));
    if (start === wallTime(base.startsAt)) setStart(wallTime(current.startsAt));
    if (end === wallTime(base.endsAt)) setEnd(wallTime(current.endsAt));
    const removed = new Set(
      base.excludedProductIds.filter((id) => !excluded.includes(id)),
    );
    setExcluded([
      ...new Set([
        ...current.excludedProductIds.filter((id) => !removed.has(id)),
        ...excluded.filter((id) => !base.excludedProductIds.includes(id)),
      ]),
    ]);
    setBase(current);
    setLatest(null);
    setRefreshNeeded(false);
    setPreview(null);
    setMessage("Latest revision loaded. Review your draft and preview again.");
  }
  const data = preview?.result;
  return (
    <ModalPortal
      open
      invoker={invoker}
      onClose={() => {
        if (!pending) onClose();
      }}
      label="Inventory discount"
      backdropClassName="bg-black/75"
      contentClassName="max-h-[90dvh] w-[min(44rem,calc(100vw-2rem))] overflow-y-auto bg-zinc-900 p-5 text-white"
    >
      <h2 className="mb-4 text-xl font-semibold">
        {sale ? "Edit discount" : "New discount"} · {product?.name ?? label}
      </h2>
      {scope.kind === "category" && (
        <p>
          Applies to all {scope.category} across inventory, except selected exclusions.
        </p>
      )}
      {base && <p>Sale revision {base.revision}</p>}
      {scope.kind === "product" && (
        <section aria-label="Current size prices" className="mb-3">
          {catalog?.error || (!catalog && "Loading size prices…")}
          {product?.sizes.map(({ size, price, winningScope }) => (
            <p key={price.variantId}>
              {size} · Regular {currency.format(price.regularUnitCents / 100)} · Current{" "}
              {currency.format(price.unitPriceCents / 100)}{" "}
              {price.appliedSale &&
                " · " + winningScope + " discount · " + price.appliedSale.name}
            </p>
          ))}
        </section>
      )}
      <fieldset
        disabled={pending || Boolean(uncertain)}
        className="grid gap-3"
        onChange={() => {
          setPreview(null);
          setMessage("");
        }}
      >
        <label>
          Name
          <input
            className={fieldClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label>
          Discount (%)
          <input
            className={fieldClass}
            type="number"
            min="1"
            max="99"
            step="1"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
          />
        </label>
        <label>
          Starts (Eastern, blank for now)
          <input
            className={fieldClass}
            type="datetime-local"
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
        </label>
        <label>
          Ends (Eastern, optional)
          <input
            className={fieldClass}
            type="datetime-local"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
      </fieldset>
      {scope.kind === "category" && (
        <SaleExclusions
          category={scope.category}
          excluded={excluded}
          disabled={pending || Boolean(uncertain)}
          onChange={(ids) => {
            setExcluded(ids);
            setPreview(null);
            setMessage("");
          }}
        />
      )}
      {message && (
        <p role="status" className="my-3">
          {message}
        </p>
      )}
      {refreshNeeded && (
        <section aria-label="Concurrent sale change" className="my-3 grid gap-2">
          <button
            className="admin-button-secondary"
            disabled={pending}
            onClick={() => void run(refreshSale)}
          >
            Load latest sale
          </button>
          {latest && (
            <>
              <p>
                Revision {latest.revision} · {latest.name} · {latest.percentage}% ·{" "}
                {latest.status} · {latest.excludedProductIds.length} exclusions
              </p>
              {(latest.status === "active" || latest.status === "scheduled") &&
              JSON.stringify(latest.scope) === JSON.stringify(scope) ? (
                <button
                  className="admin-button-secondary"
                  onClick={() => acceptLatest(latest)}
                >
                  Keep my edits on latest revision
                </button>
              ) : (
                <p>
                  This sale changed scope or ended. Close this editor to view it in
                  Inventory sales.
                </p>
              )}
            </>
          )}
        </section>
      )}
      {data && (
        <section aria-label="Discount preview" className="mt-4 grid gap-2">
          <p>
            {data.membershipProductCount} products in scope ·{" "}
            {data.purchasableProductCount} purchasable · {data.excludedProductCount}{" "}
            excluded
          </p>
          <p>
            {data.discountedVariantCount} variants save with this discount ·{" "}
            {data.betterSaleVariantCount} retain a better sale
          </p>
          <p>
            Pricing revision {data.pricingRevision} · Preview at{" "}
            {eastern.format(new Date(data.evaluatedAt))} Eastern
          </p>
          {data.products.map((p) => (
            <div key={p.productId} className="border-t border-zinc-700 py-2">
              <strong>{p.name}</strong>
              {p.excluded && <span> · Excluded</span>}
              {p.after.map((row) => (
                <p key={row.variantId}>
                  {sizeLabels.get(row.variantId) ?? row.variantId} · Regular{" "}
                  {currency.format(row.regularUnitCents / 100)} · Before{" "}
                  {currency.format(
                    (p.before.find((v) => v.variantId === row.variantId)
                      ?.unitPriceCents ?? row.regularUnitCents) / 100,
                  )}{" "}
                  · Proposed {currency.format(row.unitPriceCents / 100)}{" "}
                  {row.appliedSale && " · " + row.appliedSale.name}
                </p>
              ))}
            </div>
          ))}
          <div className="flex gap-3">
            {data.page > 1 && (
              <button
                disabled={pending || Boolean(uncertain)}
                onClick={() => void run(() => showPreview(data.page - 1))}
              >
                Previous
              </button>
            )}
            {data.page * data.limit < data.total && (
              <button
                disabled={pending || Boolean(uncertain)}
                onClick={() => void run(() => showPreview(data.page + 1))}
              >
                Next
              </button>
            )}
          </div>
        </section>
      )}
      <div className="mt-5 flex flex-wrap gap-3">
        <button
          className="admin-button-secondary"
          disabled={pending || refreshNeeded || Boolean(uncertain)}
          onClick={() => void run(() => showPreview())}
        >
          Preview discount
        </button>
        <ActionButton
          className="admin-button-primary"
          disabled={!preview && !uncertain}
          pending={pending}
          onClick={() => void run(save)}
        >
          {uncertain ? "Check save" : "Save discount"}
        </ActionButton>
        <button className="admin-button-secondary" disabled={pending} onClick={onClose}>
          Close
        </button>
      </div>
    </ModalPortal>
  );
}
