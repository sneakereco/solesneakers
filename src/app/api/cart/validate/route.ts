import { observeCheckoutRequest } from "@/Modules/Checkout/Source/Features/Operations/request-metrics";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ProductRepository } from "@/repositories/product-repo";
import { cartValidateSchema } from "@/lib/validation/cart";
import { getRequestIdFromHeaders } from "@/lib/http/request-id";
import { logError } from "@/lib/utils/log";
import type { CartItem } from "@/types/domain/cart";
import type { VariantPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import { resolvePrices } from "@/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices";

import {
  basketImage,
  type LineState,
  type LegacyRemoval,
  type CartValidationV2,
} from "@/Modules/Cart/Source/Features/ValidateBasket/validation-contract";
import { readOwnHolds } from "@/Modules/Cart/Source/Features/ValidateBasket/own-hold";

export function POST(request: NextRequest) {
  const requestId = getRequestIdFromHeaders(request.headers);

  return observeCheckoutRequest("/api/cart/validate", "POST", requestId, () =>
    validate(request, requestId),
  );
}
async function validate(request: NextRequest, requestId: string) {
  try {
    const body = await request.json().catch(() => null);
    const parsed = cartValidateSchema.safeParse(body ?? {});

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid payload", issues: parsed.error.format(), requestId },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const items = parsed.data.items ?? [];
    if (items.length === 0) {
      return NextResponse.json(
        { contractVersion: 2, lineState: [], items: [], removed: [] },
        { headers: { "Cache-Control": "no-store" } },
      );
    }

    const supabase = await createSupabaseServerClient();
    const repo = new ProductRepository(supabase);
    const variantIds = [...new Set(items.map((item) => item.variantId))];
    const variants = await repo.getVariantsForCart(variantIds);
    const variantMap = new Map(variants.map((variant) => [variant.variantId, variant]));

    const nextItems: CartItem[] = [];
    const removed: LegacyRemoval[] = [];

    const holds = parsed.data.order ? await readOwnHolds(parsed.data.order) : undefined;
    // Catalog membership is checked before the public resolver, which requires every ID.
    const priceIds = [
      ...new Set(
        items.flatMap(({ productId, variantId }) => {
          const variant = variantMap.get(variantId);
          return variant?.isActive &&
            !variant.isOutOfStock &&
            variant.productId === productId &&
            !holds?.get(variantId)?.pricing
            ? [variantId]
            : [];
        }),
      ),
    ];
    const prices = new Map<string, VariantPrice>();
    let firstRevision: string | undefined;
    let earliestBoundary = Infinity;
    // The saved basket supports more rows than an individual price request.
    for (let start = 0; start < priceIds.length; start += 200) {
      const batch = await resolvePrices(supabase, {
        variantIds: priceIds.slice(start, start + 200),
      });
      // A saved cart may span requests. Never join observations separated by a
      // rule edit or by an already-observed scheduled pricing boundary.
      if (
        (firstRevision !== undefined && batch.pricingRevision !== firstRevision) ||
        Date.parse(batch.evaluatedAt) >= earliestBoundary
      )
        throw new Error("Cart pricing changed during validation");
      firstRevision = batch.pricingRevision;
      if (batch.nextChangeAt)
        earliestBoundary = Math.min(earliestBoundary, Date.parse(batch.nextChangeAt));
      for (const price of batch.prices) {
        if (price.productId !== variantMap.get(price.variantId)?.productId)
          throw new Error("Mismatched current cart pricing");
        prices.set(price.variantId, price);
      }
    }
    const lineState: LineState[] = [];
    for (const item of items) {
      const variant = variantMap.get(item.variantId);
      const match = variant?.productId === item.productId ? variant : null;
      const hold = match ? holds?.get(item.variantId) : undefined;
      const pricing = match?.isActive
        ? (hold?.pricing ?? prices.get(item.variantId))
        : undefined;
      if (
        (match?.isActive && !match.isOutOfStock && !pricing) ||
        (pricing && pricing.productId !== item.productId)
      )
        throw new Error("Missing current cart pricing");
      const facts =
        match && pricing
          ? {
              sizeLabel: match.sizeLabel,
              brand: match.brand,
              name: match.name,
              titleDisplay:
                match.titleDisplay || [match.brand, match.name].join(" ").trim(),
              priceCents: pricing.unitPriceCents,
              pricing,
              imageUrl: basketImage(match.imageUrl),
            }
          : undefined;
      const eligible = match?.isActive && (!match.isOutOfStock || match.stock === 0);
      const availableQuantity =
        eligible && !hold?.recovery
          ? Math.max(0, match.stock) + (hold?.quantity ?? 0)
          : 0;
      // The catalog read cannot attribute a shortage to a competing shopper.
      // Preparation supplies that reason from the locked allocation transaction.
      const availability =
        availableQuantity >= item.quantity ? "available" : "unavailable";
      lineState.push({
        productId: item.productId,
        variantId: item.variantId,
        requestedQuantity: item.quantity,
        availableQuantity,
        availability,
        reason: availability,
        ...(hold && (hold.recovery || hold.quantity > 0) ? { orderScoped: true } : {}),
        ...(facts ? { facts } : {}),
      });
      if (!match) {
        removed.push({
          productId: item.productId,
          variantId: item.variantId,
          reason: "not_found",
        });
        continue;
      }

      if (!facts || match.isOutOfStock || match.stock <= 0) {
        removed.push({
          productId: item.productId,
          variantId: item.variantId,
          reason: "out_of_stock",
        });
        continue;
      }

      const maxStock = Math.max(0, match.stock);
      const quantity = Math.min(item.quantity, maxStock);

      if (quantity <= 0) {
        removed.push({
          productId: item.productId,
          variantId: item.variantId,
          reason: "insufficient_stock",
        });
        continue;
      }

      nextItems.push({
        productId: match.productId,
        variantId: match.variantId,
        ...facts,
        quantity,
        maxStock,
      });
    }

    return NextResponse.json(
      {
        contractVersion: 2,
        lineState,
        items: nextItems,
        removed,
      } satisfies CartValidationV2,
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error: unknown) {
    logError(error, {
      event: "cart_validation_upstream_unavailable",
      layer: "api",
      requestId,
      route: "/api/cart/validate",
      upstreamErrorType: error instanceof Error ? error.name : typeof error,
    });

    return NextResponse.json(
      { error: "Cart validation is temporarily unavailable", requestId },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
