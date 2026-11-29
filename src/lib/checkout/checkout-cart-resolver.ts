import type {
  MerchandiseSummary,
  VariantPrice,
} from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import { summarizeMerchandise } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-summary";
import type { ProductRepository } from "@/repositories/product-repo";
import type { CheckoutReservationItem } from "@/repositories/checkout-reservation-repo";
import type { PrepareCheckoutRequestItem } from "@/lib/checkout/checkout-request";

type CheckoutProductRepository = Pick<
  ProductRepository,
  "getProductsForCheckout" | "getCheckoutPrices"
>;

export class CheckoutCatalogUnavailable extends Error {}

export type ResolvedCheckoutItem = CheckoutReservationItem;

export type ResolvedCheckoutCart = {
  items: ResolvedCheckoutItem[];
  subtotalCents: number;
  merchandise: MerchandiseSummary;
  prices: VariantPrice[];
};

function checkedMoney(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("checkout_cart_unavailable");
  }
  return value;
}

export async function resolveCheckoutCart(
  repository: CheckoutProductRepository,
  tenantId: string,
  requestedItems: PrepareCheckoutRequestItem[],
  stockAuthority: "catalog" | "reservation" = "catalog",
  signal?: AbortSignal,
): Promise<ResolvedCheckoutCart> {
  const productIds = [...new Set(requestedItems.map((item) => item.productId))];
  const products = await repository.getProductsForCheckout(productIds);
  const productMap = new Map(products.map((product) => [product.id, product]));
  const catalogLines = requestedItems.map((requested) => {
    const product = productMap.get(requested.productId);
    if (!product || product.category === "specialty" || product.tenantId !== tenantId) {
      throw new CheckoutCatalogUnavailable("checkout_cart_unavailable");
    }

    const variant = product.variants.find(
      (candidate) => candidate.id === requested.variantId,
    );
    if (!variant) {
      throw new CheckoutCatalogUnavailable("checkout_cart_unavailable");
    }
    if (stockAuthority === "catalog" && variant.stock < requested.quantity) {
      throw new Error("checkout_inventory_unavailable");
    }

    return { requested, product, variant };
  });

  const batch = await repository.getCheckoutPrices(
    catalogLines.map(({ variant }) => variant.id),
    signal,
  );
  const byVariant = new Map(batch.prices.map((price) => [price.variantId, price]));
  if (
    byVariant.size !== catalogLines.length ||
    batch.prices.length !== catalogLines.length
  )
    throw new Error("checkout_pricing_unavailable");
  const prices: VariantPrice[] = [];
  const items = catalogLines.map(
    ({ requested, product, variant }): ResolvedCheckoutItem => {
      const price = byVariant.get(variant.id);
      if (!price || price.productId !== product.id)
        throw new Error("checkout_pricing_unavailable");
      prices.push(price);
      const unitPriceCents = checkedMoney(price.unitPriceCents);
      const unitCostCents = checkedMoney(variant.unitCostCents);
      const lineTotalCents = checkedMoney(unitPriceCents * requested.quantity);

      return {
        pricing: { ...price, version: 1 },
        productId: product.id,
        variantId: variant.id,
        quantity: requested.quantity,
        unitPriceCents,
        unitCostCents,
        lineTotalCents,
        variantSku: variant.sku,
        productName: product.name,
        brand: product.brand,
        model: product.model,
        category: product.category,
        condition: product.condition,
        sizeLabel: variant.sizeLabel,
      };
    },
  );
  const merchandise = summarizeMerchandise(
    prices.map((price, index) => ({ price, quantity: items[index].quantity })),
  );
  if (merchandise.subtotalCents <= 0) {
    throw new Error("checkout_cart_unavailable");
  }

  return { items, prices, merchandise, subtotalCents: merchandise.subtotalCents };
}
