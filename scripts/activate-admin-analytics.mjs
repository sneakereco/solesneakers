import { parseArgs } from "node:util";
import { createClient } from "@supabase/supabase-js";
import { requireAnalytics } from "./analytics-operator-runtime.mjs";
const { readCommerceEnvironment } = requireAnalytics(
  "../src/Modules/Analytics/Source/Features/Configuration/server-config.ts",
);
try {
  const {
    values: { environment, at },
  } = parseArgs({
    options: {
      environment: { type: "string" },
      at: { type: "string" },
    },
  });
  if (
    !["staging", "production"].includes(environment) ||
    readCommerceEnvironment(process.env) !== environment ||
    !/^\d{4}-\d\d-\d\dT.*Z$/.test(at ?? "") ||
    !Number.isFinite(Date.parse(at)) ||
    Date.parse(at) > Date.now()
  )
    throw Error();
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.SUPABASE_SECRET_KEY,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await db.rpc("activate_analytics_dataset", {
    p_environment: environment,
    p_at: at,
  });
  if (
    error ||
    data?.datasetId !== "sole-" + environment ||
    typeof data.created !== "boolean" ||
    !Number.isSafeInteger(data.baselineVariants)
  )
    throw Error();
  console.log(
    JSON.stringify({
      environment,
      at,
      created: data.created,
      baselineVariants: data.baselineVariants,
    }),
  );
} catch {
  console.error(
    "Dataset activation unavailable. Check the configured commerce environment, launch instant and Supabase connection.",
  );
  process.exitCode = 1;
}
