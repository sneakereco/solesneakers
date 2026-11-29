// Test-only reference SQL, executed by the SQLite report fixtures.
import type { DatasetScope } from "../../../../Source/Features/CommerceFacts/contract";
import {
  endpoint,
  commerceSourceSql,
  centsField as amount,
  textField as str,
  attributionSql,
} from "./commerce-source";
import { evidenceSql, unknownReturn } from "./financial";
import {
  observationSql,
  devicePredicate,
  segmentPredicate,
  invalidTimingCount,
  purchaseInSession,
  eligibleSessionEntry,
} from "./behavior-source";
const axes = ["product", "variant", "brand", "category", "size"] as const;
const ids = ["product", "variant", "brand", "category", "size"] as const;
const idFilters = (fields: string[]) =>
  ids
    .map(
      (k, i) =>
        "({variables." + k + "id}='' OR " + fields[i] + "={variables." + k + "id})",
    )
    .join(" AND ");
const snapshotIds = ids.map((k) => str(k + "Id", "snapshot"));
const snapshotLabels = ["productName", "brandLabel", "categoryLabel", "sizeLabel"].map(
  (k) => str(k, "snapshot"),
);
const factsSql = `${commerceSourceSql}${evidenceSql}, originals AS (
 SELECT order_id AS line_order,${str("lineId")} AS original_id,payload AS snapshot FROM facts WHERE kind='line'
 ), missing_allocation AS (
 SELECT count(DISTINCT CASE WHEN b.kind='order' AND (b.incomplete_original_lines=1 OR b.order_id IN (SELECT line_order FROM originals WHERE ${str("productId", "snapshot")} IS NULL)) THEN b.order_id END) AS unassigned_orders,
 count(DISTINCT CASE WHEN (${unknownReturn}) OR (b.kind='refund' AND ${amount("merchandiseCents")} IS NULL) OR
 (b.kind='refund_line' AND nullIf(o.original_id,'') IS NULL) THEN concat(b.order_id,':',${str("refundId", "b.payload")}) END) AS unassigned_returns
 FROM basis b LEFT JOIN originals o ON b.kind='refund_line' AND b.order_id=o.line_order AND ${str("lineId", "b.payload")}=o.original_id AND ${str("productId", "o.snapshot")} IS NOT NULL
 ), line_flows AS (
 SELECT b.*,o.snapshot AS snapshot,CASE b.kind WHEN 'line' THEN 'sale' WHEN 'refund_line' THEN 'return' ELSE 'incomplete' END AS action
 FROM basis b JOIN originals o ON b.order_id=o.line_order
 WHERE (b.kind IN ('line','refund_line') AND ${str("lineId", "b.payload")}=o.original_id) OR (${unknownReturn})
 ), purchased AS (
 SELECT ${snapshotIds.map((s, i) => s + " AS " + ids[i] + "_id").join(",")},${snapshotLabels.map((s, i) => s + " AS " + ["name", "brand", "category", "size"][i] + "_label").join(",")}, order_id,confirmed_at,action,report_at,
 CASE WHEN action='sale' THEN ${amount("quantity")} ELSE 0 END AS units,
 CASE WHEN action='return' THEN ${amount("quantity")} ELSE 0 END AS returned,
 CASE WHEN action='sale' THEN ${amount("merchandiseCents")} WHEN action='return' THEN -${amount("merchandiseCents")} ELSE 0 END AS revenue,
 CASE WHEN bad_lines=1 OR action='incomplete' OR ${amount("merchandiseCents")} IS NULL THEN 1 ELSE 0 END AS missing_revenue,
 CASE WHEN incomplete_original_lines=1 OR action='incomplete' OR (action='return' AND ${amount("quantity")} IS NULL) THEN 1 ELSE 0 END AS missing_units
 FROM line_flows WHERE ${idFilters(snapshotIds)}
 ), inventory AS (
 SELECT ${str("productId")} AS product_id,${str("variantId")} AS variant_id,${amount("availableUnits")} AS stock,recorded_at
 FROM facts WHERE kind='inventory' AND {variables.inventory_enabled}='yes' AND ${str("variantId")} IS NOT NULL AND (${idFilters([str("productId"), str("variantId"), "NULL", "NULL", "NULL"])} OR ${str("variantId")} IN (SELECT ${str("variantId", "snapshot")} FROM originals WHERE ${idFilters(snapshotIds)}))
 )`;
function productSql(scope: DatasetScope) {
  // Keep an axis total on an out-of-range page without grouping activity twice.
  const pageStart = "toInt({variables.page_start})";
  const pageEnd = "toInt({variables.page_end})";
  const source = `${factsSql},${observationSql(scope)}, measured AS (SELECT * FROM valid_events WHERE ${devicePredicate} AND ${segmentPredicate("session")} AND ${idFilters(["product_id", "variant_id", "NULL", "NULL", "NULL"])}),
 views AS (SELECT product_id,toString(session_id) AS sid,min(occurred_at) AS first_view,min(entered_at) AS entry_time,count(*) AS views FROM measured WHERE event_name='product_viewed' GROUP BY product_id,sid),
 purchased_sessions AS (
 SELECT ${snapshotIds[0]} AS product_id,toString(l.session_id) AS sid,max(s.confirmed_at) AS bought_at
 FROM selected s JOIN originals o ON s.order_id=o.line_order AND ${str("lineId", "s.payload")}=o.original_id
 JOIN ranked_links l ON s.order_id=toString(l.order_id) AND l.active=1 AND l.link_rank=1
 JOIN session_entries anchor ON toString(anchor.session_id)=toString(l.session_id)
 WHERE s.kind='line' AND ${idFilters(snapshotIds)} AND ${purchaseInSession("s.confirmed_at", "anchor.entered_at")} GROUP BY product_id,sid
 ),
 activity AS (SELECT product_id,variant_id,brand_id,category_id,size_id,name_label,brand_label,category_label,size_label,
 CASE WHEN action='sale' THEN order_id ELSE NULL END AS oid,units,returned,revenue,missing_revenue,missing_units,NULL AS view_sid,0 AS views,NULL AS bought_sid,NULL AS stock,NULL AS stock_time,NULL AS demand,CASE WHEN action!='incomplete' AND revenue IS NOT NULL THEN 1 ELSE 0 END AS known_revenue
 FROM purchased
 UNION ALL SELECT v.product_id,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0,0,0,0,0,CASE WHEN ${eligibleSessionEntry("v.entry_time")} THEN v.sid ELSE NULL END,v.views,CASE WHEN p.bought_at>=v.first_view THEN v.sid ELSE NULL END,NULL,NULL,NULL,0
 FROM views v LEFT JOIN purchased_sessions p ON v.product_id=p.product_id AND v.sid=p.sid
 UNION ALL SELECT product_id,variant_id,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0,0,0,0,0,NULL,0,NULL,stock,recorded_at,NULL,0 FROM inventory
 UNION ALL SELECT product_id,variant_id,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,0,0,0,0,0,NULL,0,NULL,NULL,NULL,event_name,0 FROM measured WHERE event_name IN ('product_added_to_cart','variant_selected','unavailable_size_requested','out_of_stock_viewed')
 ), axes AS (${axes.map((k) => "SELECT '" + k + "' AS axis").join(" UNION ALL ")}),
 grouped AS (SELECT axis,CASE axis ${axes.map((k) => "WHEN '" + k + "' THEN " + k + "_id").join(" ")} END AS item,
 CASE axis WHEN 'product' THEN min(name_label) WHEN 'variant' THEN min(name_label) WHEN 'brand' THEN min(brand_label) WHEN 'category' THEN min(category_label) ELSE min(size_label) END AS label,
 min(product_id) AS pid,min(brand_id) AS brand,min(brand_label) AS brand_name,min(category_id) AS category,min(category_label) AS category_name,min(size_id) AS size,min(size_label) AS size_name,
 count(DISTINCT oid) AS orders,sum(units) AS sold,sum(units)-sum(returned) AS net_units,sum(revenue) AS net,sum(missing_revenue) AS missing,sum(missing_units) AS unknown_units,
 sum(known_revenue) AS known_money,count(CASE WHEN demand='product_added_to_cart' THEN 1 END) AS additions,count(CASE WHEN demand='variant_selected' THEN 1 END) AS selections,count(CASE WHEN demand='unavailable_size_requested' THEN 1 END) AS requests,count(CASE WHEN demand='out_of_stock_viewed' THEN 1 END) AS stockouts,
 sum(views) AS views,count(DISTINCT view_sid) AS viewed,count(DISTINCT bought_sid) AS converted,
 CASE WHEN count(stock_time)>0 AND count(stock_time)=count(stock) THEN sum(stock) ELSE NULL END AS stock
 FROM activity CROSS JOIN axes WHERE CASE axis ${axes.map((k) => "WHEN '" + k + "' THEN " + k + "_id").join(" ")} END IS NOT NULL GROUP BY axis,item),
 ranked AS (SELECT *,row_number() OVER(PARTITION BY axis ORDER BY CASE {variables.sort} WHEN 'units' THEN sold WHEN 'netUnits' THEN net_units WHEN 'views' THEN views WHEN 'confirmedOrders' THEN orders ELSE net END DESC,item) AS ranking,
 count() OVER(PARTITION BY axis) AS total FROM grouped),
 paged AS (SELECT * FROM ranked WHERE (ranking>${pageStart} AND ranking<=${pageEnd}) OR (ranking=1 AND total<=${pageStart}))
 SELECT a.axis AS axis,CASE WHEN r.ranking>${pageStart} THEN nullIf(r.item,'') ELSE NULL END AS item,r.label AS label,r.pid AS pid,r.brand AS brand,r.brand_name AS brand_name,r.category AS category,r.category_name AS category_name,r.size AS size,r.size_name AS size_name,
 r.orders AS orders,r.sold AS sold,r.net_units AS net_units,toString(r.net) AS net,r.missing AS missing,r.unknown_units AS unknown_units,r.views AS views,r.viewed AS viewed,r.converted AS converted,r.stock AS stock,r.known_money AS known_money,r.additions AS additions,r.selections AS selections,r.requests AS requests,r.stockouts AS stockouts,
 coalesce(r.total,0) AS total,${attributionSql},m.unassigned_orders AS unassigned_orders,m.unassigned_returns AS unassigned_returns,${invalidTimingCount(devicePredicate + " AND " + segmentPredicate("session") + " AND " + idFilters(["product_id", "variant_id", "NULL", "NULL", "NULL"]))} AS invalid_events FROM axes a LEFT JOIN paged r ON a.axis=r.axis CROSS JOIN missing_allocation m ORDER BY a.axis,r.ranking`;
  const signals = `${factsSql},${observationSql(scope)}, measured AS (SELECT * FROM valid_events WHERE ${devicePredicate} AND ${segmentPredicate("session")} AND ${idFilters(["product_id", "variant_id", "NULL", "NULL", "NULL"])}),
 stock AS (SELECT count(*) AS variants,count(stock) AS known,sum(stock) AS units,count(CASE WHEN stock>0 THEN 1 END) AS in_stock,count(CASE WHEN stock=0 THEN 1 END) AS out_stock,max(recorded_at) AS last_stock FROM inventory)
 SELECT variants,known,units,in_stock,out_stock,toString(last_stock) AS last_stock,${invalidTimingCount(devicePredicate + " AND " + segmentPredicate("session") + " AND " + idFilters(["product_id", "variant_id", "NULL", "NULL", "NULL"]))} AS invalid_events,
 ${["out_of_stock_viewed", "unavailable_size_requested", "variant_selected", "catalog_search_results"].map((k, i) => "(SELECT count(*) FROM measured WHERE event_name='" + k + "') AS " + ["stockouts", "unavailable", "selections", "searches"][i]).join(",")},
 (SELECT count(*) FROM measured WHERE event_name='catalog_search_results' AND result_count=0) AS no_results FROM stock`;
  return { source, signals };
}
export function productEndpoints(scope: DatasetScope) {
  const { source, signals } = productSql(scope);
  return [
    endpoint("sole_analytics_products", source),
    endpoint("sole_analytics_inventory_demand", signals),
  ];
}
