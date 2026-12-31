import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/service-role";
import { afterDiagnosticResponse } from "./diagnostic-store";
import { runAdminShippingMaintenance } from "@/lib/shipping/admin/maintenance";

// One batch per cron invocation. The database owns the UTC day guard,
// progress heartbeat and backlog check independently of recovery.
export function scheduleDiagnosticMaintenance(): void {
  afterDiagnosticResponse("maintenance", (signal) =>
    runAdminShippingMaintenance(createSupabaseAdminClient(), signal),
  );
}
