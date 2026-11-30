"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { withRequestDeadline } from "@/lib/http/request-deadline";
import {
  productOfferMediaType,
  readProductOffer,
  readSelectedPriceBatch,
} from "./resolve-prices";
import { type PriceBatch, type PriceSelection } from "./price-contract";

type Clock = Pick<PriceBatch, "evaluatedAt" | "nextChangeAt">;
const maxDelay = 2_147_483_647;

function dueAt(clock: Clock | null | undefined, requestedAt: number) {
  return clock?.nextChangeAt
    ? requestedAt + (Date.parse(clock.nextChangeAt) - Date.parse(clock.evaluatedAt))
    : Infinity;
}

// The request began no later than DB evaluation. Its monotonic start therefore
// gives a conservative deadline even when clocks differ or delivery is slow.
// A server-rendered first observation can use navigation start (time origin).
export function usePriceRefresh(
  clock: Clock | null | undefined,
  refresh: () => void,
  active = Boolean(clock),
  scheduleBoundary = true,
  requestedAt = 0,
) {
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    if (scheduleBoundary && clock?.nextChangeAt) {
      const due = dueAt(clock, requestedAt);
      const schedule = () => {
        const remaining = Math.ceil(due - performance.now());
        if (remaining > 0)
          timer = window.setTimeout(schedule, Math.min(maxDelay, remaining));
        else refresh();
      };
      schedule();
    }
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
    };
  }, [clock, refresh, active, scheduleBoundary, requestedAt]);
}

type LiveState = "ready" | "refreshing" | "unavailable";
type Observation = {
  key: string;
  initial: PriceBatch | null;
  state: LiveState;
  batch: PriceBatch | null;
  requestedAt: number;
  availableVariantIds?: string[];
};
type LivePrices<Batch extends PriceBatch | null> = {
  state: LiveState;
  batch: Batch;
  availableVariantIds?: string[];
  retry(): void;
  isFresh(): boolean;
};
export function useLivePrices(
  selection: PriceSelection,
  initial: PriceBatch,
  detailProductId?: string,
): LivePrices<PriceBatch>;
export function useLivePrices(
  selection: PriceSelection,
  initial: PriceBatch | null,
  detailProductId?: string,
): LivePrices<PriceBatch | null>;
export function useLivePrices(
  selection: PriceSelection,
  initial: PriceBatch | null,
  detailProductId?: string,
): LivePrices<PriceBatch | null> {
  const key = JSON.stringify(selection);
  const [observation, setObservation] = useState<Observation | null>(null);
  const pending = useRef<AbortController | null>(null);
  const current =
    observation?.key === key && observation.initial === initial ? observation : null;
  const batch = current?.batch ?? initial;
  // An SSR result with a boundary may have spent its entire remaining interval
  // in transit or a navigation cache. Confirm it before enabling purchase.
  const state =
    current?.state ??
    (batch?.prices.length
      ? batch.nextChangeAt
        ? "refreshing"
        : "ready"
      : "unavailable");
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [key, initial, detailProductId],
  );
  const retry = useCallback(() => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const update = (next: Partial<Observation> & { state: LiveState }) => {
      if (!controller.signal.aborted)
        setObservation((previous) => ({
          batch: initial,
          requestedAt: 0,
          ...(previous?.key === key && previous.initial === initial ? previous : {}),
          key,
          initial,
          ...next,
        }));
    };
    update({ state: "refreshing" });
    void withRequestDeadline(async (signal) => {
      // A response crossing a boundary is never published. Allow one immediate
      // reread, bounded by the same deadline as the original request.
      for (let attempt = 0; attempt < 2; attempt++) {
        const requestedAt = performance.now();
        const response = await fetch("/api/store/prices", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(detailProductId ? { Accept: productOfferMediaType } : {}),
          },
          body: key,
          signal,
          cache: "no-store",
        });
        if (!response.ok) throw Error("Current pricing unavailable");
        const data: unknown = await response.json();
        const fresh = detailProductId
          ? readProductOffer(detailProductId, data)
          : { batch: readSelectedPriceBatch(JSON.parse(key) as PriceSelection, data) };
        if (performance.now() < dueAt(fresh.batch, requestedAt))
          return { ...fresh, requestedAt };
      }
      throw Error("Current price observations expired in transit");
    }, controller.signal)
      .then(
        (fresh) => update({ state: "ready", ...fresh }),
        () => update({ state: "unavailable" }),
      )
      .finally(() => {
        if (pending.current === controller) pending.current = null;
      });
  }, [key, initial, detailProductId]);
  useEffect(() => {
    if (initial?.nextChangeAt) retry();
  }, [initial, retry]);
  usePriceRefresh(batch, retry, true, state === "ready", current?.requestedAt);
  const isFresh = () =>
    state === "ready" && performance.now() < dueAt(batch, current?.requestedAt ?? 0);
  return {
    state,
    batch,
    availableVariantIds: current?.availableVariantIds,
    retry,
    isFresh,
  };
}
