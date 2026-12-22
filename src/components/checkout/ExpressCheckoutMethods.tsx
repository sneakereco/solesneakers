import { Loader2 } from "lucide-react";

import { CheckoutLegalNotice } from "@/components/checkout/CheckoutLegalNotice";

export function ExpressCheckoutMethods({
  payDescriptionId,
  applePayReady,
  applePayError,
  disabled = false,
  loading,
  onRetry,
  onApplePayClick,
}: {
  payDescriptionId?: string;
  applePayReady: boolean;
  applePayError?: "unavailable" | "unsupported" | null;
  disabled?: boolean;
  loading: boolean;
  onRetry?(): void;
  onApplePayClick(): void;
}) {
  return (
    <section
      data-checkout-replay-block
      className="order-1"
      aria-labelledby="express-checkout-heading"
      hidden={!loading && !applePayReady && !applePayError && !onRetry}
    >
      <h2 id="express-checkout-heading" className="text-center text-sm text-zinc-600">
        Express checkout
      </h2>
      {loading && !applePayReady ? (
        <div role="status" className="mt-3 flex justify-center text-zinc-500">
          <Loader2
            aria-hidden="true"
            className="h-6 w-6 animate-spin motion-reduce:animate-none"
          />
          <span className="sr-only">Loading express checkout</span>
        </div>
      ) : null}
      <div className="mt-4 grid grid-cols-1 gap-2">
        <button
          id="square-apple-pay-container"
          type="button"
          hidden={!applePayReady}
          disabled={disabled}
          aria-describedby={payDescriptionId}
          aria-label="Pay with Apple Pay"
          className="h-12 w-full rounded bg-black [-apple-pay-button-style:black] [-apple-pay-button-type:plain] [-webkit-appearance:-apple-pay-button]"
          onClick={onApplePayClick}
        />
      </div>
      {(applePayError || onRetry) && !loading && !applePayReady && (
        <div className="text-center">
          <p role="status">
            {applePayError === "unsupported"
              ? "Apple Pay isn't available for this checkout."
              : "Apple Pay couldn't load."}
          </p>
          {onRetry && (
            <button
              type="button"
              className="min-h-11 underline"
              disabled={disabled}
              onClick={onRetry}
            >
              Retry Apple Pay
            </button>
          )}
        </div>
      )}
      {applePayReady ? <CheckoutLegalNotice express /> : null}
      <div className="my-6 flex items-center gap-4 text-xs uppercase text-zinc-400">
        <span className="h-px flex-1 bg-zinc-200" /> or
        <span className="h-px flex-1 bg-zinc-200" />
      </div>
    </section>
  );
}
