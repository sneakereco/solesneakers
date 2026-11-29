"use client";

import { useState, useSyncExternalStore } from "react";
import { checkoutBrowserContext } from "@/Modules/Checkout/Source/Features/Operations/browser-context";

const subscribe = () => () => {};
const serverSnapshot = () => "";
function browserSnapshot() {
  // Deliberately omit checkout paths, query strings and recovery credentials.
  return checkoutBrowserContext(navigator.userAgent).browserContainer === "instagram"
    ? new URL("/store", window.location.origin).href
    : "";
}

export function InstagramCheckoutNotice({ available }: { available: boolean }) {
  const storeLink = useSyncExternalStore(subscribe, browserSnapshot, serverSnapshot);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "manual">("idle");
  async function copyStoreLink() {
    try {
      await navigator.clipboard.writeText(storeLink);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("manual");
    }
  }
  if (!available || !storeLink) return null;
  return (
    <section
      aria-label="Paying in Instagram"
      className="mb-5 rounded-xl border border-zinc-300 bg-white p-4 text-sm"
    >
      <h2 className="font-semibold">Paying in Instagram?</h2>
      <p className="mt-2">
        If a payment window won’t open, copy the store link below, open Safari or Chrome,
        and paste the link there. You may need to add your items again in another browser.
      </p>
      <button
        type="button"
        className="mt-3 min-h-11 underline"
        onClick={() => {
          void copyStoreLink();
        }}
      >
        Copy store link
      </button>
      <p role="status" className="mt-2">
        {copyStatus === "copied"
          ? "Store link copied. Paste it in Safari or Chrome."
          : copyStatus === "manual"
            ? "Copy the link below and paste it in Safari or Chrome."
            : ""}
      </p>
      {copyStatus === "manual" && (
        <label className="mt-2 block">
          Store link
          <input
            readOnly
            value={storeLink}
            onFocus={(event) => event.currentTarget.select()}
            className="mt-1 block w-full rounded border border-zinc-300 p-2"
          />
        </label>
      )}
    </section>
  );
}
