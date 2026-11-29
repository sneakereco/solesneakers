begin;

insert into public.analytics_datasets(dataset_id,environment,activated_at,financial_source)
values ('sole-staging','staging','2024-03-01Z','warehouse'),
       ('sole-production','production','2024-03-01Z','events'),
       ('test-direct-commerce','staging','2024-03-01Z','warehouse');

select public.analytics_append_fact(jsonb_build_object(
  'datasetId',dataset_id,'factId','order:'||order_id,'revision',revision,'kind','order',
  'effectiveAt',effective_at,'recordedAt','2024-04-01T00:00:00Z','currency','USD',
  'buyerKey','sole-buyer:v1:'||repeat('a',64),'orderId',order_id,
  'payload',jsonb_build_object('grossMerchandiseCents',value,'discountCents',0,
    'merchandiseCents',value,'shippingCents',0,'taxCents',0,'totalCollectedCents',value,
    'paymentMethod','card','fulfillment','ship','status','paid')
))
from (values
  ('sole-staging','10000000-0000-4000-8000-000000000001',1,'2024-03-10T05:30:00Z',200),
  ('sole-staging','10000000-0000-4000-8000-000000000001',2,'2024-03-10T05:30:00Z',300.0),
  ('sole-staging','10000000-0000-4000-8000-000000000002',1,'2024-03-11T04:00:00Z',500),
  ('sole-staging','10000000-0000-4000-8000-000000000003',1,'2024-03-02T00:00:00Z',600),
  ('sole-production','10000000-0000-4000-8000-000000000001',1,'2024-03-10T05:30:00Z',900),
  ('sole-production','10000000-0000-4000-8000-000000000011',1,'2024-04-01T00:00:00Z',9007199254740991),
  ('sole-production','10000000-0000-4000-8000-000000000012',1,'2024-04-01T00:00:00Z',2),
  ('test-direct-commerce','10000000-0000-4000-8000-000000000001',1,'2024-03-10T05:30:00Z',1900)
) as o(dataset_id,order_id,revision,effective_at,value);

select public.analytics_append_fact(jsonb_build_object(
  'datasetId','sole-staging','factId','refund:'||refund_id,'revision',1,'kind','refund',
  'effectiveAt','2024-03-11T04:00:00Z','recordedAt','2024-04-01T00:00:00Z','currency','USD',
  'buyerKey','sole-buyer:v1:'||repeat('a',64),'orderId','10000000-0000-4000-8000-000000000001',
  'payload',jsonb_build_object('refundId',refund_id,'status',status,'totalCents',value,
    'merchandiseCents',null,'shippingCents',null,'taxCents',null,'unallocatedCents',value)
))
from (values ('10000000-0000-4000-8000-000000000004','completed',70)) as r(refund_id,status,value);

select public.analytics_append_fact(jsonb_build_object(
  'datasetId','sole-staging','factId',kind||':'||id,'revision',1,'kind',kind,
  'effectiveAt',effective_at,'recordedAt',effective_at,'currency','USD',
  'buyerKey',null,'orderId','10000000-0000-4000-8000-000000000002','payload',payload::jsonb
))
from (values
  ('line','10000000-0000-4000-8000-000000000003','2024-03-11T04:00:00Z',
    '{"lineId":"10000000-0000-4000-8000-000000000003","productId":"10000000-0000-4000-8000-000000000002",
      "variantId":null,"productName":"Synthetic Sneaker","brandId":null,"brandLabel":null,"categoryId":null,
      "categoryLabel":null,"sizeId":null,"sizeLabel":null,"quantity":2,"unitGrossCents":250,"discountCents":0,
      "merchandiseCents":500,"unitCostCents":125}'),
  ('refund','10000000-0000-4000-8000-000000000013','2024-04-15T04:00:00Z',
    '{"refundId":"10000000-0000-4000-8000-000000000013","status":"completed","totalCents":100,
      "merchandiseCents":100,"shippingCents":0,"taxCents":0,"unallocatedCents":0}'),
  ('refund_line','10000000-0000-4000-8000-000000000014','2024-04-15T04:00:00Z',
    '{"refundId":"10000000-0000-4000-8000-000000000013","lineId":"10000000-0000-4000-8000-000000000003",
      "merchandiseCents":100,"quantity":1,"restockedQuantity":1}')
) as f(kind,id,effective_at,payload);

insert into public.analytics_consent_receipts(dataset_id,receipt_id,granted_at)
values ('sole-staging','20000000-0000-4000-8000-000000000001','2024-03-10T05:00:00Z'),
       ('sole-staging','20000000-0000-4000-8000-000000000002','2024-03-11T04:01:00Z');
insert into public.analytics_order_context
  (dataset_id,order_id,line_snapshots,receipt_id,visitor_id,session_id,device,purchase_session)
values
  ('sole-staging','10000000-0000-4000-8000-000000000001','[]','20000000-0000-4000-8000-000000000001',
   '30000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','desktop','{"source":"direct"}'),
  ('sole-staging','10000000-0000-4000-8000-000000000002','[]','20000000-0000-4000-8000-000000000002',
   '30000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002','desktop','{"source":"direct"}');

update public.analytics_publication_outbox
set status='failed',failure_category='provider-unavailable'
where dataset_id='sole-staging' and revision=2;

create function pg_temp.direct_commerce_row(p_result jsonb,p_row integer default 0) returns jsonb
language sql as $$
  select jsonb_object_agg(c.key,r.value)
  from jsonb_array_elements_text(p_result->'columns') with ordinality c(key,n)
  join jsonb_array_elements(p_result->'results'->p_row) with ordinality r(value,n) using(n)
$$;

set local role service_role;

do $$
declare
  scope jsonb := '{"dataset_id":"sole-staging","environment":"staging","activated_at":"2024-03-01T00:00:00Z",
    "start_inclusive":"2024-03-10T05:00:00Z","end_exclusive":"2024-03-11T04:00:00Z","date_basis":"activity",
    "as_of":"2024-04-01T00:00:00Z","bucket":"day"}';
  report jsonb;
begin
  if not exists (
    select 1 from public.analytics_fact_versions
    where dataset_id='sole-staging' and fact_id='order:10000000-0000-4000-8000-000000000001'
      and revision=2 and fact->'payload'->>'totalCollectedCents'='300.0'
  ) then
    raise exception 'Expected the ledger to preserve the integral decimal representation';
  end if;
  report := pg_temp.direct_commerce_row(public.analytics_commerce_query('sole-staging','sales',scope,1,0));
  if report->'orders' is distinct from '"1"' or report->'captured' is distinct from '"300"' then
    raise exception 'Expected one latest order with canonical integer cents despite failed publication: %',report;
  end if;
  if report->'refunded' is distinct from '"0"' or report->'missing_lines' is distinct from '"1"' then
    raise exception 'Expected half-open activity range and unknown line evidence: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-staging','sales',scope||'{"date_basis":"order-cohort","source":"direct"}',1,0));
  if report->'refunded' is distinct from '"70"' or report->'unallocated' is distinct from '"70"'
    or report->'refund_merch_known' is distinct from '"0"' or report->'refund_merch_missing' is distinct from '"1"'
    or report->'attributed_orders' is distinct from '1' then
    raise exception 'Expected completed unallocated refund and current matching attribution: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query('sole-staging','sales_series',scope,2,0));
  if report->>'period' is distinct from '2024-03-10' then
    raise exception 'Expected the local DST boundary bucket: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-staging','sales',scope||'{"fulfillment":"pickup"}',1,0));
  if report->'captured' is distinct from '"0"' or report->'orders' is distinct from '"0"'
    or report->'eligible_orders' is distinct from '0' then
    raise exception 'Expected verified zero in a valid empty filter: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-production','sales',scope||'{"dataset_id":"sole-production","environment":"production"}',1,0));
  if report->'captured' is distinct from '"900"' then
    raise exception 'Expected only the requested environment, including legacy events mode: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-production','sales',scope||'{"dataset_id":"sole-production","environment":"production",
      "start_inclusive":"2024-04-01T00:00:00Z","end_exclusive":"2024-04-02T00:00:00Z"}',1,0));
  if report->'captured' is distinct from '"9007199254740993"' then
    raise exception 'Expected exact numeric aggregation above the JavaScript safe integer bound: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-staging','sales',scope||'{"start_inclusive":"2024-03-11T04:00:00Z",
      "end_exclusive":"2024-03-12T04:00:00Z"}',1,0));
  if report->'captured' is distinct from '"500"' or report->'refunded' is distinct from '"70"'
    or report->'attributed_orders' is distinct from '0' then
    raise exception 'Expected pending sale and activity refund without a retroactive grant: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-staging','sales',scope||'{"start_inclusive":"2024-04-15T04:00:00Z",
      "end_exclusive":"2024-04-16T04:00:00Z","productid":"10000000-0000-4000-8000-000000000002"}',1,0));
  if report->'orders' is distinct from '"0"' or report->'refund_merch' is distinct from '"100"'
    or report->'returned_cost' is distinct from '"125"' or report->'missing_returns' is distinct from '"0"' then
    raise exception 'Expected late activity refund to retain order filters and original line cost: %',report;
  end if;

  begin
    perform public.analytics_commerce_query('sole-production','sales',scope,1,0);
    raise exception 'Mismatched scope was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.analytics_commerce_query('test-direct-commerce','sales',scope,1,0);
    raise exception 'Noncanonical dataset was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.analytics_commerce_query('sole-staging','select 1',scope,1,0);
    raise exception 'Unknown operation was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.analytics_commerce_query('sole-staging','sales',
      scope||'{"start_inclusive":"2024-02-01T00:00:00Z","end_exclusive":"2024-03-01T00:00:00Z"}',1,0);
    raise exception 'Pre-activation scope was accepted';
  exception when invalid_parameter_value then null;
  end;

  if public.analytics_report_privacy_epoch('sole-staging') is distinct from 'none' then
    raise exception 'Expected an empty revocation epoch';
  end if;
  perform public.analytics_revoke_receipt('sole-staging','20000000-0000-4000-8000-000000000001');
  if public.analytics_report_privacy_epoch('sole-staging') !~ '^[1-9][0-9]*$'
    or public.analytics_report_privacy_epoch('sole-production') is distinct from 'none' then
    raise exception 'Expected a new dataset-scoped revocation epoch';
  end if;
  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-staging','sales',scope||'{"source":"direct"}',1,0));
  if report->'attributed_orders' is distinct from '0' or report->'orders' is distinct from '"0"' then
    raise exception 'Expected immediate revocation of attributed commerce: %',report;
  end if;
end
$$;

reset role;

create temporary table initial_revocation_epoch as
select public.analytics_report_privacy_epoch('sole-staging')::numeric as value;
-- An older timestamp can become visible after a newer revocation commits.
update public.analytics_consent_receipts
set revoked_at='2024-03-12T00:00:00Z'
where dataset_id='sole-staging' and receipt_id='20000000-0000-4000-8000-000000000002';
do $$
begin
  if public.analytics_report_privacy_epoch('sole-staging')::numeric <>
      (select value+1 from pg_temp.initial_revocation_epoch) then
    raise exception 'An older newly visible revocation did not change the epoch';
  end if;
end
$$;

select public.analytics_append_fact(jsonb_build_object(
  'datasetId','sole-staging','factId',kind||':'||id,'revision',1,'kind',kind,
  'effectiveAt',effective_at,'recordedAt','2024-04-01T00:00:00Z','currency','USD',
  'buyerKey',null,'orderId','10000000-0000-4000-8000-000000000001','payload',payload::jsonb
))
from (values
  ('fee','10000000-0000-4000-8000-000000000007','2024-03-10T05:35:00Z','{"adjustment":"charge","amountCents":17}'),
  ('fee','10000000-0000-4000-8000-000000000008','2024-03-10T05:40:00Z','{"adjustment":"credit","amountCents":3}'),
  ('payment_attempt','10000000-0000-4000-8000-000000000009','2024-03-10T05:25:00Z',
    '{"attemptId":"10000000-0000-4000-8000-000000000009","stage":"payment","outcome":"succeeded",
      "method":"card","reason":"none","resolvedAt":"2024-03-11T04:05:00Z"}'),
  ('fulfillment','10000000-0000-4000-8000-000000000010','2024-03-11T04:00:00Z',
    '{"method":"ship","state":"shipped","paidAt":"2024-03-10T05:30:00.900001Z",
      "fulfilledAt":"2024-03-10T05:31:10.100001Z"}')
) as f(kind,id,effective_at,payload);

set local role service_role;

do $$
declare
  scope jsonb := '{"dataset_id":"sole-staging","environment":"staging","activated_at":"2024-03-01T00:00:00Z",
    "start_inclusive":"2024-03-10T05:00:00Z","end_exclusive":"2024-03-11T04:00:00Z","date_basis":"activity",
    "as_of":"2024-04-01T00:00:00Z","bucket":"day"}';
  report jsonb;
begin
  report := pg_temp.direct_commerce_row(public.analytics_commerce_query('sole-staging','payments',scope,7,0));
  if report->>'method' is distinct from 'card' or report->>'fees' is distinct from '14'
    or report->'succeeded' is distinct from '0' then
    raise exception 'Expected charge less credit and no attempt resolved in the activity window: %',report;
  end if;
  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-staging','payments',scope||'{"date_basis":"order-cohort"}',7,0));
  if report->'succeeded' is distinct from '1' then
    raise exception 'Expected the resolved attempt in its original order cohort: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query('sole-staging','health',scope,512,0));
  if report->>'section' is distinct from 'duration' or report->'middle_sum' is distinct from '70'
    or report->'middle_count' is distinct from '1' or report->'p90' is distinct from '70' then
    raise exception 'Expected selected-order fulfillment duration and PostgreSQL second boundary parity: %',report;
  end if;

  report := pg_temp.direct_commerce_row(public.analytics_commerce_query('sole-staging','customers',scope,1,0));
  if report->'buyers' is distinct from '1' or report->'new_buyers' is distinct from '0'
    or report->>'period_value' is distinct from '300' or report->>'lifetime_value' is distinct from '1400'
    or report->'lifetime_missing' is distinct from '1' then
    raise exception 'Expected returning buyer with period spend and incomplete lifetime spend: %',report;
  end if;
  report := pg_temp.direct_commerce_row(public.analytics_commerce_query(
    'sole-staging','customer_cohorts',scope||'{"start_inclusive":"2024-03-01T00:00:00Z"}',2000,0));
  if report->>'cohort' is distinct from '2024-03' or report->'age' is distinct from '0'
    or report->'buyers' is distinct from '1' or report->'repeaters' is distinct from '1' then
    raise exception 'Expected distinct original and returning buyer in the same local calendar month: %',report;
  end if;
end
$$;

reset role;

do $$
declare
  role_name text;
begin
  for role_name in select unnest(array['anon','authenticated','sole_analytics_staging_reader']) loop
    if has_function_privilege(role_name,'public.analytics_commerce_query(text,text,jsonb,integer,integer,jsonb)','execute')
       or has_function_privilege(role_name,'public.analytics_report_privacy_epoch(text)','execute')
       or has_table_privilege(role_name,'analytics_reporting.commerce_latest_facts','select') then
      raise exception 'Unexpected report query privilege: %',role_name;
    end if;
  end loop;
end
$$;

rollback;
