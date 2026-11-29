import { parseArgs } from "node:util";
import { requireAnalytics } from "./analytics-operator-runtime.mjs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const feature = (path) =>
  requireAnalytics("../src/Modules/Analytics/Source/Features/" + path + ".ts");

function verifyDefinitions(endpoints, versions) {
  if (
    endpoints.length !== Object.keys(versions).length ||
    Object.entries(versions).some(
      ([name, version]) =>
        endpoints.filter((e) => e.name === name && e.version === version).length !== 1,
    )
  )
    throw Error("Incomplete definition manifest");
  return endpoints;
}

export function buildManifest(scope) {
  const { environment, datasetId, schemaVersion, activatedAt } = scope;
  const behaviorScope = { environment, datasetId, schemaVersion, activatedAt };
  const { behaviorEndpoints } = feature("Reporting/queries/native-behavior");
  const { BEHAVIOR_ENDPOINT_VERSIONS } = feature("Reporting/query-contract");
  const endpoints = behaviorEndpoints({
    ...behaviorScope,
    behaviorArchiveCutoff: null,
  });
  return {
    scope: behaviorScope,
    endpoints: verifyDefinitions(endpoints, BEHAVIOR_ENDPOINT_VERSIONS),
    materialized: false,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({
      options: {
        environment: { type: "string" },
        at: { type: "string" },
      },
    });
    console.log(
      JSON.stringify(
        buildManifest({
          environment: values.environment,
          datasetId: "sole-" + values.environment,
          schemaVersion: 2,
          activatedAt: values.at,
        }),
        null,
        2,
      ),
    );
  } catch {
    console.error("Invalid analytics manifest scope or definitions.");
    process.exitCode = 1;
  }
}
