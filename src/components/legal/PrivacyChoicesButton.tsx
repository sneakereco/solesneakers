"use client";

import { OPEN_PRIVACY_CHOICES } from "@/Modules/Analytics/Source/Features/VisitorMeasurement/contract";
import {
  configuredMeasurement,
  isApprovedMeasurementHostname,
} from "@/Modules/Analytics/Source/Features/VisitorMeasurement/host-gate";
import { useSession } from "@/contexts/SessionContext";
import { useState } from "react";

export function PrivacyChoicesButton() {
  const { status, role } = useSession();
  const [unavailable, setUnavailable] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={status !== "ready"}
        className="rounded-sm text-white underline underline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 disabled:cursor-wait disabled:opacity-60"
        onClick={() => {
          const config = configuredMeasurement();
          if (
            !config ||
            !isApprovedMeasurementHostname(
              window.location.hostname,
              config.environment,
            ) ||
            (role !== null && role !== "customer")
          ) {
            setUnavailable(true);
            return;
          }
          setUnavailable(false);
          window.dispatchEvent(new Event(OPEN_PRIVACY_CHOICES));
        }}
      >
        Open privacy choices
      </button>
      {unavailable && (
        <span role="status" className="mt-2 block">
          Optional shopping analytics and checkout recordings are currently off for this
          visit.
        </span>
      )}
    </>
  );
}
