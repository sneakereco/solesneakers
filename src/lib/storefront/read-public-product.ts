import { createSupabasePublicClient } from "@/lib/supabase/public";
import { StorefrontService } from "@/services/storefront-service";
import { withRequestDeadline } from "@/lib/http/request-deadline";
import { errorDiagnostics } from "@/Modules/Checkout/Source/Features/Operations/error-diagnostics";
import { log, logError } from "@/lib/utils/log";
import {
  beginPublicProductReadTrace,
  type PublicProductReadTrace,
} from "./public-product-read-diagnostics";

export function readPublicProduct(productId: string, parentSignal?: AbortSignal) {
  let trace: PublicProductReadTrace | undefined;
  // This deadline belongs to the cache fill, including a stale background fill.
  // It must not close when the request waiting for a cached value has finished.
  return withRequestDeadline(async (signal) => {
    trace = beginPublicProductReadTrace(signal, parentSignal);
    const service = new StorefrontService(createSupabasePublicClient());
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted();
      try {
        const product = await service.getProductById(productId, { signal });
        trace?.complete();
        return product;
      } catch (error) {
        signal.throwIfAborted();
        if (attempt !== 0 || errorDiagnostics(error).errorCode !== "network_unavailable")
          throw error;
        log({
          level: "warn",
          layer: "cache",
          event: "public_product_read",
          message: "public_product_read",
          route: "/store/:productId",
          phase: "catalog",
          outcome: "retry",
          ...trace?.fields(),
          ...errorDiagnostics(error),
        });
      }
    }
  }, parentSignal)
    .catch((error) => {
      logError(error, {
        layer: "cache",
        event: "public_product_read",
        route: "/store/:productId",
        phase: "catalog",
        outcome: "failed",
        ...trace?.fields(),
      });
      throw error;
    })
    .finally(() => trace?.dispose());
}
