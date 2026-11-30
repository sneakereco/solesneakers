import localFont from "next/font/local";
import { FeedbackLink } from "@/components/ui/FeedbackLink";
import type { Metadata } from "next";

import { ProductGrid } from "@/components/store/ProductGrid";
import { StoreNavigation, StoreResults } from "@/components/store/StoreNavigation";
import { StoreControls } from "@/components/store/StoreControls";
import { StorefrontFilterBar } from "@/components/store/StorefrontFilterBar";
import { createSupabasePublicClient } from "@/lib/supabase/public";
import { storeProductsQuerySchema } from "@/lib/validation/storefront";
import type { ProductFilters } from "@/repositories/product-repo";
import { TagTaxonomyRepository } from "@/repositories/tag-taxonomy-repo";
import { StorefrontService } from "@/services/storefront-service";
import { pageMetadata } from "@/lib/metadata";
import { logError } from "@/lib/utils/log";

import { isSpecialtyDiscoveryAllowed } from "@/Modules/SpecialtyProducts/Source/Features/Discovery/discovery-policy";

const collectionHeadingFont = localFont({
  src: "../../../components/store/fonts/BarlowCondensed-ExtraBold.ttf",
  weight: "800",
  style: "normal",
  display: "swap",
});

export const dynamic = "force-dynamic";

type StoreSearchParams = Record<string, string | string[] | undefined>;

const getArrayParam = (searchParams: StoreSearchParams | undefined, key: string) => {
  const value = searchParams?.[key];
  if (Array.isArray(value)) {
    return value.filter(Boolean);
  }
  return typeof value === "string" && value.trim() ? [value] : [];
};

const getStringParam = (searchParams: StoreSearchParams | undefined, key: string) => {
  const value = searchParams?.[key];
  return Array.isArray(value) ? value[0] : value;
};

const getPositiveInteger = (value: string | undefined, fallback: number) => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const getNonNegativeInteger = (value: string | undefined) => {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

const formatLabel = (value: string) =>
  value.replace(/_/g, " ").replace(/\b\w/g, (character) => character.toUpperCase());

const formatPriceLabel = (min?: number, max?: number) => {
  if (typeof min === "number" && typeof max === "number") {
    return `$${min} - $${max}`;
  }
  if (typeof min === "number") {
    return `$${min} and Up`;
  }
  if (typeof max === "number") {
    return `Under $${max + 1}`;
  }
  return null;
};

async function withStoreReadDeadline<T>(read: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Catalog read timed out")), 15_000);
  });
  try {
    return await Promise.race([read(), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function loadStoreData(filters: ProductFilters) {
  const supabase = createSupabasePublicClient();
  const service = new StorefrontService(supabase);
  const taxonomyRepo = new TagTaxonomyRepository(supabase);
  const [initialProductsResult, filterData, taxonomyBrands] = await Promise.all([
    service.listProducts(filters),
    service.listFilters({ filters }),
    taxonomyRepo.listBrands(),
  ]);

  let productsResult = initialProductsResult;
  let pageCount = Math.max(1, Math.ceil(productsResult.total / productsResult.limit));
  if (productsResult.total > 0 && productsResult.page > pageCount) {
    productsResult = await service.listProducts({ ...filters, page: pageCount });
    pageCount = Math.max(1, Math.ceil(productsResult.total / productsResult.limit));
  }
  return { productsResult, pageCount, filterData, taxonomyBrands };
}

export async function generateMetadata({
  searchParams,
}: {
  searchParams?: Promise<StoreSearchParams>;
}): Promise<Metadata> {
  const params = await searchParams;
  const query = getStringParam(params, "q")?.trim().slice(0, 100);
  const brandIds = getArrayParam(params, "brandIds");
  const modelIds = getArrayParam(params, "modelIds");
  const sizeIds = getArrayParam(params, "sizeIds");
  const taxonomy = new TagTaxonomyRepository(createSupabasePublicClient());
  const [brands, models, sizes] = await withStoreReadDeadline(() =>
    Promise.all([
      brandIds.length ? taxonomy.listBrands() : [],
      modelIds.length ? taxonomy.listModels() : [],
      sizeIds.length ? taxonomy.listSizes() : [],
    ]),
  ).catch((error) => {
    logError(error, { layer: "frontend", event: "catalog_metadata_taxonomy" });
    return [[], [], []] as const;
  });
  const labels = [
    ...getArrayParam(params, "category")
      .filter((value) =>
        ["sneakers", "clothing", "accessories", "electronics"].includes(value),
      )
      .map(formatLabel),
    ...brands
      .filter((brand) => brandIds.includes(brand.id))
      .map((brand) => brand.canonical_label),
    ...models
      .filter((model) => modelIds.includes(model.id))
      .map((model) => model.canonical_label),
    ...sizes
      .filter((size) => sizeIds.includes(size.id))
      .map((size) => `Size ${size.canonical_label}`),
    ...getArrayParam(params, "condition")
      .filter((value) => ["new", "used"].includes(value))
      .map((value) => (value === "new" ? "Brand New" : "Pre-Owned")),
    formatPriceLabel(
      getNonNegativeInteger(getStringParam(params, "priceMin")),
      getNonNegativeInteger(getStringParam(params, "priceMax")),
    ),
  ].filter(Boolean);
  const collection = [...new Set(labels)].join(", ");
  return pageMetadata(
    query ? `Search: "${query}"` : collection || "Shop All",
    query
      ? `Browse results for "${query}"${collection ? `: ${collection}` : ""} at Solesneakers.`
      : collection
        ? `Shop ${collection} at Solesneakers. Browse available items for shipping or local pickup.`
        : "Shop authentic new and pre-owned sneakers, streetwear, and accessories. Explore the latest Solesneakers arrivals.",
  );
}

export default async function StorePage({
  searchParams,
}: {
  searchParams?: Promise<StoreSearchParams>;
}) {
  const resolvedSearchParams = await searchParams;
  const query = getStringParam(resolvedSearchParams, "q")?.trim() ?? "";
  const priceMin = getNonNegativeInteger(
    getStringParam(resolvedSearchParams, "priceMin"),
  );
  const priceMax = getNonNegativeInteger(
    getStringParam(resolvedSearchParams, "priceMax"),
  );
  const requestedSort = getStringParam(resolvedSearchParams, "sort")?.trim();
  const requestedView = getStringParam(resolvedSearchParams, "view");
  const view: "grid" | "list" = requestedView === "list" ? "list" : "grid";

  const rawFilters = {
    q: query || undefined,
    category: getArrayParam(resolvedSearchParams, "category"),
    brandIds: getArrayParam(resolvedSearchParams, "brandIds"),
    modelIds: getArrayParam(resolvedSearchParams, "modelIds"),
    sizeIds: getArrayParam(resolvedSearchParams, "sizeIds"),
    condition: getArrayParam(resolvedSearchParams, "condition"),
    priceMinCents: typeof priceMin === "number" ? priceMin * 100 : undefined,
    priceMaxCents: typeof priceMax === "number" ? priceMax * 100 : undefined,
    sort: requestedSort || (query ? "relevance" : "newest"),
    page: getPositiveInteger(getStringParam(resolvedSearchParams, "page"), 1),
    limit: getPositiveInteger(getStringParam(resolvedSearchParams, "limit"), 24),
  };

  const parsed = storeProductsQuerySchema.safeParse(rawFilters);
  const filters: ProductFilters = parsed.success
    ? parsed.data
    : {
        ...rawFilters,
        sort: query ? "relevance" : "newest",
        page: 1,
        limit: 24,
        includeOutOfStock: false,
      };

  const storeQueryParams = new URLSearchParams();
  Object.entries(resolvedSearchParams ?? {}).forEach(([key, value]) => {
    if (!value || key === "from") {
      return;
    }
    if (Array.isArray(value)) {
      value.filter(Boolean).forEach((entry) => storeQueryParams.append(key, entry));
    } else if (value.trim()) {
      storeQueryParams.append(key, value);
    }
  });
  const storeHref = storeQueryParams.size > 0 ? `/store?${storeQueryParams}` : "/store";

  const data = await withStoreReadDeadline(() => loadStoreData(filters)).catch(
    (error) => {
      logError(error, { layer: "frontend", event: "catalog_read" });
      return null;
    },
  );
  if (!data) return <StoreNavigation loadFailed />;
  const { productsResult, pageCount, filterData, taxonomyBrands } = data;

  const selectedCategories = filters.category ?? [];
  const selectedBrandIds = filters.brandIds ?? [];
  const selectedModelIds = filters.modelIds ?? [];
  const selectedSizeIds = filters.sizeIds ?? [];
  const selectedConditions = filters.condition ?? [];
  const priceLabel = formatPriceLabel(priceMin, priceMax);
  const facetLabels = new Map(
    [
      ...taxonomyBrands.map((brand) => ({
        id: brand.id,
        label: brand.canonical_label,
      })),
      ...filterData.brands,
      ...filterData.models,
      ...filterData.availableShoeSizes,
      ...filterData.availableClothingSizes,
    ].map((option) => [option.id, option.label]),
  );
  const activeFilterLabels = Array.from(
    new Set([
      ...selectedCategories.map(formatLabel),
      ...selectedBrandIds.map((id) => facetLabels.get(id) ?? id),
      ...selectedModelIds.map((id) => facetLabels.get(id) ?? id),
      ...selectedSizeIds.map((id) => facetLabels.get(id) ?? id),
      ...selectedConditions.map(formatLabel),
      ...(priceLabel ? [priceLabel] : []),
    ]),
  );

  const browseLabel = query
    ? `Search: "${query}"`
    : activeFilterLabels.length === 0
      ? "Shop All"
      : activeFilterLabels.length === 1
        ? activeFilterLabels[0]
        : "Filtered Collection";

  return (
    <StoreNavigation>
      <div className="min-h-screen bg-[var(--storefront-surface)] text-black">
        <section className="relative min-h-[190px] border-b border-zinc-300 px-5 sm:px-8 lg:px-12">
          <nav
            className="flex items-center gap-2 pt-6 text-[0.62rem] uppercase tracking-[0.08em] text-zinc-500"
            aria-label="Breadcrumb"
          >
            <FeedbackLink href="/" className="transition-colors hover:text-black">
              Home
            </FeedbackLink>
            <span>/</span>
            <FeedbackLink href="/store" className="transition-colors hover:text-black">
              Shop
            </FeedbackLink>
            <span>/</span>
            <span className="min-w-0 [overflow-wrap:anywhere]">{browseLabel}</span>
          </nav>
          <div className="flex justify-center px-4 pb-12 pt-9 text-center">
            <h1
              className={`${collectionHeadingFont.className} min-w-0 max-w-full text-3xl font-extrabold uppercase leading-[1.12] tracking-[0.015em] text-zinc-950 [overflow-wrap:anywhere] sm:text-[2rem]`}
            >
              {browseLabel}
            </h1>
          </div>
        </section>

        <StoreControls
          total={productsResult.total}
          page={productsResult.page}
          pageCount={pageCount}
          limit={productsResult.limit}
          sort={filters.sort ?? "newest"}
          view={view}
          showPagination={false}
        />

        <StorefrontFilterBar
          brands={filterData.brands}
          categories={filterData.categories}
          conditions={filterData.availableConditions}
          shoeSizes={filterData.availableShoeSizes}
          clothingSizes={filterData.availableClothingSizes}
          shoeSizeCounts={filterData.shoeSizeCounts}
          clothingSizeCounts={filterData.clothingSizeCounts}
          selectedBrandIds={selectedBrandIds}
          selectedCategories={selectedCategories}
          selectedConditions={selectedConditions}
          selectedSizeIds={selectedSizeIds}
          priceMin={priceMin}
          priceMax={priceMax}
        />

        <StoreResults
          className={
            view === "list"
              ? "px-3 py-8 sm:px-6 lg:px-10 lg:py-12"
              : "px-3 py-12 sm:px-6 lg:px-10 lg:py-16"
          }
        >
          <ProductGrid
            key={storeHref}
            allowSpecialty={isSpecialtyDiscoveryAllowed({
              ...rawFilters,
              sort: undefined,
            })}
            priceBatch={productsResult.priceBatch}
            products={productsResult.products}
            storeHref={storeHref}
            view={view}
          />
        </StoreResults>

        <StoreControls
          total={productsResult.total}
          page={productsResult.page}
          pageCount={pageCount}
          limit={productsResult.limit}
          sort={filters.sort ?? "newest"}
          view={view}
          showSortControls={false}
        />
      </div>
    </StoreNavigation>
  );
}
