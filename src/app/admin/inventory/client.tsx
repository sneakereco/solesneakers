"use client";
import { findInventoryProduct } from "./find-inventory-product";
import { adminCommand } from "@/components/admin/admin-command";

import { useAsyncAction } from "@/components/ui/useAsyncAction";
import { ActionButton } from "@/components/ui/ActionButton";
import { withRequestDeadline } from "@/lib/http/request-deadline";

import { useState, useTransition } from "react";
import Image from "next/image";
import { FeedbackLink as Link } from "@/components/ui/FeedbackLink";
import { useRouter } from "next/navigation";
import { Archive, Download, Plus, RotateCcw, Trash2 } from "lucide-react";

import { AdminPage, AdminPageHeader } from "@/components/admin/AdminPage";
import { AdminSearchField } from "@/components/admin/AdminSearchField";
import type { Category, Condition, ProductWithDetails } from "@/types/domain/product";
import {
  SalesPanel,
  type InventoryDiscountTarget,
} from "@/Modules/Pricing/Source/Features/ManageSales/SalesPanel";
import { useInventoryDiscountPrices } from "@/Modules/Pricing/Source/Features/ManageSales/useInventoryDiscountPrices";

type StockStatus = "in_stock" | "archived";

type InventoryClientProps = {
  actorId: string;
  initialProducts: ProductWithDetails[];
  initialTotal: number;
  initialSkuTotal: number;
  initialInventoryUnitTotal: number;
  initialFilters: {
    q?: string;
    category?: Category | "all";
    condition?: Condition | "all";
    stockStatus?: StockStatus;
    page?: number;
  };
};

const PAGE_SIZE = 100;
const categories = [
  "all",
  "sneakers",
  "clothing",
  "accessories",
  "electronics",
  "specialty",
] as const;
const conditions = ["all", "new", "used"] as const;

function titleCase(value: string) {
  return value
    .replaceAll("_", " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

export function InventoryClient({
  actorId,
  initialProducts,
  initialTotal,
  initialSkuTotal,
  initialInventoryUnitTotal,
  initialFilters,
}: InventoryClientProps) {
  const mutation = useAsyncAction();
  const exporting = useAsyncAction();
  const [navigating, startTransition] = useTransition();
  const router = useRouter();
  const [query, setQuery] = useState(initialFilters.q ?? "");
  const [category, setCategory] = useState<Category | "all">(
    initialFilters.category ?? "all",
  );
  const [condition, setCondition] = useState<Condition | "all">(
    initialFilters.condition ?? "all",
  );
  const [stockStatus, setStockStatus] = useState<StockStatus>(
    initialFilters.stockStatus ?? "in_stock",
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [discountProduct, setDiscountProduct] = useState<InventoryDiscountTarget | null>(
    null,
  );
  const [priceRefresh, refreshPrices] = useState(0);
  const priceSnapshot = useInventoryDiscountPrices(
    initialProducts.filter((p) => p.category !== "specialty").map((p) => p.id),
    priceRefresh,
  );
  const pricesByProduct = new Map(
    priceSnapshot?.products.map((product) => [product.id, product]),
  );

  const page = initialFilters.page ?? 1;
  const totalPages = Math.max(1, Math.ceil(initialTotal / PAGE_SIZE));

  const navigate = (nextPage = 1) => {
    const params = new URLSearchParams();
    if (query.trim()) {
      params.set("q", query.trim());
    }
    if (category !== "all") {
      params.set("category", category);
    }
    if (condition !== "all") {
      params.set("condition", condition);
    }
    params.set("stockStatus", stockStatus);
    if (nextPage > 1) {
      params.set("page", String(nextPage));
    }
    startTransition(() => router.push(`/admin/inventory?${params.toString()}`));
  };

  const [unconfirmedDelete, setUnconfirmedDelete] = useState<ProductWithDetails | null>(
    null,
  );
  const checkDeletedProduct = async (product: ProductWithDetails) => {
    setMessage("Checking inventory…");
    try {
      const row = await findInventoryProduct({ exactId: product.id });
      setMessage(
        row?.archived_at
          ? `${product.name} is archived in inventory.`
          : row
            ? `${product.name} is still in inventory.`
            : "The product was not found in refreshed inventory.",
      );
      setUnconfirmedDelete(null);
      startTransition(() => router.refresh());
    } catch {
      setMessage("The delete result is unconfirmed. Check inventory again.");
    }
  };
  const runAction = async (
    product: ProductWithDetails,
    action: "archive" | "restore" | "delete",
  ) => {
    if (action === "delete" && !window.confirm(`Permanently delete ${product.name}?`)) {
      return;
    }
    setBusyId(product.id);
    setMessage(`Updating ${product.name}…`);
    try {
      const endpoint =
        action === "delete"
          ? `/api/admin/products/${product.id}`
          : `/api/admin/products/${product.id}?action=${action}`;
      const { response, data } = await adminCommand<{
        error?: string;
        archived?: boolean;
        success?: boolean;
      }>(endpoint, {
        method: action === "delete" ? "DELETE" : "PATCH",
      });
      if (
        action === "delete" &&
        (response.status >= 500 ||
          (response.ok && (data?.success !== true || typeof data.archived !== "boolean")))
      ) {
        setUnconfirmedDelete(product);
        await checkDeletedProduct(product);
        return;
      }
      if (!response.ok) {
        setMessage(data?.error ?? `Failed to ${action} product`);
        return;
      }
      setMessage(
        `${product.name} ${action === "delete" ? (data?.archived ? "archived" : "deleted") : `${action}d`}.`,
      );
      startTransition(() => router.refresh());
    } catch (error) {
      if (action === "delete") {
        setUnconfirmedDelete(product);
        await checkDeletedProduct(product);
        return;
      }
      setMessage(error instanceof Error ? error.message : "Inventory action failed.");
    } finally {
      setBusyId(null);
    }
  };

  const getExportHref = () => {
    const params = new URLSearchParams();
    if (query.trim()) {
      params.set("q", query.trim());
    }
    if (category !== "all") {
      params.set("category", category);
    }
    if (condition !== "all") {
      params.set("condition", condition);
    }
    params.set("stockStatus", stockStatus);
    return `/api/admin/products/export?${params.toString()}`;
  };

  const exportInventory = async () => {
    setMessage("Preparing inventory download…");
    try {
      const { blob, filename } = await withRequestDeadline(async (signal) => {
        const response = await fetch(getExportHref(), { signal });
        if (!response.ok || !response.headers.get("Content-Type")?.includes("text/csv"))
          throw new Error("Export unavailable");
        return {
          blob: await response.blob(),
          filename:
            response.headers
              .get("Content-Disposition")
              ?.match(/filename="([^"]+)"/)?.[1] ?? "inventory.csv",
        };
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      anchor.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Inventory download started.");
    } catch {
      setMessage("Unable to export inventory. Try Export again.");
    }
  };
  return (
    <AdminPage>
      <AdminPageHeader
        eyebrow="Catalog"
        title="Inventory"
        description="Manage website products, variants, and available stock."
        actions={
          <>
            <ActionButton
              type="button"
              pending={exporting.pending}
              className="admin-button-secondary"
              onClick={() => void exporting.run(exportInventory)}
            >
              <Download className="h-4 w-4" /> Export
            </ActionButton>
            <Link href="/admin/inventory/create" className="admin-button-primary">
              <Plus className="h-4 w-4" /> Add product
            </Link>
          </>
        }
      />

      <div data-admin-metrics className="grid gap-3 sm:grid-cols-3">
        <Metric label="Products" value={initialTotal} />
        <Metric label="SKUs" value={initialSkuTotal} />
        <Metric label="Inventory units" value={initialInventoryUnitTotal} />
      </div>

      <form
        data-admin-toolbar
        onSubmit={(event) => {
          event.preventDefault();
          navigate();
        }}
        className="grid gap-3 border border-zinc-800 bg-zinc-900 p-4 md:grid-cols-[minmax(220px,1fr)_180px_160px_160px_auto]"
      >
        <AdminSearchField
          value={query}
          onChange={setQuery}
          placeholder="Search name or SKU"
          label="Search inventory"
        />
        <FilterSelect
          value={category}
          onChange={(value) => setCategory(value as Category | "all")}
          label="Category"
          options={categories}
        />
        <FilterSelect
          value={condition}
          onChange={(value) => setCondition(value as Condition | "all")}
          label="Condition"
          options={conditions}
        />
        <FilterSelect
          value={stockStatus}
          onChange={(value) => setStockStatus(value as StockStatus)}
          label="Status"
          options={["in_stock", "archived"]}
        />
        <button
          type="submit"
          className="h-10 bg-white px-5 text-sm font-semibold text-black hover:bg-zinc-200"
        >
          Apply
        </button>
      </form>
      <SalesPanel
        actorId={actorId}
        initialCategory={category}
        productTarget={discountProduct}
        onCloseProduct={() => setDiscountProduct(null)}
        onChanged={() => {
          refreshPrices((n) => n + 1);
          startTransition(() => router.refresh());
        }}
      />
      {priceSnapshot?.error && (
        <p role="status">
          {priceSnapshot.error}{" "}
          <button type="button" onClick={() => refreshPrices((n) => n + 1)}>
            Retry prices
          </button>
        </p>
      )}

      {navigating && <p role="status">Updating inventory…</p>}
      {unconfirmedDelete && (
        <ActionButton
          type="button"
          pending={mutation.pending}
          pendingLabel="Checking…"
          onClick={() => void mutation.run(() => checkDeletedProduct(unconfirmedDelete))}
        >
          Check inventory
        </ActionButton>
      )}
      {message && (
        <div
          role="status"
          className="border border-zinc-700 bg-zinc-900 px-4 py-3 text-sm text-zinc-200"
        >
          {message}
        </div>
      )}

      <div className="overflow-hidden border border-zinc-800 bg-zinc-900">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-sm">
            <thead className="border-b border-zinc-800 text-xs uppercase tracking-wide text-zinc-500">
              <tr>
                <th className="px-4 py-3">Product</th>
                <th className="px-4 py-3">Category</th>
                <th className="px-4 py-3">Condition</th>
                <th className="px-4 py-3">SKUs</th>
                <th className="px-4 py-3">Stock</th>
                <th className="px-4 py-3">Price</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800">
              {initialProducts.map((product) => {
                const primaryImage =
                  product.images.find((image) => image.is_primary) ?? product.images[0];
                const stock = product.variants.reduce(
                  (sum, variant) => sum + variant.stock,
                  0,
                );
                const prices = product.variants.map(
                  (variant) => variant.sale_price_cents,
                );
                const minimumPrice = prices.length ? Math.min(...prices) : 0;
                const sizePrices = pricesByProduct.get(product.id)?.sizes;
                const lowest = sizePrices?.reduce(
                  (best, size) =>
                    size.price.unitPriceCents < best.price.unitPriceCents ? size : best,
                  sizePrices[0],
                );
                const busy = busyId === product.id;
                return (
                  <tr key={product.id} className="text-zinc-200">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="relative h-14 w-14 flex-none overflow-hidden bg-zinc-800">
                          {primaryImage?.url ? (
                            <Image
                              src={primaryImage.url}
                              alt=""
                              fill
                              sizes="56px"
                              className="object-cover"
                            />
                          ) : null}
                        </div>
                        <div>
                          <div className="max-w-xs font-medium text-white">
                            {product.name}
                          </div>
                          <div className="mt-1 text-xs text-zinc-500">
                            {product.variants[0]?.sku ?? "No SKU"}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 capitalize text-zinc-400">
                      {product.category}
                    </td>
                    <td className="px-4 py-3 capitalize text-zinc-400">
                      {product.condition}
                    </td>
                    <td className="px-4 py-3">{product.variants.length}</td>
                    <td className="px-4 py-3">{stock}</td>
                    <td className="px-4 py-3">
                      {lowest && sizePrices ? (
                        <details>
                          <summary>
                            From ${(lowest.price.unitPriceCents / 100).toFixed(2)}
                            {lowest.winningScope &&
                              " · " + lowest.winningScope + " discount"}
                          </summary>
                          {sizePrices.map(({ size, price, winningScope }) => (
                            <p className="whitespace-nowrap" key={price.variantId}>
                              {size} · ${(price.unitPriceCents / 100).toFixed(2)}{" "}
                              {price.appliedSale && (
                                <>
                                  · Regular ${(price.regularUnitCents / 100).toFixed(2)} ·{" "}
                                  {winningScope} discount · {price.appliedSale.name}
                                </>
                              )}
                            </p>
                          ))}
                        </details>
                      ) : (
                        <>Regular ${(minimumPrice / 100).toFixed(2)}</>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex justify-end gap-2">
                        {!product.archived_at && product.category !== "specialty" && (
                          <button
                            type="button"
                            className="border border-zinc-700 px-3 py-2 text-xs hover:bg-zinc-800"
                            onClick={(e) =>
                              setDiscountProduct({
                                id: product.id,
                                label: product.name,
                                invoker: e.currentTarget,
                              })
                            }
                          >
                            Discount
                          </button>
                        )}
                        <Link
                          href={`/admin/inventory/${product.id}/edit`}
                          className="border border-zinc-700 px-3 py-2 text-xs hover:bg-zinc-800"
                        >
                          {product.archived_at ? "View" : "Edit"}
                        </Link>
                        {product.archived_at ? (
                          <button
                            type="button"
                            disabled={
                              mutation.pending || navigating || !!unconfirmedDelete
                            }
                            aria-busy={busy}
                            onClick={() =>
                              void mutation.run(() => runAction(product, "restore"))
                            }
                            className="min-h-10 min-w-10 border border-zinc-700 p-2 hover:bg-zinc-800 disabled:opacity-50"
                            aria-label="Restore product"
                          >
                            <RotateCcw className="h-4 w-4" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={
                              mutation.pending || navigating || !!unconfirmedDelete
                            }
                            aria-busy={busy}
                            onClick={() =>
                              void mutation.run(() => runAction(product, "archive"))
                            }
                            className="min-h-10 min-w-10 border border-zinc-700 p-2 hover:bg-zinc-800 disabled:opacity-50"
                            aria-label="Archive product"
                          >
                            <Archive className="h-4 w-4" />
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={mutation.pending || navigating || !!unconfirmedDelete}
                          aria-busy={busy}
                          onClick={() =>
                            void mutation.run(() => runAction(product, "delete"))
                          }
                          className="min-h-10 min-w-10 border border-red-900/60 p-2 text-red-400 hover:bg-red-950/40 disabled:opacity-50"
                          aria-label="Delete product"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {initialProducts.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-16 text-center text-zinc-500">
                    No products match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="flex items-center justify-between text-sm text-zinc-400">
        <span>
          Page {page} of {totalPages}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => navigate(page - 1)}
            className="border border-zinc-700 px-4 py-2 disabled:opacity-40"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={page >= totalPages}
            onClick={() => navigate(page + 1)}
            className="border border-zinc-700 px-4 py-2 disabled:opacity-40"
          >
            Next
          </button>
        </div>
      </div>
    </AdminPage>
  );
}

function Metric({ label, value }: { label: string; value: number }) {
  return (
    <div className="border border-zinc-800 bg-zinc-900 p-4">
      <div className="text-xs uppercase tracking-wide text-zinc-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-white">{value}</div>
    </div>
  );
}

function FilterSelect({
  value,
  onChange,
  label,
  options,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  options: readonly string[];
}) {
  return (
    <label>
      <span className="sr-only">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="h-10 w-full rounded-md border border-zinc-300 bg-white px-3 text-sm text-zinc-900 outline-none focus:border-black"
      >
        {options.map((option) => (
          <option key={option} value={option} className="bg-white text-zinc-900">
            {option === "all" ? `All ${label.toLowerCase()}s` : titleCase(option)}
          </option>
        ))}
      </select>
    </label>
  );
}
