import "server-only";
import { datasetScopeSchema, type DatasetScope } from "../../CommerceFacts/contract";
import scalars from "../../CommerceFacts/fact-scalar-schemas.json";
import { DATASET_IDS } from "../../Configuration/dataset";
import { compileNativeBehaviorSql } from "../../EventDelivery/native-observations";
import { analyticsInstantMicros, parseHogqlInstant } from "../../EventDelivery/instant";
import { REPORT_TIMEZONE, type ReportRequest } from "../../ReportContract/types";
import { dimensions } from "../../VisitorMeasurement/contract";
import {
  BEHAVIOR_ENDPOINT_VERSIONS,
  MAX_POSTHOG_QUERY_ROWS,
  validateCompiledQuery,
  type BehaviorEndpoint,
  type CompiledQuery,
  type SavedReportEndpoint,
} from "../query-contract";
import type { BehaviorSegmentMode } from "../behavior-evidence";

const variable = (key: string) => `{variables.${key}}`;
const start = parseHogqlInstant(variable("start_inclusive"));
const end = parseHogqlInstant(variable("end_exclusive"));
const sessionTime = (session: string) => `UUIDv7ToDateTime(toUUID(toString(${session})))`;
const observed = (column: string) => `coalesce(nullIf(${column},''),'unknown')`;
const modeDimension = (dimension: string) =>
  `CASE WHEN ${variable("segment_mode")}='discovery' THEN ${observed("discovery_" + dimension)} ELSE ${observed("session_" + dimension)} END`;
const filter = (key: string, column: string) =>
  `(${variable(key)}='' OR ${column}=${variable(key)})`;
const segmentFilter = [
  filter("device", observed("device")),
  ...["source", "channel", "campaign"].map((key) =>
    filter(key, `(${modeDimension(key)})`),
  ),
].join(" AND ");
const activityFilter = [
  segmentFilter,
  filter("productid", "product_id"),
  filter("variantid", "variant_id"),
].join(" AND ");
const validTiming = (session: string, time: string, entry: string) =>
  `substring(toString(${session}),15,1)='7' AND ${time}>=${entry} AND ${time}<addHours(${entry},24)`;
const invalidEvents = (predicate: string) =>
  `(SELECT count(1) FROM observed_events WHERE NOT (${validTiming("session_id", "occurred_at", "entered_at")}) AND ${predicate})`;
const eligibleEntry = (scope: DatasetScope) =>
  `entered_at>=${start} AND entered_at<${end} AND entered_at>=${parseHogqlInstant(`'${scope.activatedAt}'`)}`;
const period = (column: string) => {
  const local = `toTimeZone(${column},'${REPORT_TIMEZONE}')`;
  const date = (source: string) =>
    `formatDateTime(${source},'%Y-%m-%d','${REPORT_TIMEZONE}')`;
  return `CASE WHEN ${variable("bucket")}='week' THEN ${date(`toStartOfWeek(${local},1)`)} WHEN ${variable("bucket")}='month' THEN ${date(`toStartOfMonth(${local})`)} ELSE ${date(column)} END`;
};
const dimensionColumns = ["discovery", "session"].flatMap((prefix) =>
  dimensions.map((key) => prefix + "_" + key),
);
const sessionColumns = [
  "event_name",
  "occurred_at",
  "session_id",
  "device",
  ...dimensionColumns,
];
const eventColumns = [
  "event_uuid",
  ...sessionColumns,
  "product_id",
  "variant_id",
  "result_count",
];
const sessionEventColumns = [
  ...sessionColumns,
  "entered_at",
  "entry_rank",
  "session_visitor",
].join(",");

function assertScope(scope: DatasetScope) {
  if (
    !datasetScopeSchema.safeParse(scope).success ||
    DATASET_IDS[scope.environment] !== scope.datasetId
  )
    throw new RangeError("Invalid native behavior scope.");
}

function observedEvents(scope: DatasetScope) {
  // The native projection applies the existing consented SDK event allowlist.
  const source = compileNativeBehaviorSql(scope);
  return `WITH observed_events AS (
 SELECT ${eventColumns.map((column) => "e." + column).join(",")},CASE WHEN p.distinct_id=e.visitor_id THEN concat('person:',toString(p.person_id)) ELSE concat('distinct:',e.visitor_id) END AS visitor,
 ${sessionTime("e.session_id")} AS entered_at
 FROM (${source}) e LEFT JOIN person_distinct_ids p ON e.visitor_id=p.distinct_id
 ), valid_events AS (
 SELECT ${eventColumns.join(",")},visitor,entered_at FROM observed_events WHERE ${validTiming("session_id", "occurred_at", "entered_at")}
 )`;
}

function sessionEntries(scope: DatasetScope) {
  return `${observedEvents(scope)}, session_events AS (
 SELECT ${sessionColumns.join(",")},entered_at,row_number() OVER (PARTITION BY session_id ORDER BY occurred_at,event_uuid) AS entry_rank,
 first_value(visitor) OVER (PARTITION BY session_id ORDER BY occurred_at DESC,event_uuid DESC
 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING) AS session_visitor
 FROM valid_events WHERE ${eligibleEntry(scope)}
 ), session_entries AS (
 SELECT entered_at,session_visitor,${dimensionColumns.join(",")} FROM session_events WHERE entry_rank=1 AND ${segmentFilter}
 )`;
}

function sessionTiming(scope: DatasetScope, entryFilter = segmentFilter) {
  return `${sessionEntries(scope)},
 session_views AS (
 SELECT ${sessionEventColumns},min(CASE WHEN event_name='product_viewed' THEN occurred_at END) OVER (PARTITION BY session_id) AS viewed_at,
 min(CASE WHEN event_name='checkout_started' THEN occurred_at END) OVER (PARTITION BY session_id) AS usable_checkout_at
 FROM session_events
 ), session_additions AS (
 SELECT ${sessionEventColumns},viewed_at,usable_checkout_at,min(CASE WHEN event_name='product_added_to_cart' AND occurred_at>=viewed_at THEN occurred_at END) OVER (PARTITION BY session_id) AS added_at
 FROM session_views
 ), session_checkouts AS (
 SELECT ${sessionEventColumns},viewed_at,usable_checkout_at,added_at,min(CASE WHEN event_name='checkout_started' AND occurred_at>=added_at THEN occurred_at END) OVER (PARTITION BY session_id) AS checkout_at
 FROM session_additions
 ), sessions AS (
 SELECT session_id,session_visitor,device,entered_at,viewed_at,added_at,checkout_at,usable_checkout_at,${dimensionColumns.join(",")}
 FROM session_checkouts WHERE entry_rank=1 AND (${entryFilter})
 )`;
}

function sessionSql(scope: DatasetScope) {
  return `${sessionTiming(scope)}, session_rows AS (
 SELECT session_id,session_visitor,device,viewed_at,added_at,checkout_at,usable_checkout_at FROM sessions
 UNION ALL SELECT NULL,NULL,NULL,NULL,NULL,NULL,NULL
 ), group_modes AS (SELECT 'total' AS group_mode UNION ALL SELECT 'device' AS group_mode),
 grouped_sessions AS (
 SELECT CASE WHEN group_mode='total' THEN 'total' ELSE ${observed("device")} END AS segment,
 count(DISTINCT session_visitor) AS visitors,count(session_id) AS sessions,count(viewed_at) AS viewed,
 count(added_at) AS added,count(checkout_at) AS checkout,count(usable_checkout_at) AS usable_checkouts
 FROM session_rows CROSS JOIN group_modes WHERE group_mode='total' OR session_id IS NOT NULL GROUP BY segment
 )
 SELECT segment,visitors,sessions,viewed,added,checkout,usable_checkouts,
 CASE WHEN segment='total' THEN ${invalidEvents(segmentFilter)} ELSE 0 END AS invalid_events,
 count(1) OVER () AS projection_rows
 FROM grouped_sessions ORDER BY segment`;
}

function purchaseEvidenceSql(scope: DatasetScope) {
  const uuidPattern = scalars.id.pattern;
  const visitorPattern =
    "^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|sole-buyer:v1:[0-9a-f]{64})$";
  const instant = (column: string) => `toString(toTimeZone(${column},'UTC'))`;
  const timing = ["viewed_at", "added_at", "checkout_at", "usable_checkout_at"].map(
    (column) =>
      `CASE WHEN s.${column}<=p.purchased_at THEN ${instant("s." + column)} ELSE NULL END AS ${column}`,
  );
  const projection = variable("projection");
  // Product denominators filter each product event. Other reports filter the entry.
  const entryFilter = `${projection}='product' OR (${segmentFilter})`;
  return `${sessionTiming(scope, entryFilter)}, purchase_events AS (
 SELECT DISTINCT toString(uuid) AS event_id,properties.$session_id AS session_id,timestamp AS purchased_at
 FROM events WHERE event='purchase_confirmed'
 AND timestamp>=${start} AND timestamp<${end} AND timestamp>=${parseHogqlInstant(`'${scope.activatedAt}'`)}
 AND properties.storefront='sole' AND properties.environment='${scope.environment}' AND properties.schema_version=2
 AND properties.dataset_id='${scope.datasetId}'
 AND match(toString(uuid),'${uuidPattern}') AND match(properties.$session_id,'${uuidPattern}') AND match(distinct_id,'${visitorPattern}')
 ), first_product_views AS (
 SELECT session_id,product_id,min(occurred_at) AS first_product_view_at
 FROM valid_events WHERE ${projection}='product' AND event_name='product_viewed' AND ${activityFilter}
 GROUP BY session_id,product_id
 )
 SELECT p.event_id AS event_id,p.session_id AS session_id,${instant("p.purchased_at")} AS purchased_at,${instant("s.entered_at")} AS entered_at,
 ${timing.join(",")},${observed("s.device")} AS device,
 ${dimensionColumns.map((column) => `${observed("s." + column)} AS ${column}`).join(",")},
 nullIf(v.product_id,'') AS product_id,
 CASE WHEN nullIf(v.product_id,'') IS NOT NULL THEN ${instant("v.first_product_view_at")} ELSE NULL END AS first_product_view_at,
 count(1) OVER () AS projection_rows
 FROM purchase_events p JOIN sessions s ON p.session_id=s.session_id
 LEFT JOIN first_product_views v ON p.session_id=v.session_id
 WHERE ${validTiming("p.session_id", "p.purchased_at", "s.entered_at")}
 AND (${projection}='session' OR (nullIf(v.product_id,'') IS NOT NULL AND v.first_product_view_at<=p.purchased_at))
 ORDER BY event_id,product_id,purchased_at`;
}

function acquisitionSql(scope: DatasetScope) {
  return `${sessionEntries(scope)}, axes AS (${dimensions.map((key) => `SELECT '${key}' AS axis`).join(" UNION ALL ")}),
 grouped_acquisition AS (
 SELECT axis,CASE axis ${dimensions.map((key) => `WHEN '${key}' THEN ${modeDimension(key)}`).join(" ")} END AS segment_key,
 count(1) AS sessions,0 AS invalid_events FROM session_entries CROSS JOIN axes GROUP BY axis,segment_key
 UNION ALL SELECT 'summary',NULL,0,${invalidEvents(segmentFilter)}
 )
 SELECT axis,segment_key,sessions,invalid_events,count(1) OVER () AS projection_rows
 FROM grouped_acquisition ORDER BY axis,segment_key`;
}

function seriesSql(scope: DatasetScope) {
  return `${sessionEntries(scope)}
 SELECT ${period("entered_at")} AS period,count(DISTINCT session_visitor) AS visitors,count(1) AS sessions,
 count(1) OVER () AS projection_rows FROM session_entries GROUP BY period ORDER BY period`;
}

function productActivitySql(scope: DatasetScope) {
  const eventCount = (event: string) =>
    `count(CASE WHEN event_name='${event}' THEN 1 END)`;
  return `${observedEvents(scope)}, measured AS (
 SELECT session_id,entered_at,event_name,product_id,variant_id,result_count
 FROM valid_events WHERE ${activityFilter} AND (product_id IS NOT NULL OR event_name='catalog_search_results')
 ), group_modes AS (SELECT 'product' AS section UNION ALL SELECT 'variant' AS section),
 product_activity AS (
 SELECT section,product_id,CASE WHEN section='variant' THEN variant_id ELSE NULL END AS item_variant,
 ${eventCount("product_viewed")} AS views,
 count(DISTINCT CASE WHEN event_name='product_viewed' AND ${eligibleEntry(scope)} THEN session_id END) AS viewed_sessions,
 ${eventCount("product_added_to_cart")} AS additions,${eventCount("variant_selected")} AS selections,
 ${eventCount("unavailable_size_requested")} AS unavailable,${eventCount("out_of_stock_viewed")} AS stockouts,
 0 AS searches,0 AS no_results,0 AS invalid_events
 FROM measured CROSS JOIN group_modes WHERE product_id IS NOT NULL AND (section='product' OR variant_id IS NOT NULL)
 GROUP BY section,product_id,item_variant
 UNION ALL
 SELECT 'signals',NULL,NULL,0,0,0,${eventCount("variant_selected")},${eventCount("unavailable_size_requested")},
 ${eventCount("out_of_stock_viewed")},${eventCount("catalog_search_results")},
 count(CASE WHEN event_name='catalog_search_results' AND result_count=0 THEN 1 END),
 ${invalidEvents(activityFilter)}
 FROM measured
 )
 SELECT section,product_id,item_variant AS variant_id,views,viewed_sessions,additions,selections,unavailable,
 stockouts,searches,no_results,invalid_events,count(1) OVER () AS projection_rows
 FROM product_activity ORDER BY section,product_id,variant_id`;
}

function activeSql(scope: DatasetScope) {
  return `${observedEvents(scope)}
 SELECT count(DISTINCT visitor) AS visitors,${invalidEvents(segmentFilter)} AS invalid_events,1 AS projection_rows
 FROM valid_events WHERE ${segmentFilter}`;
}

export function behaviorEndpoints(scope: DatasetScope): SavedReportEndpoint[] {
  assertScope(scope);
  const series = seriesSql(scope);
  const definitions = {
    sole_behavior_sessions: sessionSql(scope),
    sole_behavior_purchase_evidence: purchaseEvidenceSql(scope),
    sole_behavior_acquisition: acquisitionSql(scope),
    sole_behavior_acquisition_series: series,
    sole_behavior_product_activity: productActivitySql(scope),
    sole_behavior_active: activeSql(scope),
    sole_behavior_visitor_series: series,
  } satisfies Record<BehaviorEndpoint, string>;
  return (Object.keys(definitions) as BehaviorEndpoint[]).map((name) => ({
    name,
    version: BEHAVIOR_ENDPOINT_VERSIONS[name],
    variables: [
      ...new Set(
        Array.from(definitions[name].matchAll(/\{variables\.(\w+)\}/g), (m) => m[1]),
      ),
    ].map((code_name) => ({ code_name, type: "String" })),
    sql: definitions[name],
  }));
}

export function compileBehaviorQuery(
  endpoint: BehaviorEndpoint,
  request: ReportRequest,
  scope: DatasetScope,
  options: {
    comparison?: boolean;
    through?: string;
    now?: Date;
    mode?: BehaviorSegmentMode;
    projection?: "session" | "product";
  } = {},
): CompiledQuery {
  const definition = behaviorEndpoints(scope).find(
    (candidate) => candidate.name === endpoint,
  );
  if (!definition) throw new RangeError("Unknown native behavior endpoint.");
  const active = endpoint === "sole_behavior_active";
  const now = options.now ?? new Date();
  const { range } = request;
  const lower = active
    ? new Date(now.getTime() - 300_000).toISOString()
    : options.comparison
      ? range.comparisonStartInclusive
      : range.startInclusive;
  const requestedEnd = active
    ? now.toISOString()
    : options.comparison
      ? range.comparisonEndExclusive
      : range.endExclusive;
  const upper =
    options.through &&
    analyticsInstantMicros(options.through) < analyticsInstantMicros(requestedEnd)
      ? options.through
      : requestedEnd;
  if (analyticsInstantMicros(lower) >= analyticsInstantMicros(upper))
    throw new RangeError("Empty native behavior window.");
  const values: Record<string, string> = {
    start_inclusive: lower,
    end_exclusive: upper,
    bucket: request.bucket,
    device: request.device ?? "",
    source: request.source ?? "",
    channel: request.channel ?? "",
    campaign: request.campaign ?? "",
    productid: request.productId ?? "",
    variantid: request.variantId ?? "",
    segment_mode: options.mode ?? "purchase_session",
    projection: options.projection ?? "session",
  };
  if (
    !["session", "product"].includes(values.projection) ||
    !["discovery", "purchase_session"].includes(values.segment_mode)
  )
    throw new RangeError("Invalid native behavior projection.");
  const query = {
    endpoint,
    version: definition.version,
    variables: Object.fromEntries(
      definition.variables.map(({ code_name }) => [code_name, values[code_name]]),
    ),
    limit: active
      ? 1
      : endpoint === "sole_behavior_sessions"
        ? 5
        : MAX_POSTHOG_QUERY_ROWS,
    offset: 0,
  };
  const parsed = validateCompiledQuery(query);
  if (!parsed || Object.values(query.variables).some((value) => value === undefined))
    throw new RangeError("Invalid compiled native behavior query.");
  return parsed;
}
