"use client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/contexts/SessionContext";
import { SESSION_REVALIDATING } from "@/lib/auth/session-events";
import { isAdminRole } from "@/config/constants/roles";
import { useHydrated } from "@/components/ui/useHydrated";
import { configuredMeasurement, isApprovedMeasurementHostname } from "./host-gate";
import { getAnalyticsConsent, setAnalyticsConsent } from "./consent";
import {
  capture,
  getCheckoutTrackingContext,
  initializeMeasurement,
  verifyMeasurementIdentity,
  revokeMeasurement,
  setMeasurementAccount,
  suspendMeasurementAccount,
} from "./client";
import { safePathname, type ConsentReadState } from "./contract";
import { listenForFallbackWithdrawal, withdrawalKey } from "./preference-marker";
import { ConsentBanner } from "./ConsentBanner";
import { CheckoutMeasurement, ViewGrant } from "./view-grant";

const config = configuredMeasurement();
export function MeasurementProvider({ children }: { children: ReactNode }) {
  const {
    user,
    role,
    isLoading,
    sessionRevision = 0,
    sessionAvailable = true,
    refreshSession,
    isIdentityCurrent,
  } = useSession();
  const userId = user?.id ?? null;
  const pathname = usePathname();
  const hydrated = useHydrated();
  const measurementPath = safePathname(pathname);
  const preferencePath =
    measurementPath || pathname === "/account" || pathname?.startsWith("/account/");
  const canSetPreferences = Boolean(
    config &&
      hydrated &&
      isApprovedMeasurementHostname(window.location.hostname, config.environment) &&
      preferencePath &&
      !(role && isAdminRole(role)),
  );
  const allowed = canSetPreferences && Boolean(measurementPath);
  const [state, setState] = useState<ConsentReadState>({ choice: "loading" });
  const [verified, setVerified] = useState<{
    receiptId: string;
    accountId: string | null;
    revision: number;
  } | null>(null);
  const grant =
    allowed &&
    !isLoading &&
    state.choice === "accepted" &&
    verified?.receiptId === state.receiptId &&
    sessionAvailable &&
    verified.revision === sessionRevision &&
    verified.accountId === userId
      ? verified.receiptId
      : null;
  const checkoutPhase =
    !allowed || (state.choice !== "accepted" && state.choice !== "loading")
      ? "off"
      : grant
        ? "ready"
        : "hydrating";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const sequence = useRef(0);
  const invalidateRequests = useCallback(() => ++sequence.current, []);
  const saving = useRef(false);
  const lastPage = useRef("");
  useLayoutEffect(() => {
    if (isLoading || !sessionAvailable) suspendMeasurementAccount();
    else setMeasurementAccount(userId, !allowed);
    window.addEventListener(SESSION_REVALIDATING, suspendMeasurementAccount);
    return () =>
      window.removeEventListener(SESSION_REVALIDATING, suspendMeasurementAccount);
  }, [allowed, isLoading, sessionAvailable, userId]);
  const accepted = state.choice === "accepted";
  useEffect(() => {
    if (!accepted || !allowed || !refreshSession) return;
    let refreshing = false;
    const resume = () => {
      if (refreshing) return;
      refreshing = true;
      void refreshSession().finally(() => {
        refreshing = false;
      });
    };
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) resume();
    };
    window.addEventListener("focus", resume);
    window.addEventListener("online", resume);
    window.addEventListener("pageshow", restored);
    return () => {
      window.removeEventListener("focus", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("pageshow", restored);
    };
  }, [accepted, allowed, refreshSession]);
  const refresh = useCallback(() => {
    if (!canSetPreferences || saving.current) return;
    const current = invalidateRequests();
    void getAnalyticsConsent().then(
      (next) => {
        if (current === sequence.current)
          setState((prior) =>
            prior.choice === "accepted" &&
            next.choice === "accepted" &&
            prior.receiptId === next.receiptId
              ? prior
              : next,
          );
      },
      () => {
        if (current === sequence.current) {
          setState({ choice: "unavailable" });
          setVerified(null);
          suspendMeasurementAccount();
        }
      },
    );
  }, [canSetPreferences, invalidateRequests]);
  useEffect(() => {
    if (canSetPreferences) refresh();
    function withdrawFromPeer(pending: boolean) {
      invalidateRequests();
      revokeMeasurement();
      setVerified(null);
      setState(pending ? { choice: "declined", pending: true } : { choice: "declined" });
    }
    const stopFallbackListener = listenForFallbackWithdrawal(withdrawFromPeer);
    const stored = (e: StorageEvent) => {
      if (e.key === withdrawalKey) {
        if (e.newValue === "1") {
          withdrawFromPeer(true);
          return;
        }
        refresh();
      }
    };
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", stored);
    return () => {
      invalidateRequests();
      stopFallbackListener?.();
      window.removeEventListener("online", refresh);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("storage", stored);
    };
  }, [canSetPreferences, refresh, invalidateRequests]);
  useEffect(() => {
    if (state.choice !== "declined" || !state.pending) return;
    const timer = window.setTimeout(refresh, 30000);
    return () => window.clearTimeout(timer);
  }, [state, refresh]);
  useEffect(() => {
    let current = true;
    if (
      !allowed ||
      !config ||
      state.choice === "loading" ||
      state.choice === "unavailable"
    ) {
      lastPage.current = "";
      return;
    }
    if (state.choice !== "accepted") {
      revokeMeasurement();
      lastPage.current = "";
      return;
    }
    if (
      isLoading ||
      !sessionAvailable ||
      (isIdentityCurrent && !isIdentityCurrent(userId))
    )
      return;
    setMeasurementAccount(userId, false);
    initializeMeasurement(config, state);
    let timer: number | undefined;
    async function measure(receiptId: string, canRetry: boolean) {
      const result = await verifyMeasurementIdentity();
      if (!current) return;
      if (result === "unavailable" && canRetry) {
        timer = window.setTimeout(() => {
          void measure(receiptId, false);
        }, 5000);
        return;
      }
      if (result === "ready" && getCheckoutTrackingContext())
        setVerified({ receiptId, accountId: userId, revision: sessionRevision });
    }
    void measure(state.receiptId, true);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [
    allowed,
    isLoading,
    sessionAvailable,
    sessionRevision,
    state,
    userId,
    isIdentityCurrent,
  ]);
  useEffect(() => {
    if (!allowed || isLoading || !grant) return;
    const page = grant + pathname;
    if (page !== lastPage.current && getCheckoutTrackingContext()) {
      lastPage.current = page;
      capture({ event: "public_page_viewed" });
    }
  }, [allowed, isLoading, grant, pathname]);
  async function choose(choice: "accepted" | "declined") {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setError(false);
    const current = invalidateRequests();
    if (choice === "declined") {
      setVerified(null);
      setState({ choice: "declined", pending: true });
    }
    try {
      const next = await setAnalyticsConsent(choice);
      if (current !== sequence.current) return false;
      setState(next);
      return next.choice === choice && (next.choice !== "declined" || !next.pending);
    } catch {
      if (current === sequence.current) setError(true);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <ViewGrant.Provider value={grant}>
      <CheckoutMeasurement.Provider value={checkoutPhase}>
        {children}
      </CheckoutMeasurement.Provider>
      {canSetPreferences && !isLoading && (
        <ConsentBanner state={state} busy={busy} error={error} onChoice={choose} />
      )}
    </ViewGrant.Provider>
  );
}
