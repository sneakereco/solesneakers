"use client";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useState } from "react";
import {
  CheckoutPaymentDialog,
  CheckoutPaymentProvider,
  ProcessingHandoff,
  type ProcessingTarget,
} from "@/components/checkout/CheckoutPaymentDialog";
import {
  CheckoutOutcomeProvider,
  CheckoutOutcome,
} from "@/Modules/Checkout/Source/Client";
import { useSession } from "@/contexts/SessionContext";

export function CheckoutLayoutProviders({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const path = usePathname();
  const [target, setTarget] = useState<ProcessingTarget | null>(null);
  const [retiredOrder, setRetiredOrder] = useState<string | null>(null);
  const [mounted, setMounted] = useState<ProcessingTarget | null>(null);
  const [delayed, setDelayed] = useState<ProcessingTarget | null>(null);
  const [checking, setChecking] = useState<ProcessingTarget | null>(null);
  const ownerId = session.user?.id ?? null;
  useLayoutEffect(() => {
    if (!target || mounted === target) return;
    // Only a mounted observer can acknowledge the handoff. A route change or
    // Suspense fallback alone cannot prove that confirmation has started.
    const expires = Date.now() + 10_000;
    const resume = () => {
      if (Date.now() >= expires) setDelayed(target);
    };
    const timer = setTimeout(() => setDelayed(target), 10_000);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
      setDelayed(null);
      setChecking(null);
    };
  }, [target, mounted]);
  if (
    target &&
    ((session.status === "ready" && ownerId !== target.ownerId) ||
      path === "/checkout/cancel")
  ) {
    if (session.status === "ready" && ownerId !== target.ownerId)
      setRetiredOrder(target.orderId);
    setTarget(null);
    setMounted(null);
  }
  const recovering = target && delayed === target && mounted !== target;
  // A verified receipt already has an authoritative result. If its route stalls,
  // take that handoff inline without issuing a second order lookup.
  const showOutcome =
    recovering &&
    (checking === target ||
      target.destination === "success" ||
      session.status !== "ready");
  function checkStatus() {
    // The observer verifies owner, credential, pair and device before any GET.
    setChecking(target);
  }
  return (
    <CheckoutPaymentProvider>
      <CheckoutOutcomeProvider
        observation={session.isCurrent}
        ownerId={session.user?.id ?? null}
        account={Boolean(session.user)}
        path={path}
      >
        <ProcessingHandoff.Provider
          value={{ target, begin: setTarget, mounted: setMounted, retiredOrder }}
        >
          {recovering && session.status === "checking" ? (
            <CheckoutPaymentDialog open progress={{ stage: "observing_order" }} />
          ) : showOutcome ? (
            <CheckoutOutcome
              entry="success"
              original={target}
              onRetryAccess={checkStatus}
            />
          ) : recovering ? (
            <CheckoutPaymentDialog
              open
              progress={{ stage: "recovering_original_order", delayed: true }}
              onCheckStatus={checkStatus}
            />
          ) : (
            children
          )}
        </ProcessingHandoff.Provider>
      </CheckoutOutcomeProvider>
    </CheckoutPaymentProvider>
  );
}
