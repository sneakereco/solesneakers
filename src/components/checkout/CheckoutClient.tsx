"use client";
import { BasketAccessNotice, type ValidationOrder } from "@/Modules/Cart/Source/Client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/contexts/SessionContext";
import { useCheckoutOwnerAccess } from "@/Modules/Checkout/Source/Features/Preparation/use-checkout-owner-access";
import {
  lookupOriginalPaymentRetry,
  originalPaymentRetryContext,
} from "@/Modules/Checkout/Source/Features/Outcomes/original-order-recovery";
import { FeedbackLink as Link, DocumentFeedbackLink } from "@/components/ui/FeedbackLink";
import { CheckoutSkeleton } from "./CheckoutSkeletons";
import { postCheckoutJson } from "@/lib/square/web-payments";
import { withRequestDeadline } from "@/lib/http/request-deadline";

import { inventoryConflict } from "@/Modules/Checkout/Source/Features/Preparation/reservation-contract";
import { provenConflictMessage, needsBasketReview } from "@/Modules/Cart/Source/Client";
import { useCart } from "@/components/cart/CartProvider";
import type { CartItem } from "@/types/domain/cart";
import { variantPriceSchema } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-contract";
import { summarizeMerchandise } from "@/Modules/Pricing/Source/Features/ResolvePrices/price-summary";
import { CheckoutContactSection } from "@/components/checkout/CheckoutContactSection";
import { CheckoutDeliverySection } from "@/components/checkout/CheckoutDeliverySection";
import { CheckoutHeader } from "@/components/checkout/CheckoutHeader";
import {
  CheckoutPaymentDialog,
  useProcessingHandoff,
  captureProcessingTarget,
} from "@/components/checkout/CheckoutPaymentDialog";
import {
  CheckoutOrderSummary,
  type CheckoutQuoteState,
} from "@/components/checkout/CheckoutOrderSummary";
import {
  SquarePaymentMethods,
  CheckoutCartUnavailable,
  CheckoutConfirmationDelayed,
  type CheckoutPreparationContext,
  type CheckoutPaymentAddress,
  type PaymentMethod,
  type PreparedCheckout,
  type WalletCheckoutContext,
  type WalletShippingDestination,
} from "@/components/checkout/SquarePaymentMethods";
import {
  getOrCreateCheckoutDeviceSessionId,
  capturePreparedAttempt,
  readGuestOrderAccess,
  needsOriginalRecovery,
  observeStoredGuestAccess,
  originalRecoveryContext,
  resolveCheckoutAttempt,
  recoverOriginalOrder,
  useCheckoutRegistration,
  useProcessingCredential,
} from "@/Modules/Checkout/Source/Client";
import type {
  CheckoutBillingAddress,
  CheckoutPickupContact,
  CheckoutQuoteRequest,
  CheckoutQuoteResponse,
  CheckoutTotals,
  PaymentPermitRequest,
  PrepareCheckoutRequest,
} from "@/lib/checkout/checkout-request";
import {
  checkoutPickupContactSchema,
  checkoutQuoteDestinationSchema,
  checkoutShippingAddressSchema,
} from "@/lib/checkout/checkout-request";
import type {
  CheckoutAddressForm,
  CheckoutPageData,
} from "@/lib/checkout/checkout-page-data";
import {
  ShippingAddressValidationError,
  shippingUnavailableBeforeReservation,
} from "@/lib/checkout/shipping-address-validation";
import { z } from "zod";
import { getCheckoutTrackingContext } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/client";
import { useCheckoutStart } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/use-checkout-start";
import { hasUsableCheckout } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/triggers";
import { CheckoutReplay } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/CheckoutReplay";
import { stopCheckoutReplayForPayment } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/replay-controller";

type Fulfillment = "ship" | "pickup";
type OriginalRetry = NonNullable<Awaited<ReturnType<typeof lookupOriginalPaymentRetry>>>;

function retryDetailsKey(
  details: Pick<
    PrepareCheckoutRequest,
    "buyerEmail" | "fulfillment" | "shippingAddress" | "pickupContact"
  >,
) {
  return JSON.stringify([
    details.buyerEmail,
    details.fulfillment,
    details.shippingAddress,
    details.pickupContact ?? null,
  ]);
}

function normalizedAddress(address: CheckoutAddressForm): CheckoutPaymentAddress | null {
  const parsed = checkoutShippingAddressSchema.safeParse({
    ...address,
    line2: address.line2.trim() || null,
  });
  return parsed.success ? { ...parsed.data, line2: parsed.data.line2 ?? null } : null;
}

const quoteCents = z.number().int().nonnegative();
function isCents(value: unknown): value is number {
  return quoteCents.safeParse(value).success;
}
const quoteTotals = z.strictObject({
  subtotalCents: quoteCents,
  shippingCents: quoteCents,
  totalCents: quoteCents,
});
const quotePricing = {
  merchandise: z.strictObject({
    regularSubtotalCents: quoteCents,
    savingsCents: quoteCents,
    subtotalCents: quoteCents,
  }),
  prices: z.array(variantPriceSchema),
};
const checkoutQuoteReply = z.discriminatedUnion("completeness", [
  z.strictObject({
    completeness: z.literal("exact"),
    totals: quoteTotals.extend({ taxCents: quoteCents }),
    quoteFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    ...quotePricing,
  }),
  z.strictObject({
    completeness: z.literal("preliminary"),
    totals: quoteTotals.extend({ taxCents: z.null() }),
    quoteFingerprint: z.null(),
    ...quotePricing,
  }),
]);

type ObservedCheckoutLine = Pick<CartItem, "productId" | "variantId" | "priceCents">;

class CheckoutCartPriceChanged extends CheckoutCartUnavailable {
  constructor() {
    super("Cart prices changed. Review your cart before paying.");
  }
}

function assertQuoteMatchesObservedCart(
  quote: CheckoutQuoteResponse,
  observedItems: readonly ObservedCheckoutLine[],
) {
  if (
    quote.prices.length !== observedItems.length ||
    !quote.prices.every(({ productId, variantId, unitPriceCents }, index) => {
      const observed = observedItems[index];
      return (
        observed.productId === productId &&
        observed.variantId === variantId &&
        observed.priceCents === unitPriceCents
      );
    })
  )
    throw new CheckoutCartPriceChanged();
}

export async function requestCheckoutQuote(
  input: CheckoutQuoteRequest,
  observedItems: readonly ObservedCheckoutLine[],
  signal?: AbortSignal,
): Promise<CheckoutQuoteResponse> {
  return withRequestDeadline(async (requestSignal) => {
    const response = await fetch("/api/checkout/quote", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: requestSignal,
      body: JSON.stringify(input),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.error || "Unable to calculate checkout totals");
    }
    const invalid = () => new Error("Unable to verify checkout totals.");
    const parsed = checkoutQuoteReply.safeParse(data);
    if (!parsed.success) throw invalid();
    const { prices, merchandise, totals } = parsed.data;
    if (
      prices.length !== input.items.length ||
      !prices.every(
        (price, i) =>
          price.productId === input.items[i].productId &&
          price.variantId === input.items[i].variantId,
      )
    )
      throw invalid();
    const expected = summarizeMerchandise(
      prices.map((price, i) => ({
        quantity: input.items[i].quantity,
        price,
      })),
    );
    if (
      merchandise.regularSubtotalCents !== expected.regularSubtotalCents ||
      merchandise.savingsCents !== expected.savingsCents ||
      merchandise.subtotalCents !== expected.subtotalCents ||
      totals.subtotalCents !== expected.subtotalCents ||
      totals.totalCents !==
        totals.subtotalCents + totals.shippingCents + (totals.taxCents ?? 0)
    )
      throw invalid();
    assertQuoteMatchesObservedCart(parsed.data, observedItems);
    return parsed.data;
  }, signal);
}

export function checkoutBasketKey(items: readonly CartItem[]) {
  return JSON.stringify(
    items.map((item) => [
      item.productId,
      item.variantId,
      item.quantity,
      item.priceCents,
      item.availability,
      item.previousPriceCents,
      item.pricing?.regularUnitCents,
      item.pricing?.savingsUnitCents,
      item.pricing?.appliedSale?.id,
      item.pricing?.appliedSale?.revision,
      item.pricing?.appliedSale?.name,
      item.pricing?.appliedSale?.percentage,
    ]),
  );
}

type CheckoutPreparePayload = {
  items: CheckoutQuoteRequest["items"];
  fulfillment: Fulfillment;
  paymentMethod: PaymentPermitRequest["method"];
  buyerEmail: string;
  shippingAddress: CheckoutPaymentAddress | null;
  billingAddress: CheckoutBillingAddress | null;
  pickupContact?: CheckoutPickupContact | null;
  quoteFingerprint: string;
  shippingConfirmation?: string;
  shippingAddressOverride?: boolean;
  recoveryOnly?: true;
  idempotencyKey: string;
  deviceSessionId: string;
  trackingContext?: ReturnType<typeof getCheckoutTrackingContext>;
};

export function buildCheckoutPreparePayload(
  input: CheckoutPreparePayload,
): CheckoutPreparePayload {
  return input;
}

export function CheckoutClient({ initialData }: { initialData: CheckoutPageData }) {
  const { status, user } = useSession();
  const router = useRouter();
  const ownerId = user?.id ?? null;
  const mismatch =
    status === "ready" &&
    (initialData.ownerId !== ownerId || initialData.isGuest !== (ownerId === null));
  useEffect(() => {
    if (mismatch) router.refresh();
  }, [mismatch, ownerId, router]);
  if (mismatch)
    return (
      <>
        <CheckoutPaymentDialog open={false} />
        <section role="status" className="p-6 text-center">
          <p>Updating your checkout details…</p>
          <button
            type="button"
            className="mt-3 underline"
            onClick={() => router.refresh()}
          >
            Refresh checkout
          </button>
          <DocumentFeedbackLink className="ml-3 underline" href="/checkout">
            Reload checkout
          </DocumentFeedbackLink>
        </section>
      </>
    );
  return (
    <OwnerCheckout
      key={initialData.ownerId === null ? "guest" : "account:" + initialData.ownerId}
      initialData={initialData}
      verified={status === "ready"}
    />
  );
}

function OwnerCheckout({
  initialData,
  verified,
}: {
  initialData: CheckoutPageData;
  verified: boolean;
}) {
  const cart = useCart();
  const { items, isReady: cartReady, scopeValidationToOrder, boundBasketGuard } = cart;
  const router = useRouter();
  const scopes = useCheckoutRegistration();
  const remember = useProcessingCredential();
  const beginHandoff = useProcessingHandoff();
  const credential = useRef(remember);
  useLayoutEffect(() => {
    credential.current = remember;
  }, [remember]);
  const activeAttempt = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => activeAttempt.current?.abort(), []);
  const isReady =
    verified &&
    cartReady &&
    !cart.writePending &&
    cart.validationStatus !== "error" &&
    cart.validationStatus !== "loading";
  // An owned prepare can finish during a visibility check; attach its reference
  // through the newly verified connection when that continuation resumes.
  const pendingScope = useRef<ValidationOrder | null>(null);
  const readyScopeAction = useRef<typeof scopeValidationToOrder | null>(null);
  useLayoutEffect(() => {
    readyScopeAction.current = isReady ? scopeValidationToOrder : null;
    function register(order: ValidationOrder, action: typeof scopeValidationToOrder) {
      const release = action(order);
      scopes?.register(order.orderId, order.guestAccessToken ?? null, release);
    }
    if (readyScopeAction.current && pendingScope.current) {
      register(pendingScope.current, readyScopeAction.current);
      pendingScope.current = null;
    }
    return () => {
      readyScopeAction.current = null;
    };
  }, [isReady, scopeValidationToOrder, initialData.ownerId, scopes]);
  const { isCurrent, status } = useSession();
  const [hasOpened, setHasOpened] = useState(false);
  if (isReady && items.length && !hasOpened) setHasOpened(true);
  const [isRedirecting, setIsRedirecting] = useState(false);
  const [email, setEmail] = useState(initialData.customer.email);
  const [fulfillment, setFulfillment] = useState<Fulfillment>("ship");
  const [address, setAddress] = useState(() => ({ ...initialData.customer.address }));
  const [quoteState, setQuoteState] = useState<CheckoutQuoteState>({
    status: "loading",
  });
  const [resolvedQuote, setResolvedQuote] = useState<{
    key: string;
    observation: () => boolean;
  } | null>(null);
  const [quoteRevision, setQuoteRevision] = useState(0);
  const requestSequence = useRef(0);
  const [needsRecovery, setNeedsRecovery] = useState(() =>
    needsOriginalRecovery(initialData.ownerId),
  );
  const [recoveryLookup, setRecoveryLookup] = useState<"idle" | "checking" | "failed">(
    "idle",
  );
  const lookupFlight = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => lookupFlight.current?.abort(), []);
  const stockBlocked = items.some(needsBasketReview);
  const basketKey = checkoutBasketKey(items);
  const currentBasket = useRef(basketKey);
  const latestCart = useRef(cart);
  const captureView = useRef(cart.captureForCheckout);
  useLayoutEffect(() => {
    if (verified && cartReady) {
      captureView.current = cart.captureForCheckout;
      latestCart.current = cart;
    }
  }, [verified, cartReady, cart]);
  useLayoutEffect(() => {
    if (verified && cartReady) currentBasket.current = basketKey;
  }, [basketKey, verified, cartReady]);
  const checkoutItems = useMemo(
    () =>
      items.map((item) => ({
        productId: item.productId,
        variantId: item.variantId,
        quantity: item.quantity,
      })),
    [items],
  );
  const usableCheckout = hasUsableCheckout({
    cartReady: isReady,
    itemCount: items.length,
    isRedirecting: isRedirecting || needsRecovery || stockBlocked,
  });
  useCheckoutStart(
    usableCheckout,
    cart.hasCartView ? JSON.stringify(checkoutItems) : null,
    isCurrent,
  );
  const shippingAddress = useMemo(
    () => (fulfillment === "ship" ? normalizedAddress(address) : null),
    [address, fulfillment],
  );
  const [retryRevision, setRetryRevision] = useState(0);
  const [retryEvidence, setRetryEvidence] = useState<{
    original: OriginalRetry;
    basketKey: string;
    observation: () => boolean;
    bound: () => boolean;
  } | null>(null);
  const retryDestination = JSON.stringify(shippingAddress);
  const retryEmail = email.trim().toLowerCase();
  const retryFormKey = retryDetailsKey({
    buyerEmail: retryEmail,
    fulfillment,
    shippingAddress,
    pickupContact:
      fulfillment === "pickup"
        ? checkoutPickupContactSchema.safeParse({
            name: address.name,
            phone: address.phone,
          }).data
        : null,
  });
  const currentRetryForm = useRef(retryFormKey);
  useLayoutEffect(() => {
    currentRetryForm.current = retryFormKey;
  }, [retryFormKey]);
  const qualifiedRetry =
    isReady &&
    stockBlocked &&
    !needsRecovery &&
    retryEvidence?.observation === isCurrent &&
    retryEvidence.basketKey === basketKey &&
    retryEvidence.original.expiresAt > Date.now() &&
    retryEvidence.original.current()
      ? retryEvidence.original
      : null;
  const originalRetry =
    qualifiedRetry && retryDetailsKey(qualifiedRetry.payload) === retryFormKey
      ? qualifiedRetry
      : null;
  const originalDetails =
    qualifiedRetry && !originalRetry ? qualifiedRetry.payload : null;

  useEffect(() => {
    if (
      !isReady ||
      !stockBlocked ||
      needsRecovery ||
      items.some((line) => line.availability || line.previousPriceCents !== undefined) ||
      (activeAttempt.current && retryRevision === 0)
    )
      return;
    const original = originalPaymentRetryContext(initialData.ownerId);
    if (
      !original ||
      JSON.stringify(original.payload.items) !== JSON.stringify(checkoutItems)
    )
      return;
    const controller = new AbortController();
    let expiration: number | undefined;
    const bound = boundBasketGuard(original.scope, items, true);
    void (async () => {
      const current = await bound;
      if (controller.signal.aborted || !isCurrent() || !current()) return;
      const result = await lookupOriginalPaymentRetry(original, controller.signal);
      if (
        controller.signal.aborted ||
        !result ||
        !isCurrent() ||
        !current() ||
        result.lines.length !== items.length ||
        !items.every((item) =>
          result.lines.some(
            (line) =>
              line.productId === item.productId &&
              line.variantId === item.variantId &&
              line.quantity === item.quantity &&
              line.unitPriceCents === item.priceCents,
          ),
        )
      )
        return;
      setRetryEvidence({
        original: result,
        basketKey,
        observation: isCurrent,
        bound: current,
      });
      expiration = window.setTimeout(
        () => {
          setRetryEvidence((saved) => (saved?.original === result ? null : saved));
        },
        Math.max(0, result.expiresAt - Date.now()),
      );
    })().catch(() => {});
    return () => {
      controller.abort();
      window.clearTimeout(expiration);
      setRetryEvidence((saved) => (saved?.observation === isCurrent ? null : saved));
    };
  }, [
    isReady,
    stockBlocked,
    needsRecovery,
    items,
    checkoutItems,
    basketKey,
    isCurrent,
    retryRevision,
    initialData.ownerId,
    boundBasketGuard,
  ]);

  function onDefinitiveDecline() {
    setRetryEvidence(null);
    void latestCart.current
      .recheckAvailability()
      .catch(() => false)
      .finally(() => {
        setRetryRevision((revision) => revision + 1);
      });
  }

  function isQualifiedRetryCurrent(original: OriginalRetry) {
    return (
      readyScopeAction.current !== null &&
      isCurrent() &&
      original.current() &&
      original.expiresAt > Date.now() &&
      currentBasket.current === basketKey &&
      currentRetryForm.current === retryFormKey &&
      retryEvidence?.bound()
    );
  }
  const assertOriginalRetryCurrent = () => {
    if (!originalRetry || !isQualifiedRetryCurrent(originalRetry))
      throw Error("Your checkout changed. Review your original order before paying.");
  };

  function restoreOriginalDetails() {
    if (!qualifiedRetry || !originalDetails || !isQualifiedRetryCurrent(qualifiedRetry))
      return;
    const {
      buyerEmail,
      fulfillment: originalFulfillment,
      shippingAddress: originalShipping,
      pickupContact,
    } = originalDetails;
    setEmail(buyerEmail ?? "");
    setFulfillment(originalFulfillment);
    if (originalShipping)
      setAddress({ ...originalShipping, line2: originalShipping.line2 ?? "" });
    else if (pickupContact) setAddress((current) => ({ ...current, ...pickupContact }));
  }
  const quoteKey = JSON.stringify({
    items: checkoutItems,
    fulfillment,
    shippingAddress,
    quoteRevision,
    basketKey,
    stockBlocked,
    needsRecovery,
  });

  const quoteObservation = useMemo(
    () => ({ key: quoteKey, observation: isCurrent }),
    [quoteKey, isCurrent],
  );
  const activeQuoteObservation = useRef<typeof quoteObservation | null>(null);
  useLayoutEffect(() => {
    activeQuoteObservation.current = quoteObservation;
    return () => {
      activeQuoteObservation.current = null;
    };
  }, [quoteObservation]);

  const priceRefresh = useRef<typeof quoteObservation | null>(null);
  const reconcileChangedQuote = useCallback(
    (error: CheckoutCartPriceChanged, requestId: number) => {
      if (
        activeQuoteObservation.current !== quoteObservation ||
        requestSequence.current !== requestId ||
        !isCurrent() ||
        currentBasket.current !== basketKey
      )
        return;
      const shouldRefresh = priceRefresh.current !== quoteObservation;
      requestSequence.current += 1;
      setResolvedQuote(quoteObservation);
      setQuoteState({ status: "error", message: error.message });
      // A validation returning the same values can restart the quote effect.
      // Keep the retry control visible if its new quote still disagrees.
      if (!shouldRefresh) return;
      priceRefresh.current = quoteObservation;
      void latestCart.current.recheckAvailability().catch(() => false);
    },
    [basketKey, isCurrent, quoteObservation],
  );

  useEffect(() => {
    if (!isReady || checkoutItems.length === 0 || stockBlocked || needsRecovery) {
      return;
    }
    const requestId = ++requestSequence.current;
    const controller = new AbortController();
    const currentRequest = () =>
      !controller.signal.aborted &&
      requestSequence.current === requestId &&
      activeQuoteObservation.current === quoteObservation;
    const delay = fulfillment === "ship" && shippingAddress ? 300 : 0;
    const timer = window.setTimeout(() => {
      if (!currentRequest() || !isCurrent()) return;
      setQuoteState((current) => ({
        status: "loading",
        quote: current.quote,
      }));
      void requestCheckoutQuote(
        {
          items: checkoutItems,
          fulfillment,
          shippingAddress,
        },
        items,
        controller.signal,
      )
        .then((quote) => {
          if (currentRequest()) {
            setResolvedQuote(quoteObservation);
            setQuoteState({ status: "ready", quote });
          }
        })
        .catch((error: unknown) => {
          if (!currentRequest()) return;
          if (error instanceof CheckoutCartPriceChanged) {
            reconcileChangedQuote(error, requestId);
            return;
          }
          setResolvedQuote(quoteObservation);
          setQuoteState({
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : "Unable to calculate checkout totals",
          });
        });
    }, delay);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // The quote observation changes with the canonical request and verified owner.
  }, [
    isReady,
    isCurrent,
    quoteObservation,
    checkoutItems,
    items,
    reconcileChangedQuote,
    fulfillment,
    shippingAddress,
    stockBlocked,
    needsRecovery,
  ]);

  // A matching basket can return before the quote from its new observation does.
  const quotePending =
    !isReady || resolvedQuote !== quoteObservation || quoteState.status === "loading";
  const requireOwner = useCheckoutOwnerAccess(
    initialData.ownerId,
    quotePending && !stockBlocked && !needsRecovery,
  );
  const quoteReady =
    !!originalRetry ||
    (!stockBlocked && !needsRecovery && !quotePending && quoteState.status === "ready");
  const exactQuote =
    originalRetry?.quote ??
    (quoteReady &&
    quoteState.status === "ready" &&
    quoteState.quote.completeness === "exact"
      ? quoteState.quote
      : null);
  const activeOwnHold =
    stockBlocked &&
    items.every((i) => !i.availability && i.previousPriceCents === undefined);
  // Keep the prepared wallet attached for its existing interaction. A new
  // authorization against scoped stock requires qualification of the original.
  const currentQuote =
    originalRetry?.quote ??
    ((stockBlocked && !activeOwnHold) || needsRecovery
      ? null
      : (quoteState.quote ?? null));

  function updateAddress(field: keyof CheckoutAddressForm, value: string) {
    setAddress((current) => ({ ...current, [field]: value }));
  }

  function requireObservedQuote(quote: CheckoutQuoteResponse) {
    try {
      assertQuoteMatchesObservedCart(quote, items);
    } catch (error) {
      if (error instanceof CheckoutCartPriceChanged)
        reconcileChangedQuote(error, requestSequence.current);
      throw error;
    }
  }

  async function requestWalletQuote(
    nextAddress: WalletShippingDestination | CheckoutPaymentAddress,
    current?: () => boolean,
  ) {
    const requestId = requestSequence.current;
    const quote = await requestCheckoutQuote(
      {
        items: checkoutItems,
        fulfillment: "ship",
        shippingAddress: nextAddress,
      },
      items,
    ).catch((error: unknown) => {
      if (error instanceof CheckoutCartPriceChanged && (!current || current()))
        reconcileChangedQuote(error, requestId);
      throw error;
    });
    await requireOwner();
    if (basketKey !== currentBasket.current)
      throw new CheckoutCartUnavailable(
        "Your cart changed. Review your items before paying.",
      );
    return quote;
  }

  async function quoteWalletShippingDestination(
    nextAddress: WalletShippingDestination,
    current?: () => boolean,
  ) {
    await requireOwner();
    if (current && !current()) throw Error("Apple Pay approval has ended.");
    if (originalRetry) {
      assertOriginalRetryCurrent();
      const originalAddress = originalRetry.payload.shippingAddress;
      const destination = checkoutQuoteDestinationSchema.parse(nextAddress);
      if (
        !originalAddress ||
        originalAddress.state !== destination.state ||
        originalAddress.postalCode !== destination.postalCode ||
        originalAddress.country !== destination.country
      )
        throw Error("Use the original shipping address for this payment.");
      return { quote: originalRetry.quote };
    }
    const nextQuote = await requestWalletQuote(nextAddress, current);
    if (nextQuote.completeness !== "exact") {
      throw new Error("Unable to calculate shipping for this destination.");
    }
    return { quote: nextQuote };
  }

  async function resolveWalletShippingContact(
    nextAddress: CheckoutPaymentAddress,
    walletEmail?: string,
  ): Promise<WalletCheckoutContext> {
    await requireOwner();
    if (originalRetry) {
      assertOriginalRetryCurrent();
      if (
        JSON.stringify(checkoutShippingAddressSchema.parse(nextAddress)) !==
          retryDestination ||
        (initialData.isGuest && walletEmail?.trim().toLowerCase() !== retryEmail)
      )
        throw Error("Use the original delivery and contact details for this payment.");
      return {
        quote: originalRetry.quote,
        shippingAddress: nextAddress,
        buyerEmail: walletEmail,
      };
    }
    const nextQuote = await requestWalletQuote(nextAddress);
    if (nextQuote.completeness !== "exact") {
      throw new Error("Unable to calculate an exact total for this address.");
    }
    return {
      quote: nextQuote,
      shippingAddress: nextAddress,
      buyerEmail: walletEmail,
    };
  }

  async function review(method: PaymentMethod, context: CheckoutPreparationContext) {
    if (originalRetry) return prepare(method, context);
    await requireOwner();
    if (needsOriginalRecovery(initialData.ownerId) || needsRecovery) {
      setNeedsRecovery(true);
      throw Error("Check your original order status before trying another payment.");
    }
    const assertCurrentBasket = () => {
      if (basketKey !== currentBasket.current)
        throw Error("Your cart changed. Review your items before paying.");
    };
    assertCurrentBasket();
    const selectedQuote = context.quote ?? exactQuote;
    if (!selectedQuote) throw Error("Complete your address to calculate your total.");
    requireObservedQuote(selectedQuote);
    const selectedAddress = context.shippingAddress ?? shippingAddress;
    const { response, data } = await postCheckoutJson(
      "/api/checkout/review",
      buildCheckoutPreparePayload({
        items: checkoutItems,
        fulfillment,
        paymentMethod: method,
        buyerEmail: (initialData.isGuest ? (context.buyerEmail ?? email) : email)
          .trim()
          .toLowerCase(),
        shippingAddress: selectedAddress,
        billingAddress: context.billingAddress ?? null,
        pickupContact:
          fulfillment === "pickup"
            ? (context.pickupContact ?? { name: address.name, phone: address.phone })
            : null,
        quoteFingerprint: selectedQuote.quoteFingerprint,
        shippingConfirmation: context.shippingConfirmation,
        shippingAddressOverride: context.shippingAddressOverride,
        idempotencyKey: crypto.randomUUID(),
        deviceSessionId: getOrCreateCheckoutDeviceSessionId(),
      }),
    );
    await requireOwner();
    assertCurrentBasket();
    if (!response.ok) {
      if (data?.code === "CHECKOUT_TOTALS_CHANGED")
        setQuoteRevision((value) => value + 1);
      if (data?.code === "INVENTORY_CONFLICT") {
        const conflicts = inventoryConflict.array().nonempty().safeParse(data.conflicts);
        if (conflicts.success)
          await latestCart.current.applyStockConflicts(
            conflicts.data,
            false,
            () => basketKey === currentBasket.current,
          );
        await requireOwner();
        await latestCart.current.recheckAvailability().catch(() => false);
        throw new CheckoutCartUnavailable(
          "An item is no longer available in the requested quantity. Review your cart before continuing.",
        );
      }
      if (
        selectedAddress &&
        [
          "SHIPPING_ADDRESS_INVALID",
          "SHIPPING_ADDRESS_SUGGESTION",
          "SHIPPING_ADDRESS_UNAVAILABLE",
        ].includes(data?.code)
      ) {
        const suggestion = checkoutShippingAddressSchema.safeParse(data.suggestedAddress);
        throw new ShippingAddressValidationError(
          data.error || "Check your shipping address.",
          selectedAddress,
          suggestion.success ? suggestion.data : undefined,
          data.shippingConfirmation,
          data.enteredShippingConfirmation,
          data.code,
        );
      }
      throw Error(
        data?.error || "Unable to review checkout. Review your cart and try again.",
      );
    }
    if (
      data?.reviewed !== true ||
      Object.entries(selectedQuote.totals).some(
        ([key, value]) => data?.totals?.[key] !== value,
      )
    )
      throw Error("Checkout totals changed. Review your total before paying.");
    return { totals: selectedQuote.totals, assertCurrentBasket };
  }

  async function prepare(
    method: PaymentMethod,
    context?: CheckoutPreparationContext,
  ): Promise<PreparedCheckout> {
    await requireOwner();
    const basketChanged = "Your cart changed. Review your items before paying.";
    const assertRenderedBasket = () => {
      if (basketKey !== currentBasket.current) throw new Error(basketChanged);
    };
    assertRenderedBasket();
    if (needsOriginalRecovery(initialData.ownerId)) {
      setNeedsRecovery(true);
      throw Error("Check your original order status before trying another payment.");
    }
    if ((stockBlocked && !originalRetry) || needsRecovery)
      throw new Error("Review your cart and check your order status before paying.");
    const buyerEmail = (initialData.isGuest ? (context?.buyerEmail ?? email) : email)
      .trim()
      .toLowerCase();
    const selectedQuote = context?.quote ?? exactQuote;
    const selectedShippingAddress = context?.shippingAddress ?? shippingAddress;
    const selectedBillingAddress = context?.billingAddress ?? null;
    const pickup =
      fulfillment === "pickup"
        ? checkoutPickupContactSchema.safeParse(
            context?.pickupContact ?? { name: address.name, phone: address.phone },
          )
        : null;
    if (pickup && !pickup.success) {
      throw new Error("Enter a pickup name and valid phone number before paying.");
    }
    const selectedPickupContact = pickup?.success ? pickup.data : null;
    if (!buyerEmail || !selectedQuote) {
      throw new Error("Complete your contact and delivery details before paying.");
    }
    if (!originalRetry) requireObservedQuote(selectedQuote);
    if (fulfillment === "ship" && !selectedShippingAddress) {
      throw new Error("Enter a complete US shipping address before paying.");
    }

    const fingerprint = (original: readonly (typeof checkoutItems)[number][]) =>
      JSON.stringify({
        items: original,
        fulfillment,
        buyerEmail,
        paymentMethod: method,
        shippingAddress: selectedShippingAddress,
        billingAddress: selectedBillingAddress,
        pickupContact: selectedPickupContact,
        quoteFingerprint: selectedQuote.quoteFingerprint,
      });
    if (originalRetry) {
      const original = originalRetry;
      assertOriginalRetryCurrent();
      const assertFinancialAttempt = () => {
        if (!original.current())
          throw Error("Your checkout changed. Review your current order.");
      };
      if (
        fingerprint(checkoutItems) !== original.fingerprint ||
        Object.entries(original.quote.totals).some(
          ([key, value]) => selectedQuote.totals[key as keyof CheckoutTotals] !== value,
        ) ||
        original.expiresAt <= Date.now()
      )
        throw Error("Your checkout changed. Review your original order before paying.");
      assertFinancialAttempt();
      const current = await latestCart.current.boundBasketGuard(
        original.scope,
        items,
        true,
      );
      await requireOwner();
      const assertCurrentBasket = () => {
        assertFinancialAttempt();
        assertRenderedBasket();
        if (
          !current() ||
          original.expiresAt <= Date.now() ||
          currentRetryForm.current !== retryFormKey
        )
          throw Error(basketChanged);
      };
      assertCurrentBasket();
      const retryAttempt = resolveCheckoutAttempt(original.fingerprint);
      if (retryAttempt.mode !== "resume" || retryAttempt.key !== original.key)
        throw Error("Your checkout changed. Review your original order before paying.");
      const onVerifiedNegative = () => {
        assertFinancialAttempt();
        if (retryAttempt.clearRecovery(initialData.ownerId, original.scope.orderId))
          setNeedsRecovery(false);
        onDefinitiveDecline();
      };
      return {
        ...original.scope,
        deviceSessionId: original.payload.deviceSessionId,
        totals: original.quote.totals,
        assertCurrentBasket,
        assertFinancialAttempt,
        protectSubmission: () => {
          assertCurrentBasket();
          retryAttempt.requireRecovery(initialData.ownerId, original.scope.orderId);
          if (!needsOriginalRecovery(initialData.ownerId))
            throw Error(
              "Checkout could not save your recovery details. No payment was submitted. Enable browser storage and try again.",
            );
          setNeedsRecovery(true);
        },
        onDefinitiveDecline: onVerifiedNegative,
        onPaymentNotSubmitted: onVerifiedNegative,
      };
    }
    const deviceSessionId = getOrCreateCheckoutDeviceSessionId();
    const submittedGrantCurrent = observeStoredGuestAccess();
    activeAttempt.current?.abort();
    const lifetime = new AbortController();
    activeAttempt.current = lifetime;
    const renderedCapture = latestCart.current.captureForCheckout;
    const attempt = await capturePreparedAttempt(
      {
        ...latestCart.current,
        bindPreparedOrder: async (id, order, signal) => {
          await requireOwner({ waitForQuote: true });
          // Final submission may already have paid while shopping changed. Bind
          // the captured unit lineage for receipt settlement; no further charge
          // may depend on today's basket matching that historical capture.
          return latestCart.current.bindPreparedOrder(
            id,
            order,
            signal,
            context?.sourceId ? undefined : true,
          );
        },
      },
      checkoutItems,
      fingerprint,
      lifetime.signal,
      () => setQuoteRevision((n) => n + 1),
      () =>
        captureView.current === renderedCapture && currentBasket.current === basketKey,
      initialData.ownerId,
    );
    const attemptKey = attempt.key;
    const rejectUnsubmitted = () => {
      if (attempt.reject()) setNeedsRecovery(false);
    };
    await requireOwner();
    assertRenderedBasket();
    if (!attempt.current() || lifetime.signal.aborted)
      throw Error("Your checkout changed. Review your current order.");
    if (attempt.recoveryOnly) {
      attempt.requireRecovery();
      setNeedsRecovery(true);
      if (attempt.discoverOriginal) {
        const original = await recoverOriginalOrder(
          initialData.ownerId,
          requireOwner,
          lifetime.signal,
        );
        if (lifetime.signal.aborted || !attempt.current())
          throw Error("Your checkout changed. Review your current order.");
        onProcessing(original.orderId, original.transientGuestAccessToken);
        router.replace(
          "/checkout/processing?orderId=" + encodeURIComponent(original.orderId),
        );
        throw Error("Checking your original order status.");
      }
    }
    const preparation = buildCheckoutPreparePayload({
      items: attempt.items,
      fulfillment,
      paymentMethod: method,
      buyerEmail,
      shippingAddress: selectedShippingAddress,
      billingAddress: selectedBillingAddress,
      pickupContact: selectedPickupContact,
      quoteFingerprint: selectedQuote.quoteFingerprint,
      shippingConfirmation: attempt.recoveryOnly
        ? undefined
        : context?.shippingConfirmation,
      shippingAddressOverride: attempt.recoveryOnly
        ? undefined
        : context?.shippingAddressOverride,
      ...(attempt.recoveryOnly ? { recoveryOnly: true as const } : {}),
      idempotencyKey: attemptKey,
      deviceSessionId,
      ...(!attempt.recoveryOnly && isCurrent()
        ? { trackingContext: getCheckoutTrackingContext() }
        : {}),
    });
    if (context?.sourceId && !attempt.recoveryOnly) {
      attempt.requireRecovery();
      if (!needsOriginalRecovery(initialData.ownerId)) {
        if (!attempt.resumed) rejectUnsubmitted();
        throw Error(
          "Checkout could not save your recovery details. No payment was submitted. Enable browser storage and try again.",
        );
      }
      setNeedsRecovery(true);
    }
    const dispatchStarted = Date.now();
    const { response, data } = await postCheckoutJson(
      context?.sourceId && !attempt.recoveryOnly
        ? "/api/checkout/submit"
        : "/api/checkout/prepare",
      context?.sourceId && !attempt.recoveryOnly
        ? {
            preparation,
            sourceId: context.sourceId,
            turnstileToken: context.turnstileToken,
          }
        : preparation,
    ).catch(() => {
      attempt.requireRecovery();
      setNeedsRecovery(true);
      throw new CheckoutConfirmationDelayed(Date.now() - dispatchStarted >= 15_000);
    });
    await requireOwner();
    if (
      context?.sourceId &&
      initialData.isGuest &&
      data?.paymentResult?.status >= 400 &&
      !submittedGrantCurrent()
    ) {
      attempt.requireRecovery();
      setNeedsRecovery(true);
      throw Error(
        "Your checkout changed. Check your original order before paying again.",
      );
    }
    if (lifetime.signal.aborted || !attempt.current())
      throw Error(
        data?.code === "INVENTORY_CONFLICT"
          ? "Your cart changed. Review your items before paying."
          : "Your checkout changed. Review your current order.",
      );
    const reverified = !isCurrent();
    // A successful prepare may have already reserved our last unit. Its scoped
    // validation below must establish the original lines before a permit can issue.
    if (!data?.paymentResult && (!response.ok || !reverified)) assertRenderedBasket();
    const observeOnly =
      data?.code === "CHECKOUT_RECOVERY_REQUIRED" &&
      z.uuid().safeParse(data?.orderId).success;
    if (!response.ok && !observeOnly) {
      if (
        !attempt.resumed &&
        data?.code === "PAYMENT_NOT_SUBMITTED" &&
        data?.paymentState === "not_submitted"
      ) {
        rejectUnsubmitted();
        throw Error(data.error || "Complete the security check and try again.");
      }
      if (
        attempt.recoveryOnly ||
        (attempt.resumed &&
          response.status === 409 &&
          data?.code !== "INVENTORY_CONFLICT" &&
          data?.code !== "CHECKOUT_RECOVERY_REQUIRED")
      ) {
        setNeedsRecovery(true);
        attempt.requireRecovery();
        throw Error(
          "Check your order status in your account or through your secure order link before trying another payment.",
        );
      }
      if (
        data?.code === "INVENTORY_CONFLICT" ||
        data?.code === "CHECKOUT_RECOVERY_REQUIRED"
      ) {
        const pending =
          "Check your order status in your account or through your secure order link before trying another payment.";
        if (
          attempt.resumed &&
          (data?.code === "CHECKOUT_RECOVERY_REQUIRED" ||
            data?.paymentState !== "not_submitted")
        )
          attempt.requireRecovery();
        const sameAttempt = () => !lifetime.signal.aborted && attempt.current();
        if (!sameAttempt())
          throw new Error("Your cart changed. Review your items before paying.");
        const conflicts = inventoryConflict.array().nonempty().safeParse(data.conflicts);
        if (
          data.code === "INVENTORY_CONFLICT" &&
          response.status === 409 &&
          conflicts.success
        ) {
          if (data.paymentState !== "not_submitted") {
            // Recovery belongs to the verified financial pair even if its Cart
            // connection has retired or its optional stock update cannot persist.
            setNeedsRecovery(true);
            void attempt.applyStockConflicts?.(conflicts.data, true, sameAttempt);
            throw new Error(pending);
          }
          const saved = await attempt.applyStockConflicts?.(
            conflicts.data,
            false,
            sameAttempt,
          );
          await requireOwner();
          if (saved?.status === "saved" && sameAttempt()) {
            const message = conflicts.data
              .map((c) =>
                provenConflictMessage(
                  items.find(
                    (i) => i.productId === c.productId && i.variantId === c.variantId,
                  )!,
                  c.reason,
                  c.availableQuantity,
                ),
              )
              .join(" ");
            rejectUnsubmitted();
            throw new Error(message);
          }
          throw new Error("Your cart changed. Review your items before paying.");
        }
        setNeedsRecovery(true);
        throw new Error(pending);
      }
      if (
        selectedShippingAddress &&
        [
          "SHIPPING_ADDRESS_INVALID",
          "SHIPPING_ADDRESS_SUGGESTION",
          "SHIPPING_ADDRESS_UNAVAILABLE",
        ].includes(data?.code)
      ) {
        if (!attempt.resumed && response.status === 422) rejectUnsubmitted();
        if (
          !attempt.resumed &&
          context?.sourceId &&
          response.status === 503 &&
          data.code === shippingUnavailableBeforeReservation.code &&
          data.paymentState === shippingUnavailableBeforeReservation.paymentState &&
          data.orderId === undefined &&
          data.paymentResult === undefined &&
          !reverified &&
          currentRetryForm.current === retryFormKey &&
          (!initialData.isGuest || submittedGrantCurrent()) &&
          attempt.clearRecovery(null)
        )
          rejectUnsubmitted();
        const suggestion = checkoutShippingAddressSchema.safeParse(
          data?.suggestedAddress,
        );
        throw new ShippingAddressValidationError(
          data.error || "Check your shipping address before continuing.",
          selectedShippingAddress,
          suggestion.success ? suggestion.data : undefined,
          typeof data?.shippingConfirmation === "string"
            ? data.shippingConfirmation
            : undefined,
          typeof data?.enteredShippingConfirmation === "string"
            ? data.enteredShippingConfirmation
            : undefined,
          data.code,
        );
      }
      if (response.status === 409) {
        rejectUnsubmitted();
        setQuoteRevision((value) => value + 1);
      }
      throw new Error(data?.error || "Unable to prepare checkout");
    }
    if (
      !z.uuid().safeParse(data?.orderId).success ||
      ![
        data?.totals?.subtotalCents,
        data?.totals?.shippingCents,
        data?.totals?.taxCents,
        data?.totals?.totalCents,
      ].every(isCents)
    ) {
      throw new Error("Checkout returned invalid payment details");
    }
    const token =
      initialData.isGuest && typeof data.guestAccessToken === "string"
        ? data.guestAccessToken
        : undefined;
    if (context?.sourceId) attempt.requireRecovery(data.orderId);
    if (observeOnly) attempt.requireRecovery(data.orderId);
    const bound = await attempt.prepared(data.orderId, token, observeOnly);
    await requireOwner();
    if (
      lifetime.signal.aborted ||
      !attempt.current() ||
      (initialData.isGuest && !attempt.credentialCurrent())
    )
      throw Error("Your checkout changed. Review your current order.");
    const stored = initialData.isGuest ? readGuestOrderAccess(data.orderId) : null;
    const guestAccessToken = token || stored || undefined;
    const transientGuestAccessToken = token && token !== stored ? token : undefined;
    if (!bound) {
      attempt.requireRecovery(data.orderId);
      onProcessing(data.orderId, transientGuestAccessToken);
      router.replace("/checkout/processing?orderId=" + encodeURIComponent(data.orderId));
      throw Error("Checking your original order status.");
    }
    const orderScope = { orderId: data.orderId, guestAccessToken };
    const registerScope = reverified
      ? latestCart.current.scopeValidationToOrder
      : readyScopeAction.current;
    if (registerScope) {
      const release = registerScope(orderScope);
      scopes?.register(data.orderId, guestAccessToken ?? null, release);
    } else pendingScope.current = orderScope;
    const boundBasketCurrent = data.paymentResult
      ? () => true
      : await latestCart.current.boundBasketGuard(orderScope, items, reverified);
    await requireOwner();
    if (!boundBasketCurrent()) {
      attempt.requireRecovery(data.orderId);
      setNeedsRecovery(true);
      throw new Error(basketChanged);
    }
    if (reverified) {
      if (
        Object.entries(selectedQuote.totals).some(
          ([key, cents]) => data.totals[key] !== cents,
        )
      ) {
        attempt.requireRecovery(data.orderId);
        setNeedsRecovery(true);
        throw new Error(
          "Checkout totals changed. Check your original order before paying.",
        );
      }
    }
    const assertFinancialAttempt = () => {
      if (
        lifetime.signal.aborted ||
        !attempt.current() ||
        (initialData.isGuest && !attempt.credentialCurrent())
      )
        throw Error("Your checkout changed. Review your current order.");
    };
    const onVerifiedNegative = () => {
      assertFinancialAttempt();
      if (attempt.clearRecovery(data.orderId)) setNeedsRecovery(false);
      onDefinitiveDecline();
    };
    return {
      assertCurrentBasket: () => {
        if (!boundBasketCurrent()) throw new Error(basketChanged);
        assertFinancialAttempt();
      },
      assertFinancialAttempt,
      onDefinitiveDecline: onVerifiedNegative,
      onPaymentNotSubmitted: onVerifiedNegative,
      orderId: data.orderId,
      guestAccessToken,
      transientGuestAccessToken,
      deviceSessionId,
      totals: data.totals,
      paymentResult: data.paymentResult,
    };
  }

  async function checkOriginalOrder() {
    if (lookupFlight.current) return;
    const controller = new AbortController();
    lookupFlight.current = controller;
    setRecoveryLookup("checking");
    try {
      const reference = await recoverOriginalOrder(
        initialData.ownerId,
        requireOwner,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      // Reassociate existing captured units without creating a new capture or
      // requiring today's basket to match. A busy/unwritable Cart cannot block
      // financial status: this optional local association has a short deadline.
      const original = originalRecoveryContext(initialData.ownerId);
      const bind = latestCart.current.bindRecoveredOrder;
      if (original?.current() && latestCart.current.isReady && bind) {
        const bound = await withRequestDeadline(
          (signal) => bind(original.key, reference.orderId, signal, original.current),
          controller.signal,
          1_000,
        ).catch(() => false);
        if (bound)
          original.recordCapturedOrder(
            reference.orderId,
            reference.transientGuestAccessToken,
          );
      }
      await requireOwner();
      if (controller.signal.aborted || (original && !original.current())) return;
      onProcessing(reference.orderId, reference.transientGuestAccessToken);
      router.replace(
        "/checkout/processing?orderId=" + encodeURIComponent(reference.orderId),
      );
    } catch {
      if (!controller.signal.aborted) setRecoveryLookup("failed");
    } finally {
      if (lookupFlight.current === controller) lookupFlight.current = null;
    }
  }
  function onProcessing(orderId: string, token?: string) {
    stopCheckoutReplayForPayment();
    credential.current?.(orderId, token);
    beginHandoff?.(
      captureProcessingTarget(
        orderId,
        initialData.ownerId,
        token ?? (initialData.isGuest ? readGuestOrderAccess(orderId) : null),
        "processing",
      ),
    );
    setIsRedirecting(true);
  }

  const canCheckOriginalOrder =
    verified && needsRecovery && needsOriginalRecovery(initialData.ownerId);
  const checkoutNotice = (
    <div role="status">
      <p>
        {needsRecovery
          ? "Check your order status before trying another payment."
          : "Review the items in your cart before paying."}
      </p>
      {canCheckOriginalOrder && (
        <button
          type="button"
          disabled={recoveryLookup === "checking"}
          className="mr-3 underline"
          onClick={() => void checkOriginalOrder()}
        >
          {recoveryLookup === "checking"
            ? "Checking original order…"
            : "Check original order"}
        </button>
      )}
      {needsRecovery && recoveryLookup === "failed" && (
        <p>
          We could not find your original order. Try checking again or open your secure
          order link.
        </p>
      )}
      {needsRecovery && (
        <a className="mr-3 underline" href="/account">
          Check order status
        </a>
      )}
      <a className="underline" href="/cart">
        Review cart
      </a>
    </div>
  );
  const originalRecipient =
    originalDetails?.shippingAddress ?? originalDetails?.pickupContact;
  const unavailableNotice = !isReady && (
    <>
      {cart.access !== "ready" && <BasketAccessNotice />}
      {cart.access === "ready" && cart.validationStatus === "error" && (
        <button type="button" onClick={cart.retryValidation}>
          Retry checkout
        </button>
      )}
      {cart.writeError && <p role="alert">{cart.writeError}</p>}
      {canCheckOriginalOrder && checkoutNotice}
    </>
  );
  if (isRedirecting)
    return (
      <CheckoutPaymentDialog open={verified} progress={{ stage: "observing_order" }} />
    );
  if (isReady && items.length === 0 && !needsRecovery)
    return (
      <main className="mx-auto max-w-2xl px-5 py-16">
        <CheckoutPaymentDialog open={false} />
        <h1>Your cart is empty</h1>
        <Link className="underline" href="/store">
          Continue shopping
        </Link>
      </main>
    );
  if (!isReady && !hasOpened) {
    return (
      <>
        <CheckoutPaymentDialog open={false} />
        {unavailableNotice}
        {cart.access === "checking" && <CheckoutSkeleton />}
      </>
    );
  }

  return (
    <>
      {unavailableNotice}
      <div
        hidden={!isReady}
        inert={!isReady}
        data-checkout
        data-checkout-replay-root
        className="min-h-screen bg-[#f3f3f3]"
      >
        {usableCheckout && <CheckoutReplay />}
        <CheckoutHeader />
        <main className="grid min-h-[calc(100vh-7rem)] w-full grid-cols-1 bg-[#f3f3f3] text-zinc-950 lg:grid-cols-[53.4%_46.6%]">
          <CheckoutOrderSummary
            className="order-1 lg:order-2"
            items={items}
            quoteState={
              originalRetry
                ? { status: "ready", quote: originalRetry.quote }
                : quotePending
                  ? { status: "loading" }
                  : quoteState
            }
            onRetry={() => setQuoteRevision((n) => n + 1)}
          />

          <section className="order-2 px-5 py-10 sm:px-8 lg:order-1 lg:ml-auto lg:w-full lg:max-w-[36.25rem] lg:px-10 lg:py-16">
            <h1 className="sr-only">Checkout</h1>
            <div className="flex flex-col">
              {isReady &&
                ((stockBlocked && !originalRetry) || needsRecovery) &&
                (originalDetails ? (
                  <section
                    data-checkout-replay-block
                    className="mb-4"
                    aria-labelledby="original-checkout-details"
                  >
                    <h2 id="original-checkout-details" className="font-semibold">
                      Original checkout details
                    </h2>
                    <p>Restore these details to retry payment for your original order.</p>
                    <p>{originalDetails.buyerEmail}</p>
                    <p>
                      {originalDetails.fulfillment === "ship"
                        ? "Shipping"
                        : "Store pickup"}
                    </p>
                    <p>{originalRecipient?.name}</p>
                    <p>{originalRecipient?.phone}</p>
                    {originalDetails.shippingAddress && (
                      <>
                        <p>{originalDetails.shippingAddress.line1}</p>
                        {originalDetails.shippingAddress.line2 && (
                          <p>{originalDetails.shippingAddress.line2}</p>
                        )}
                        <p>
                          {originalDetails.shippingAddress.city},{" "}
                          {originalDetails.shippingAddress.state}{" "}
                          {originalDetails.shippingAddress.postalCode},{" "}
                          {originalDetails.shippingAddress.country}
                        </p>
                      </>
                    )}
                    <button
                      type="button"
                      className="mt-2 underline"
                      onClick={restoreOriginalDetails}
                    >
                      Restore original details
                    </button>
                  </section>
                ) : (
                  checkoutNotice
                ))}
              <SquarePaymentMethods
                reviewOwner={{
                  verified,
                  isCurrent,
                  ownerId: initialData.ownerId,
                  checking: status === "checking",
                  refreshing:
                    quotePending &&
                    !stockBlocked &&
                    !cart.writePending &&
                    cart.validationStatus !== "error",
                  basketKey: verified && cartReady ? basketKey : undefined,
                }}
                accessSuspended={!isReady}
                recoveryRequired={needsRecovery}
                requireOwner={requireOwner}
                paymentConfig={initialData.paymentConfig}
                quote={currentQuote}
                quoteReady={quoteReady}
                originalRetry={
                  originalRetry
                    ? {
                        method: originalRetry.payload.paymentMethod,
                        assertCurrent: assertOriginalRetryCurrent,
                      }
                    : undefined
                }
                fulfillment={fulfillment}
                buyerEmail={email}
                shippingAddress={shippingAddress}
                pickupContact={
                  fulfillment === "pickup"
                    ? { name: address.name, phone: address.phone }
                    : null
                }
                isGuest={initialData.isGuest}
                quoteWalletShippingDestination={quoteWalletShippingDestination}
                resolveWalletShippingContact={resolveWalletShippingContact}
                prepare={prepare}
                review={review}
                onPaymentPending={(pending) => {
                  if (pending) stopCheckoutReplayForPayment();
                }}
                onProcessing={onProcessing}
                onCheckStatus={checkOriginalOrder}
              >
                <CheckoutContactSection
                  email={email}
                  isGuest={initialData.isGuest}
                  onEmailChange={setEmail}
                />

                <CheckoutDeliverySection
                  fulfillment={fulfillment}
                  address={address}
                  onFulfillmentChange={setFulfillment}
                  onAddressChange={updateAddress}
                />
              </SquarePaymentMethods>
            </div>
          </section>
        </main>
      </div>
    </>
  );
}
