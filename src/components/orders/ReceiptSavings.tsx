import {
  saleDescription,
  type ReceiptPricing,
} from "@/Modules/Pricing/Source/Features/ResolvePrices/order-pricing";

export function ReceiptSavings({
  pricing,
  showLines = true,
}: {
  pricing?: ReceiptPricing;
  showLines?: boolean;
}) {
  if (!pricing) return null;
  const { merchandise } = pricing;
  return (
    <>
      {showLines &&
        pricing.lines.map(({ quantity, price, title }, index) => {
          const description = saleDescription(price);
          return (
            description && (
              <p key={index}>
                {title} × {quantity} · {description}
              </p>
            )
          );
        })}
      {merchandise && merchandise.savingsCents > 0 && (
        <>
          <div className="flex justify-between">
            <span>Regular merchandise</span>
            <span>${(merchandise.regularSubtotalCents / 100).toFixed(2)}</span>
          </div>
          <div className="flex justify-between">
            <span>Savings</span>
            <span>−${(merchandise.savingsCents / 100).toFixed(2)}</span>
          </div>
        </>
      )}
    </>
  );
}
