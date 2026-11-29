// Test-only reference SQL, executed by the SQLite report fixtures.
import { dimensions } from "../../../../Source/Features/VisitorMeasurement/contract";
import type { DatasetScope } from "../../../../Source/Features/CommerceFacts/contract";
import {
  observationSql,
  devicePredicate,
  segmentPredicate,
  purchaseInSession,
  invalidTimingCount,
} from "./behavior-source";
import {
  commerceSourceFor,
  endpoint,
  textField,
  centsField,
  attributionSql,
  observedDimension,
} from "./commerce-source";
import { decomposed, localBucket } from "./financial";
function acquisitionSql(scope: DatasetScope, discovery: boolean) {
  const mode = discovery ? "discovery" : "purchase_session",
    prefix = discovery ? "discovery" : "session",
    merch = centsField("merchandiseCents");
  const source = `${commerceSourceFor(mode)},${observationSql(scope)},
 linked_orders AS (SELECT s.*,l.session_id AS linked_sid,l.${mode} AS dimensions FROM selected s LEFT JOIN ranked_links l ON s.order_id=toString(l.order_id) AND l.active=1 AND l.link_rank=1),
 purchases AS (SELECT toString(linked_sid) AS sid,max(o.report_at) AS bought_at FROM linked_orders o JOIN session_entries anchor ON toString(anchor.session_id)=toString(o.linked_sid) WHERE o.kind='order' AND o.has_link=1 AND ${purchaseInSession("o.report_at", "anchor.entered_at")} GROUP BY sid),
 flows AS (
 SELECT e.entered_at AS report_at,${dimensions.map((k) => observedDimension("e." + prefix + "_" + k) + " AS " + k).join(",")},e.session_visitor AS visitor,
 1 AS sessions,CASE WHEN bought_at>=e.entered_at AND bought_at<addHours(e.entered_at,24) THEN 1 ELSE 0 END AS purchasing,0 AS confirmed,0 AS amount,0 AS known,0 AS missing
 FROM session_entries e LEFT JOIN purchases p ON e.session_id=p.sid WHERE ${devicePredicate} AND ${segmentPredicate(prefix)}
 UNION ALL SELECT report_at,${dimensions.map((k) => "CASE WHEN has_link=1 THEN " + observedDimension(textField(k, "dimensions")) + " ELSE 'unattributed' END").join(",")},NULL,
 0,0,CASE WHEN kind='order' THEN 1 ELSE 0 END,CASE WHEN kind='order' THEN ${merch} ELSE -${merch} END,CASE WHEN ${merch} IS NULL THEN 0 ELSE 1 END,
 CASE WHEN kind='order' AND ${decomposed} THEN 0 WHEN kind='refund' AND ${centsField("unallocatedCents")}=0 AND ${merch} IS NOT NULL THEN 0 ELSE 1 END
 FROM linked_orders WHERE kind='order' OR (kind='refund' AND ${textField("status")}='completed')
 )`;
  const sums =
    "sum(sessions) AS traffic,sum(purchasing) AS bought,sum(confirmed) AS orders,sum(amount) AS net,sum(known) AS known_amounts,sum(missing) AS missing_amounts";
  const pageStart = "toInt({variables.page_start})",
    pageEnd = "toInt({variables.page_end})";
  const table = `${source}, axes AS (${dimensions.map((k) => "SELECT '" + k + "' AS axis").join(" UNION ALL ")}),
 grouped AS (SELECT axis,CASE axis ${dimensions.map((k) => "WHEN '" + k + "' THEN " + k).join(" ")} END AS label,${sums} FROM flows CROSS JOIN axes GROUP BY axis,label),
 ranked AS (SELECT *,row_number() OVER(PARTITION BY axis ORDER BY CASE {variables.sort} WHEN 'revenue' THEN net WHEN 'confirmedOrders' THEN orders WHEN 'purchasingSessions' THEN bought ELSE traffic END DESC,label) AS rank_num,
 count(*) OVER(PARTITION BY axis) AS total FROM grouped),
 paged AS (SELECT * FROM ranked WHERE (rank_num>${pageStart} AND rank_num<=${pageEnd}) OR (rank_num=1 AND total<=${pageStart}))
 SELECT a.axis AS axis,CASE WHEN r.rank_num>${pageStart} THEN nullIf(r.label,'') ELSE NULL END AS label,r.traffic AS sessions,r.bought AS purchasing,r.orders AS confirmed,toString(r.net) AS revenue,r.known_amounts AS known,r.missing_amounts AS missing,
 coalesce(r.total,0) AS total,${attributionSql},${invalidTimingCount(devicePredicate + " AND " + segmentPredicate(prefix))} AS invalid_events FROM axes a LEFT JOIN paged r ON r.axis=a.axis ORDER BY a.axis,r.rank_num`;
  const series = `${source} SELECT ${localBucket} AS period,${sums.replace("sum(amount) AS net", "toString(sum(amount)) AS net")},count(DISTINCT visitor) AS visitors FROM flows GROUP BY period ORDER BY period`;
  return { table, series };
}
export function acquisitionEndpoints(scope: DatasetScope) {
  const purchase = acquisitionSql(scope, false),
    discovery = acquisitionSql(scope, true);
  return [
    endpoint("sole_analytics_acquisition", purchase.table),
    endpoint("sole_analytics_discovery", discovery.table),
    endpoint("sole_analytics_acquisition_series", purchase.series),
    endpoint("sole_analytics_discovery_series", discovery.series),
  ];
}
