import "server-only";
import { datasetScopeSchema, type DatasetScope } from "../CommerceFacts/contract";
import scalar from "../CommerceFacts/fact-scalar-schemas.json";
import { DATASET_IDS } from "../Configuration/dataset";
import { parseHogqlInstant } from "./instant";

// PostHog substitutes only the interval placeholders. Compile the trusted project
// scope once when provisioning the saved export definition.
const columns = [
  "dataset_id",
  "event_uuid",
  "event_name",
  "occurred_at",
  "visitor_id",
  "session_id",
  "pathname",
  "device",
  "product_id",
  "variant_id",
  "landing_pathname",
  "referrer_host",
  "discovery_source",
  "discovery_channel",
  "discovery_campaign",
  "discovery_placement",
  "session_source",
  "session_channel",
  "session_campaign",
  "session_placement",
  "result_count",
  "concept_kind",
  "concept_id",
] as const;
function nativeProjection(scope: DatasetScope, timePredicate: string): string {
  datasetScopeSchema.parse(scope);
  if (scope.datasetId !== DATASET_IDS[scope.environment] || scope.schemaVersion !== 2)
    throw new Error("Invalid native observation scope");
  const activation = scope.activatedAt;
  const uuid = scalar.id.pattern;
  const visitor =
    "^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|sole-buyer:v1:[0-9a-f]{64})$";
  const path =
    "^(/|/(store|cart|checkout|hours|brands|contact|authenticity-guarantee|privacy|terms|refunds|shipping|legal/(privacy|terms|shipping|refunds))|/store/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$";
  const referrer = "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,24}$";
  const unsafe =
    "([a-z0-9]{24,}|token|secret|password|auth|session|key|([0-9][ _-]?){7})";
  const slug = (field: string) =>
    `if(match(properties.${field}, '^[a-z0-9][a-z0-9_-]{0,63}$') AND NOT match(properties.${field}, '${unsafe}'), properties.${field}, NULL) AS ${field}`;
  const productEvents =
    "'product_viewed','product_added_to_cart','out_of_stock_viewed','variant_selected','unavailable_size_requested'";
  const variantEvents =
    "'product_added_to_cart','variant_selected','unavailable_size_requested'";
  const validConcept =
    "event='catalog_search_results' AND properties.concept_kind IN ('brand','model','product') AND match(properties.concept_id,'" +
    uuid +
    "')";
  const dimensions = ["discovery", "session"].flatMap((prefix) =>
    ["source", "channel", "campaign", "placement"].map((s) => slug(prefix + "_" + s)),
  );
  return `SELECT '${scope.datasetId}' AS dataset_id, uuid AS event_uuid, event AS event_name,
 timestamp AS occurred_at, distinct_id AS visitor_id, properties.$session_id AS session_id, properties.pathname AS pathname,
 if(properties.device IN ('desktop','mobile','tablet','unknown'),properties.device,NULL) AS device,
 if(event IN (${productEvents}),properties.product_id,NULL) AS product_id,
 if(event IN (${variantEvents}),properties.variant_id,NULL) AS variant_id,
 if(event='catalog_search_results',toInt(properties.result_count),NULL) AS result_count,
 if(${validConcept},properties.concept_kind,NULL) AS concept_kind, if(${validConcept},properties.concept_id,NULL) AS concept_id,
 if(match(properties.landing_pathname,'${path}'),properties.landing_pathname,NULL) AS landing_pathname,
 if(length(properties.referrer_host)<=253 AND match(properties.referrer_host,'${referrer}') AND NOT match(properties.referrer_host,'${unsafe}'),properties.referrer_host,NULL) AS referrer_host,
 ${dimensions.join(",\n ")}
 FROM events
 WHERE timestamp >= ${parseHogqlInstant(`'${activation}'`)}
 AND ${timePredicate}
 AND properties.environment='${scope.environment}' AND properties.storefront='sole' AND properties.schema_version=2
 AND match(distinct_id,'${visitor}') AND match(properties.$session_id,'${uuid}') AND match(properties.pathname,'${path}')
 AND (event='public_page_viewed' OR (event='storefront_viewed' AND properties.pathname='/store')
 OR (event='checkout_started' AND properties.pathname='/checkout')
 OR (event='catalog_search_results' AND match(toString(properties.result_count),'^(0|[1-9][0-9]{0,9})$') AND toInt(properties.result_count)<=2147483647)
 OR (event IN (${productEvents}) AND match(properties.product_id,'${uuid}') AND properties.pathname=concat('/store/',properties.product_id)
 AND (event NOT IN (${variantEvents}) OR match(properties.variant_id,'${uuid}')) AND (event!='product_added_to_cart' OR properties.quantity=1)))`;
}
// Normalize identifier types before aggregating native observations.
const idColumns = new Set<string>([
  "event_uuid",
  "session_id",
  "product_id",
  "variant_id",
  "concept_id",
]);
const reportColumns = columns
  .map((k) => (idColumns.has(k) ? "toString(" + k + ") AS " + k : k))
  .join(",");
const observationColumns = columns.join(",");
const start = parseHogqlInstant("{variables.start_inclusive}");
const end = parseHogqlInstant("{variables.end_exclusive}");
const deduplicateObservations = (source: string, projection: string) =>
  `SELECT ${observationColumns} FROM (SELECT ${projection},row_number() OVER (PARTITION BY dataset_id,event_uuid ORDER BY occurred_at) AS observation_rank FROM (${source})) WHERE observation_rank=1`;

export function compileNativeBehaviorSql(scope: DatasetScope): string {
  const recent = nativeProjection(scope, `timestamp >= ${start} AND timestamp < ${end}`);
  return deduplicateObservations(
    `SELECT ${reportColumns} FROM (${recent})`,
    observationColumns,
  );
}
