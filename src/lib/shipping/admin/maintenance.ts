import "server-only";
import type { AdminSupabaseClient } from "@/lib/supabase/service-role";
export async function pruneAdminShippingDiagnostics(
  db: AdminSupabaseClient,
  signal: AbortSignal,
): Promise<{ error: unknown }> {
  try {
    return await db
      .rpc("prune_admin_shipping_diagnostics", { p_limit: 500 })
      .abortSignal(signal);
  } catch (error) {
    return { error };
  }
}
export async function runAdminShippingMaintenance(
  db: AdminSupabaseClient,
  signal: AbortSignal,
): Promise<{ error: unknown }> {
  const results = await Promise.allSettled([
    db.rpc("maintain_checkout_diagnostic_events").abortSignal(signal),
    pruneAdminShippingDiagnostics(db, signal),
  ]);
  return {
    error: results.some((result) => result.status === "rejected" || result.value.error)
      ? new Error("diagnostic_maintenance_failed")
      : null,
  };
}
