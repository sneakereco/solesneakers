"use client";

import { requestValidation } from "@/Modules/Cart/Source/Features/ValidateBasket/request-validation";
import { samePricing } from "@/Modules/Cart/Source/Features/ValidateBasket/reconcile-validation";
import { needsBasketReview } from "@/Modules/Cart/Source/Contracts/Basket";
import { minimumProductPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-summary";
import { ActionButton } from "@/components/ui/ActionButton";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ProductImage } from "./ProductImage";
import { FeedbackLink } from "@/components/ui/FeedbackLink";
import { ChevronDown } from "lucide-react";

import { useCart } from "@/components/cart/CartProvider";
import { Toast } from "@/components/ui/Toast";
import { useViewGrant } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/view-grant";
import {
  captureProductViewed,
  captureStockoutView,
  captureVariantSelection,
} from "@/Modules/Analytics/Source/Features/VisitorMeasurement/triggers";
import { ProductPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/ProductPrice";
import { useLivePrices } from "@/Modules/Pricing/Source/Features/ResolvePrices/use-live-prices";
import type { PriceBatch } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import type { StorefrontProductDescription } from "@/types/domain/product";

import { SpecialtyProductCard } from "@/Modules/SpecialtyProducts/Source/Features/Discovery/SpecialtyProductCard";

interface ProductDetailProps {
  product: StorefrontProductDescription;
  priceBatch?: PriceBatch | null;
  availableVariantIds?: string[];
}

type AddStatus = "checking" | "success" | "error";

const getConditionLabel = (condition: string) => {
  if (condition === "used") {
    return "Pre-owned";
  }

  return condition.charAt(0).toUpperCase() + condition.slice(1);
};

export function ProductDetail({
  product,
  priceBatch,
  availableVariantIds,
}: ProductDetailProps) {
  if (product.category === "specialty")
    return (
      <SpecialtyProductCard
        product={{
          id: product.id,
          name: product.name,
          description: product.description,
          imageUrl:
            (product.images.find((image) => image.is_primary) ?? product.images[0])
              ?.url ?? null,
          claimable: product.variants.some((variant) => (variant.stock ?? 0) > 0),
        }}
      />
    );
  return (
    <OrdinaryProductDetail
      key={product.id}
      product={product}
      priceBatch={priceBatch}
      availableVariantIds={availableVariantIds}
    />
  );
}

function OrdinaryProductDetail({
  product,
  priceBatch,
  availableVariantIds,
}: ProductDetailProps) {
  const { addItem, items, isReady, validationStatus, retryValidation } = useCart();
  const live = useLivePrices(
    { productIds: [product.id] },
    priceBatch ?? null,
    product.id,
  );
  const cartUnavailable = !isReady && validationStatus === "error";
  const grant = useViewGrant();
  const viewedProductId = useRef<string | null>(null);
  const availableIds = new Set(
    live.availableVariantIds ??
      availableVariantIds ??
      product.variants.filter((v) => (v.stock ?? 0) > 0).map((v) => v.id),
  );
  const { pricing: minimum } = minimumProductPrice(
    live.batch?.prices.filter((row) => availableIds.has(row.variantId)) ?? [],
  );
  const initialVariant =
    product.variants.find((v) => v.id === minimum?.variantId) ??
    product.variants.find((v) => availableIds.has(v.id)) ??
    product.variants[0];
  const initialImageIndex = Math.max(
    0,
    product.images.findIndex((image) => image.is_primary),
  );

  const [selectedVariantId, setSelectedVariantId] = useState("");
  const selectedSizeIdRef = useRef<string | null>(initialVariant?.size.id ?? null);
  const [selectedImageIndex, setSelectedImageIndex] = useState(initialImageIndex);
  const [showShipping, setShowShipping] = useState(false);

  const selectedVariant =
    product.variants.find(
      (variant) => variant.id === selectedVariantId && availableIds.has(variant.id),
    ) ?? initialVariant;
  const price =
    live.state === "ready"
      ? live.batch?.prices.find(
          (row) => row.productId === product.id && row.variantId === selectedVariant?.id,
        )
      : undefined;
  const selectedImage =
    product.images[selectedImageIndex] ?? product.images[initialImageIndex];
  const primaryImage = product.images[initialImageIndex];
  const inCartItem = selectedVariant
    ? items.find(
        (item) => item.productId === product.id && item.variantId === selectedVariant.id,
      )
    : undefined;
  const inCartQuantity = inCartItem?.quantity ?? 0;
  const reviewRequired = Boolean(inCartItem && needsBasketReview(inCartItem));
  const knownMax = selectedVariant?.stock ?? inCartItem?.maxStock;
  const canAddMore = Boolean(
    selectedVariant &&
      availableIds.has(selectedVariant.id) &&
      !reviewRequired &&
      (knownMax === undefined || knownMax > inCartQuantity),
  );
  const addOwner = useRef<AbortController | null>(null);
  const selection = useMemo(
    () => ({ variantId: selectedVariant?.id, addItem }),
    [selectedVariant?.id, addItem],
  );
  const [feedback, setFeedback] = useState<{
    selection: typeof selection;
    batch: PriceBatch | null;
    status: AddStatus;
  } | null>(null);
  const addFeedback =
    feedback?.selection === selection &&
    (feedback.status !== "checking" ||
      (live.state === "ready" && feedback.batch === live.batch))
      ? feedback
      : null;
  useLayoutEffect(
    () => () => {
      addOwner.current?.abort();
      addOwner.current = null;
    },
    [selection, live.batch, live.state],
  );
  const conditionLabel = getConditionLabel(product.condition);

  useEffect(() => {
    if (!grant || viewedProductId.current === grant + product.id) {
      return;
    }
    viewedProductId.current = grant + product.id;
    captureProductViewed(product.id);
    if (
      product.variants.length &&
      (availableVariantIds
        ? !availableVariantIds.length
        : product.variants.every((v) => v.stock === 0))
    )
      captureStockoutView(product.id);
  }, [grant, product.id, product.variants, availableVariantIds]);

  useEffect(() => {
    if (!selectedVariantId) return;
    const current = product.variants.find((variant) => variant.id === selectedVariantId);
    if (current) {
      selectedSizeIdRef.current = current.size.id;
      return;
    }

    const fallbackSizeId = selectedSizeIdRef.current;
    const variantWithSameSize = fallbackSizeId
      ? product.variants.find((variant) => variant.size.id === fallbackSizeId)
      : undefined;
    const nextVariant = variantWithSameSize ?? initialVariant ?? product.variants[0];

    if (nextVariant && nextVariant.id !== selectedVariantId) {
      selectedSizeIdRef.current = nextVariant.size.id;
      setSelectedVariantId(nextVariant.id);
    }
  }, [product.variants, selectedVariantId, initialVariant]);

  const handleAddToCart = async () => {
    if (addOwner.current || !isReady || !selectedVariant || !price || !canAddMore) return;

    if (!live.isFresh()) {
      live.retry();
      return;
    }
    const owner = new AbortController();
    addOwner.current = owner;
    const report = (status: AddStatus) =>
      setFeedback({ status, selection, batch: live.batch });
    report("checking");
    try {
      const item = {
        productId: product.id,
        variantId: selectedVariant.id,
        sizeLabel: selectedVariant.size.label,
        brand: product.brand.label,
        name: product.name,
        titleDisplay: product.name,
        priceCents: price.unitPriceCents,
        pricing: price,
        imageUrl: primaryImage?.url || "/images/logo.png",
      };
      // Quantity is an existing basket validation fact. The public offer
      // carries only availability, so validate the shopper's intended count.
      let maxStock = selectedVariant.stock;
      if (maxStock === undefined) {
        const checked = await requestValidation(
          [{ ...item, quantity: inCartQuantity + 1 }],
          undefined,
          owner.signal,
        );
        const line = checked?.[0];
        if (owner.signal.aborted) return;
        if (
          !line ||
          line.availability ||
          !samePricing(line.pricing, price) ||
          !line.maxStock ||
          !live.isFresh()
        ) {
          report("error");
          live.retry();
          return;
        }
        maxStock = line.maxStock;
      }
      const saved = await addItem(
        { ...item, maxStock },
        () => !owner.signal.aborted && live.isFresh(),
      );
      if (!owner.signal.aborted) report(saved.status === "saved" ? "success" : "error");
    } catch {
      if (!owner.signal.aborted) report("error");
    } finally {
      if (addOwner.current === owner) addOwner.current = null;
    }
  };

  const added = addFeedback?.status === "success";

  return (
    <section
      data-product-detail
      className="min-h-screen bg-[var(--storefront-surface)] text-black"
    >
      <div className="mx-auto grid max-w-[120rem] grid-cols-1 items-start lg:min-h-[42rem] lg:grid-cols-[minmax(0,1.75fr)_minmax(24rem,0.9fr)]">
        <div className="flex min-w-0 flex-col gap-4 px-5 pb-8 pt-5 sm:px-8 lg:flex-row lg:gap-6 lg:px-5 lg:py-5 xl:gap-8">
          {product.images.length > 1 && (
            <div
              className="order-2 flex w-full gap-3 overflow-x-auto pb-1 lg:order-1 lg:w-[4.5rem] lg:flex-col lg:overflow-visible lg:pb-0"
              aria-label="Product images"
            >
              {product.images.map((image, index) => (
                <ActionButton
                  key={image.id}
                  type="button"
                  onClick={() => setSelectedImageIndex(index)}
                  aria-label={`View product image ${index + 1}`}
                  aria-pressed={selectedImageIndex === index}
                  className={`relative h-16 w-16 shrink-0 overflow-hidden bg-[var(--storefront-surface)] transition-colors lg:h-[4.5rem] lg:w-[4.5rem] ${
                    selectedImageIndex === index
                      ? "border border-black"
                      : "border border-transparent hover:border-zinc-400"
                  }`}
                >
                  <ProductImage
                    src={image.url}
                    alt={`${product.name}, view ${index + 1}`}
                    fill
                    sizes="72px"
                    loading="lazy"
                    className="object-contain p-1 mix-blend-multiply"
                    quality={75}
                  />
                </ActionButton>
              ))}
            </div>
          )}

          <div className="relative order-1 aspect-square min-w-0 flex-1 lg:order-2 lg:aspect-auto lg:min-h-[39rem]">
            <ProductImage
              src={selectedImage?.url || "/images/logo.png"}
              alt={product.name}
              fill
              sizes="(min-width: 1280px) 58vw, (min-width: 1024px) 55vw, 100vw"
              priority
              className="object-contain p-3 mix-blend-multiply sm:p-6 lg:p-8"
              quality={90}
            />
          </div>
        </div>

        <div className="border-t border-zinc-200 px-6 py-10 sm:px-10 lg:border-l lg:border-t-0 lg:px-8 lg:py-8 xl:px-10">
          <p className="text-[0.78rem] uppercase tracking-[0.02em] text-zinc-500">
            {product.brand.label}
          </p>
          <h1 className="mt-3 max-w-[34rem] text-[1.6rem] font-normal uppercase leading-[1.35] tracking-[0.01em] text-zinc-950 sm:text-[1.75rem]">
            {product.name}
          </h1>

          <p className="mt-4 text-[1.35rem] font-normal text-zinc-950">
            {price ? (
              <ProductPrice price={price} />
            ) : live.state === "refreshing" ? (
              <span role="status">Updating price…</span>
            ) : (
              <span role="alert">
                Price unavailable.{" "}
                <button className="underline" type="button" onClick={live.retry}>
                  Retry price
                </button>
              </span>
            )}
          </p>

          <fieldset className="mt-10">
            <legend className="text-base text-zinc-900">Size:</legend>
            <div className="mt-3 flex flex-wrap gap-2.5">
              {product.variants.map((variant) => {
                const isSelected = variant.id === selectedVariant?.id;
                const isUnavailable = !availableIds.has(variant.id);
                const sizeLabel =
                  variant.size.label === "N/A" ? "One size" : variant.size.label;

                return (
                  <ActionButton
                    key={variant.id}
                    type="button"
                    aria-disabled={isUnavailable}
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (grant)
                        captureVariantSelection(product.id, variant.id, !isUnavailable);
                      if (!isUnavailable) setSelectedVariantId(variant.id);
                    }}
                    className={`min-h-[3.25rem] min-w-[3.25rem] border px-3 py-2 text-sm transition-colors ${
                      isSelected
                        ? "border-black shadow-[inset_0_0_0_1px_#000]"
                        : "border-zinc-300 hover:border-zinc-700"
                    } ${
                      isUnavailable
                        ? "cursor-not-allowed text-zinc-400 line-through opacity-60"
                        : "cursor-pointer text-zinc-900"
                    }`}
                  >
                    {sizeLabel}
                  </ActionButton>
                );
              })}
            </div>
          </fieldset>

          <div className="mt-6">
            <p className="text-base text-zinc-900">Condition:</p>
            <div className="mt-3 inline-flex min-h-[3.25rem] items-center border border-black px-4 py-2 text-sm text-zinc-900">
              {conditionLabel}
            </div>
          </div>

          <ActionButton
            type="button"
            pending={addFeedback?.status === "checking"}
            pendingLabel="Adding…"
            onClick={() => void handleAddToCart()}
            disabled={!isReady || !selectedVariant || !price || !canAddMore}
            className="mt-7 w-full cursor-pointer bg-zinc-900 px-6 py-4 text-sm font-medium uppercase text-white transition-colors hover:bg-black disabled:cursor-not-allowed disabled:bg-zinc-400"
          >
            {!isReady
              ? cartUnavailable
                ? "Cart unavailable"
                : "Loading cart…"
              : !selectedVariant || !availableIds.has(selectedVariant.id)
                ? "Out of Stock"
                : reviewRequired
                  ? "Review cart"
                  : inCartQuantity > 0
                    ? canAddMore
                      ? `Add Another (${inCartQuantity} in cart)`
                      : "In Cart (Max)"
                    : "Add to Cart"}
          </ActionButton>

          {reviewRequired && (
            <FeedbackLink href="/cart" className="mt-3 inline-block underline">
              Review this item in your cart
            </FeedbackLink>
          )}
          {cartUnavailable && (
            <div className="mt-3 text-sm">
              <p role="alert">We could not load your cart.</p>
              <button type="button" onClick={retryValidation} className="mt-2 underline">
                Retry loading cart
              </button>
            </div>
          )}
          {product.description && (
            <div className="mt-8 border-t border-zinc-300 pt-6">
              <h2 className="text-sm font-medium uppercase tracking-[0.02em]">
                Description
              </h2>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-6 text-zinc-600">
                {product.description}
              </p>
            </div>
          )}

          <div className="mt-8 border-t border-zinc-300 pt-5">
            <ActionButton
              type="button"
              onClick={() => setShowShipping((current) => !current)}
              aria-expanded={showShipping}
              className="flex w-full cursor-pointer items-center justify-between text-left text-sm font-medium uppercase tracking-[0.02em]"
            >
              Shipping &amp; Returns
              <ChevronDown
                aria-hidden="true"
                className={`h-4 w-4 motion-safe:transition-transform ${showShipping ? "rotate-180" : ""}`}
              />
            </ActionButton>

            {showShipping && (
              <div className="mt-4 space-y-3 text-sm leading-6 text-zinc-600">
                <p>
                  Orders placed before 3:00 PM ET ship the same day. Orders placed at or
                  after 3:00 PM ET ship the following day. Shipping options and rates are
                  shown at checkout.
                </p>
                <p>Returns are handled according to our published store policies.</p>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <FeedbackLink href="/shipping" className="underline underline-offset-4">
                    Shipping Policy
                  </FeedbackLink>
                  <FeedbackLink href="/refunds" className="underline underline-offset-4">
                    Returns and Refunds Policy
                  </FeedbackLink>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <Toast
        open={added || addFeedback?.status === "error"}
        message={added ? "Added to cart." : "Could not add this item. Please try again."}
        tone={added ? "success" : "error"}
        onClose={() => setFeedback(null)}
      />
    </section>
  );
}
