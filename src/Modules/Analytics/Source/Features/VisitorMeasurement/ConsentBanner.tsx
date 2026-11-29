"use client";
import Link from "next/link";
import { Shield, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { OPEN_PRIVACY_CHOICES, type ConsentReadState } from "./contract";

const focusStyle =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
const actionStyle = `min-h-11 rounded-lg border border-neutral-700 px-3 py-2 text-sm font-medium hover:bg-neutral-100 disabled:opacity-50 ${focusStyle}`;

export function ConsentBanner({
  state,
  busy,
  error,
  onChoice,
}: {
  state: ConsentReadState;
  busy: boolean;
  error: boolean;
  onChoice: (choice: "accepted" | "declined") => Promise<boolean>;
}) {
  const [panel, setPanel] = useState<"automatic" | "open" | "closed">("automatic");
  const headingId = useId();
  const closeButton = useRef<HTMLButtonElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const focusRequest = useRef<"open" | "close" | null>(null);
  const canAccept = typeof navigator !== "undefined" && Boolean(navigator.locks);
  const pending = state.choice === "declined" && state.pending;
  const visible =
    panel === "open" ||
    (panel === "automatic" && (state.choice === "unknown" || pending || error));
  const openPanel = useCallback(() => {
    if (closeButton.current) closeButton.current.focus();
    else focusRequest.current = "close";
    setPanel("open");
  }, []);
  const attachCloseButton = useCallback((button: HTMLButtonElement | null) => {
    closeButton.current = button;
    if (button && focusRequest.current === "close") {
      focusRequest.current = null;
      button.focus();
    }
  }, []);
  const attachOpenButton = useCallback((button: HTMLButtonElement | null) => {
    openButton.current = button;
    if (button && focusRequest.current === "open") {
      focusRequest.current = null;
      button.focus();
    }
  }, []);
  useEffect(() => {
    window.addEventListener(OPEN_PRIVACY_CHOICES, openPanel);
    return () => window.removeEventListener(OPEN_PRIVACY_CHOICES, openPanel);
  }, [openPanel]);
  function closePanel() {
    if (openButton.current) openButton.current.focus();
    else focusRequest.current = "open";
    setPanel("closed");
  }
  if (!visible)
    return (
      <button
        ref={attachOpenButton}
        type="button"
        title="Privacy choices"
        aria-label="Privacy choices"
        aria-expanded={false}
        className={`group fixed bottom-3 left-3 z-40 grid size-11 place-items-center rounded-full border border-neutral-300 bg-white text-neutral-950 shadow-sm hover:bg-neutral-100 ${focusStyle}`}
        onClick={openPanel}
      >
        <Shield aria-hidden="true" size={20} />
        <span
          aria-hidden="true"
          className="pointer-events-none invisible absolute left-full top-1/2 ml-2 -translate-y-1/2 whitespace-nowrap rounded bg-neutral-950 px-2 py-1 text-xs text-white group-hover:visible group-focus-visible:visible"
        >
          Privacy choices
        </span>
      </button>
    );
  async function choose(value: "accepted" | "declined") {
    if (await onChoice(value)) closePanel();
  }
  return (
    <section
      aria-labelledby={headingId}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          closePanel();
        }
      }}
      className="fixed inset-x-3 bottom-3 z-50 mx-auto max-h-[calc(100dvh-1.5rem)] max-w-md overflow-y-auto rounded-xl border border-neutral-200 bg-white p-4 text-neutral-950 shadow-lg sm:inset-x-auto sm:left-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="font-semibold">
          Shopping analytics and masked checkout recordings
        </h2>
        <button
          ref={attachCloseButton}
          type="button"
          aria-label="Close privacy choices"
          className={`grid size-11 shrink-0 place-items-center rounded-full hover:bg-neutral-100 ${focusStyle}`}
          onClick={closePanel}
        >
          <X aria-hidden="true" size={20} />
        </button>
      </div>
      <p className="mt-2 text-sm">
        {pending
          ? "Analytics and recordings are off on this device. We’ll retry saving your choice when you’re online."
          : !canAccept && state.choice !== "accepted"
            ? "Optional analytics and recordings are off in this browser."
            : "With your permission, we use PostHog to understand how people shop and replay masked checkout interactions where recording is enabled, so we can fix problems. When you’re signed in, shopping analytics can be linked to your account."}
      </p>
      {!pending && (
        <p className="mt-2 text-sm">
          You can keep shopping and change your choice anytime.{" "}
          {state.choice === "loading" || state.choice === "unavailable"
            ? "You can decline while we check your saved choice."
            : state.choice === "unknown"
              ? "Closing leaves analytics and recordings off."
              : "Closing keeps your saved choice."}
        </p>
      )}
      {state.choice === "unavailable" && (
        <p role="status" className="mt-2 text-sm">
          We couldn’t check your saved choice. Analytics and recordings are paused.
        </p>
      )}
      <p className="mt-2 text-sm">
        <Link
          href="/privacy#shopping-analytics"
          prefetch={false}
          className={`rounded-sm underline underline-offset-2 ${focusStyle}`}
        >
          How we use analytics and recordings
        </Link>
      </p>
      {error && (
        <p role="status" className="mt-2 text-sm">
          We couldn’t save your choice. Please try again.
        </p>
      )}
      <div className="mt-4 grid gap-2 min-[375px]:grid-cols-2">
        <button
          type="button"
          disabled={busy}
          className={actionStyle}
          onClick={() => void choose("declined")}
        >
          {pending ? "Retry saving" : "Decline analytics and recordings"}
        </button>
        {!pending && canAccept && (
          <button
            type="button"
            disabled={busy}
            className={actionStyle}
            onClick={() => void choose("accepted")}
          >
            Allow analytics and recordings
          </button>
        )}
      </div>
    </section>
  );
}
