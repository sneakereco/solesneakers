"use client";

import { useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/contexts/SessionContext";
import { beginCheckoutReplay } from "./replay-controller";
import { useViewGrant } from "./view-grant";

export function CheckoutReplay() {
  const receiptId = useViewGrant();
  const pathname = usePathname();
  const { status, role, user, sessionRevision, isIdentityCurrent } = useSession();
  const ownerId = user?.id ?? null;
  useLayoutEffect(() => {
    if (
      pathname !== "/checkout" ||
      !receiptId ||
      status !== "ready" ||
      (ownerId ? role !== "customer" : role !== null)
    )
      return;
    return beginCheckoutReplay(receiptId, () => isIdentityCurrent(ownerId));
  }, [pathname, receiptId, status, role, ownerId, sessionRevision, isIdentityCurrent]);
  return null;
}
