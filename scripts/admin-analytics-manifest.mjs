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

function buildBehaviorManifest(scope) {
  if (scope.behaviorArchiveCutoff !== undefined && scope.behaviorArchiveCutoff !== null)
    throw Error("Behavior archives are available only in the legacy manifest.");
  const { environment, datasetId, schemaVersion, activatedAt } = scope;
  const behaviorScope = { environment, datasetId, schemaVersion, activatedAt };
  const { behaviorEndpoints } = feature("Reporting/queries/native-behavior");
  const { BEHAVIOR_ENDPOINT_VERSIONS } = feature("Reporting/query-contract");
  const endpoints = behaviorEndpoints({
    ...behaviorScope,
    financialSource: "events",
    behaviorArchiveCutoff: null,
  });
  return {
    scope: behaviorScope,
    sources: {},
    endpoints: verifyDefinitions(endpoints, BEHAVIOR_ENDPOINT_VERSIONS),
    materialized: false,
  };
}

function buildLegacyManifest(scope) {
  const { datasetScopeSchema } = feature("CommerceFacts/contract");
  datasetScopeSchema.parse(scope);
  if (
    scope.financialSource !== "warehouse" ||
    scope.datasetId !== "sole-" + scope.environment
  )
    throw Error();
  const { warehouseSources } = feature("EventDelivery/history-source");
  const { compileBehaviorArchive } = feature("EventDelivery/behavior-archive");
  const { reconciliationEndpoint } = feature("EventDelivery/reconcile");
  const { reconciliationRawEndpoint, reconciliationWarehouseEndpoint } = feature(
    "EventDelivery/reconciliation-evidence",
  );
  const { REPORT_ENDPOINT_VERSIONS } = feature("Reporting/query-contract");
  const { financeObservation, linkObservation, nativeObservation } = feature(
    "EventDelivery/observation-refresh",
  );
  const endpoints = [
    feature("EventDelivery/journey-evidence").journeyEndpoint(scope),
    financeObservation,
    linkObservation,
    nativeObservation(scope),
    reconciliationEndpoint,
    reconciliationRawEndpoint,
    reconciliationWarehouseEndpoint,
    ...feature("Reporting/queries/financial").financialEndpoints,
    ...feature("Reporting/queries/commerce-health").commerceHealthEndpoints,
    ...feature("Reporting/queries/visitors").visitorEndpoints(scope),
    ...feature("Reporting/queries/products").productEndpoints(scope),
    ...feature("Reporting/queries/acquisition").acquisitionEndpoints(scope),
  ];
  return {
    scope,
    sources: warehouseSources,
    endpoints: verifyDefinitions(endpoints, REPORT_ENDPOINT_VERSIONS),
    materialized: false,
    optionalMinimizedArchiveSql: compileBehaviorArchive(scope),
  };
}

export function buildManifest(scope, { legacy = false } = {}) {
  return legacy === true ? buildLegacyManifest(scope) : buildBehaviorManifest(scope);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({
      options: {
        environment: { type: "string" },
        at: { type: "string" },
        legacy: { type: "boolean" },
        "archive-cutoff": { type: "string" },
      },
    });
    console.log(
      JSON.stringify(
        buildManifest(
          {
            environment: values.environment,
            datasetId: "sole-" + values.environment,
            schemaVersion: 2,
            activatedAt: values.at,
            ...(values.legacy ? { financialSource: "warehouse" } : {}),
            behaviorArchiveCutoff: values["archive-cutoff"] ?? null,
          },
          { legacy: values.legacy },
        ),
        null,
        2,
      ),
    );
  } catch {
    console.error("Invalid analytics manifest scope or definitions.");
    process.exitCode = 1;
  }
}
