import type { VariantPrice } from "./price-contract";

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const format = (cents: number) => currency.format(cents / 100);

export function ProductPrice({
  price,
  from = false,
}: {
  price: VariantPrice;
  from?: boolean;
}) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-2">
      {from && <span>From</span>}
      {price.appliedSale && (
        <del aria-label="Regular price" className="text-zinc-500">
          {format(price.regularUnitCents)}
        </del>
      )}
      <span>{format(price.unitPriceCents)}</span>
      {price.appliedSale && (
        <span className="font-medium">
          Save {format(price.savingsUnitCents)} ({price.appliedSale.percentage}% off)
        </span>
      )}
    </span>
  );
}
