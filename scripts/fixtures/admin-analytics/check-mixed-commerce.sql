begin;

insert into public.analytics_datasets(dataset_id,environment,activated_at,financial_source)
values ('sole-staging','staging','2024-03-01T00:00:00Z','warehouse');

create function pg_temp.mixed_session(at timestamptz, n integer) returns uuid
language sql as $$
  select (lpad(to_hex((extract(epoch from at) * 1000)::bigint), 12, '0') ||
    '70008000' || lpad(n::text, 12, '0'))::uuid
$$;

create temp table mixed_orders as
select n, oid::uuid, product::uuid, variant::uuid, amount, source, entered, bought,
  pg_temp.mixed_session(entered, n) as sid,
  ('20000000-0000-4000-8000-00000000000' || n)::uuid as receipt,
  ('30000000-0000-4000-8000-00000000000' || n)::uuid as purchase_event
from (values
  (1,'10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','50000000-0000-4000-8000-000000000001',500,'email','2024-03-10T05:00:00Z'::timestamptz,'2024-03-10T06:00:00Z'::timestamptz),
  (2,'10000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002','50000000-0000-4000-8000-000000000002',300,'instagram','2024-03-10T07:00:00Z','2024-03-10T08:00:00Z'),
  (3,'10000000-0000-4000-8000-000000000003','40000000-0000-4000-8000-000000000003','50000000-0000-4000-8000-000000000003',800,'unknown','2024-03-09T05:00:00Z','2024-03-10T09:00:00Z')
) fixtures(n,oid,product,variant,amount,source,entered,bought);

create function pg_temp.mixed_fact(
  id text, kind text, effective timestamptz, oid uuid, payload jsonb
) returns uuid language sql as $$
  select public.analytics_append_fact(jsonb_build_object(
    'datasetId','sole-staging','factId',id,'revision',1,'kind',kind,
    'effectiveAt',to_char(effective at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'recordedAt','2024-04-01T00:00:00Z','currency','USD',
    'buyerKey',null,'orderId',oid,'payload',payload
  ))
$$;

select pg_temp.mixed_fact('order:' || oid,'order',bought,oid,jsonb_build_object(
  'grossMerchandiseCents',amount,'discountCents',0,'merchandiseCents',amount,
  'shippingCents',0,'taxCents',0,'totalCollectedCents',amount,
  'paymentMethod','card','fulfillment','ship','status','paid'
)) from mixed_orders;

select pg_temp.mixed_fact('line:' || oid,'line',bought,oid,jsonb_build_object(
  'lineId',oid,'productId',product,'variantId',variant,'productName','Original shoe ' || n,
  'brandId','70000000-0000-4000-8000-000000000001','brandLabel','Snapshot brand',
  'categoryId',null,'categoryLabel',null,
  'sizeId',null,'sizeLabel',null,'quantity',1,'unitGrossCents',amount,
  'discountCents',0,'merchandiseCents',amount,'unitCostCents',null
)) from mixed_orders where n <> 3;

select pg_temp.mixed_fact('inventory:50000000-0000-4000-8000-000000000004','inventory',
  '2024-03-10T05:01:00Z',null,'{"productId":"40000000-0000-4000-8000-000000000004",
  "variantId":"50000000-0000-4000-8000-000000000004","availableUnits":0}');

select pg_temp.mixed_fact('inventory:' || variant,'inventory',bought,null,jsonb_build_object(
  'productId',product,'variantId',variant,'availableUnits',case when n = 1 then null else 2 end
)) from mixed_orders where n <> 3;

select pg_temp.mixed_fact('refund:60000000-0000-4000-8000-000000000001','refund',
  '2024-03-11T04:00:00Z',oid,'{"refundId":"60000000-0000-4000-8000-000000000001",
  "status":"completed","totalCents":50,"merchandiseCents":50,"shippingCents":0,
  "taxCents":0,"unallocatedCents":0}') from mixed_orders where n = 1;

insert into public.analytics_consent_receipts(dataset_id,receipt_id,granted_at,revoked_at)
select 'sole-staging',receipt,entered,case when n = 2 then bought + interval '1 hour' end
from mixed_orders;
insert into public.analytics_order_context
  (dataset_id,order_id,tracked_publication_id,line_snapshots,receipt_id,visitor_id,
   session_id,device,discovery,purchase_session)
select 'sole-staging',oid,purchase_event,'[]',receipt,oid::text,sid,'desktop',
  jsonb_build_object('source','search'),jsonb_build_object('source',source)
from mixed_orders;

create temp table mixed_evidence as
select jsonb_agg(jsonb_build_object(
  'eventId',purchase_event,'sessionId',sid,'purchasedAt',bought,'enteredAt',entered,
  'viewedAt',entered + interval '5 min','addedAt',entered + interval '6 min',
  'checkoutAt',entered + interval '7 min','usableCheckoutAt',entered + interval '7 min',
  'productId',null,'firstProductViewAt',null,'device','desktop',
  'discovery',jsonb_build_object('source','search','channel','unknown','campaign','unknown','placement','unknown'),
  'purchaseSession',jsonb_build_object('source',source,'channel','unknown','campaign','unknown','placement','unknown')
) order by n) as candidates from mixed_orders;
grant select on mixed_orders,mixed_evidence to service_role;

create function pg_temp.mixed_rows(report jsonb) returns setof jsonb language sql as $$
  select (select jsonb_object_agg(c.key, v.value)
    from jsonb_array_elements_text(report->'columns') with ordinality c(key,n)
    join jsonb_array_elements(r.row_values) with ordinality v(value,n) using(n))
  from jsonb_array_elements(report->'results') as r(row_values)
$$;

set local role service_role;
do $$
declare
  scope jsonb := '{"dataset_id":"sole-staging","environment":"staging","activated_at":"2024-03-01T00:00:00Z",
    "start_inclusive":"2024-03-10T05:00:00Z","end_exclusive":"2024-03-11T04:00:00Z",
    "behavior_end":"2024-03-11T04:00:00Z","as_of":"2024-04-01T00:00:00Z",
    "date_basis":"activity","bucket":"day","inventory_enabled":"yes",
    "behavior_enabled":"yes","sort":"revenue","page_start":"0","page_end":"2"}';
  evidence jsonb := '{"version":1,"sessions":null,"acquisition":null,"acquisitionSeries":null,
    "products":null,"purchases":null,"active":null,"visitorSeries":null}';
  totals jsonb := '{"visitors":3,"sessions":3,"viewed":3,"added":3,"checkout":3,"usableCheckouts":3}';
  candidates jsonb := (select m.candidates from mixed_evidence m);
  report jsonb;
  row_data jsonb;
begin
  report := public.analytics_commerce_query('sole-staging','acquisition',scope,8,0);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='source' and r->>'label'='unknown';
  if report->>'behaviorAvailable' is distinct from 'false'
     or row_data->>'revenue' is distinct from '800'
     or row_data->>'attributed_orders' is distinct from '2' then
    raise exception 'Expected pending authoritative revenue and current receipt attribution without behavior: %',report;
  end if;

  evidence := evidence || jsonb_build_object('purchases',candidates || (candidates->0),
    'sessions',jsonb_build_object('totals',totals,'devices',jsonb_build_array(totals||'{"device":"desktop"}'),
      'invalidEvents',0),
    'acquisition','{"mode":"purchase_session","invalidEvents":0,"groups":[
      {"axis":"source","key":"email","sessions":1},{"axis":"source","key":"social","sessions":4},
      {"axis":"source","key":"instagram","sessions":1},{"axis":"channel","key":"unknown","sessions":6},
      {"axis":"campaign","key":"unknown","sessions":6},{"axis":"placement","key":"unknown","sessions":6}]}'::jsonb,
    'acquisitionSeries','{"mode":"purchase_session","buckets":[{"period":"2024-03-10","visitors":3,"sessions":3}]}'::jsonb);

  report := public.analytics_commerce_query('sole-staging','sessions',
    scope||'{"start_inclusive":"2024-03-09T05:00:00Z"}',5,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'segment'='total';
  if row_data->>'purchasing' is distinct from '1' or row_data->>'ordered' is distinct from '1'
     or row_data->>'completed_checkouts' is distinct from '1' then
    raise exception 'Only one consented on-time observed purchase session may convert: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','sessions',scope,5,0);
  if report->>'behaviorAvailable' is distinct from 'false' or report->'results' is distinct from '[]' then
    raise exception 'Missing provider evidence should not emit a zero session summary: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','sessions',scope,5,0,evidence||'{"purchases":null}');
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'segment'='total';
  if report->>'behaviorAvailable' is distinct from 'true' or report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'sessions' is distinct from '3' then
    raise exception 'Verified session counts must survive missing purchase evidence: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','sessions',scope,5,0,evidence||'{"purchases":[]}');
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'segment'='total';
  if report->>'purchaseEvidenceAvailable' is distinct from 'true' or row_data->>'purchasing' is distinct from '0' then
    raise exception 'Observed-empty purchase evidence must produce known zero: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','sessions',scope,5,0,
    evidence||'{"sessions":{"totals":{"visitors":0,"sessions":0,"viewed":0,"added":0,"checkout":0,"usableCheckouts":0},"devices":[],"invalidEvents":0}}');
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'segment'='total';
  if report->>'behaviorAvailable' is distinct from 'true' or report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'sessions' is distinct from '0' or row_data->>'purchasing' is distinct from '0' then
    raise exception 'A purchase newer than the empty session snapshot must leave core counts available: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','sessions',scope,5,0,
    evidence||'{"sessions":{"totals":{"visitors":1,"sessions":1,"viewed":1,"added":0,"checkout":0,"usableCheckouts":0},
      "devices":[{"device":"desktop","visitors":1,"sessions":1,"viewed":1,"added":0,"checkout":0,"usableCheckouts":0}],"invalidEvents":0}}');
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'segment'='total';
  if report->>'behaviorAvailable' is distinct from 'true' or report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'viewed' is distinct from '1' or row_data->>'ordered' is distinct from '0'
     or row_data->>'completed_checkouts' is distinct from '0' then
    raise exception 'Missing checkout denominators must disable the inconsistent purchase evidence: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','sessions',scope,5,0,
    jsonb_set(evidence,'{sessions,devices,0,device}','"mobile"'::jsonb));
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'segment'='mobile';
  if report->>'behaviorAvailable' is distinct from 'true' or report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'sessions' is distinct from '3' or row_data->>'checkout' is distinct from '3' then
    raise exception 'A device mismatch must disable purchase evidence even when total denominators fit: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','sessions',scope,5,0,
    evidence||jsonb_build_object('purchases',jsonb_build_array(
      (candidates->0)||'{"purchasedAt":"2024-03-10T06:00:00.000001Z"}')));
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'segment'='total';
  if row_data->>'purchasing' is distinct from '0' then
    raise exception 'Provider purchase timestamp must match the order to the microsecond: %',report;
  end if;

  report := public.analytics_commerce_query('sole-staging','acquisition',
    scope||'{"sort":"sessions","page_end":"1"}',4,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='source';
  if row_data->>'label' is distinct from 'social' or row_data->>'total' is distinct from '5'
     or row_data->>'confirmed' is distinct from '0' then
    raise exception 'Behavior-only keys participate in the combined first page: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','acquisition',
    scope||'{"sort":"sessions","page_end":"1"}',4,0,
    evidence||jsonb_build_object('purchases',jsonb_build_array(
      jsonb_set(candidates->0,'{purchaseSession,source}','"new-entry"'::jsonb))));
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='source';
  if report->>'behaviorAvailable' is distinct from 'true' or report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'label' is distinct from 'social' or row_data->>'sessions' is distinct from '4'
     or row_data->>'total' is distinct from '5' then
    raise exception 'An off-page purchase without a matching acquisition denominator must preserve verified ranking: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','acquisition',
    scope||'{"page_start":"2","page_end":"3"}',4,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='source';
  if row_data->>'label' is distinct from 'unattributed' or row_data->>'total' is distinct from '5'
     or row_data->>'revenue' is distinct from '300' then
    raise exception 'Source-only keys participate in the combined later page: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','acquisition',
    scope||'{"page_start":"7","page_end":"8"}',4,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='source';
  if row_data->'label' is distinct from 'null' or row_data->>'total' is distinct from '5' then
    raise exception 'Out-of-range page must preserve source axis totals: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','discovery',
    scope,8,0,evidence||'{"acquisition":null,"purchases":null}');
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='source' and r->>'label'='search';
  if row_data->>'revenue' is distinct from '1300' or row_data->>'confirmed' is distinct from '2' then
    raise exception 'Discovery uses current discovery links rather than purchase-session dimensions: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','acquisition_series',
    scope||'{"date_basis":"order-cohort"}',2000,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r;
  if row_data->>'net' is distinct from '1550' or row_data->>'traffic' is distinct from '3'
     or row_data->>'period' is distinct from '2024-03-10' then
    raise exception 'Order cohort uses original order date and native day bucket: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','acquisition_series',
    scope||'{"date_basis":"order-cohort"}',2000,0,
    jsonb_set(evidence,'{acquisitionSeries,buckets}','[]'));
  select r into row_data from pg_temp.mixed_rows(report) r;
  if report->>'behaviorAvailable' is distinct from 'true' or report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'net' is distinct from '1550' or row_data->>'traffic' is distinct from '0'
     or row_data->>'bought' is distinct from '0' then
    raise exception 'A purchase without a matching traffic bucket must preserve the authoritative series: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','acquisition_series',
    scope||'{"start_inclusive":"2024-03-09T05:00:00Z","end_exclusive":"2024-03-10T05:00:00Z",
      "behavior_end":"2024-03-10T05:00:00Z"}',2000,0,
    evidence||'{"acquisitionSeries":{"mode":"purchase_session","buckets":[]}}');
  if report->'results' is distinct from '[]' or report->>'behaviorAvailable' is distinct from 'true' then
    raise exception 'Comparison range must be bounded independently of current evidence: %',report;
  end if;

  evidence := evidence || jsonb_build_object('purchases',jsonb_build_array(
    (candidates->0)||jsonb_build_object('productId','40000000-0000-4000-8000-000000000001',
      'firstProductViewAt','2024-03-10T05:05:00Z'),
    (candidates->0)||jsonb_build_object('productId','40000000-0000-4000-8000-000000000003',
      'firstProductViewAt','2024-03-10T05:05:00Z')),
    'products','{"groups":[
      {"productId":"40000000-0000-4000-8000-000000000001","variantId":null,"views":1,"viewedSessions":1,"additions":0,"selections":0,"unavailable":0,"stockouts":0},
      {"productId":"40000000-0000-4000-8000-000000000003","variantId":null,"views":6,"viewedSessions":1,"additions":0,"selections":0,"unavailable":0,"stockouts":0}],
      "signals":{"stockouts":0,"unavailable":0,"selections":0,"searches":0,"noResults":0},"invalidEvents":0}'::jsonb);
  report := public.analytics_commerce_query('sole-staging','products',scope||'{"sort":"views"}',10,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='product';
  if row_data->>'item' is distinct from '40000000-0000-4000-8000-000000000003'
     or row_data->>'converted' is distinct from '0' or row_data->>'total' is distinct from '4' then
    raise exception 'Behavior-only product ranks first without a matching original purchased line: %',report;
  end if;
  select r into row_data from pg_temp.mixed_rows(report) r
    where r->>'axis'='product' and r->>'item'='40000000-0000-4000-8000-000000000001';
  if row_data->>'converted' is distinct from '1' or row_data->>'sold' is distinct from '1'
     or row_data->'stock' is distinct from 'null' then
    raise exception 'Matched original product must convert and retain unknown stock: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','products',scope||'{"sort":"views"}',10,0,
    jsonb_set(evidence,'{products,groups}',jsonb_build_array(evidence#>'{products,groups,1}')));
  select r into row_data from pg_temp.mixed_rows(report) r
    where r->>'axis'='product' and r->>'item'='40000000-0000-4000-8000-000000000001';
  if report->>'behaviorAvailable' is distinct from 'true' or report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'converted' is distinct from '0' or row_data->>'net' is distinct from '500' then
    raise exception 'Missing product view denominator must retain committed sales with unverified conversion: %',report;
  end if;
  select r into row_data from pg_temp.mixed_rows(report) r
    where r->>'axis'='product' and r->>'item'='40000000-0000-4000-8000-000000000003';
  if row_data->>'views' is distinct from '6' then
    raise exception 'Missing product view denominator on another group must leave verified core activity: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','products',scope||'{"sort":"views","page_end":"1"}',5,0,
    jsonb_set(evidence,'{products,groups}',jsonb_build_array(evidence#>'{products,groups,1}')));
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='product';
  if report->>'purchaseEvidenceAvailable' is distinct from 'false'
     or row_data->>'item' is distinct from '40000000-0000-4000-8000-000000000003'
     or row_data->>'views' is distinct from '6' then
    raise exception 'An off-page product conversion contradiction must be caught before the page is returned: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','products',
    scope||'{"date_basis":"order-cohort","sort":"views"}',10,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r
    where r->>'axis'='product' and r->>'item'='40000000-0000-4000-8000-000000000001';
  if row_data->>'net' is distinct from '500' or row_data->>'missing' is distinct from '1'
     or row_data->>'unknown_units' is distinct from '1' or row_data->>'unassigned_returns' is distinct from '1' then
    raise exception 'Unallocated cohort return leaves known line revenue and explicit gaps: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','products',scope||'{"sort":"views"}',1,0,evidence);
  if report->'hasMore' is distinct from 'true' or jsonb_array_length(report->'results') <> 1 then
    raise exception 'Bounded transport must disclose truncated output: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','products',
    scope||'{"page_start":"3","page_end":"4","sort":"views"}',5,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='product';
  if row_data->>'item' is distinct from '40000000-0000-4000-8000-000000000004'
     or row_data->>'stock' is distinct from '0' or row_data->>'sold' is distinct from '0' then
    raise exception 'Known-zero stock-only products must survive on the ranked page: %',report;
  end if;
  report := public.analytics_commerce_query('sole-staging','products',
    scope||'{"brandid":"70000000-0000-4000-8000-000000000001"}',10,0);
  select r into row_data from pg_temp.mixed_rows(report) r where r->>'axis'='brand' and r->>'label'='Snapshot brand';
  if row_data->>'sold' is distinct from '2' or row_data->>'net' is distinct from '800' then
    raise exception 'Taxonomy grouping must use the original line snapshots: %',report;
  end if;

  report := public.analytics_commerce_query('sole-staging','inventory_demand',scope,1,0,evidence);
  select r into row_data from pg_temp.mixed_rows(report) r;
  if row_data->>'variants' is distinct from '3' or row_data->>'known' is distinct from '2' then
    raise exception 'Unknown stock must remain in recorded variant coverage: %',report;
  end if;

  begin
    perform public.analytics_commerce_query('sole-staging','products',scope||'{"page_end":"5001"}',25000,0);
    raise exception 'Unbounded axis page was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.analytics_commerce_query('sole-staging','sessions',scope,5,0,
      evidence||jsonb_build_object('oversized',repeat('x',2097152)));
    raise exception 'Oversized serialized evidence was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.analytics_commerce_query('sole-staging','sessions',scope,5,0,
      evidence||jsonb_build_object('purchases',(select jsonb_agg('{}'::jsonb) from generate_series(1,2001))));
    raise exception 'Oversized purchase evidence was accepted';
  exception when invalid_parameter_value then null;
  end;
end
$$;

reset role;
do $$
declare
  role_name text;
begin
  foreach role_name in array array['anon','authenticated','sole_analytics_staging_reader'] loop
    if has_function_privilege(role_name,
      'analytics_reporting.commerce_mixed_query(text,text,jsonb,integer,integer,jsonb)','execute')
      or has_function_privilege(role_name,
        'analytics_reporting.commerce_observed_purchases(text,jsonb,text,jsonb)','execute') then
      raise exception 'Unexpected mixed reporting function privilege: %',role_name;
    end if;
  end loop;
end
$$;

rollback;
