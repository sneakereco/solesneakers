"use client";

import Image from "next/image";

import { X, Package, Layers, Hash } from "lucide-react";
import { useMemo, useState } from "react";

import { ModalPortal } from "@/components/ui/ModalPortal";
import {
  readStoredLinePrice,
  saleDescription,
} from "@/Modules/Pricing/Source/Features/ResolvePrices/order-pricing";

// --- Types (Same as before) ---
export type AdminOrderItemImage = {
  url?: string | null;
  is_primary?: boolean | null;
  sort_order?: number | null;
};

export type AdminOrderItem = {
  pricing_snapshot?: unknown;
  id: string;
  product_name?: string | null;
  brand?: string | null;
  model?: string | null;
  category?: string | null;
  condition?: string | null;
  variant_sku?: string | null;
  size_label?: string | null;
  quantity?: number | null;
  line_total?: number | null;
  refund_amount?: number | null;
  refunded_at?: string | null;
  unit_cost?: number | null;
  unit_price?: number | null;
  product?: {
    images?: AdminOrderItemImage[] | null;
    brand?: string | null;
    model?: string | null;
    name?: string | null;
    created_at?: string | null;
    category?: string | null;
    description?: string | null;
  } | null;
  variant?: {
    sku?: string | null;
    sale_price_cents?: number | null;
    unit_cost_cents?: number | null;
  } | null;
};

type AdminOrderItemFinancials = {
  quantity: number;
  unitCost: number;
  unitPrice: number;
  unitProfit: number;
};

// --- Helpers ---
const formatMoney = (value: number) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(value);

const formatDateTime = (value?: string | null) => {
  if (!value) {
    return "-";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "-";
  }
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
};

const getTitle = (item: AdminOrderItem) =>
  item.product_name ?? item.product?.name ?? "Item";

export const getOrderItemFinancials = (
  item: AdminOrderItem,
): AdminOrderItemFinancials => {
  const quantity = Math.max(1, Number(item.quantity ?? 0));
  const fallbackUnitPrice =
    quantity > 0 ? Number(item.line_total ?? 0) / quantity : Number(item.line_total ?? 0);
  const unitPrice =
    item.unit_price !== null && item.unit_price !== undefined
      ? Number(item.unit_price)
      : fallbackUnitPrice;

  const unitCost =
    item.unit_cost !== null && item.unit_cost !== undefined
      ? Number(item.unit_cost)
      : item.variant?.unit_cost_cents !== null &&
          item.variant?.unit_cost_cents !== undefined
        ? Number(item.variant.unit_cost_cents) / 100
        : 0;
  const unitProfit = unitPrice - unitCost;

  return { quantity, unitCost, unitPrice, unitProfit };
};

// --- Components ---

const DetailRow = ({
  label,
  value,
  icon: Icon,
  className,
}: {
  label: string;
  value: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  className?: string;
}) => (
  <div className={`flex flex-col gap-0.5 ${className || ""}`}>
    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
      {Icon && <Icon className="h-3 w-3" />}
      {label}
    </div>
    <div className="truncate text-sm font-medium text-zinc-200">{value}</div>
  </div>
);

const StatCard = ({
  label,
  value,
  color = "default",
}: {
  label: string;
  value: string;
  color?: "default" | "green" | "red";
}) => {
  const colorStyles = {
    default: "text-zinc-100",
    green: "text-emerald-400",
    red: "text-rose-400",
  };

  return (
    <div className="flex flex-col rounded border border-zinc-800 bg-zinc-900/40 p-2.5">
      <span className="mb-1 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
        {label}
      </span>
      <span className={`text-base font-semibold ${colorStyles[color]}`}>{value}</span>
    </div>
  );
};

type AdminOrderItemDetailsModalProps = {
  open: boolean;
  invoker?: HTMLElement | null;
  item: AdminOrderItem | null;
  onClose: () => void;
  showProfit?: boolean;
};

export function AdminOrderItemDetailsModal({
  open,
  invoker,
  item,
  onClose,
  showProfit = true,
}: AdminOrderItemDetailsModalProps) {
  const [selectedImageIndex, setSelectedImageIndex] = useState(0);

  const [previousSelection, setPreviousSelection] = useState({ open, item });
  if (previousSelection.open !== open || previousSelection.item !== item) {
    setPreviousSelection({ open, item });
    setSelectedImageIndex(0);
  }

  const images = useMemo(() => {
    const raw = (item?.product?.images ?? []).filter(
      (entry): entry is AdminOrderItemImage => Boolean(entry?.url),
    );
    if (!raw.length) {
      return [{ url: "/images/logo.png", is_primary: true, sort_order: 0 }];
    }
    return [...raw].sort((a, b) => {
      const aPrimary = a.is_primary ? 0 : 1;
      const bPrimary = b.is_primary ? 0 : 1;
      if (aPrimary !== bPrimary) {
        return aPrimary - bPrimary;
      }
      return Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0);
    });
  }, [item]);

  if (!item) {
    return null;
  }

  const productTitle = getTitle(item);
  const historicalSale = saleDescription(readStoredLinePrice(item));
  const financials = getOrderItemFinancials(item);
  const formattedUnitProfit = formatMoney(Math.abs(financials.unitProfit));
  const profitColor = financials.unitProfit >= 0 ? "green" : "red";
  const profitPrefix = financials.unitProfit >= 0 ? "+" : "-";
  const selectedImage = images[selectedImageIndex]?.url || "/images/logo.png";

  return (
    <ModalPortal
      open={open}
      onClose={onClose}
      label={productTitle}
      invoker={invoker}
      zIndexClassName="z-[10000]"
    >
      <div className="flex max-h-[80vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950 shadow-2xl">
        {/* --- Header (Fixed) --- */}
        <div className="flex flex-shrink-0 items-start justify-between border-b border-zinc-800 bg-zinc-950 px-5 py-4">
          <div className="min-w-0 pr-4">
            <h2 className="truncate text-lg font-bold text-white">{productTitle}</h2>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-zinc-500">SKU:</span>
                {/* UPDATED: Removed border/bg box styles */}
                <span className="font-mono text-zinc-300">
                  {item.variant_sku?.trim() || item.variant?.sku?.trim() || "N/A"}
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="font-semibold text-zinc-500">Created:</span>
                <span className="text-zinc-300">
                  {formatDateTime(item.product?.created_at)}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close item details"
            onClick={onClose}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded text-zinc-500 transition-colors hover:bg-zinc-900 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* --- Content Scroll Area --- */}
        <div className="scrollbar-thin scrollbar-thumb-zinc-800 flex-1 overflow-y-auto p-5">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            {/* --- Left Side: Gallery --- */}
            <div className="flex flex-col gap-3">
              <div className="relative flex w-full items-center justify-center overflow-hidden rounded border border-zinc-800 bg-zinc-900/50">
                <Image
                  unoptimized
                  width={400}
                  height={400}
                  src={selectedImage}
                  alt="Product Main"
                  className="h-48 w-full object-contain p-2 md:h-[300px]"
                />
              </div>

              {/* Thumbnails */}
              {images.length > 1 && (
                <div className="scrollbar-thin scrollbar-thumb-zinc-800 flex gap-2 overflow-x-auto pb-1">
                  {images.map((img, idx) => (
                    <button
                      key={idx}
                      onClick={() => setSelectedImageIndex(idx)}
                      className={`relative h-12 w-12 flex-shrink-0 overflow-hidden rounded border bg-black transition-all ${
                        selectedImageIndex === idx
                          ? "border-white ring-1 ring-white"
                          : "border-zinc-800 opacity-60 hover:opacity-100"
                      }`}
                    >
                      <Image
                        unoptimized
                        width={400}
                        height={400}
                        src={img.url || ""}
                        className="h-full w-full object-cover"
                        alt="thumb"
                      />
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* --- Right Side: Details --- */}
            <div className="flex flex-col gap-6">
              {/* Stats Grid */}
              <div className="grid grid-cols-2 gap-2">
                <StatCard label="Bought" value={formatMoney(financials.unitCost)} />
                <StatCard
                  label="Net unit price"
                  value={formatMoney(financials.unitPrice)}
                />
                {historicalSale && (
                  <p className="col-span-full text-sm text-zinc-400">{historicalSale}</p>
                )}
                <StatCard label="Quantity" value={financials.quantity.toString()} />
                {showProfit && (
                  <StatCard
                    label="Profit"
                    value={`${profitPrefix}${formattedUnitProfit}`}
                    color={profitColor}
                  />
                )}
              </div>

              {/* Attributes */}
              <div className="rounded border border-zinc-800 bg-zinc-900/20 p-4">
                <div className="grid grid-cols-2 gap-x-2 gap-y-4">
                  <DetailRow
                    label="Brand"
                    value={item.brand || item.product?.brand || "-"}
                    icon={Package}
                  />
                  <DetailRow
                    label="Category"
                    value={item.category || item.product?.category || "-"}
                    icon={Layers}
                  />
                  <DetailRow
                    label="Model"
                    value={item.model || item.product?.model || "-"}
                  />
                  <DetailRow label="Size" value={item.size_label || "N/A"} icon={Hash} />
                </div>
              </div>

              {/* Description */}
              <div>
                <h4 className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500">
                  Description
                </h4>
                <div className="max-h-32 overflow-y-auto rounded border border-zinc-800 bg-zinc-900/20 p-3 text-xs leading-relaxed text-zinc-400">
                  {item.product?.description ? (
                    <p className="whitespace-pre-wrap">{item.product.description}</p>
                  ) : (
                    <p className="italic opacity-50">No description.</p>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
