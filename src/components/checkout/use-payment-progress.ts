import { useLayoutEffect, useState } from "react";
import { createApprovalLifetime } from "@/Modules/Checkout/Source/Features/Payments/approval-lifetime";

export type PaymentProgress =
  | { stage: "reviewing" | "submitting" | "observing_order" }
  | { stage: "recovering_original_order"; delayed: boolean }
  | { stage: "awaiting_customer_approval"; provider: string; delayed: boolean };

export function usePaymentProgress() {
  const [approvals] = useState(createApprovalLifetime);
  const [progress, setProgress] = useState<PaymentProgress>({ stage: "reviewing" });
  useLayoutEffect(() => {
    const resume = () => approvals.check();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("pageshow", resume);
    return () => {
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
      approvals.retire("retired");
    };
  }, [approvals]);
  return { approvals, progress, setProgress };
}
