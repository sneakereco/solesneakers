// app/store/[productId]/page.tsx

import { minimumProductPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-summary";
import { withRequestDeadline } from "@/lib/http/request-deadline";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import { resolveProductOffer } from "@/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices";
import { logError } from "@/lib/utils/log";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { pageMetadata } from "@/lib/metadata";

import { readPublicProduct } from "@/lib/storefront/read-public-product";
import { retainProductCacheWork } from "@/lib/storefront/retain-product-cache-work";
import { ProductDetail } from "@/components/store/ProductDetail";
import { SpecialtyProductPage } from "@/Modules/SpecialtyProducts/Source/Features/Discovery/SpecialtyProductPage";
import { getSpecialtyProductPage } from "@/Modules/SpecialtyProducts/Source/Features/Discovery/discovery";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";

const PRODUCT_REVALIDATE_SECONDS = 60;
export const revalidate = 0;

const getCachedProduct = (productId: string, parentSignal: AbortSignal) =>
  withRequestDeadline(() => {
    const lookup = unstable_cache(
      async () => {
        const product = await readPublicProduct(productId);
        if (!product) return null;
        const {
          pricing: _price,
          priceVaries: _varies,
          is_out_of_stock: _hidden,
          ...description
        } = product;
        return {
          ...description,
          variants: product.variants.map(
            ({
              sale_price_cents: _regular,
              pricing: _effective,
              stock: _stock,
              ...variant
            }) => variant,
          ),
        };
      },
      ["storefront", "public-product-description-v4", productId],
      { revalidate: PRODUCT_REVALIDATE_SECONDS, tags: [`product:${productId}`] },
    )();
    retainProductCacheWork(lookup);
    return lookup;
  }, parentSignal);

// Metadata and the page share one request-local read and one finite budget.
const getProductPageData = cache((productId: string) =>
  withRequestDeadline(async (signal) => {
    await connection();
    const product = await getCachedProduct(productId, signal);
    signal.throwIfAborted();
    if (product && product.category !== "specialty") {
      try {
        const offer = await resolveProductOffer(
          createSupabasePublicClient(),
          productId,
          signal,
        );
        if (
          product.variants.some(
            (variant) => !offer.batch.prices.some((row) => row.variantId === variant.id),
          )
        )
          throw Error("Incomplete product prices");
        return { product, specialty: null, offer };
      } catch (error) {
        signal.throwIfAborted();
        logError(error, { layer: "frontend", event: "product_current_pricing" });
        return { product, specialty: null, offer: null };
      }
    }
    // Recheck live inventory for claimed prize links, outside the ordinary cache.
    signal.throwIfAborted();
    const specialty = await getSpecialtyProductPage(
      createSupabaseAdminClient(),
      productId,
    );
    signal.throwIfAborted();
    return { product, specialty, offer: null };
  }),
);

// Generate metadata for SEO and social sharing
export async function generateMetadata({
  params,
}: {
  params: Promise<{ productId: string }>;
}): Promise<Metadata> {
  const { productId } = await params;

  // Validate UUID format
  const isUuid =
    typeof productId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      productId,
    );

  if (!isUuid) {
    return {
      ...pageMetadata(
        "Product Not Found",
        "This product is unavailable. Browse the latest sneakers and streetwear at Solesneakers.",
      ),
      robots: { index: false, follow: true },
    };
  }

  const { product, specialty, offer } = await getProductPageData(productId);

  if (!product || product.category === "specialty") {
    if (specialty)
      return {
        ...pageMetadata(
          specialty.product.name,
          specialty.claimed
            ? "This product has already been claimed."
            : (specialty.product.description ?? "Specialty giveaway"),
        ),
        robots: { index: false, follow: true },
      };
  }

  if (!product || product.category === "specialty") {
    return {
      ...pageMetadata(
        "Product Not Found",
        "This product is unavailable. Browse the latest sneakers and streetwear at Solesneakers.",
      ),
      robots: { index: false, follow: true },
    };
  }

  const availableIds = new Set(offer?.availableVariantIds);
  const { pricing: minimum } = minimumProductPrice(
    offer?.batch.prices.filter((row) => availableIds.has(row.variantId)) ?? [],
  );

  // Construct title
  const title = product.name;

  // Construct description
  const conditionText = product.condition === "new" ? "Brand New" : "Pre-Owned";
  const description = product.description
    ? `${conditionText} - ${product.description.slice(0, 150)}${product.description.length > 150 ? "..." : ""}`
    : `${conditionText} ${title}. Premium sneakers and streetwear.`;

  return {
    ...pageMetadata(title, description),
    other: {
      // Additional product-specific meta tags
      ...(minimum
        ? {
            "product:price:amount": (minimum.unitPriceCents / 100).toString(),
            "product:price:currency": "USD",
          }
        : {}),
      "product:condition": product.condition,
      ...(offer
        ? { "product:availability": availableIds.size > 0 ? "in stock" : "out of stock" }
        : {}),
    },
  };
}

export default async function ProductDetailPage({
  params,
}: {
  params: Promise<{ productId: string }>;
}) {
  const { productId } = await params;
  const isUuid =
    typeof productId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      productId,
    );
  if (!isUuid) {
    notFound();
  }

  const { product, specialty, offer } = await getProductPageData(productId);

  if (!product || product.category === "specialty") {
    if (specialty) return <SpecialtyProductPage {...specialty} />;
    notFound();
  }

  return (
    <ProductDetail
      product={product}
      priceBatch={offer?.batch ?? null}
      availableVariantIds={offer?.availableVariantIds}
    />
  );
}
