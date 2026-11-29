"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { withRequestDeadline } from "@/lib/http/request-deadline";
import { readSelectedPriceBatch } from "./resolve-prices";
import { type PriceBatch, type PriceSelection } from "./price-contract";

type Clock = Pick<PriceBatch, "evaluatedAt" | "nextChangeAt">;
const maxDelay = 2_147_483_647;

// The relative deadline comes from the DB clock. Long deadlines need multiple
// waits because browsers coerce setTimeout's delay to a signed 32-bit integer.
export function usePriceRefresh(
  clock: Clock | null | undefined,
  refresh: () => void,
  active = Boolean(clock),
  scheduleBoundary = true,
) {
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    if (scheduleBoundary && clock?.nextChangeAt) {
      const due =
        performance.now() +
        Date.parse(clock.nextChangeAt) -
        Date.parse(clock.evaluatedAt);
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
  }, [clock, refresh, active, scheduleBoundary]);
}

type LiveState = "ready" | "refreshing" | "unavailable";
export function useLivePrices(
  selection: PriceSelection,
  initial: PriceBatch,
): { state: LiveState; batch: PriceBatch; retry(): void };
export function useLivePrices(
  selection: PriceSelection,
  initial: PriceBatch | null,
): { state: LiveState; batch: PriceBatch | null; retry(): void };
export function useLivePrices(selection: PriceSelection, initial: PriceBatch | null) {
  const key = JSON.stringify(selection);
  type Observation = {
    key: string;
    initial: PriceBatch | null;
    state: LiveState;
    batch: PriceBatch | null;
  };
  const [observation, setObservation] = useState<Observation | null>(null);
  const pending = useRef<AbortController | null>(null);
  const current =
    observation?.key === key && observation.initial === initial ? observation : null;
  const batch = current?.batch ?? initial;
  const state = current?.state ?? (batch?.prices.length ? "ready" : "unavailable");
  useEffect(
    () => () => {
      pending.current?.abort();
      pending.current = null;
    },
    [key, initial],
  );
  const retry = useCallback(() => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const update = (nextState: Observation["state"], fresh?: PriceBatch) => {
      if (!controller.signal.aborted)
        setObservation((previous) => ({
          key,
          initial,
          state: nextState,
          batch:
            fresh ??
            (previous?.key === key && previous.initial === initial
              ? previous.batch
              : initial),
        }));
    };
    update("refreshing");
    void withRequestDeadline(async (signal) => {
      const response = await fetch("/api/store/prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: key,
        signal,
        cache: "no-store",
      });
      if (!response.ok) throw Error("Current pricing unavailable");
      return readSelectedPriceBatch(
        JSON.parse(key) as PriceSelection,
        await response.json(),
      );
    }, controller.signal)
      .then(
        (fresh) => update("ready", fresh),
        () => update("unavailable"),
      )
      .finally(() => {
        if (pending.current === controller) pending.current = null;
      });
  }, [key, initial]);
  usePriceRefresh(batch, retry, true, state === "ready");
  return { state, batch, retry };
}
