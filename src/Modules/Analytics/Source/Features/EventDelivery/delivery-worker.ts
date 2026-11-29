import "server-only";
import type { FactRepository } from "../CommerceFacts/repository";
import type {
  DeliveryFailure,
  DeliveryRepository,
  LeasedPublication,
} from "./delivery-repository";
import { captureTrackedPurchase, type CaptureDependencies } from "./posthog-capture";

export type DeliveryDependencies = CaptureDependencies &
  DeliveryRepository &
  Pick<FactRepository, "getActivePurchaseContext">;
export type DrainResult = {
  claimed: number;
  delivered: number;
  failed: number;
  deferred: number;
};

export async function deliverAnalyticsBatch(
  deps: DeliveryDependencies,
  options: { limit: number; deadlineMs: number },
): Promise<DrainResult> {
  if (
    !Number.isSafeInteger(options.limit) ||
    options.limit < 1 ||
    !Number.isFinite(options.deadlineMs) ||
    options.deadlineMs < 1
  )
    throw new RangeError("Invalid analytics drain bounds");
  const limit = Math.min(options.limit, 200),
    budget = Math.min(options.deadlineMs, 8000);
  const deadline = performance.now() + budget;
  const controller = new AbortController();
  const result: DrainResult = { claimed: 0, delivered: 0, failed: 0, deferred: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let claiming = false;
  const timeout = new Promise<DrainResult>((resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      if (claiming) reject(new Error("Analytics claim timed out"));
      else
        resolve({
          ...result,
          deferred: result.claimed - result.failed - result.delivered,
        });
    }, budget);
  });
  const active = () => !controller.signal.aborted && performance.now() < deadline;
  const captureDeps = () => ({
    ...deps,
    signal: controller.signal,
    timeoutMs: Math.max(0, Math.floor(deadline - performance.now())),
    fetch: ((input, init) =>
      deps.fetch(input, {
        ...init,
        signal: init?.signal
          ? AbortSignal.any([controller.signal, init.signal])
          : controller.signal,
      })) as typeof fetch,
  });
  async function settle(job: LeasedPublication, failure?: DeliveryFailure) {
    if (!active()) return;
    try {
      const saved = failure
        ? await deps.failPublication(job.id, job.leaseToken, failure)
        : await deps.completePublication(job.id, job.leaseToken);
      if (!saved) result.deferred++;
      else if (!failure) result.delivered++;
      else if (failure.status === "permanent-failure" || job.attempt >= 8)
        result.failed++;
      else result.deferred++;
    } catch {
      result.deferred++;
    }
  }
  async function drain() {
    while (active() && result.claimed < limit) {
      const size = Math.min(50, limit - result.claimed);
      claiming = true;
      const jobs = await deps.claimPublications(size, 30, (counts) => {
        result.claimed += counts.failed + counts.deferred;
        result.failed += counts.failed;
        result.deferred += counts.deferred;
      });
      claiming = false;
      result.claimed += jobs.length;
      let sharedFailure: DeliveryFailure | undefined;
      for (const job of jobs) {
        if (!active()) break;
        const { datasetId, orderId, effectiveAt } = job.fact;
        if (job.fact.kind !== "order" || job.fact.revision !== 1 || !orderId) {
          await settle(job, { status: "permanent-failure", reason: "invalid-events" });
          continue;
        }
        try {
          // Read the current grant immediately before capture, including on retries.
          const context = await deps.getActivePurchaseContext(datasetId, orderId);
          if (!context || sharedFailure) {
            await settle(job, context ? sharedFailure : undefined);
            continue;
          }
          if (!active()) break;
          const { visitorId, sessionId, device, discovery, purchaseSession } =
            context.tracking;
          const sent = await captureTrackedPurchase(
            {
              uuid: context.publicationId,
              timestamp: effectiveAt,
              datasetId,
              visitorId,
              sessionId,
              device,
              discovery,
              purchaseSession,
            },
            captureDeps(),
          );
          const failure = sent.status === "accepted" ? undefined : sent;
          // Preserve bounded receipt lookups, but stop sends under shared backoff.
          if (failure && failure.status !== "permanent-failure") sharedFailure = failure;
          await settle(job, failure);
        } catch {
          await settle(job, sharedFailure ?? { status: "retryable", reason: "network" });
        }
      }
      if (jobs.length < size || result.deferred || result.failed) break;
    }
    return { ...result, deferred: result.claimed - result.delivered - result.failed };
  }
  try {
    return await Promise.race([drain(), timeout]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
