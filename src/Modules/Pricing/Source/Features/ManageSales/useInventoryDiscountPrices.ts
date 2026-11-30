"use client";

import { useEffect, useState } from "react";
import {
  readInventoryDiscountPrices,
  type InventoryDiscountProduct,
} from "./sale-client";

export function useInventoryDiscountPrices(ids: string[], refresh = 0) {
  const selection = ids.join(",");
  const [snapshot, setSnapshot] = useState<{
    selection: string;
    refresh: number;
    products: InventoryDiscountProduct[];
    error?: string;
  } | null>(null);
  useEffect(() => {
    if (!selection) return;
    const controller = new AbortController();
    void readInventoryDiscountPrices(selection.split(","), controller.signal)
      .then((products) => {
        if (!controller.signal.aborted) setSnapshot({ selection, refresh, products });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setSnapshot({
            selection,
            refresh,
            products: [],
            error: "Current discount prices could not be loaded.",
          });
      });
    return () => controller.abort();
  }, [selection, refresh]);
  return snapshot?.selection === selection && snapshot.refresh === refresh
    ? snapshot
    : null;
}
