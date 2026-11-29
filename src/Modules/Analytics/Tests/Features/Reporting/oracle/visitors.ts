// Test-only reference SQL, executed by the SQLite report fixtures.
import type { DatasetScope } from "../../../../Source/Features/CommerceFacts/contract";
import {
  commerceSourceSql,
  endpoint,
  attributionSql,
  inRange,
  instant,
  centsField as amount,
  textField,
  observedDimension,
} from "./commerce-source";
import {
  sessionSql,
  observationSql,
  devicePredicate,
  invalidTimingCount,
  segmentPredicate,
  sessionEntryPredicate,
} from "./behavior-source";
import { localBucket, decomposed } from "./financial";
const buyerBase = `${commerceSourceSql}, buyers AS (SELECT DISTINCT confirmed_buyer AS buyer,first_purchase_time FROM selected
 JOIN orders ON order_id=oid WHERE kind='order' AND confirmed_buyer IS NOT NULL)`;
const spendFlow = `CASE WHEN kind='order' THEN ${amount("merchandiseCents")} ELSE -${amount("merchandiseCents")} END`;
const missingFlow = `CASE WHEN kind='order' AND (${decomposed}) THEN 0 WHEN kind='refund' AND ${amount("unallocatedCents")}=0 AND ${amount("merchandiseCents")} IS NOT NULL THEN 0 ELSE 1 END`;
const flowKind = `(kind='order' OR (kind='refund' AND ${textField("status")}='completed'))`;
const customerSql = `${buyerBase}, lifetime AS (
 SELECT f.*,o.order_payload AS order_basis FROM facts f JOIN orders o ON f.order_id=o.oid JOIN buyers b ON o.buyer=b.buyer
 WHERE ${flowKind} AND f.effective_at<=${instant("{variables.as_of}")}
 ), amounts AS (
 SELECT 'lifetime' AS population,${spendFlow} AS value,${missingFlow} AS missing FROM lifetime
 UNION ALL SELECT 'period',${spendFlow},${missingFlow} FROM selected WHERE confirmed_buyer IN(SELECT buyer FROM buyers) AND ${flowKind}
 ) SELECT (SELECT count(*) FROM buyers) AS buyers,
 (SELECT count(*) FROM buyers WHERE ${inRange("first_purchase_time")}) AS new_buyers,
 (SELECT count(*) FROM selected WHERE kind='order' AND confirmed_buyer IS NULL) AS missing_buyers,
 ${["period", "lifetime"].flatMap((p) => ["toString(coalesce(sum(CASE WHEN population='" + p + "' THEN value ELSE 0 END),0)) AS " + p + "_value", "count(CASE WHEN population='" + p + "' AND value IS NOT NULL THEN 1 END) AS " + p + "_known", "count(CASE WHEN population='" + p + "' AND missing=1 THEN 1 END) AS " + p + "_missing"]).join(",")},${attributionSql} FROM amounts`;
const cohortSql = `${buyerBase}, buyer_orders AS (
 SELECT o.*,row_number() OVER (PARTITION BY buyer ORDER BY order_time,oid) AS seq FROM orders o WHERE buyer IS NOT NULL AND order_time<=${instant("{variables.as_of}")}
 ), repeats AS (
 SELECT b.buyer AS cohort_buyer,formatDateTime(b.first_purchase_time,'%Y-%m','America/New_York') AS cohort,
 dateDiff('month',toTimeZone(b.first_purchase_time,'America/New_York'),toTimeZone(o.order_time,'America/New_York')) AS age,o.seq AS seq
 FROM buyers b JOIN buyer_orders o ON b.buyer=o.buyer WHERE ${inRange("b.first_purchase_time")}
 ) SELECT cohort,age,count(DISTINCT CASE WHEN seq=1 THEN cohort_buyer END) AS buyers,count(DISTINCT CASE WHEN seq>1 THEN cohort_buyer END) AS repeaters
 FROM repeats WHERE age>=0 AND age<12 GROUP BY cohort,age ORDER BY cohort,age`;
const aggregates = `count(DISTINCT session_visitor) AS visitors,count(session_id) AS sessions,count(viewed_at) AS viewed,count(added_at) AS added,count(checkout_at) AS checkout,count(purchase_at) AS purchasing,count(CASE WHEN purchase_at>=checkout_at THEN 1 END) AS ordered,
 count(usable_checkout_at) AS usable_checkouts,count(CASE WHEN purchase_at>=usable_checkout_at THEN 1 END) AS completed_checkouts`;
const activeEndpoint = (scope: DatasetScope) =>
  endpoint(
    "sole_analytics_active",
    `WITH ${observationSql({ ...scope, behaviorArchiveCutoff: null })} SELECT count(DISTINCT visitor) AS visitors,${invalidTimingCount(devicePredicate + " AND " + segmentPredicate("session"))} AS invalid_events FROM valid_events WHERE ${devicePredicate} AND ${segmentPredicate("session")}`,
  );
export function visitorEndpoints(scope: DatasetScope) {
  const session = sessionSql(scope);
  return [
    endpoint(
      "sole_analytics_sessions",
      `${session}, session_rows AS (
 SELECT session_id,session_visitor,device,viewed_at,added_at,checkout_at,usable_checkout_at,purchase_at FROM steps
 UNION ALL SELECT NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL
 ), group_modes AS (SELECT 'total' AS group_mode UNION ALL SELECT 'device' AS group_mode),
 grouped_sessions AS (
 SELECT CASE WHEN group_mode='total' THEN 'total' ELSE ${observedDimension("device")} END AS segment,${aggregates}
 FROM session_rows CROSS JOIN group_modes WHERE group_mode='total' OR session_id IS NOT NULL GROUP BY segment
 )
 SELECT *,CASE WHEN segment='total' THEN ${invalidTimingCount(devicePredicate + " AND " + segmentPredicate("session"))} ELSE 0 END AS invalid_events
 FROM grouped_sessions`,
    ),
    activeEndpoint(scope),
    endpoint(
      "sole_analytics_visitor_series",
      `WITH ${observationSql(scope)} SELECT ${localBucket.replaceAll("report_at", "entered_at")} AS period,count(DISTINCT session_visitor) AS visitors,count(*) AS sessions FROM session_entries WHERE ${sessionEntryPredicate} GROUP BY period ORDER BY period`,
    ),
    endpoint("sole_analytics_customers", customerSql),
    endpoint("sole_analytics_customer_cohorts", cohortSql),
  ];
}
