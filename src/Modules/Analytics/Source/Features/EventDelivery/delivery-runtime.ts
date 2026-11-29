import "server-only";
import { after } from "next/server";
import { createScopedSupabaseAdminClient } from "@/lib/supabase/service-role";
import { createFactRepository } from "../CommerceFacts/repository";
import { readServerAnalyticsConfig } from "../Configuration/server-config";
import { readNativeRetentionPolicy } from "../Configuration/native-retention";
import { resolveActiveDataset } from "../Configuration/dataset";
import { createDeliveryRepository } from "./delivery-repository";
import { deliverAnalyticsBatch } from "./delivery-worker";
import {
  analyticsConfigurationFingerprint,
  analyticsPublicBuildFingerprint,
} from "../Configuration/deployment-identity";
import { configuredMeasurement } from "../VisitorMeasurement/host-gate";

// Protected cron inspection proves the running environment and compiled public
// settings without returning credentials or triggering a publication.
export function analyticsRuntimeIdentity() {
  const env = process.env;
  const config = readServerAnalyticsConfig(env);
  const publicConfig = configuredMeasurement();
  return {
    enabled: config !== null,
    environment: config?.environment ?? null,
    configurationSha256: analyticsConfigurationFingerprint(env),
    publicBuildSha256: analyticsPublicBuildFingerprint(publicConfig),
    replayEnabled:
      !!publicConfig && process.env.NEXT_PUBLIC_POSTHOG_REPLAY_ENABLED === "true",
    runtimeReplayEnabled: !!config && env.NEXT_PUBLIC_POSTHOG_REPLAY_ENABLED === "true",
    nativeRetention: config ? readNativeRetentionPolicy(env) : null,
  };
}

export async function runAnalyticsDrain() {
  const config = readServerAnalyticsConfig(process.env);
  if (!config) throw new Error("Analytics configuration unavailable");
  const budget = 8000;
  const deadline = performance.now() + budget;
  const signal = AbortSignal.timeout(budget);
  const boundedFetch: typeof fetch = (input, init) =>
    fetch(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal,
    });
  const db = createScopedSupabaseAdminClient(boundedFetch);
  const facts = createFactRepository(db);
  const scope = await resolveActiveDataset(facts, config.environment);
  if (!scope) throw new Error("Analytics dataset unavailable");
  const queue = createDeliveryRepository(db, scope.datasetId);
  return deliverAnalyticsBatch(
    {
      ...queue,
      getActivePurchaseContext: facts.getActivePurchaseContext,
      config,
      fetch: boundedFetch,
      now: () => new Date(),
    },
    { limit: 200, deadlineMs: deadline - performance.now() },
  );
}

export function scheduleAnalyticsDrain() {
  if (!readServerAnalyticsConfig(process.env)) return;
  try {
    after(async () => {
      try {
        await runAnalyticsDrain();
      } catch {
        console.warn("analytics_drain_unavailable");
      }
    });
  } catch {
    console.warn("analytics_drain_schedule_unavailable");
  }
}
