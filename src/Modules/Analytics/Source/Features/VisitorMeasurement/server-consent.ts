import "server-only";
import { cookies } from "next/headers";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { createFactRepository } from "../CommerceFacts/repository";
import { readServerAnalyticsConfig } from "../Configuration/server-config";
import { DATASET_IDS, resolveActiveDataset } from "../Configuration/dataset";
import {
  CURRENT_ANALYTICS_CONSENT_VERSION,
  isUuid,
  type ConsentChoice,
  type ConsentState,
} from "./contract";

import { configuredMeasurement, isApprovedMeasurementHostname } from "./host-gate";
export function acceptsMeasurementHost(hostname: string) {
  const config = configuredMeasurement();
  return Boolean(config && isApprovedMeasurementHostname(hostname, config.environment));
}
export const preferenceCookie = "__Host-sole_analytics";
export const privateHeaders = { "Cache-Control": "private, no-store" };
async function preference() {
  return (await cookies()).get(preferenceCookie)?.value;
}
function serverContext() {
  const config = readServerAnalyticsConfig(process.env);
  if (!config) throw new Error("Analytics configuration unavailable");
  return { repo: createFactRepository(createSupabaseAdminClient()), config };
}
export async function readServerConsent(): Promise<ConsentState> {
  const prior = await preference();
  if (prior === "declined") return { choice: "declined" };
  if (!isUuid(prior)) return { choice: "unknown" };
  const { repo, config } = serverContext();
  const dataset = await resolveActiveDataset(repo, config.environment);
  return dataset &&
    (await repo.isReceiptActive(
      dataset.datasetId,
      prior,
      CURRENT_ANALYTICS_CONSENT_VERSION,
    ))
    ? {
        choice: "accepted",
        receiptId: prior,
        consentVersion: CURRENT_ANALYTICS_CONSENT_VERSION,
      }
    : { choice: "unknown" };
}
export async function updateServerConsent(
  input: ConsentChoice,
): Promise<Exclude<ConsentState, { choice: "unknown" }>> {
  const prior = await preference();
  if (input.choice === "declined") {
    if (isUuid(prior)) {
      const { repo, config } = serverContext();
      // Withdrawal also applies after a dataset has been deactivated.
      await repo.revokeReceipt(DATASET_IDS[config.environment], prior);
    }
    return input;
  }
  const { repo, config } = serverContext();
  const dataset = await resolveActiveDataset(repo, config.environment);
  if (!dataset) throw new Error("Dataset unavailable");
  const receiptId = await repo.acceptCurrentReceipt(
    dataset.datasetId,
    input.consentVersion,
    isUuid(prior) ? prior : null,
  );
  return { ...input, receiptId };
}
