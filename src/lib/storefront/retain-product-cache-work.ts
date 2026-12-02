import { after } from "next/server";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { executeRevalidates } from "next/dist/server/revalidation-utils";

/**
 * Next 16.3.3 returns RSC responses without draining pending revalidations.
 * Keep this compatibility bridge with the exact Next pin and the real-RSC tests.
 * See docs/operations/2026-12-02-staging-product-cache-timeouts.md.
 */
export function retainProductCacheWork(lookup: Promise<unknown>): void {
  const store = workAsyncStorage.getStore();
  if (!store) throw new Error("Product cache lifecycle requires a request scope");

  after(async () => {
    // A disconnect can close the response before the cache lookup has queued
    // its refresh. Preserve its original rejection for the foreground caller.
    await lookup.catch(() => undefined);
    // Collect at response close: React may add refreshes after registration.
    // These promises include the framework's cache writes, not just the reads.
    await executeRevalidates(store);
  });
}
