"use client";

import {
  observeCheckoutDevice,
  observeClearedFinancialPair,
  observeStoredGuestAccess,
  readFinancialPair,
} from "@/Modules/Checkout/Source/Features/Outcomes/client-session";
import type { PaymentProgress } from "./use-payment-progress";
import { FeedbackLink } from "@/components/ui/FeedbackLink";

import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type ReactNode,
} from "react";

import { CheckoutAddressReview } from "@/components/checkout/CheckoutAddressReview";
import type { ShippingAddress } from "@/lib/checkout/shipping-address-validation";
import type { ShippingAddressValidationError } from "@/lib/checkout/shipping-address-validation";
import { stopCheckoutReplayForPayment } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/replay-controller";

type CheckoutTarget = {
  source: "checkout";
  orderId: string;
  ownerId: string | null;
  token: string | null;
  pair: string | null;
  currentPair: () => string | null;
  acknowledgeSettlement: () => void;
  settled: () => boolean;
  credentialCurrent: () => boolean;
  deviceCurrent: () => boolean;
  destination: "processing" | "success";
};
// A status link can also stall while transferring a verified receipt. It
// inherits the link's authority, never an unrelated financial attempt.
export type ProcessingTarget =
  | CheckoutTarget
  | {
      source: "link";
      destination: "success";
      orderId: string;
      ownerId: string | null;
      token: string | null;
    };
export function captureProcessingTarget(
  orderId: string,
  ownerId: string | null,
  token: string | null,
  destination: ProcessingTarget["destination"],
): CheckoutTarget {
  const pair = readFinancialPair();
  let cleared: (() => boolean) | undefined;
  return {
    source: "checkout",
    orderId,
    ownerId,
    token,
    destination,
    pair,
    currentPair: () => (cleared ? (cleared() ? pair : null) : readFinancialPair()),
    acknowledgeSettlement: () => {
      cleared = observeClearedFinancialPair();
    },
    settled: () => Boolean(cleared?.()),
    credentialCurrent: observeStoredGuestAccess(),
    deviceCurrent: observeCheckoutDevice(ownerId),
  };
}
export const ProcessingHandoff = createContext<{
  target: ProcessingTarget | null;
  retiredOrder: string | null;
  begin: Dispatch<SetStateAction<ProcessingTarget | null>>;
  mounted: (target: ProcessingTarget) => void;
} | null>(null);
export function useProcessingHandoff() {
  return useContext(ProcessingHandoff)?.begin;
}

type PaymentDialogProps = {
  open: boolean;
  preparing?: boolean;
  progress?: PaymentProgress;
  onCheckStatus?: () => void;
  cartRecovery?: boolean;
  providerActive?: boolean;
  loadingProvider?: "Afterpay" | "Cash App Pay" | null;
  addressReview?: ShippingAddressValidationError | null;
  onAcceptAddress?: (
    address: ShippingAddress,
    confirmation?: string,
    override?: boolean,
  ) => void;
  totalReview?: number | null;
  onConfirmTotal?: () => void;
  cashAppReapproval?: boolean;
  afterpayReadyTotal?: number | null;
  onOpenAfterpay?: () => void;
  walletReview?: ReactNode;
  error?: string | null;
  onDismiss?: () => void;
};

const PaymentDialogContext = createContext<Dispatch<
  SetStateAction<PaymentDialogProps>
> | null>(null);

export function CheckoutPaymentProvider({ children }: { children: ReactNode }) {
  const [props, setProps] = useState<PaymentDialogProps>({ open: false });
  return (
    <PaymentDialogContext.Provider value={setProps}>
      {children}
      <PaymentDialogContent {...props} />
    </PaymentDialogContext.Provider>
  );
}

export function CheckoutPaymentDialog(props: PaymentDialogProps) {
  const setDialog = useContext(PaymentDialogContext);
  useLayoutEffect(() => {
    if (props.open) stopCheckoutReplayForPayment();
    setDialog?.(props);
    // A retiring screen cannot close a replacement screen's dialog.
    return () =>
      setDialog?.((current) => (current === props ? { open: false } : current));
  }, [setDialog, props]);
  return setDialog ? null : <PaymentDialogContent {...props} />;
}

function PaymentDialogContent({
  open,
  providerActive = false,
  preparing = false,
  progress,
  onCheckStatus,
  cartRecovery = false,
  loadingProvider = null,
  error,
  onDismiss,
  addressReview,
  onAcceptAddress,
  totalReview = null,
  onConfirmTotal,
  cashAppReapproval = false,
  afterpayReadyTotal = null,
  onOpenAfterpay,
  walletReview,
}: PaymentDialogProps) {
  const approval = progress?.stage === "awaiting_customer_approval" ? progress : null;
  const cancellable = !!approval;
  const recovering = progress?.stage === "recovering_original_order";
  const showingProgress =
    !error &&
    !addressReview &&
    totalReview === null &&
    !cashAppReapproval &&
    afterpayReadyTotal === null &&
    !walletReview;
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    // Native provider challenges must be able to receive focus above our loader.
    if (element.open && (!open || element.matches(":modal") === providerActive)) {
      element.close();
    }
    if (open && !element.open) {
      if (providerActive) element.show();
      else element.showModal();
    }
  }, [open, providerActive]);

  return (
    <>
      {open && (
        <div
          aria-hidden="true"
          className={`fixed inset-0 z-50 ${showingProgress ? "bg-[var(--storefront-surface)]" : "bg-black/50"}`}
          style={providerActive ? { pointerEvents: "none" } : undefined}
        />
      )}
      <dialog
        data-checkout
        data-checkout-replay-block
        ref={dialog}
        aria-labelledby="checkout-payment-title"
        aria-describedby="checkout-payment-description"
        onCancel={(event) => {
          event.preventDefault();
          if (
            cancellable ||
            error ||
            addressReview ||
            totalReview !== null ||
            cashAppReapproval ||
            afterpayReadyTotal !== null ||
            walletReview
          ) {
            onDismiss?.();
          }
        }}
        className="fixed inset-0 z-[60] m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border-0 bg-white p-8 text-center text-zinc-900 shadow-xl backdrop:bg-transparent"
      >
        {(showingProgress || afterpayReadyTotal !== null) && (
          <div
            aria-hidden="true"
            className={`mx-auto mb-5 h-10 w-10 animate-spin rounded-full border-4 border-zinc-200 border-t-zinc-900 motion-reduce:animate-none ${afterpayReadyTotal !== null ? "hidden" : ""}`}
          />
        )}
        <h2 id="checkout-payment-title" className="text-xl font-semibold">
          {recovering
            ? "Checking your original payment"
            : walletReview
              ? "Complete your checkout details"
              : addressReview
                ? "Review your shipping address"
                : totalReview !== null
                  ? "Review your updated total"
                  : cashAppReapproval
                    ? "Confirm in Cash App"
                    : afterpayReadyTotal !== null
                      ? "Continue to Afterpay"
                      : error
                        ? "Payment could not be completed"
                        : preparing
                          ? "Preparing your order"
                          : loadingProvider
                            ? `Loading ${loadingProvider}…`
                            : "Processing your payment"}
        </h2>
        {addressReview && (
          <p className="mt-3 text-sm font-semibold">
            Check your shipping address to continue.
          </p>
        )}
        <p
          id="checkout-payment-description"
          role={error ? "alert" : "status"}
          className="mt-3 text-sm text-zinc-600"
        >
          {recovering
            ? "Confirmation is taking longer than expected. Check your order status before paying again."
            : approval?.delayed
              ? "Still waiting for " +
                approval.provider +
                " approval. You can keep waiting or cancel this approval."
              : approval && !loadingProvider
                ? approval.provider === "card"
                  ? "Complete any verification requested by your card issuer."
                  : "Complete your payment approval in " + approval.provider + "."
                : (walletReview
                    ? "Your wallet left out a few details. Complete them below to finish this payment."
                    : addressReview
                      ? addressReview.suggestedAddress
                        ? "Choose the shipping address to use for this payment."
                        : "We could not verify this shipping address as deliverable. Check the street, apartment, city, state, and ZIP code, then save your correction."
                      : totalReview !== null
                        ? "The address changed your total. Confirm the amount before continuing."
                        : cashAppReapproval
                          ? "Approve the updated total with Cash App to finish your order."
                          : afterpayReadyTotal !== null
                            ? `Open Afterpay to approve your $${(afterpayReadyTotal / 100).toFixed(2)} payment.`
                            : error) ||
                  (preparing
                    ? "Checking your checkout details and total…"
                    : loadingProvider
                      ? `Complete your payment approval in ${loadingProvider}.`
                      : "This may take a few seconds. Please keep this page open while we process your payment and confirm your order. Don't submit another payment.")}
        </p>
        {recovering && onCheckStatus && (
          <button
            type="button"
            className="mt-5 rounded-lg bg-zinc-900 px-5 py-3 font-medium text-white"
            onClick={onCheckStatus}
          >
            Check order status
          </button>
        )}
        {cartRecovery && error && (
          <FeedbackLink href="/cart" className="mt-3 block underline">
            Review your cart
          </FeedbackLink>
        )}
        {walletReview}
        {addressReview && onAcceptAddress && (
          <CheckoutAddressReview
            key={JSON.stringify(addressReview.enteredAddress)}
            review={addressReview}
            onContinue={onAcceptAddress}
          />
        )}
        {totalReview !== null && (
          <button
            type="button"
            onClick={onConfirmTotal}
            className="mt-5 rounded-lg bg-zinc-900 px-5 py-3 font-medium text-white"
          >
            Confirm ${(totalReview / 100).toFixed(2)} and continue
          </button>
        )}
        {cashAppReapproval && <div id="cash-app-address-confirmation" className="mt-5" />}
        {afterpayReadyTotal !== null && (
          <button
            type="button"
            autoFocus
            onClick={onOpenAfterpay}
            className="mt-5 rounded-lg bg-zinc-900 px-5 py-3 font-medium text-white"
          >
            Open Afterpay
          </button>
        )}
        {(cancellable ||
          error ||
          addressReview ||
          totalReview !== null ||
          cashAppReapproval ||
          afterpayReadyTotal !== null ||
          walletReview) && (
          <button
            type="button"
            onClick={onDismiss}
            className="mt-6 rounded-lg bg-zinc-900 px-5 py-3 font-medium text-white"
          >
            {approval?.delayed
              ? "Cancel approval"
              : cancellable ||
                  addressReview ||
                  totalReview !== null ||
                  cashAppReapproval ||
                  afterpayReadyTotal !== null ||
                  walletReview
                ? "Cancel checkout"
                : "Return to checkout"}
          </button>
        )}
      </dialog>
    </>
  );
}
