import { parseArgs } from "node:util";
import { pairingFingerprint } from "./check-analytics-deployment.mjs";
import { requireAnalytics } from "./analytics-operator-runtime.mjs";
const { pairOwnerProject } = requireAnalytics(
  "../src/Modules/Analytics/Source/Features/Configuration/operator-pairing.ts",
);

try {
  const {
    values: { mode = "config", environment },
  } = parseArgs({
    options: { mode: { type: "string" }, environment: { type: "string" } },
  });
  if (mode !== "config" || !["staging", "production"].includes(environment))
    throw new Error("Invalid analytics pairing arguments");
  const config = await pairOwnerProject(process.env, environment);
  console.log(
    JSON.stringify({
      mode,
      environment,
      status: "paired-ip-discard-verified",
      pairingFingerprint: pairingFingerprint(config),
      captureEnabled: process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "true",
    }),
  );
} catch {
  console.error("Analytics owner-project pairing could not be verified.");
  process.exitCode = 1;
}
