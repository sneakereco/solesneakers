import "server-only";

import { z } from "zod";
import {
  acquisitionDimensionsSchema,
  privateTrackingSchema,
} from "../CommerceFacts/repository";
import { factFields } from "../CommerceFacts/contract";

import {
  requestPostHogJson,
  type PostHogFailure,
  type PostHogRequestDependencies,
} from "../Configuration/posthog-request";
import {
  isServerAnalyticsConfig,
  type ServerAnalyticsConfig,
} from "../Configuration/server-config";

const CAPTURE_TIMEOUT_MS = 3_000;
const uuid = z.uuid();
const timestamp = factFields.effectiveAt;

const acknowledgement = z.object({
  status: z.union([z.literal(1), z.literal("Ok")]),
  quota_limited: z.array(z.string()).optional(),
});

export type CaptureDependencies = PostHogRequestDependencies & {
  config: ServerAnalyticsConfig | null;
};

export type CaptureResult =
  | { status: "accepted"; count: number }
  | PostHogFailure
  | { status: "permanent-failure"; reason: "invalid-events" };

export async function captureAvailabilityProbe(
  id: string,
  at: string,
  deps: CaptureDependencies,
): Promise<CaptureResult> {
  const { config } = deps;
  if (
    !isServerAnalyticsConfig(config) ||
    !uuid.safeParse(id).success ||
    !timestamp.safeParse(at).success
  )
    return { status: "permanent-failure", reason: "invalid-events" };
  return sendBatch(
    [
      {
        uuid: id,
        event: "sole_analytics_probe_v1",
        timestamp: at,
        distinct_id: "sole:availability",
        properties: {
          dataset_id: "sole-" + config.environment,
          $geoip_disable: true,
          $process_person_profile: false,
        },
      },
    ],
    deps,
    config,
  );
}

async function sendBatch(
  batch: Record<string, unknown>[],
  deps: CaptureDependencies,
  config: ServerAnalyticsConfig,
): Promise<CaptureResult> {
  const response = await requestPostHogJson(
    `${config.host}/batch/`,
    {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ api_key: config.projectKey, batch }),
    },
    deps,
    CAPTURE_TIMEOUT_MS,
  );
  if (response.status !== "ok") {
    return response;
  }

  const ack = acknowledgement.safeParse(response.data);
  if (!ack.success) {
    return { status: "retryable", reason: "invalid-response" };
  }
  if (ack.data.quota_limited?.length) {
    return { status: "retryable", reason: "rate-limited" };
  }
  return { status: "accepted", count: batch.length };
}
const trackedPurchase = z.strictObject({
  uuid,
  timestamp,
  datasetId: factFields.datasetId,
  visitorId: privateTrackingSchema.shape.visitorId,
  sessionId: uuid,
  device: privateTrackingSchema.shape.device,
  discovery: acquisitionDimensionsSchema.nullable(),
  purchaseSession: acquisitionDimensionsSchema.nullable(),
});

export async function captureTrackedPurchase(
  input: z.infer<typeof trackedPurchase>,
  deps: CaptureDependencies,
): Promise<CaptureResult> {
  if (!isServerAnalyticsConfig(deps.config))
    return { status: "configuration-failure", reason: "not-configured" };
  const checked = trackedPurchase.safeParse(input);
  if (!checked.success || checked.data.datasetId !== "sole-" + deps.config.environment)
    return { status: "permanent-failure", reason: "invalid-events" };
  const row = checked.data;
  const properties: Record<string, unknown> = {
    schema_version: 2,
    storefront: "sole",
    dataset_id: row.datasetId,
    environment: deps.config.environment,
    device: row.device,
    $session_id: row.sessionId,
    $geoip_disable: true,
    $process_person_profile: false,
  };
  for (const [prefix, dimensions] of [
    ["discovery_", row.discovery],
    ["session_", row.purchaseSession],
  ] as const) {
    for (const [key, value] of Object.entries(dimensions ?? {}))
      properties[prefix + key] = value;
  }
  return sendBatch(
    [
      {
        uuid: row.uuid,
        event: "purchase_confirmed",
        timestamp: row.timestamp,
        distinct_id: row.visitorId,
        properties,
      },
    ],
    deps,
    deps.config,
  );
}
