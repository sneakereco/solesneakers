// src/types/views/product.ts
import type { VariantPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import type { Tables } from "@/types/db/database.types";

export type ProductRow = Tables<"products">;
export type ProductVariantRow = Tables<"product_variants">;
export type ProductImageRow = Tables<"product_images">;
export type TaxonomyReference = { id: string; label: string };

// Column-derived aliases (these will be `string` unless your DB types are enums)
export type Category = ProductRow["category"];
export type Condition = ProductRow["condition"];
export type SizeType = ProductRow["size_type"];
export type ProductWithDetails = ProductRow & {
  brand: TaxonomyReference;
  model: TaxonomyReference | null;
  variants: Array<ProductVariantRow & { size: TaxonomyReference }>;
  images: ProductImageRow[];
};

export type StorefrontProduct = Omit<ProductWithDetails, "variants"> & {
  pricing?: VariantPrice | null;
  priceVaries?: boolean;
  variants: Array<
    { pricing?: VariantPrice } & Omit<
      ProductWithDetails["variants"][number],
      "unit_cost_cents" | "unit_cost_recorded"
    >
  >;
};

export type StorefrontProductDescription = Omit<
  StorefrontProduct,
  "pricing" | "variants" | "is_out_of_stock" | "priceVaries"
> & {
  variants: (Omit<
    StorefrontProduct["variants"][number],
    "sale_price_cents" | "pricing" | "stock"
  > & { stock?: number })[];
};
