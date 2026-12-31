// src/components/admin/shipping/CreateLabelForm.tsx
"use client";
import type { QueueAccess } from "../useAdminOrderQueue";
import { LabelRecovery } from "./LabelRecovery";
import { ShippingCompanions } from "./ShippingCompanions";
import { useAsyncAction } from "@/components/ui/useAsyncAction";
import {
  adminCommand,
  rememberProviderCheck,
  transitionProviderCheck,
  pendingProviderCheck,
} from "@/components/admin/admin-command";
import { useId, useEffect } from "react";
import type {
  AdminShippingContext,
  LabelAddress,
  ShippingGroupSummary,
  ShippingIssue,
} from "@/lib/shipping/admin/contracts";

import { useMemo, useState } from "react";
import { X, AlertCircle, CheckCircle2 } from "lucide-react";

import { ModalPortal } from "@/components/ui/ModalPortal";
import type { ShippingAddress } from "@/types/domain/shipping";

type ShippingAddressDraft = {
  name: string;
  phone: string;
  line1: string;
  line2: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
};

type ParcelDraft = {
  weight: number;
  length: number;
  width: number;
  height: number;
};

type AddressValidationStatus = "idle" | "validating" | "valid" | "invalid";

type AddressErrors = {
  line1?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  country?: string;
  phone?: string;
};

type EasyPostRate = {
  id: string;
  carrier?: string | null;
  service?: string | null;
  rate?: string | null;
  currency?: string | null;
  delivery_days?: number | null;
  estimated_delivery_days?: number | null;
};

type OrderSummary = {
  id: string;
  shipping?: unknown;
};

type Props = {
  queueAccess?: QueueAccess;
  open: boolean;
  invoker?: HTMLElement | null;
  order: OrderSummary | null;
  originLine?: string | null;
  initialPackage?: ParcelDraft | null;
  onClose: () => void;
  onSuccess: () => void;
  onUnconfirmed?: (orderId: string) => void;
  onExistingLabel?: (message: string) => void;
  onResolved?: () => void;
};

const resolveShippingAddress = (value: unknown): ShippingAddress | null => {
  if (!value) {
    return null;
  }
  if (Array.isArray(value)) {
    return (value[0] ?? null) as ShippingAddress | null;
  }
  if (typeof value === "object") {
    return value as ShippingAddress;
  }
  return null;
};

const clean = (v: unknown) => (typeof v === "string" ? v.trim() : "");

const money = (rateStr?: string | null, currency?: string | null) => {
  const rate = Number(rateStr ?? "");
  if (Number.isFinite(rate)) {
    return `${currency?.toUpperCase() === "USD" || !currency ? "$" : ""}${rate.toFixed(2)}`;
  }
  return rateStr ?? "-";
};

const formatDeliveryEstimate = (days?: number | null) => {
  if (!days || days <= 0) {
    return null;
  }
  const businessDays = Math.ceil(days);
  if (businessDays === 1) {
    return "Next business day";
  }
  if (businessDays === 2) {
    return "2 business days";
  }
  if (businessDays <= 5) {
    return `${businessDays} business days`;
  }
  const calendarDays = Math.ceil(businessDays * 1.4);
  return `${calendarDays} days`;
};

// Client-side address validation
const validateAddress = (address: ShippingAddressDraft): AddressErrors => {
  const errors: AddressErrors = {};

  if (!address.phone || address.phone.length < 10) {
    errors.phone = "Phone number required (10+ digits)";
  }

  if (!address.line1 || address.line1.length < 3) {
    errors.line1 = "Street address is required";
  }

  if (!address.city || address.city.length < 2) {
    errors.city = "City is required";
  }

  if (!address.state || address.state.length !== 2) {
    errors.state = "State must be 2 letters (e.g., CA, NY)";
  }

  if (!address.postal_code || !/^\d{5}(-\d{4})?$/.test(address.postal_code)) {
    errors.postal_code = "ZIP code must be 5 digits or 5+4 format";
  }

  if (!address.country || address.country.length !== 2) {
    errors.country = "Country must be 2 letters (e.g., US)";
  }

  return errors;
};

// Map API errors to user-friendly messages
const getErrorMessage = (error: string): string => error;

export function CreateLabelForm({
  open,
  queueAccess,
  invoker,
  order,
  originLine,
  initialPackage,
  onClose,
  onSuccess,
  onUnconfirmed,
  onExistingLabel,
  onResolved,
}: Props) {
  const id = useId();
  const ratesAction = useAsyncAction();
  const buyAction = useAsyncAction();
  const [unknown, setUnknown] = useState(false);
  const orderId = order?.id ?? null;

  const initialRecipient: ShippingAddressDraft = useMemo(() => {
    const shipping = resolveShippingAddress(order?.shipping);
    return {
      name: clean(shipping?.name) || "",
      phone: clean(shipping?.phone) || "",
      line1: clean(shipping?.line1) || "",
      line2: clean(shipping?.line2) || "",
      city: clean(shipping?.city) || "",
      state: clean(shipping?.state) || "",
      postal_code: clean(shipping?.postal_code) || "",
      country: clean(shipping?.country) || "US",
    };
  }, [order]);

  const initialParcel: ParcelDraft = useMemo(() => {
    return initialPackage ?? { weight: 16, length: 12, width: 12, height: 12 };
  }, [initialPackage]);

  const [recipient, setRecipient] = useState<ShippingAddressDraft>(initialRecipient);
  const [parcel, setParcel] = useState<ParcelDraft>(initialParcel);
  const [addressErrors, setAddressErrors] = useState<AddressErrors>({});
  const [validationStatus, setValidationStatus] =
    useState<AddressValidationStatus>("idle");

  const [weightInput, setWeightInput] = useState<string>(String(initialParcel.weight));
  const [lengthInput, setLengthInput] = useState<string>(String(initialParcel.length));
  const [widthInput, setWidthInput] = useState<string>(String(initialParcel.width));
  const [heightInput, setHeightInput] = useState<string>(String(initialParcel.height));

  const [shipmentId, setShipmentId] = useState<string | null>(null);
  const [rates, setRates] = useState<EasyPostRate[]>([]);
  const [selectedRateId, setSelectedRateId] = useState<string | null>(null);

  const [isGettingRates, setIsGettingRates] = useState(false);
  const [isPurchasing, setIsPurchasing] = useState(false);

  const [error, setError] = useState<string>("");
  const [success, setSuccess] = useState<string>("");

  const [context, setContext] = useState<AdminShippingContext | null>(null);
  const [group, setGroup] = useState<ShippingGroupSummary | null>(null);
  const [dirty, setDirty] = useState(false);
  const [suggestion, setSuggestion] = useState<LabelAddress | null>(null);
  const [savingAddress, setSavingAddress] = useState(false);
  const [quote, setQuote] = useState<{
    id: string;
    revision: number;
    expiresAt: string;
  } | null>(null);
  const [reload, setReload] = useState(0);
  const toDraft = (address: LabelAddress): ShippingAddressDraft => ({
    ...address,
    line2: address.line2 ?? "",
    postal_code: address.postalCode,
  });
  useEffect(() => {
    if (!open || !orderId) return;
    const controller = new AbortController();
    void Promise.all([
      adminCommand<{ context: AdminShippingContext }>(
        `/api/admin/shipping/address?orderId=${orderId}`,
        { method: "GET" },
        controller.signal,
      ),
      adminCommand<{ attempt: { state: string } | null }>(
        `/api/admin/shipping/labels?orderId=${orderId}`,
        { method: "GET" },
        controller.signal,
      ),
      adminCommand<{ group: ShippingGroupSummary }>(
        `/api/admin/shipping/companions?orderId=${orderId}`,
        { method: "GET" },
        controller.signal,
      ),
    ])
      .then(([addressResult, attemptResult, groupResult]) => {
        if (controller.signal.aborted) return;
        if (
          !addressResult.response.ok ||
          !addressResult.data?.context ||
          !attemptResult.response.ok ||
          !groupResult.response.ok ||
          !groupResult.data?.group
        )
          throw new Error("Unable to load current shipping details.");
        const nextContext = addressResult.data.context,
          nextGroup = groupResult.data.group;
        if (
          nextContext.primaryOrderId !== nextGroup.primaryOrderId ||
          nextContext.revision !== nextGroup.revision ||
          [...nextContext.orderIds].sort().join(",") !==
            [...nextGroup.orderIds].sort().join(",")
        )
          throw new Error("Shipping package changed while loading.");
        setGroup(nextGroup);
        setContext(addressResult.data.context);
        setRecipient(toDraft(addressResult.data.context.recipient));
        setDirty(false);
        const blocked =
          attemptResult.data?.attempt && attemptResult.data.attempt.state !== "failed";
        setUnknown(Boolean(blocked));
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setContext(null);
          setGroup(null);
          setError(
            "Unable to load current shipping details. Close and reopen this editor to retry.",
          );
        }
      });
    return () => controller.abort();
  }, [open, orderId, reload]);
  useEffect(() => {
    if (!quote) return;
    const timer = setTimeout(
      () => {
        setQuote(null);
        setRates([]);
        setSelectedRateId(null);
        setShipmentId(null);
      },
      Math.max(0, new Date(quote.expiresAt).getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [quote]);
  const editRecipient = (field: keyof ShippingAddressDraft, value: string) => {
    setRecipient((previous) => ({ ...previous, [field]: value }));
    setDirty(true);
    setSuggestion(null);
    setQuote(null);
    setRates([]);
    setShipmentId(null);
    setSelectedRateId(null);
    setValidationStatus("idle");
    setAddressErrors({});
  };
  const showRecipientIssues = (issues: ShippingIssue[] | undefined) => {
    const next: AddressErrors = {};
    for (const issue of issues ?? [])
      if (issue.side === "recipient" && issue.field) {
        const key = issue.field === "postalCode" ? "postal_code" : issue.field;
        if (["line1", "city", "state", "postal_code", "country", "phone"].includes(key))
          next[key as keyof AddressErrors] = issue.message;
      }
    setAddressErrors(next);
    setValidationStatus(Object.keys(next).length ? "invalid" : "idle");
  };
  const saveAddress = async () => {
    if (!context || !orderId || (queueAccess && !queueAccess.canCommand())) return;
    setSavingAddress(true);
    setError("");
    setSuggestion(null);
    setQuote(null);
    setRates([]);
    setSelectedRateId(null);
    try {
      const { response, data } = await adminCommand<{
        context?: AdminShippingContext;
        error?: string;
        suggestedAddress?: LabelAddress;
        issues?: ShippingIssue[];
      }>("/api/admin/shipping/address", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId,
          expectedRevision: context.revision,
          address: { ...recipient, postalCode: recipient.postal_code },
          affectedOrderIds: context.orderIds,
          reviewedContext: context,
        }),
      });
      if (queueAccess && !queueAccess.isCurrent()) return;
      if (!response.ok || !data?.context) {
        showRecipientIssues(data?.issues);
        setSuggestion(data?.suggestedAddress ?? null);
        setError(data?.error ?? "Address could not be saved.");
        if (response.status === 409) setReload((value) => value + 1);
        return;
      }
      setContext(data.context);
      setRecipient(toDraft(data.context.recipient));
      setDirty(false);
      setValidationStatus("valid");
      setAddressErrors({});
    } catch {
      setError("Address verification is unavailable. Try validating again.");
    } finally {
      setSavingAddress(false);
    }
  };

  const [previousInputs, setPreviousInputs] = useState({ open, orderId });
  if (previousInputs.open !== open || previousInputs.orderId !== orderId) {
    setPreviousInputs({ open, orderId });
    setUnknown(false);
    setContext(null);
    setGroup(null);
    setQuote(null);
    setDirty(false);
    setSuggestion(null);
    setRecipient(initialRecipient);
    setParcel(initialParcel);
    setAddressErrors({});
    setValidationStatus("idle");

    setWeightInput(String(initialParcel.weight));
    setLengthInput(String(initialParcel.length));
    setWidthInput(String(initialParcel.width));
    setHeightInput(String(initialParcel.height));

    setShipmentId(null);
    setRates([]);
    setSelectedRateId(null);
    setIsGettingRates(false);
    setIsPurchasing(false);
    setError("");
    setSuccess("");
  }

  if (!open || !order || !orderId) {
    return null;
  }

  const handleParcelInput = (
    field: "weight" | "length" | "width" | "height",
    value: string,
  ) => {
    setQuote(null);
    setRates([]);
    setShipmentId(null);
    setSelectedRateId(null);
    const cleaned = value.replace(/[^\d.]/g, "");

    switch (field) {
      case "weight":
        setWeightInput(cleaned);
        break;
      case "length":
        setLengthInput(cleaned);
        break;
      case "width":
        setWidthInput(cleaned);
        break;
      case "height":
        setHeightInput(cleaned);
        break;
    }

    const num = Number(cleaned);
    if (Number.isFinite(num) && num >= 0) {
      setParcel((prev) => ({ ...prev, [field]: num }));
    }
  };

  const validate = () => {
    if (!(context?.origin.line1 ?? originLine)) {
      return "Origin address is not set. Set it in Shipping Settings before creating labels.";
    }

    const errors = validateAddress(recipient);
    setAddressErrors(errors);
    if (Object.keys(errors).length) setValidationStatus("invalid");
    if (Object.keys(errors).length > 0) {
      return "Please fix the address errors before continuing.";
    }

    if (!Number.isFinite(parcel.weight) || parcel.weight <= 0) {
      return "Weight must be greater than 0 oz.";
    }
    if (!Number.isFinite(parcel.length) || parcel.length <= 0) {
      return "Length must be greater than 0 inches.";
    }
    if (!Number.isFinite(parcel.width) || parcel.width <= 0) {
      return "Width must be greater than 0 inches.";
    }
    if (!Number.isFinite(parcel.height) || parcel.height <= 0) {
      return "Height must be greater than 0 inches.";
    }

    return null;
  };

  const getRates = async () => {
    if (queueAccess && !queueAccess.canCommand()) return;
    if (!context || dirty || savingAddress) return;
    const v = validate();
    if (v) {
      setError(v);
      return;
    }

    setError("");
    setSuccess("");
    setIsGettingRates(true);
    setRates([]);
    setSelectedRateId(null);
    setShipmentId(null);
    setQuote(null);

    try {
      const { response: res, data } = await adminCommand<{
        error?: string;
        issues?: ShippingIssue[];
        shipment?: {
          id: string;
          rates: EasyPostRate[];
          quoteId: string;
          revision: number;
          expiresAt: string;
        };
      }>("/api/admin/shipping/rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId,
          weight: parcel.weight,
          length: parcel.length,
          width: parcel.width,
          height: parcel.height,
          reviewedContext: context,
        }),
      });

      if (queueAccess && !queueAccess.isCurrent()) return;
      if (!res.ok) {
        showRecipientIssues(data?.issues);
        setQuote(null);
        setError(getErrorMessage(data?.error || "Failed to fetch rates."));
        if (res.status === 409) {
          setContext(null);
          setGroup(null);
          setReload((value) => value + 1);
        }
        return;
      }

      const nextShipmentId = data?.shipment?.id ?? null;
      const nextRates = (data?.shipment?.rates ?? []) as EasyPostRate[];

      if (!nextShipmentId) {
        setError("Rates response missing shipment ID. Please try again.");
        return;
      }
      if (nextRates.length === 0) {
        setError(
          "No rates available for the enabled carriers. Try different package dimensions or check carrier settings.",
        );
        return;
      }

      if (!data?.shipment?.quoteId) {
        setError("Rates are missing their saved quote. Request fresh rates.");
        return;
      }
      setQuote({
        id: data.shipment.quoteId,
        revision: data.shipment.revision,
        expiresAt: data.shipment.expiresAt,
      });
      setShipmentId(nextShipmentId);
      setRates(nextRates);

      const cheapest = [...nextRates].sort(
        (a, b) => Number(a.rate ?? 999999) - Number(b.rate ?? 999999),
      )[0];
      setSelectedRateId(cheapest?.id ?? nextRates[0]?.id ?? null);
    } catch {
      setError("Network error. Please check your connection and try again.");
    } finally {
      setIsGettingRates(false);
    }
  };

  const checkKey = "label:" + orderId;
  const purchase = async () => {
    if (queueAccess && !queueAccess.canCommand()) return;
    if (pendingProviderCheck(checkKey)) {
      setUnknown(true);
      return;
    }
    if (
      !quote ||
      dirty ||
      new Date(quote.expiresAt).getTime() <= Date.now() ||
      !shipmentId ||
      !selectedRateId
    ) {
      setError("Please select a shipping rate before purchasing.");
      return;
    }

    if (!transitionProviderCheck(checkKey, null, "support")) {
      setError(
        "Label purchase was not submitted. Enable tab storage in this browser and try again. If this persists, contact support with the order number.",
      );
      return;
    }
    setError("");
    setSuccess("");
    setIsPurchasing(true);

    try {
      const { response: res, data } = await adminCommand<{
        error?: string;
        issues?: ShippingIssue[];
        success?: boolean;
        message?: string;
        code?: string;
        requestId?: string;
      }>("/api/admin/shipping/labels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId,
          shipmentId,
          rateId: selectedRateId,
          quoteId: quote.id,
          expectedRevision: quote.revision,
        }),
      });

      if (res.ok && data?.success) {
        setSuccess("Label purchased.");
        transitionProviderCheck(checkKey, "support", null);
        if (!queueAccess || queueAccess.isCurrent()) onSuccess();
        return;
      }
      showRecipientIssues(data?.issues);
      if (res.status === 202) {
        rememberProviderCheck(checkKey, "unknown");
        setUnknown(true);
        setError(data?.error ?? "Purchase requires review.");
        onUnconfirmed?.(orderId);
        return;
      }
      if (
        res.status === 409 &&
        [
          "shipping_order_not_fulfillment_ready",
          "shipping_quote_stale",
          "shipping_context_changed",
        ].includes(data?.code ?? "")
      ) {
        setQuote(null);
        transitionProviderCheck(checkKey, "support", null);
        setRates([]);
        setSelectedRateId(null);
        setShipmentId(null);
        setError(data?.error ?? "The order is not ready for shipping.");
        return;
      }
      if (
        res.status === 502 &&
        data?.code === "shipping_label_purchased_without_tracking"
      ) {
        rememberProviderCheck(
          checkKey,
          "purchased_without_tracking:" + (data.requestId ?? ""),
        );
        setUnknown(true);
        setError("");
        if (!queueAccess || queueAccess.isCurrent())
          onExistingLabel?.(
            "The label was purchased through Shippo without a tracking number. Contact support.",
          );
        return;
      }
      if (res.status === 409 && data?.code === "shipping_label_already_purchased") {
        rememberProviderCheck(checkKey, "existing");
        setUnknown(true);
        setError(data.error ?? "This order already has a shipping label.");
        if (!queueAccess || queueAccess.isCurrent())
          onExistingLabel?.(
            "Existing label or fulfillment recorded. Check the order before taking further action.",
          );
        return;
      }
      if (res.status >= 400 && res.status < 500 && res.status !== 409) {
        transitionProviderCheck(checkKey, "support", null);
        setError(getErrorMessage(data?.error ?? "Label purchase declined."));
        return;
      }
      throw new Error("Unconfirmed purchase");
    } catch {
      transitionProviderCheck(checkKey, "support", "unknown");
      setUnknown(true);
      setError(
        "Label purchase is unconfirmed. Check this order and the carrier transaction history before buying another label.",
      );
      if (!queueAccess || queueAccess.isCurrent()) onUnconfirmed?.(orderId);
    } finally {
      setIsPurchasing(false);
    }
  };

  const needsCheck =
    unknown || (Boolean(pendingProviderCheck(checkKey)) && !isPurchasing);
  const hasAddressErrors = Object.keys(addressErrors).length > 0;

  return (
    <ModalPortal
      open={open}
      invoker={invoker}
      onClose={() => {
        if (!isGettingRates && !isPurchasing) onClose();
      }}
      label="Create shipping label"
    >
      <div className="max-h-[90vh] w-full max-w-6xl overflow-y-auto rounded-lg border border-zinc-800/70 bg-zinc-950">
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-zinc-800/70 bg-zinc-950 p-5">
          <div>
            <h2 className="text-lg font-semibold text-white">Create shipping label</h2>
            <div className="mt-1 text-xs text-zinc-500">
              Order #{String(orderId).slice(0, 8)}
            </div>
          </div>
          <button
            type="button"
            aria-label="Close shipping label editor"
            disabled={isGettingRates || isPurchasing}
            onClick={onClose}
            className="flex h-11 w-11 items-center justify-center text-zinc-400 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="grid grid-cols-1 gap-0 lg:grid-cols-2">
          {/* LEFT: details */}
          <div className="space-y-6 border-b border-zinc-800/70 p-5 lg:border-b-0 lg:border-r">
            <ShippingCompanions orderId={orderId} allowActions={false} snapshot={group} />
            <div className="space-y-1">
              <div className="text-xs uppercase tracking-wide text-zinc-500">
                Shipping from
              </div>
              <div className="text-sm text-zinc-200">
                {context
                  ? [
                      context.origin.name,
                      context.origin.company,
                      context.origin.line1,
                      context.origin.line2,
                      context.origin.city,
                      context.origin.state,
                      context.origin.postalCode,
                      context.origin.country,
                      context.origin.phone,
                    ]
                      .filter(Boolean)
                      .join(", ")
                  : (originLine ?? "Not set")}
              </div>
              {!(context?.origin.line1 ?? originLine) && (
                <div className="mt-1 text-xs text-red-400">
                  ⚠ Set origin in Shipping Settings
                </div>
              )}
            </div>

            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-xs uppercase tracking-wide text-zinc-500">
                  Effective label address
                </div>
                {validationStatus === "valid" && (
                  <div className="flex items-center gap-1 text-xs text-green-400">
                    <CheckCircle2 className="h-3 w-3" />
                    Address verified and saved
                  </div>
                )}
                {validationStatus === "invalid" && hasAddressErrors && (
                  <div className="flex items-center gap-1 text-xs text-red-400">
                    <AlertCircle className="h-3 w-3" />
                    Fix errors below
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 text-[11px] sm:gap-3 sm:text-sm md:grid-cols-2">
                <div>
                  <label htmlFor={`${id}-name`} className="mb-0.5 block text-gray-400">
                    Name
                  </label>
                  <input
                    id={`${id}-name`}
                    type="text"
                    value={recipient.name}
                    onChange={(event) => editRecipient("name", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    className="w-full border border-zinc-800/70 bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm"
                  />
                </div>
                <div>
                  <label htmlFor={`${id}-phone`} className="mb-0.5 block text-gray-400">
                    Phone *
                  </label>
                  <input
                    id={`${id}-phone`}
                    aria-invalid={Boolean(addressErrors.phone)}
                    aria-describedby={
                      addressErrors.phone ? `${id}-phone-error` : undefined
                    }
                    type="text"
                    value={recipient.phone}
                    onChange={(event) => editRecipient("phone", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    className={`w-full border bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm ${
                      addressErrors.phone ? "border-red-500" : "border-zinc-800/70"
                    }`}
                  />
                  {addressErrors.phone && (
                    <div id={`${id}-phone-error`} className="mt-1 text-xs text-red-400">
                      {addressErrors.phone}
                    </div>
                  )}
                </div>

                <div className="md:col-span-2">
                  <label htmlFor={`${id}-line1`} className="mb-0.5 block text-gray-400">
                    Address line 1 *
                  </label>
                  <input
                    id={`${id}-line1`}
                    aria-invalid={Boolean(addressErrors.line1)}
                    aria-describedby={
                      addressErrors.line1 ? `${id}-line1-error` : undefined
                    }
                    type="text"
                    value={recipient.line1}
                    onChange={(event) => editRecipient("line1", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    className={`w-full border bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm ${
                      addressErrors.line1 ? "border-red-500" : "border-zinc-800/70"
                    }`}
                  />
                  {addressErrors.line1 && (
                    <div id={`${id}-line1-error`} className="mt-1 text-xs text-red-400">
                      {addressErrors.line1}
                    </div>
                  )}
                </div>
                <div className="md:col-span-2">
                  <label htmlFor={`${id}-line2`} className="mb-0.5 block text-gray-400">
                    Address line 2
                  </label>
                  <input
                    id={`${id}-line2`}
                    type="text"
                    value={recipient.line2}
                    onChange={(event) => editRecipient("line2", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    className="w-full border border-zinc-800/70 bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm"
                  />
                </div>

                <div>
                  <label htmlFor={`${id}-city`} className="mb-0.5 block text-gray-400">
                    City *
                  </label>
                  <input
                    id={`${id}-city`}
                    aria-invalid={Boolean(addressErrors.city)}
                    aria-describedby={addressErrors.city ? `${id}-city-error` : undefined}
                    type="text"
                    value={recipient.city}
                    onChange={(event) => editRecipient("city", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    className={`w-full border bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm ${
                      addressErrors.city ? "border-red-500" : "border-zinc-800/70"
                    }`}
                  />
                  {addressErrors.city && (
                    <div id={`${id}-city-error`} className="mt-1 text-xs text-red-400">
                      {addressErrors.city}
                    </div>
                  )}
                </div>
                <div>
                  <label htmlFor={`${id}-state`} className="mb-0.5 block text-gray-400">
                    State *
                  </label>
                  <input
                    id={`${id}-state`}
                    aria-invalid={Boolean(addressErrors.state)}
                    aria-describedby={
                      addressErrors.state ? `${id}-state-error` : undefined
                    }
                    type="text"
                    value={recipient.state}
                    onChange={(event) => editRecipient("state", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    maxLength={2}
                    placeholder="CA"
                    className={`w-full border bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm ${
                      addressErrors.state ? "border-red-500" : "border-zinc-800/70"
                    }`}
                  />
                  {addressErrors.state && (
                    <div id={`${id}-state-error`} className="mt-1 text-xs text-red-400">
                      {addressErrors.state}
                    </div>
                  )}
                </div>
                <div>
                  <label
                    htmlFor={`${id}-postal_code`}
                    className="mb-0.5 block text-gray-400"
                  >
                    ZIP Code *
                  </label>
                  <input
                    id={`${id}-postal_code`}
                    aria-invalid={Boolean(addressErrors.postal_code)}
                    aria-describedby={
                      addressErrors.postal_code ? `${id}-postal_code-error` : undefined
                    }
                    type="text"
                    value={recipient.postal_code}
                    onChange={(event) => editRecipient("postal_code", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    placeholder="12345"
                    className={`w-full border bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm ${
                      addressErrors.postal_code ? "border-red-500" : "border-zinc-800/70"
                    }`}
                  />
                  {addressErrors.postal_code && (
                    <div
                      id={`${id}-postal_code-error`}
                      className="mt-1 text-xs text-red-400"
                    >
                      {addressErrors.postal_code}
                    </div>
                  )}
                </div>
                <div>
                  <label htmlFor={`${id}-country`} className="mb-0.5 block text-gray-400">
                    Country *
                  </label>
                  <input
                    id={`${id}-country`}
                    aria-invalid={Boolean(addressErrors.country)}
                    aria-describedby={
                      addressErrors.country ? `${id}-country-error` : undefined
                    }
                    type="text"
                    value={recipient.country}
                    onChange={(event) => editRecipient("country", event.target.value)}
                    disabled={
                      !context ||
                      savingAddress ||
                      isGettingRates ||
                      isPurchasing ||
                      unknown ||
                      queueAccess?.writable === false
                    }
                    maxLength={2}
                    placeholder="US"
                    className={`w-full border bg-zinc-900 px-2 py-1.5 text-[12px] text-white sm:text-sm ${
                      addressErrors.country ? "border-red-500" : "border-zinc-800/70"
                    }`}
                  />
                  {addressErrors.country && (
                    <div id={`${id}-country-error`} className="mt-1 text-xs text-red-400">
                      {addressErrors.country}
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-2 text-sm">
              {context && (
                <details>
                  <summary>Original order address</summary>
                  <p>
                    {context.original.name}, {context.original.line1},{" "}
                    {context.original.line2} {context.original.city},{" "}
                    {context.original.state} {context.original.postalCode}
                  </p>
                  <p>Original phone: {context.original.phone}</p>
                </details>
              )}
              {suggestion && (
                <div role="status">
                  <p>
                    Suggested address: {suggestion.line1}, {suggestion.line2}{" "}
                    {suggestion.city}, {suggestion.state} {suggestion.postalCode}
                  </p>
                  <button
                    type="button"
                    className="min-h-11 underline"
                    onClick={() => {
                      setRecipient(toDraft(suggestion));
                      setDirty(true);
                      setSuggestion(null);
                      setError("");
                    }}
                  >
                    Use suggested address
                  </button>
                  <p>Validate and save again to accept this correction.</p>
                </div>
              )}
              <button
                type="button"
                className="admin-button-secondary"
                disabled={
                  !context ||
                  savingAddress ||
                  isGettingRates ||
                  isPurchasing ||
                  unknown ||
                  queueAccess?.writable === false
                }
                onClick={() => void saveAddress()}
              >
                {savingAddress ? "Validating�" : "Validate and save address"}
              </button>
              {dirty && (
                <p>Unsaved address edits. Validate and save before requesting rates.</p>
              )}
            </div>
            <div className="space-y-3">
              <div className="text-xs uppercase tracking-wide text-zinc-500">
                Package dimensions
              </div>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <div>
                  <label
                    htmlFor={`${id}-weightInput`}
                    className="mb-1 block text-xs text-zinc-400"
                  >
                    Weight (oz)
                  </label>
                  <input
                    id={`${id}-weightInput`}
                    disabled={isGettingRates || isPurchasing || needsCheck}
                    type="text"
                    inputMode="numeric"
                    value={weightInput}
                    onChange={(e) => handleParcelInput("weight", e.target.value)}
                    className="w-full border border-zinc-800/70 bg-zinc-900 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${id}-lengthInput`}
                    className="mb-1 block text-xs text-zinc-400"
                  >
                    Length (in)
                  </label>
                  <input
                    id={`${id}-lengthInput`}
                    disabled={isGettingRates || isPurchasing || needsCheck}
                    type="text"
                    inputMode="numeric"
                    value={lengthInput}
                    onChange={(e) => handleParcelInput("length", e.target.value)}
                    className="w-full border border-zinc-800/70 bg-zinc-900 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${id}-widthInput`}
                    className="mb-1 block text-xs text-zinc-400"
                  >
                    Width (in)
                  </label>
                  <input
                    id={`${id}-widthInput`}
                    disabled={isGettingRates || isPurchasing || needsCheck}
                    type="text"
                    inputMode="numeric"
                    value={widthInput}
                    onChange={(e) => handleParcelInput("width", e.target.value)}
                    className="w-full border border-zinc-800/70 bg-zinc-900 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor={`${id}-heightInput`}
                    className="mb-1 block text-xs text-zinc-400"
                  >
                    Height (in)
                  </label>
                  <input
                    id={`${id}-heightInput`}
                    disabled={isGettingRates || isPurchasing || needsCheck}
                    type="text"
                    inputMode="numeric"
                    value={heightInput}
                    onChange={(e) => handleParcelInput("height", e.target.value)}
                    className="w-full border border-zinc-800/70 bg-zinc-900 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  void ratesAction.run(getRates);
                }}
                disabled={
                  queueAccess?.writable === false ||
                  needsCheck ||
                  isPurchasing ||
                  isGettingRates ||
                  hasAddressErrors ||
                  !context ||
                  dirty ||
                  savingAddress
                }
                aria-busy={isGettingRates}
                className="admin-button-secondary w-full disabled:cursor-not-allowed disabled:opacity-50 md:w-auto"
              >
                {isGettingRates ? "Getting rates..." : "Get shipping rates"}
              </button>

              {queueAccess?.writable === false && (
                <p role="status">
                  Order changes are unavailable until the current orders load.
                </p>
              )}
              {needsCheck && (
                <LabelRecovery
                  key={orderId}
                  orderId={orderId}
                  isCurrent={queueAccess?.isCurrent}
                  writable={queueAccess?.writable}
                  evidence={pendingProviderCheck(checkKey)}
                  onResolve={() => {
                    if (queueAccess && !queueAccess.canCommand()) return;
                    const prior = pendingProviderCheck(checkKey) ?? null;
                    if (!transitionProviderCheck(checkKey, prior, null)) {
                      setError(
                        "Unable to verify the updated tab storage. Check browser storage access and try again, or contact support with the order number.",
                      );
                      return;
                    }
                    setUnknown(false);
                    setReload((value) => value + 1);
                    setError("");
                    setRates([]);
                    setSelectedRateId(null);
                    setShipmentId(null);
                    onResolved?.();
                  }}
                />
              )}
              {error && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded border border-red-400/20 bg-red-400/10 p-3 text-sm text-red-400"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <div>{error}</div>
                </div>
              )}
              {success && (
                <div className="flex items-start gap-2 rounded border border-green-400/20 bg-green-400/10 p-3 text-sm text-green-400">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <div>{success}</div>
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: rates + purchase */}
          <div className="space-y-4 p-5">
            <div>
              <div className="text-xs uppercase tracking-wide text-zinc-500">
                Available rates
              </div>
              <div className="mt-1 text-sm text-zinc-400">
                Select a carrier and service, then purchase the label.
              </div>
            </div>

            {rates.length === 0 ? (
              <div className="rounded border border-zinc-800/70 bg-zinc-900 p-4 text-sm text-zinc-500">
                No rates yet. Enter package details and click{" "}
                <span className="text-zinc-200">Get shipping rates</span>.
              </div>
            ) : (
              <div className="max-h-[400px] space-y-2 overflow-y-auto">
                {rates.map((r) => {
                  const selected = selectedRateId === r.id;
                  const days = r.estimated_delivery_days ?? r.delivery_days ?? null;
                  const deliveryText = formatDeliveryEstimate(days);

                  return (
                    <label
                      key={r.id}
                      className={`flex cursor-pointer items-start gap-3 rounded border p-3 transition-colors ${
                        selected
                          ? "border-zinc-400 bg-zinc-800 ring-1 ring-zinc-500"
                          : "border-zinc-800/70 bg-zinc-900 hover:border-zinc-700"
                      }`}
                    >
                      <input
                        type="radio"
                        name="rate"
                        disabled={needsCheck || isPurchasing || isGettingRates}
                        checked={selected}
                        onChange={() => setSelectedRateId(r.id)}
                        className="mt-1"
                      />
                      <div className="flex-1">
                        <div className="flex items-center justify-between gap-3">
                          <div className="text-sm font-semibold text-white">
                            {String(r.carrier ?? "Carrier")} —{" "}
                            {String(r.service ?? "Service")}
                          </div>
                          <div className="text-sm font-bold text-white">
                            {money(r.rate, r.currency)}
                          </div>
                        </div>
                        <div className="mt-1 text-xs text-zinc-500">
                          {deliveryText
                            ? `Est. delivery: ${deliveryText}`
                            : "Delivery estimate unavailable"}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="space-y-3 pt-2">
              <button
                type="button"
                onClick={() => {
                  void buyAction.run(purchase);
                }}
                disabled={
                  queueAccess?.writable === false ||
                  needsCheck ||
                  isGettingRates ||
                  isPurchasing ||
                  rates.length === 0 ||
                  !shipmentId ||
                  !quote ||
                  dirty ||
                  savingAddress ||
                  !selectedRateId ||
                  !!success
                }
                className="w-full rounded bg-zinc-950 px-4 py-2 text-sm font-semibold text-white hover:bg-black disabled:cursor-not-allowed disabled:bg-zinc-700"
              >
                {isPurchasing ? "Purchasing label..." : "Purchase shipping label"}
              </button>

              <div className="rounded border border-zinc-800/70 bg-zinc-900 p-3 text-xs text-zinc-500">
                <strong className="text-zinc-400">Note:</strong> After purchase, the label
                will be stored in the order and a tracking notification will be queued for
                the customer. You can reprint it anytime from the order details.
              </div>
            </div>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
