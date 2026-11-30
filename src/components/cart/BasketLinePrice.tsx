import type { CartItem } from "@/types/domain/cart";
import type { VariantPrice } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";

const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

export function BasketLinePrice({
  item,
  price = item.pricing,
  className,
}: {
  item: Pick<CartItem, "availability" | "priceCents" | "pricing" | "quantity">;
  price?: VariantPrice;
  className: string;
}) {
  const savingsCents = (price?.savingsUnitCents ?? 0) * item.quantity;

  return (
    <p className={className + " text-right"}>
      {item.availability ? (
        "Unavailable"
      ) : (
        <>
          {price && savingsCents > 0 && (
            <>
              <span className="sr-only">Regular price </span>
              <s className="block text-zinc-600 sm:mr-2 sm:inline">
                {currency.format((price.regularUnitCents * item.quantity) / 100)}
              </s>
              <span className="sr-only">Sale price </span>
            </>
          )}
          <span>
            {currency.format(
              ((price?.unitPriceCents ?? item.priceCents) * item.quantity) / 100,
            )}
          </span>
          {savingsCents > 0 && (
            <span className="block text-xs font-normal text-zinc-600">
              Save {currency.format(savingsCents / 100)}
            </span>
          )}
        </>
      )}
    </p>
  );
}
