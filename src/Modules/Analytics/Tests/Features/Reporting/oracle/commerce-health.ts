// Test-only reference SQL, executed by the SQLite report fixtures.
import {
  attributionSql,
  commerceSourceSql,
  endpoint,
  textField as field,
  instant,
} from "./commerce-source";
const elapsed = `dateDiff('second',${instant(field("paidAt"))},${instant(field("fulfilledAt"))})`;
const sql = `${commerceSourceSql}, health_state AS (
 SELECT *, ${field("method")} AS delivery_method, ${field("state")} AS delivery_state, ${elapsed} AS seconds_elapsed
 FROM selected WHERE kind='fulfillment'
), durations AS (
 SELECT delivery_method, seconds_elapsed, row_number() OVER (PARTITION BY delivery_method ORDER BY seconds_elapsed,fact_id) AS position,
 count(*) OVER (PARTITION BY delivery_method) AS population FROM health_state
 WHERE delivery_state IN ('shipped','fulfilled','picked_up','delivered') AND seconds_elapsed>=0
), health_groups AS (
SELECT 'outcome' AS section, ${field("stage")} AS first_key,${field("outcome")} AS second_key,${field("reason")} AS third_key,count(*) AS observations,0 AS middle_sum,0 AS middle_count,0 AS p90
FROM selected WHERE kind='payment_attempt' GROUP BY first_key,second_key,third_key
UNION ALL
SELECT 'preference',coalesce(${field("fulfillment")},'unknown'),'','',count(*),0,0,0 FROM selected WHERE kind='order' GROUP BY coalesce(${field("fulfillment")},'unknown')
UNION ALL
SELECT 'state',delivery_method,delivery_state,'',count(*),0,0,0 FROM health_state GROUP BY delivery_method,delivery_state
UNION ALL
SELECT 'duration',delivery_method,'','',count(*),
 sum(CASE WHEN 2*position BETWEEN population AND population+2 THEN accurateCastOrNull(seconds_elapsed,'Decimal128(0)') ELSE 0 END),
 sum(CASE WHEN 2*position BETWEEN population AND population+2 THEN 1 ELSE 0 END),
 max(CASE WHEN 10*(position-1)<9*population AND 10*position>=9*population THEN seconds_elapsed ELSE 0 END)
 FROM durations GROUP BY delivery_method
UNION ALL
SELECT 'missing_duration','','','',count(*),0,0,0 FROM health_state WHERE delivery_state IN ('shipped','fulfilled','picked_up','delivered') AND (seconds_elapsed IS NULL OR seconds_elapsed<0)
UNION ALL
SELECT 'missing_state','','','',count(),0,0,0 FROM selected o LEFT JOIN health_state f ON o.order_id=f.order_id WHERE o.kind='order' AND nullIf(f.fact_id,'') IS NULL
 ) SELECT *,${attributionSql} FROM health_groups`;
export const commerceHealthEndpoints = [endpoint("sole_analytics_health", sql)];
