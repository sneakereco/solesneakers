"use client";
import { useRouter } from "next/navigation";
import { useCallback, useState, useTransition } from "react";
import { usePriceRefresh } from "@/Modules/Pricing/Source/Features/ResolvePrices/use-live-prices";
import type { PriceBatch } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import type { StorefrontProduct } from "@/types/domain/product";
import { DiscoveryInsertion } from "@/Modules/SpecialtyProducts/Source/Features/Discovery/DiscoveryInsertion";

import { ProductCard } from "./ProductCard";
import { productGridClassName } from "./StoreSkeletons";

interface ProductGridProps {
  products: StorefrontProduct[];
  priceBatch?: PriceBatch;
  storeHref?: string;
  view?: "grid" | "list";
  allowSpecialty?: boolean;
}

const PRIORITY_CARDS_COUNT = 4;

export function ProductGrid(props: ProductGridProps) {
  return props.priceBatch ? <LiveGrid {...props} /> : <GridContent {...props} />;
}
function LiveGrid(props: ProductGridProps) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [requestedAt, setRequestedAt] = useState(0);
  const [requested, setRequested] = useState<PriceBatch>();
  const stale = requested === props.priceBatch;
  const refresh = useCallback(() => {
    setRequestedAt(performance.now());
    setRequested(props.priceBatch);
    startTransition(() => router.refresh());
  }, [router, props.priceBatch]);
  usePriceRefresh(props.priceBatch, refresh, !pending, !stale, requestedAt);
  return (
    <>
      {stale &&
        (pending ? (
          <p role="status">Updating prices…</p>
        ) : (
          <p role="alert">
            Current prices are unavailable.{" "}
            <button type="button" onClick={refresh}>
              Retry prices
            </button>
          </p>
        ))}
      <GridContent
        {...props}
        products={
          stale ? props.products.map((p) => ({ ...p, pricing: null })) : props.products
        }
      />
    </>
  );
}

function GridContent({
  products,
  storeHref,
  view = "grid",
  allowSpecialty = false,
}: ProductGridProps) {
  if (products.length === 0) {
    return (
      <div className="py-24 text-center">
        <h2 className="text-xl font-medium uppercase text-zinc-800">No products found</h2>
        <p className="mt-3 text-sm text-zinc-500">
          Try removing a filter or searching for something else.
        </p>
      </div>
    );
  }

  return (
    <div
      className={view === "list" ? "w-full" : productGridClassName}
      data-testid="product-grid"
      data-view={view}
    >
      <DiscoveryInsertion
        allowed={allowSpecialty}
        view={view}
        items={products.map((product, index) => ({
          id: product.id,
          node: (
            <ProductCard
              key={product.id}
              product={product}
              storeHref={storeHref}
              priority={index < PRIORITY_CARDS_COUNT}
              view={view}
            />
          ),
        }))}
      />
    </div>
  );
}
