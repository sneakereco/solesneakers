// Test-only reference SQL, executed by the SQLite report fixtures.
import {
  attributionSql,
  commerceSourceSql,
  endpoint,
  centsField as amount,
  textField as str,
} from "./commerce-source";
const order = "kind='order'",
  line = "kind='line'",
  refund = "kind='refund'",
  detail = "kind='refund_line'";
const paid = `${order} AND ${amount("totalCollectedCents")}>0`;
const goodRefund = `${refund} AND ${str("status")}='completed'`;
const signed = `CASE WHEN ${str("adjustment")}='credit' THEN -${amount("amountCents")} ELSE ${amount("amountCents")} END`;
const sum = (condition: string, value = "1") =>
  `coalesce(sum(CASE WHEN ${condition} THEN ${value} ELSE 0 END),0)`;
const dayLabel = (d: string) => `formatDateTime(${d},'%Y-%m-%d','America/New_York')`;
const easternReportTime = "toTimeZone(report_at,'America/New_York')";
export const localBucket = `CASE WHEN {variables.bucket}='week' THEN ${dayLabel(`toStartOfWeek(${easternReportTime},1)`)} WHEN {variables.bucket}='month' THEN ${dayLabel(`toStartOfMonth(${easternReportTime})`)} ELSE ${dayLabel("report_at")} END`;
const saleValue = amount("merchandiseCents", "order_basis");
export const decomposed = `(${saleValue}=${amount("grossMerchandiseCents", "order_basis")}-${amount("discountCents", "order_basis")} AND ${amount("totalCollectedCents", "order_basis")}=${saleValue}+${amount("shippingCents", "order_basis")}+${amount("taxCents", "order_basis")})`;
const originalLinesReconcile = `e.line_count>0 AND e.unknown_line_amounts=0 AND e.line_revenue=${saleValue}`;
export const evidenceSql = `, order_evidence AS (
 SELECT order_id AS evidence_order, ${sum(line)} AS line_count,
 ${sum(line, amount("merchandiseCents"))} AS line_revenue,
 ${sum(line + " AND " + amount("merchandiseCents") + " IS NULL")} AS unknown_line_amounts,
 ${sum(line + " AND " + amount("unitCostCents") + " IS NULL")} AS unknown_costs,
 ${sum("kind='fee' AND " + str("adjustment") + "='charge'")} AS fee_charges,
 ${sum("kind='shipping_cost' AND " + str("adjustment") + "='charge'")} AS shipping_charges
 FROM facts GROUP BY order_id
), original_lines AS (
 SELECT order_id AS original_order,${str("lineId")} AS original_line,${amount("unitCostCents")} AS original_cost FROM facts WHERE kind='line'
), refund_lines AS (
 SELECT order_id AS detail_order,${str("refundId")} AS detail_refund,count(*) AS detail_count,
 ${sum("1=1", amount("merchandiseCents"))} AS assigned_merchandise FROM facts WHERE kind='refund_line' GROUP BY order_id,detail_refund
), completed_refunds AS (
 SELECT order_id AS refund_order,${str("refundId")} AS completed_refund FROM facts WHERE ${goodRefund}
), basis AS (
 SELECT s.*, e.line_count,e.unknown_costs,e.fee_charges,e.shipping_charges,
 CASE WHEN ${decomposed} THEN 0 ELSE 1 END AS bad_order,
 CASE WHEN ${originalLinesReconcile} THEN 0 ELSE 1 END AS incomplete_original_lines,
 CASE WHEN ${decomposed} AND ${originalLinesReconcile} THEN 0 ELSE 1 END AS bad_lines,
 l.original_cost AS return_cost,rl.detail_count,rl.assigned_merchandise
 FROM selected s LEFT JOIN order_evidence e ON s.order_id=e.evidence_order
 LEFT JOIN original_lines l ON s.kind='refund_line' AND s.order_id=l.original_order AND ${str("lineId", "s.payload")}=l.original_line
 LEFT JOIN refund_lines rl ON s.kind='refund' AND s.order_id=rl.detail_order AND ${str("refundId", "s.payload")}=rl.detail_refund
 LEFT JOIN completed_refunds cr ON s.kind='refund_line' AND s.order_id=cr.refund_order AND ${str("refundId", "s.payload")}=cr.completed_refund
 WHERE (s.kind!='refund' OR ${str("status", "s.payload")}='completed') AND (s.kind!='refund_line' OR nullIf(cr.completed_refund,'') IS NOT NULL)
)`;
export const unknownReturn = `${refund} AND (${amount("unallocatedCents")}>0 OR (${amount("merchandiseCents")}>0 AND (coalesce(detail_count,0)=0 OR assigned_merchandise!=${amount("merchandiseCents")})))`;
const cost = amount("unitCostCents");
const quantity = amount("quantity"),
  restock = amount("restockedQuantity"),
  merch = amount("merchandiseCents");
const valueBins = [0, 5000, 10000, 25000, 50000, 100000] as const;
const componentFields = {
  gross: "grossMerchandiseCents",
  discount: "discountCents",
  merchandise: "merchandiseCents",
  shipping: "shippingCents",
  tax: "taxCents",
  refund_merch: "merchandiseCents",
  refund_shipping: "shippingCents",
  refund_tax: "taxCents",
} as const;
const metrics: Record<string, string> = {};
for (const [name, key] of Object.entries(componentFields)) {
  const isRefund = name.startsWith("refund_");
  const applies = isRefund ? refund : order;
  metrics[name] = sum(applies, amount(key));
  metrics[name + "_known"] = sum(`${applies} AND ${amount(key)} IS NOT NULL`);
  metrics[name + "_missing"] = sum(
    `${applies} AND (${amount(key)} IS NULL OR ${isRefund ? amount("unallocatedCents") + ">0" : "bad_order=1"})`,
  );
}
Object.assign(metrics, {
  observed_financial_facts: sum(
    "kind IN ('order','line','refund','refund_line','fee','shipping_cost')",
  ),
  captured: sum(order, amount("totalCollectedCents")),
  refunded: sum(refund, amount("totalCents")),
  unallocated: sum(refund, amount("unallocatedCents")),
  orders: sum(order),
  buyers: `count(DISTINCT CASE WHEN ${order} THEN confirmed_buyer END)`,
  missing_buyers: sum(order + " AND confirmed_buyer IS NULL"),
  order_value: sum(order + " AND bad_order=0", merch),
  missing_values: sum(order + " AND bad_order=1"),
  middle_sum: sum(
    "valid_value=1 AND 2*value_rank BETWEEN value_count AND value_count+2",
    merch,
  ),
  middle_count: sum(
    "valid_value=1 AND 2*value_rank BETWEEN value_count AND value_count+2",
  ),
  units: sum(line, quantity),
  missing_lines: sum(order + " AND bad_lines=1"),
  returned: sum(detail, quantity),
  missing_returns: sum(`(${unknownReturn}) OR (${detail} AND ${quantity} IS NULL)`),
  line_cost: sum(line, `${cost}*${quantity}`),
  returned_cost: sum(detail, `return_cost*${restock}`),
  known_costs: sum(
    `(${line} AND ${cost} IS NOT NULL) OR (${detail} AND (${restock}=0 OR (return_cost IS NOT NULL AND ${restock} IS NOT NULL)))`,
  ),
  missing_costs: sum(
    `(${line} AND ${cost} IS NULL) OR (${detail} AND (${restock} IS NULL OR (${restock}>0 AND return_cost IS NULL))) OR (${order} AND incomplete_original_lines=1) OR (${unknownReturn})`,
  ),
  costed_revenue: sum(`${line} AND ${cost} IS NOT NULL AND bad_lines=0`, merch),
  profit_line_cost: sum(
    `${line} AND ${cost} IS NOT NULL AND bad_lines=0`,
    `${cost}*${quantity}`,
  ),
  profit_refund: sum(`${detail} AND return_cost IS NOT NULL AND bad_lines=0`, merch),
  profit_return_cost: sum(
    `${detail} AND return_cost IS NOT NULL AND bad_lines=0`,
    `return_cost*${restock}`,
  ),
  known_profit: sum(
    `(${line} AND ${cost} IS NOT NULL AND bad_lines=0) OR (${detail} AND return_cost IS NOT NULL AND bad_lines=0 AND ${merch} IS NOT NULL)`,
  ),
  missing_profit: sum(
    `(${detail} AND (${merch} IS NULL OR return_cost IS NULL OR bad_lines=1)) OR (${refund} AND ${amount("unallocatedCents")}>0) OR (${order} AND bad_lines=1)`,
  ),
  covered_orders: sum(order + " AND bad_lines=0 AND unknown_costs=0"),
  lines: sum(line),
  covered_lines: sum(`${line} AND ${cost} IS NOT NULL AND bad_lines=0`),
  fees: sum("kind='fee'", signed),
  known_fees: sum("kind='fee'"),
  missing_fees: sum(`${paid} AND coalesce(fee_charges,0)=0`),
  label_cost: sum("kind='shipping_cost'", signed),
  missing_labels: sum(
    `${order} AND coalesce(${str("fulfillment")},'unknown')!='pickup' AND coalesce(shipping_charges,0)=0`,
  ),
});
for (const [i, min] of valueBins.entries())
  metrics["bin_" + i] = sum(
    `valid_value=1 AND ${merch} >= ${min}` +
      (valueBins[i + 1] === undefined ? "" : ` AND ${merch} < ${valueBins[i + 1]}`),
  );
const summaryProjection = Object.entries(metrics)
  .map(([key, expr]) => `toString(${expr}) AS ${key}`)
  .join(",\n");
const salesSql = `${commerceSourceSql}${evidenceSql}, valued AS (
 SELECT *, CASE WHEN ${order} AND bad_order=0 THEN 1 ELSE 0 END AS valid_value FROM basis
 ), ranked AS (
 SELECT *,row_number() OVER (PARTITION BY valid_value ORDER BY ${merch},fact_id) AS value_rank,
 count(*) OVER (PARTITION BY valid_value) AS value_count FROM valued
 ) SELECT 'summary' AS period,${summaryProjection},${attributionSql} FROM ranked`;
// The time series travels separately so 2,000 buckets never carry the waterfall,
// histogram or cost/median working columns. Both projections use the same measures.
const seriesFields = [
  "orders",
  "merchandise",
  "merchandise_known",
  "merchandise_missing",
  "refund_merch",
  "refund_merch_known",
  "refund_merch_missing",
];
const seriesSql = `${commerceSourceSql}, sales_flows AS (
 SELECT *,CASE WHEN ${decomposed} THEN 0 ELSE 1 END AS bad_order FROM selected WHERE ${order} OR (${goodRefund})
 ) SELECT ${localBucket} AS period,${seriesFields.map((k) => `toString(${metrics[k]}) AS ${k}`).join(",")}
 FROM sales_flows GROUP BY period ORDER BY period`;

const paymentSql = `${commerceSourceSql}${evidenceSql}, method_counts AS (
 SELECT instrument AS method,
 toString(${sum(paid)}) AS paid_orders,toString(${sum(paid, merch)}) AS original_value,
 toString(${sum(paid + " AND bad_order=1")}) AS bad_paid,
 toString(${sum(order, merch)}-${sum(refund, merch)}) AS revenue,
 toString(${sum(`(${order} AND bad_order=1) OR (${refund} AND (${merch} IS NULL OR ${amount("unallocatedCents")}>0))`)}) AS missing_revenue,
 toString(${sum(`(${order} OR ${refund}) AND ${merch} IS NOT NULL`)}) AS known_revenue,
 toString(${sum("kind='fee'", signed)}) AS fees,toString(${sum("kind='fee'")}) AS known_fees,toString(${sum(paid + " AND coalesce(fee_charges,0)=0")}) AS missing_fees,
 ${sum(`kind='payment_attempt' AND ${str("outcome")}='succeeded'`)} AS succeeded,
 ${sum(`kind='payment_attempt' AND ${str("outcome")} IN ('failed','canceled','expired')`)} AS failed,
 ${sum(`kind='payment_attempt' AND ${str("outcome")} IN ('pending','unknown')`)} AS pending
 FROM basis WHERE (${paid}) OR kind IN ('fee','refund') OR (kind='payment_attempt' AND ${str("stage")}='payment')
 GROUP BY instrument
 UNION ALL SELECT 'coverage','0','0','0','0','0','0','0','0','0',0,0,0
 ) SELECT *,${attributionSql} FROM method_counts ORDER BY method`;
export const financialEndpoints = [
  endpoint("sole_analytics_sales", salesSql),
  endpoint("sole_analytics_sales_series", seriesSql),
  endpoint("sole_analytics_payments", paymentSql),
];
