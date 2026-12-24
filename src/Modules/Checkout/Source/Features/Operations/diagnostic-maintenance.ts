import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { afterDiagnosticResponse } from "./diagnostic-store";

// One batch per cron invocation. The database owns the UTC day guard,
// progress heartbeat and backlog check independently of recovery.
export function scheduleDiagnosticMaintenance(): void {
  afterDiagnosticResponse("maintenance", (signal) =>
    createSupabaseAdminClient()
      .rpc("maintain_checkout_diagnostic_events")
      .abortSignal(signal),
  );
}
