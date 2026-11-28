// src/services/storefront-service.ts
import type { TypedSupabaseClient } from "@/lib/supabase/server";
import { ProductRepository, type ProductFilters } from "@/repositories/product-repo";

import type { StorefrontProduct } from "@/types/domain/product";

function publicProduct(product: StorefrontProduct): StorefrontProduct {
  type Variant = StorefrontProduct["variants"][number];
  const publicKeys = [
    "id",
    "product_id",
    "tenant_id",
    "size_id",
    "sku",
    "stock",
    "sale_price_cents",
    "sort_order",
    "created_at",
    "updated_at",
    "size",
  ] as const satisfies readonly (keyof Variant)[];
  const variants = product.variants.map(
    (variant) =>
      Object.fromEntries(
        publicKeys
          .filter((key) => Object.hasOwn(variant, key))
          .map((key) => [key, variant[key]]),
      ) as Variant,
  );
  return { ...product, variants };
}

function isRangeError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "PGRST103"
  );
}

export class StorefrontService {
  private productRepo: ProductRepository;
  // Service instances are request-local; never retain stock or identity here.
  private canonicalSearches = new Map<string, Promise<string[]>>();

  constructor(private readonly supabase: TypedSupabaseClient) {
    this.productRepo = new ProductRepository(supabase);
  }

  async listProducts(filters: ProductFilters) {
    const resolved = await this.resolveCanonicalSearch(filters);
    let result: Awaited<ReturnType<ProductRepository["list"]>>;
    try {
      result = await this.productRepo.list(resolved);
      if ((result.page ?? 1) <= Math.max(1, Math.ceil(result.total / result.limit))) {
        return { ...result, products: result.products.map(publicProduct) };
      }
    } catch (error) {
      if (!isRangeError(error) || (resolved.page ?? 1) <= 1) throw error;
    }

    // Refresh the count only after an excessive page. A concurrent sale can
    // shrink the collection again, so recovery is capped at three reads.
    const first = await this.productRepo.list({ ...resolved, page: 1 });
    const lastPage = Math.max(1, Math.ceil(first.total / first.limit));
    result = first;
    if (lastPage > 1) {
      try {
        const last = await this.productRepo.list({ ...resolved, page: lastPage });
        if (last.products.length > 0) result = last;
      } catch (error) {
        if (!isRangeError(error)) throw error;
      }
    }
    return { ...result, products: result.products.map(publicProduct) };
  }

  async getProductById(
    id: string,
    opts?: { includeOutOfStock?: boolean; signal?: AbortSignal },
  ) {
    const product = await this.productRepo.getById(id, {
      includeOutOfStock: opts?.includeOutOfStock,
      signal: opts?.signal,
    });
    return product ? publicProduct(product) : null;
  }

  async listFilters(opts?: { includeOutOfStock?: boolean; filters?: ProductFilters }) {
    const resolvedFilters = opts?.filters
      ? await this.resolveCanonicalSearch(opts.filters)
      : undefined;
    const sizeFilters = resolvedFilters ? { ...resolvedFilters } : undefined;
    if (sizeFilters) {
      sizeFilters.includeOutOfStock = opts?.includeOutOfStock;
      sizeFilters.sizeIds = [];
    }

    const conditionFilters = resolvedFilters ? { ...resolvedFilters } : undefined;
    if (conditionFilters) {
      conditionFilters.includeOutOfStock = opts?.includeOutOfStock;
      conditionFilters.condition = [];
    }

    const [data, sizeData, availableConditions] = await Promise.all([
      this.productRepo.listFilterData({
        includeOutOfStock: opts?.includeOutOfStock,
      }),
      this.productRepo.listAvailableSizes(sizeFilters),
      this.productRepo.listAvailableConditions(conditionFilters),
    ]);

    const brandMap = new Map<string, { id: string; label: string }>();
    const modelsByBrand: Record<string, Array<{ id: string; label: string }>> = {};
    const brandsByCategory: Record<string, Array<{ id: string; label: string }>> = {};
    const modelMap = new Map<string, { id: string; label: string; brandId: string }>();
    const categorySet = new Set<string>();

    for (const product of data) {
      if (product.brand) {
        brandMap.set(product.brandId, { id: product.brandId, label: product.brand });
      }

      if (product.category === "sneakers" && product.model && product.brand) {
        modelMap.set(product.modelId!, {
          id: product.modelId!,
          label: product.model,
          brandId: product.brandId,
        });
        if (!modelsByBrand[product.brandId]) {
          modelsByBrand[product.brandId] = [];
        }
        if (
          !modelsByBrand[product.brandId].some((model) => model.id === product.modelId)
        ) {
          modelsByBrand[product.brandId].push({
            id: product.modelId!,
            label: product.model,
          });
        }
      }

      if (product.category) {
        categorySet.add(product.category);
        if (product.brand) {
          if (!brandsByCategory[product.category]) {
            brandsByCategory[product.category] = [];
          }
          if (
            !brandsByCategory[product.category].some(
              (brand) => brand.id === product.brandId,
            )
          ) {
            brandsByCategory[product.category].push({
              id: product.brandId,
              label: product.brand,
            });
          }
        }
      }
    }

    const sortWithOtherLast = <T extends { label: string }>(values: T[]) => {
      const sorted = values.slice().sort((a, b) => a.label.localeCompare(b.label));
      const otherIndex = sorted.findIndex(
        (value) => value.label.toLowerCase() === "other",
      );
      if (otherIndex === -1) {
        return sorted;
      }
      const [other] = sorted.splice(otherIndex, 1);
      sorted.push(other);
      return sorted;
    };

    const brands = sortWithOtherLast(Array.from(brandMap.values()));

    for (const brand of Object.keys(modelsByBrand)) {
      modelsByBrand[brand] = modelsByBrand[brand].sort((a, b) =>
        a.label.localeCompare(b.label),
      );
    }

    for (const category of Object.keys(brandsByCategory)) {
      brandsByCategory[category] = sortWithOtherLast(brandsByCategory[category]);
    }

    const models = Array.from(modelMap.values()).sort((a, b) =>
      a.label.localeCompare(b.label),
    );
    const categoryOrder = ["sneakers", "clothing", "accessories", "electronics"];
    const categories = Array.from(categorySet).sort((a, b) => {
      const aIndex = categoryOrder.indexOf(a);
      const bIndex = categoryOrder.indexOf(b);
      if (aIndex === -1 && bIndex === -1) {
        return a.localeCompare(b);
      }
      if (aIndex === -1) {
        return 1;
      }
      if (bIndex === -1) {
        return -1;
      }
      return aIndex - bIndex;
    });

    return {
      brands,
      models,
      modelsByBrand,
      brandsByCategory,
      categories,
      availableShoeSizes: sizeData.shoe,
      availableClothingSizes: sizeData.clothing,
      shoeSizeCounts: sizeData.shoeCounts,
      clothingSizeCounts: sizeData.clothingCounts,
      availableConditions,
    };
  }

  private async resolveCanonicalSearch(filters: ProductFilters) {
    if (filters.searchMode === "inventory" || !filters.q?.trim()) {
      return filters;
    }

    const key = JSON.stringify([filters.q, filters.tenantId]);
    let pending = this.canonicalSearches.get(key);
    if (!pending) {
      pending = this.productRepo.listCanonicalSearchProductIds(
        filters.q,
        filters.tenantId,
      );
      this.canonicalSearches.set(key, pending);
      void pending.catch(() => this.canonicalSearches.delete(key));
    }
    const matchingProductIds = await pending;
    return { ...filters, matchingProductIds };
  }
}
