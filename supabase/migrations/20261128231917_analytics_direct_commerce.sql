begin;

-- Read committed source facts independently of the publication queue and connector.
create view analytics_reporting.commerce_latest_facts with (security_invoker=true) as
  select v.dataset_id,v.fact_id,v.revision,v.kind,v.effective_at,v.recorded_at,
    v.fact->>'orderId' as order_id,v.fact->>'buyerKey' as buyer_key,v.fact->'payload' as payload
  from public.analytics_datasets d
  join public.analytics_fact_versions v using (dataset_id)
  where d.dataset_id='sole-'||d.environment
    and d.activated_at<=statement_timestamp() and v.effective_at>=d.activated_at
    and v.fact->>'currency'='USD'
    and not exists (
      select 1 from public.analytics_fact_versions n
      where n.dataset_id=v.dataset_id and n.fact_id=v.fact_id and n.revision>v.revision
    );

create index analytics_fact_history_by_order on public.analytics_fact_versions(dataset_id,(fact->>'orderId'))
  where fact->>'orderId' is not null;
create index analytics_order_history_by_buyer on public.analytics_fact_versions(dataset_id,(fact->>'buyerKey'),effective_at)
  where kind='order' and fact->>'buyerKey' is not null;

-- Ledger timestamps carry a fixed ISO date, time and UTC offset. With those
-- components present PostgreSQL's conversion is independent of session settings.
create function analytics_reporting.commerce_attempt_resolution(p_value text)
returns timestamptz language sql immutable strict parallel safe security invoker set search_path = '' as $$
  select case when p_value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
    then p_value::timestamptz end;
$$;

create index analytics_payment_attempt_by_resolution on public.analytics_fact_versions(
  dataset_id,analytics_reporting.commerce_attempt_resolution(fact->'payload'->>'resolvedAt')
) where kind='payment_attempt' and fact->'payload'->>'outcome' not in ('unknown','pending');

create function analytics_reporting.commerce_facts(p_dataset_id text)
returns table (
  fact_id text, revision integer, kind text, effective_at timestamptz,
  recorded_at timestamptz, order_id text, buyer_key text, payload jsonb
)
language sql stable security invoker set search_path = '' as $$
  select f.fact_id,f.revision,f.kind,f.effective_at,f.recorded_at,f.order_id,f.buyer_key,f.payload
  from analytics_reporting.commerce_latest_facts f where f.dataset_id=p_dataset_id;
$$;

create function analytics_reporting.commerce_first_purchase(p_dataset_id text,p_buyer text)
returns timestamptz language sql stable strict security invoker set search_path = '' as $$
  select f.effective_at from analytics_reporting.commerce_latest_facts f
  where f.dataset_id=p_dataset_id and f.kind='order' and f.buyer_key=p_buyer
  order by f.effective_at limit 1;
$$;

create function analytics_reporting.commerce_amount(p_payload jsonb,p_key text)
returns numeric language sql immutable strict parallel safe security invoker set search_path = '' as $$
  -- The ledger validates these fields as integers. Normalize JSONB scale before
  -- aggregating so decimal-text consumers receive canonical whole numbers.
  select trunc((p_payload->>p_key)::numeric);
$$;

create function analytics_reporting.commerce_bucket(p_time timestamptz,p_bucket text)
returns text language sql immutable strict parallel safe security invoker set search_path = '' as $$
  select to_char(date_trunc(p_bucket,p_time at time zone 'America/New_York'),'YYYY-MM-DD');
$$;

-- Absent filters are represented as empty strings in the compiled report variables.
create function analytics_reporting.commerce_matches(p_value text,p_filter text)
returns boolean language sql immutable parallel safe security invoker set search_path = '' as $$
  select coalesce(p_filter,'')='' or p_value=p_filter;
$$;

create function analytics_reporting.commerce_orders(
  p_dataset_id text,p_variables jsonb,p_attribution text,p_order_ids text[]
)
returns table (
  oid text, buyer text, order_time timestamptz, order_payload jsonb, first_purchase_time timestamptz,
  attributed integer, matches_segment integer, tracked_publication_id uuid, session_id uuid,
  device text, discovery jsonb, purchase_session jsonb
)
language sql stable security invoker set search_path = '' as $$
  with order_facts as (
    -- Lifetime reads already visit the complete order history. Scoped reports
    -- use the buyer index for the small set of candidate orders instead.
    select f.*,min(f.effective_at) over (partition by f.buyer_key) as first_purchase
    from analytics_reporting.commerce_latest_facts f
    where f.dataset_id=p_dataset_id and f.kind='order' and p_order_ids is null
    union all
    select f.*,analytics_reporting.commerce_first_purchase(p_dataset_id,f.buyer_key)
    from analytics_reporting.commerce_latest_facts f
    where f.dataset_id=p_dataset_id and f.kind='order' and f.order_id=any(p_order_ids)
  ), orders as materialized (
    select f.order_id,f.buyer_key,f.effective_at,f.payload,f.first_purchase
    from order_facts f
    where analytics_reporting.commerce_matches(f.payload->>'fulfillment',p_variables->>'fulfillment')
      and analytics_reporting.commerce_matches(f.payload->>'status',p_variables->>'status')
      and (
        coalesce(p_variables->>'productid','')='' and coalesce(p_variables->>'variantid','')=''
        and coalesce(p_variables->>'brandid','')='' and coalesce(p_variables->>'categoryid','')=''
        and coalesce(p_variables->>'sizeid','')=''
        or exists (
          select 1 from analytics_reporting.commerce_latest_facts l
          where l.dataset_id=p_dataset_id and l.order_id=f.order_id and l.kind='line'
            and analytics_reporting.commerce_matches(l.payload->>'productId',p_variables->>'productid')
            and analytics_reporting.commerce_matches(l.payload->>'variantId',p_variables->>'variantid')
            and analytics_reporting.commerce_matches(l.payload->>'brandId',p_variables->>'brandid')
            and analytics_reporting.commerce_matches(l.payload->>'categoryId',p_variables->>'categoryid')
            and analytics_reporting.commerce_matches(l.payload->>'sizeId',p_variables->>'sizeid')
        )
      )
  ), linked_orders as (
    select o.*, l.tracked_publication_id,l.session_id,l.device,l.discovery,l.purchase_session,
      case when p_attribution='discovery' then l.discovery else l.purchase_session end as dimensions
    from orders o
    left join lateral (
      select c.tracked_publication_id,c.session_id,c.device,c.discovery,c.purchase_session
      from public.analytics_order_context c
      join public.analytics_consent_receipts r using (dataset_id,receipt_id)
      join public.analytics_fact_versions initial
        on initial.dataset_id=c.dataset_id and initial.fact_id='order:'||c.order_id
        and initial.kind='order' and initial.revision=1
      where c.dataset_id=p_dataset_id and c.order_id=o.order_id::uuid
        and r.granted_at<=initial.effective_at and r.revoked_at is null
    ) l on true
    where (
        coalesce(p_variables->>'customer','')='' or
        (o.buyer_key is not null and (
          (p_variables->>'customer'='new' and o.first_purchase>=(p_variables->>'start_inclusive')::timestamptz
            and o.first_purchase<(p_variables->>'end_exclusive')::timestamptz)
          or (p_variables->>'customer'='returning' and o.first_purchase<(p_variables->>'start_inclusive')::timestamptz)
        ))
      )
  )
  select o.order_id,o.buyer_key,o.effective_at,o.payload,o.first_purchase,
    (o.session_id is not null)::integer,
    case when
      analytics_reporting.commerce_matches(coalesce(nullif(o.device,''),'unknown'),p_variables->>'device')
      and analytics_reporting.commerce_matches(coalesce(nullif(o.dimensions->>'source',''),'unknown'),p_variables->>'source')
      and analytics_reporting.commerce_matches(coalesce(nullif(o.dimensions->>'channel',''),'unknown'),p_variables->>'channel')
      and analytics_reporting.commerce_matches(coalesce(nullif(o.dimensions->>'campaign',''),'unknown'),p_variables->>'campaign')
      and (
        o.session_id is not null or
        coalesce(p_variables->>'device','')='' and coalesce(p_variables->>'source','')=''
        and coalesce(p_variables->>'channel','')='' and coalesce(p_variables->>'campaign','')=''
      )
    then 1 else 0 end,
    o.tracked_publication_id,o.session_id,o.device,o.discovery,o.purchase_session
  from linked_orders o;
$$;

create function analytics_reporting.commerce_orders(
  p_dataset_id text,p_variables jsonb,p_attribution text default 'purchase_session'
)
returns table (
  oid text, buyer text, order_time timestamptz, order_payload jsonb, first_purchase_time timestamptz,
  attributed integer, matches_segment integer, tracked_publication_id uuid, session_id uuid,
  device text, discovery jsonb, purchase_session jsonb
)
language sql stable security invoker set search_path = '' as $$
  select * from analytics_reporting.commerce_orders(p_dataset_id,p_variables,p_attribution,null);
$$;

create type analytics_reporting.commerce_evidence_row as (
  fact_id text, revision integer, kind text, effective_at timestamptz, recorded_at timestamptz,
  order_id text, buyer_key text, payload jsonb, confirmed_id text, confirmed_buyer text,
  confirmed_at timestamptz, order_basis jsonb, has_link integer, segment_match integer,
  instrument text, report_at timestamptz
);

create function analytics_reporting.commerce_evidence(
  p_dataset_id text,p_variables jsonb,p_attribution text default 'purchase_session'
)
returns setof analytics_reporting.commerce_evidence_row
language sql stable security invoker set search_path = '' as $$
  with period_order_ids as (
    select distinct f.order_id from analytics_reporting.commerce_latest_facts f
    where f.dataset_id=p_dataset_id and f.kind='order'
      and f.effective_at>=(p_variables->>'start_inclusive')::timestamptz
      and f.effective_at<(p_variables->>'end_exclusive')::timestamptz
  ), candidates as materialized (
    -- Orders, refunds and financial adjustments use activity time. Lines and
    -- fulfillment use their original order time in either date basis.
    select f.*
    from analytics_reporting.commerce_latest_facts f
    where p_variables->>'date_basis'='activity' and f.dataset_id=p_dataset_id
      and f.kind not in ('line','fulfillment','payment_attempt') and f.order_id is not null
      and f.effective_at>=(p_variables->>'start_inclusive')::timestamptz
      and f.effective_at<(p_variables->>'end_exclusive')::timestamptz
    union all
    select f.*
    from period_order_ids o join analytics_reporting.commerce_latest_facts f
      on f.dataset_id=p_dataset_id and f.order_id=o.order_id
    where p_variables->>'date_basis'='order-cohort' or f.kind in ('line','fulfillment')
    union all
    select f.*
    from analytics_reporting.commerce_latest_facts f
    where p_variables->>'date_basis'='activity' and f.dataset_id=p_dataset_id
      and f.kind='payment_attempt' and f.payload->>'outcome' in ('unknown','pending')
      and f.effective_at>=(p_variables->>'start_inclusive')::timestamptz
      and f.effective_at<(p_variables->>'end_exclusive')::timestamptz
    union all
    select f.*
    from analytics_reporting.commerce_latest_facts f
    where p_variables->>'date_basis'='activity' and f.dataset_id=p_dataset_id
      and f.kind='payment_attempt' and f.payload->>'outcome' not in ('unknown','pending')
      and analytics_reporting.commerce_attempt_resolution(f.payload->>'resolvedAt')>=(p_variables->>'start_inclusive')::timestamptz
      and analytics_reporting.commerce_attempt_resolution(f.payload->>'resolvedAt')<(p_variables->>'end_exclusive')::timestamptz
  ), scoped_orders as (
    select * from analytics_reporting.commerce_orders(
      p_dataset_id,p_variables,p_attribution,
      array(select distinct c.order_id from candidates c where c.order_id is not null)
    )
  ), enriched as (
    select f.fact_id,f.revision,f.kind,f.effective_at,f.recorded_at,f.order_id,f.buyer_key,f.payload,
      o.oid as confirmed_id,o.buyer as confirmed_buyer,o.order_time as confirmed_at,
      o.order_payload as order_basis,o.attributed as has_link,o.matches_segment as segment_match,
      case when f.kind='payment_attempt' then coalesce(nullif(f.payload->>'method',''),'unknown')
        when analytics_reporting.commerce_amount(o.order_payload,'totalCollectedCents')>0
          then coalesce(nullif(o.order_payload->>'paymentMethod',''),'unknown')
      end as instrument,
      case when p_variables->>'date_basis'='order-cohort' or f.kind in ('line','fulfillment') then o.order_time
        when f.kind='payment_attempt' and f.payload->>'outcome' not in ('unknown','pending')
          then analytics_reporting.commerce_attempt_resolution(f.payload->>'resolvedAt')
        else f.effective_at
      end as report_at
    from candidates f left join scoped_orders o on o.oid=f.order_id
    where o.oid is not null or (
      f.kind='payment_attempt' and p_variables->>'date_basis'='activity' and not exists (
        select 1 from unnest(array['fulfillment','customer','status','productid','variantid','brandid',
          'categoryid','sizeid','device','source','channel','campaign']) filter(key)
        where coalesce(p_variables->>filter.key,'')<>''
      )
    )
  )
  select * from enriched e
  where e.report_at>=(p_variables->>'start_inclusive')::timestamptz
    and e.report_at<(p_variables->>'end_exclusive')::timestamptz
    and analytics_reporting.commerce_matches(e.instrument,p_variables->>'payment_method');
$$;

create function analytics_reporting.commerce_selected(
  p_dataset_id text,p_variables jsonb,p_attribution text default 'purchase_session'
)
returns setof analytics_reporting.commerce_evidence_row
language sql stable security invoker set search_path = '' as $$
  select * from analytics_reporting.commerce_evidence(p_dataset_id,p_variables,p_attribution) e
  where e.segment_match=1 or (e.kind='payment_attempt' and e.confirmed_id is null);
$$;

create function analytics_reporting.commerce_decomposed(p_order jsonb)
returns boolean language sql immutable strict parallel safe security invoker set search_path = '' as $$
  select analytics_reporting.commerce_amount(p_order,'merchandiseCents') =
      analytics_reporting.commerce_amount(p_order,'grossMerchandiseCents') - analytics_reporting.commerce_amount(p_order,'discountCents')
    and analytics_reporting.commerce_amount(p_order,'totalCollectedCents') =
      analytics_reporting.commerce_amount(p_order,'merchandiseCents') + analytics_reporting.commerce_amount(p_order,'shippingCents')
      + analytics_reporting.commerce_amount(p_order,'taxCents');
$$;

create function analytics_reporting.commerce_basis(
  p_dataset_id text,p_variables jsonb,p_attribution text default 'purchase_session'
)
returns table (
  fact_id text, revision integer, kind text, effective_at timestamptz, recorded_at timestamptz,
  order_id text, buyer_key text, payload jsonb, confirmed_id text, confirmed_buyer text,
  confirmed_at timestamptz, order_basis jsonb, has_link integer, segment_match integer,
  instrument text, report_at timestamptz, line_count bigint, unknown_costs bigint,
  fee_charges bigint, shipping_charges bigint, bad_order integer, incomplete_original_lines integer,
  bad_lines integer, return_cost numeric, detail_count bigint, assigned_merchandise numeric
)
language sql stable security invoker set search_path = '' as $$
  with selected as (
    select * from analytics_reporting.commerce_selected(p_dataset_id,p_variables,p_attribution)
  ), facts as (
    select f.*
    from analytics_reporting.commerce_latest_facts f
    where f.dataset_id=p_dataset_id
      and f.order_id=any(array(select distinct s.order_id from selected s where s.order_id is not null))
  ), order_evidence as (
    select f.order_id,count(*) filter (where f.kind='line') as line_count,
      sum(analytics_reporting.commerce_amount(f.payload,'merchandiseCents')) filter (where f.kind='line') as line_revenue,
      count(*) filter (where f.kind='line' and f.payload->>'merchandiseCents' is null) as unknown_line_amounts,
      count(*) filter (where f.kind='line' and f.payload->>'unitCostCents' is null) as unknown_costs,
      count(*) filter (where f.kind='fee' and f.payload->>'adjustment'='charge') as fee_charges,
      count(*) filter (where f.kind='shipping_cost' and f.payload->>'adjustment'='charge') as shipping_charges
    from facts f group by f.order_id
  ), original_lines as (
    select f.order_id,f.payload->>'lineId' as line_id,
      analytics_reporting.commerce_amount(f.payload,'unitCostCents') as unit_cost
    from facts f where f.kind='line'
  ), refund_lines as (
    select f.order_id,f.payload->>'refundId' as refund_id,count(*) as detail_count,
      coalesce(sum(analytics_reporting.commerce_amount(f.payload,'merchandiseCents')),0) as assigned_merchandise
    from facts f where f.kind='refund_line' group by f.order_id,f.payload->>'refundId'
  ), completed_refunds as (
    select f.order_id,f.payload->>'refundId' as refund_id
    from facts f where f.kind='refund' and f.payload->>'status'='completed'
  )
  select s.*,e.line_count,e.unknown_costs,e.fee_charges,e.shipping_charges,
    case when evidence.decomposed then 0 else 1 end,
    case when evidence.lines_reconcile then 0 else 1 end,
    case when evidence.decomposed and evidence.lines_reconcile then 0 else 1 end,
    l.unit_cost,rl.detail_count,rl.assigned_merchandise
  from selected s
  left join order_evidence e on e.order_id=s.order_id
  left join original_lines l on s.kind='refund_line' and s.order_id=l.order_id and s.payload->>'lineId'=l.line_id
  left join refund_lines rl on s.kind='refund' and s.order_id=rl.order_id and s.payload->>'refundId'=rl.refund_id
  left join completed_refunds cr on s.kind='refund_line' and s.order_id=cr.order_id and s.payload->>'refundId'=cr.refund_id
  cross join lateral (
    select analytics_reporting.commerce_decomposed(s.order_basis) as decomposed,
      e.line_count>0 and e.unknown_line_amounts=0 and e.line_revenue=
        analytics_reporting.commerce_amount(s.order_basis,'merchandiseCents') as lines_reconcile
  ) evidence
  where (s.kind<>'refund' or s.payload->>'status'='completed') and (s.kind<>'refund_line' or cr.refund_id is not null);
$$;

create function analytics_reporting.commerce_envelope(p_columns text[],p_rows jsonb,p_limit integer,p_offset integer)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select jsonb_build_object('columns',p_columns,'results',coalesce(jsonb_agg(
    (select jsonb_agg(r.value->column_name order by n) from unnest(p_columns) with ordinality c(column_name,n))
    order by r.n
  ),'[]'::jsonb),'hasMore',coalesce(jsonb_array_length(p_rows)>p_limit+p_offset,false))
  from jsonb_array_elements(p_rows) with ordinality r(value,n)
  where r.n>p_offset and r.n<=p_offset+p_limit;
$$;

create function analytics_reporting.commerce_attribution(p_dataset_id text,p_variables jsonb,p_attribution text default 'purchase_session')
returns jsonb language sql stable security invoker set search_path = '' as $$
  with period_orders as (
    select f.order_id from analytics_reporting.commerce_latest_facts f
    where f.dataset_id=p_dataset_id and f.kind='order'
      and f.effective_at>=(p_variables->>'start_inclusive')::timestamptz
      and f.effective_at<(p_variables->>'end_exclusive')::timestamptz
  )
  select jsonb_build_object('eligible_orders',count(*),'attributed_orders',count(*) filter (where o.attributed=1))
  from analytics_reporting.commerce_orders(
    p_dataset_id,p_variables,p_attribution,array(select distinct order_id from period_orders)
  ) o
  where o.order_time>=(p_variables->>'start_inclusive')::timestamptz
    and o.order_time<(p_variables->>'end_exclusive')::timestamptz
    and analytics_reporting.commerce_matches(
      case when analytics_reporting.commerce_amount(o.order_payload,'totalCollectedCents')>0
        then coalesce(nullif(o.order_payload->>'paymentMethod',''),'unknown') end,p_variables->>'payment_method'
    );
$$;

create function analytics_reporting.commerce_sales(p_dataset_id text,p_variables jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with valued as (
    select b.*,
      analytics_reporting.commerce_amount(b.payload,'grossMerchandiseCents') as gross_cents,
      analytics_reporting.commerce_amount(b.payload,'discountCents') as discount_cents,
      analytics_reporting.commerce_amount(b.payload,'merchandiseCents') as merch,
      analytics_reporting.commerce_amount(b.payload,'shippingCents') as shipping_cents,
      analytics_reporting.commerce_amount(b.payload,'taxCents') as tax_cents,
      analytics_reporting.commerce_amount(b.payload,'totalCollectedCents') as captured_cents,
      analytics_reporting.commerce_amount(b.payload,'totalCents') as total_cents,
      analytics_reporting.commerce_amount(b.payload,'unallocatedCents') as unallocated_cents,
      analytics_reporting.commerce_amount(b.payload,'unitCostCents') as unit_cost,
      analytics_reporting.commerce_amount(b.payload,'quantity') as quantity,
      analytics_reporting.commerce_amount(b.payload,'restockedQuantity') as restocked,
      analytics_reporting.commerce_amount(b.payload,'amountCents') * case when b.payload->>'adjustment'='credit' then -1 else 1 end as signed_amount,
      b.kind='order' and b.bad_order=0 as valid_value
    from analytics_reporting.commerce_basis(p_dataset_id,p_variables) b
  ), ranked as (
    select v.*,row_number() over (partition by valid_value order by merch,fact_id) as value_rank,
      count(*) over (partition by valid_value) as value_count
    from valued v
  ), totals as (
    select 'summary' as period,
      coalesce(sum(gross_cents) filter (where kind='order'),0)::text as gross,
      (count(*) filter (where kind='order' and gross_cents is not null))::text as gross_known,
      (count(*) filter (where kind='order' and (gross_cents is null or bad_order=1)))::text as gross_missing,
      coalesce(sum(discount_cents) filter (where kind='order'),0)::text as discount,
      (count(*) filter (where kind='order' and discount_cents is not null))::text as discount_known,
      (count(*) filter (where kind='order' and (discount_cents is null or bad_order=1)))::text as discount_missing,
      coalesce(sum(merch) filter (where kind='order'),0)::text as merchandise,
      (count(*) filter (where kind='order' and merch is not null))::text as merchandise_known,
      (count(*) filter (where kind='order' and (merch is null or bad_order=1)))::text as merchandise_missing,
      coalesce(sum(shipping_cents) filter (where kind='order'),0)::text as shipping,
      (count(*) filter (where kind='order' and shipping_cents is not null))::text as shipping_known,
      (count(*) filter (where kind='order' and (shipping_cents is null or bad_order=1)))::text as shipping_missing,
      coalesce(sum(tax_cents) filter (where kind='order'),0)::text as tax,
      (count(*) filter (where kind='order' and tax_cents is not null))::text as tax_known,
      (count(*) filter (where kind='order' and (tax_cents is null or bad_order=1)))::text as tax_missing,
      coalesce(sum(merch) filter (where kind='refund'),0)::text as refund_merch,
      (count(*) filter (where kind='refund' and merch is not null))::text as refund_merch_known,
      (count(*) filter (where kind='refund' and (merch is null or unallocated_cents>0)))::text as refund_merch_missing,
      coalesce(sum(shipping_cents) filter (where kind='refund'),0)::text as refund_shipping,
      (count(*) filter (where kind='refund' and shipping_cents is not null))::text as refund_shipping_known,
      (count(*) filter (where kind='refund' and (shipping_cents is null or unallocated_cents>0)))::text as refund_shipping_missing,
      coalesce(sum(tax_cents) filter (where kind='refund'),0)::text as refund_tax,
      (count(*) filter (where kind='refund' and tax_cents is not null))::text as refund_tax_known,
      (count(*) filter (where kind='refund' and (tax_cents is null or unallocated_cents>0)))::text as refund_tax_missing,
      (count(*) filter (where kind in ('order','line','refund','refund_line','fee','shipping_cost')))::text as observed_financial_facts,
      coalesce(sum(captured_cents) filter (where kind='order'),0)::text as captured,
      coalesce(sum(total_cents) filter (where kind='refund'),0)::text as refunded,
      coalesce(sum(unallocated_cents) filter (where kind='refund'),0)::text as unallocated,
      (count(*) filter (where kind='order'))::text as orders,
      (count(distinct confirmed_buyer) filter (where kind='order'))::text as buyers,
      (count(*) filter (where kind='order' and confirmed_buyer is null))::text as missing_buyers,
      coalesce(sum(merch) filter (where kind='order' and bad_order=0),0)::text as order_value,
      (count(*) filter (where kind='order' and bad_order=1))::text as missing_values,
      coalesce(sum(merch) filter (where valid_value and 2*value_rank between value_count and value_count+2),0)::text as middle_sum,
      (count(*) filter (where valid_value and 2*value_rank between value_count and value_count+2))::text as middle_count,
      coalesce(sum(quantity) filter (where kind='line'),0)::text as units,
      (count(*) filter (where kind='order' and bad_lines=1))::text as missing_lines,
      coalesce(sum(quantity) filter (where kind='refund_line'),0)::text as returned,
      (count(*) filter (where (kind='refund' and (unallocated_cents>0 or (merch>0 and (coalesce(detail_count,0)=0 or assigned_merchandise<>merch)))) or (kind='refund_line' and quantity is null)))::text as missing_returns,
      coalesce(sum(unit_cost*quantity) filter (where kind='line'),0)::text as line_cost,
      coalesce(sum(return_cost*restocked) filter (where kind='refund_line'),0)::text as returned_cost,
      (count(*) filter (where (kind='line' and unit_cost is not null) or (kind='refund_line' and (restocked=0 or (return_cost is not null and restocked is not null)))))::text as known_costs,
      (count(*) filter (where (kind='line' and unit_cost is null)
      or (kind='refund_line' and (restocked is null or (restocked>0 and return_cost is null)))
      or (kind='order' and incomplete_original_lines=1) or (kind='refund' and (unallocated_cents>0 or (merch>0 and (coalesce(detail_count,0)=0 or assigned_merchandise<>merch))))))::text as missing_costs,
      coalesce(sum(merch) filter (where kind='line' and unit_cost is not null and bad_lines=0),0)::text as costed_revenue,
      coalesce(sum(unit_cost*quantity) filter (where kind='line' and unit_cost is not null and bad_lines=0),0)::text as profit_line_cost,
      coalesce(sum(merch) filter (where kind='refund_line' and return_cost is not null and bad_lines=0),0)::text as profit_refund,
      coalesce(sum(return_cost*restocked) filter (where kind='refund_line' and return_cost is not null and bad_lines=0),0)::text as profit_return_cost,
      (count(*) filter (where (kind='line' and unit_cost is not null and bad_lines=0)
      or (kind='refund_line' and return_cost is not null and bad_lines=0 and merch is not null)))::text as known_profit,
      (count(*) filter (where (kind='refund_line' and (merch is null or return_cost is null or bad_lines=1))
      or (kind='refund' and unallocated_cents>0) or (kind='order' and bad_lines=1)))::text as missing_profit,
      (count(*) filter (where kind='order' and bad_lines=0 and unknown_costs=0))::text as covered_orders,
      (count(*) filter (where kind='line'))::text as lines,
      (count(*) filter (where kind='line' and unit_cost is not null and bad_lines=0))::text as covered_lines,
      coalesce(sum(signed_amount) filter (where kind='fee'),0)::text as fees,
      (count(*) filter (where kind='fee'))::text as known_fees,
      (count(*) filter (where kind='order' and captured_cents>0 and coalesce(fee_charges,0)=0))::text as missing_fees,
      coalesce(sum(signed_amount) filter (where kind='shipping_cost'),0)::text as label_cost,
      (count(*) filter (where kind='order' and coalesce(payload->>'fulfillment','unknown')<>'pickup' and coalesce(shipping_charges,0)=0))::text as missing_labels,
      (count(*) filter (where valid_value and merch>=0 and merch<5000))::text as bin_0,
      (count(*) filter (where valid_value and merch>=5000 and merch<10000))::text as bin_1,
      (count(*) filter (where valid_value and merch>=10000 and merch<25000))::text as bin_2,
      (count(*) filter (where valid_value and merch>=25000 and merch<50000))::text as bin_3,
      (count(*) filter (where valid_value and merch>=50000 and merch<100000))::text as bin_4,
      (count(*) filter (where valid_value and merch>=100000))::text as bin_5
    from ranked
  )
  select jsonb_build_array(to_jsonb(totals)||analytics_reporting.commerce_attribution(p_dataset_id,p_variables))
  from totals;
$$;

create function analytics_reporting.commerce_sales_series(p_dataset_id text,p_variables jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with flows as (
    select kind,analytics_reporting.commerce_bucket(report_at,p_variables->>'bucket') as period,
      analytics_reporting.commerce_amount(payload,'merchandiseCents') as merch,
      analytics_reporting.commerce_amount(payload,'unallocatedCents') as unallocated_cents,
      case when analytics_reporting.commerce_decomposed(order_basis) then 0 else 1 end as bad_order
    from analytics_reporting.commerce_selected(p_dataset_id,p_variables)
    where kind='order' or (kind='refund' and payload->>'status'='completed')
  ), totals as (
    select period,
      (count(*) filter (where kind='order'))::text as orders,
      coalesce(sum(merch) filter (where kind='order'),0)::text as merchandise,
      (count(*) filter (where kind='order' and merch is not null))::text as merchandise_known,
      (count(*) filter (where kind='order' and (merch is null or bad_order=1)))::text as merchandise_missing,
      coalesce(sum(merch) filter (where kind='refund'),0)::text as refund_merch,
      (count(*) filter (where kind='refund' and merch is not null))::text as refund_merch_known,
      (count(*) filter (where kind='refund' and (merch is null or unallocated_cents>0)))::text as refund_merch_missing
    from flows group by period
  )
  select coalesce(jsonb_agg(to_jsonb(totals) order by period),'[]'::jsonb) from totals;
$$;

create function analytics_reporting.commerce_payments(p_dataset_id text,p_variables jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with amounts as (
    select b.*,
      analytics_reporting.commerce_amount(b.payload,'merchandiseCents') as merch,
      analytics_reporting.commerce_amount(b.payload,'totalCollectedCents') as captured_cents,
      analytics_reporting.commerce_amount(b.payload,'unallocatedCents') as unallocated_cents,
      analytics_reporting.commerce_amount(b.payload,'amountCents') * case when b.payload->>'adjustment'='credit' then -1 else 1 end as signed_amount
    from analytics_reporting.commerce_basis(p_dataset_id,p_variables) b
  ), method_counts as (
    select instrument as method,
      (count(*) filter (where kind='order' and captured_cents>0))::text as paid_orders,coalesce(sum(merch) filter (where kind='order' and captured_cents>0),0)::text as original_value,
      (count(*) filter (where kind='order' and captured_cents>0 and bad_order=1))::text as bad_paid,
      (coalesce(sum(merch) filter (where kind='order'),0)-coalesce(sum(merch) filter (where kind='refund'),0))::text as revenue,
      (count(*) filter (where (kind='order' and bad_order=1) or (kind='refund' and (merch is null or unallocated_cents>0))))::text as missing_revenue,
      (count(*) filter (where kind in ('order','refund') and merch is not null))::text as known_revenue,
      coalesce(sum(signed_amount) filter (where kind='fee'),0)::text as fees,(count(*) filter (where kind='fee'))::text as known_fees,
      (count(*) filter (where kind='order' and captured_cents>0 and coalesce(fee_charges,0)=0))::text as missing_fees,
      count(*) filter (where kind='payment_attempt' and payload->>'outcome'='succeeded') as succeeded,
      count(*) filter (where kind='payment_attempt' and payload->>'outcome' in ('failed','canceled','expired')) as failed,
      count(*) filter (where kind='payment_attempt' and payload->>'outcome' in ('pending','unknown')) as pending
    from amounts where (kind='order' and captured_cents>0) or kind in ('fee','refund') or (kind='payment_attempt' and payload->>'stage'='payment')
    group by instrument
    union all select 'coverage','0','0','0','0','0','0','0','0','0',0,0,0
  ), evidence as (
    select analytics_reporting.commerce_attribution(p_dataset_id,p_variables) as value
  )
  select jsonb_agg(to_jsonb(m)||e.value order by m.method) from method_counts m cross join evidence e;
$$;

create function analytics_reporting.commerce_health(p_dataset_id text,p_variables jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with facts as (
    select * from analytics_reporting.commerce_selected(p_dataset_id,p_variables)
  ), health_state as (
    select f.*,f.payload->>'method' as delivery_method,f.payload->>'state' as delivery_state,
      extract(epoch from date_trunc('second',(f.payload->>'fulfilledAt')::timestamptz) -
        date_trunc('second',(f.payload->>'paidAt')::timestamptz))::bigint as seconds_elapsed
    from facts f where f.kind='fulfillment'
  ), durations as (
    select delivery_method,seconds_elapsed,
      row_number() over (partition by delivery_method order by seconds_elapsed,fact_id) as position,
      count(*) over (partition by delivery_method) as population
    from health_state
    where delivery_state in ('shipped','fulfilled','picked_up','delivered') and seconds_elapsed>=0
  ), health_groups as (
    select 'outcome' as section,payload->>'stage' as first_key,payload->>'outcome' as second_key,
      payload->>'reason' as third_key,count(*) as observations,0::numeric as middle_sum,0::bigint as middle_count,0::bigint as p90
    from facts where kind='payment_attempt' group by first_key,second_key,third_key
    union all
    select 'preference',coalesce(payload->>'fulfillment','unknown'),'','',count(*),0,0,0
    from facts where kind='order' group by coalesce(payload->>'fulfillment','unknown')
    union all
    select 'state',delivery_method,delivery_state,'',count(*),0,0,0
    from health_state group by delivery_method,delivery_state
    union all
    select 'duration',delivery_method,'','',count(*),
      sum(seconds_elapsed) filter (where 2*position between population and population+2),
      count(*) filter (where 2*position between population and population+2),
      max(seconds_elapsed) filter (where 10*(position-1)<9*population and 10*position>=9*population)
    from durations group by delivery_method
    union all
    select 'missing_duration','','','',count(*),0,0,0
    from health_state
    where delivery_state in ('shipped','fulfilled','picked_up','delivered') and (seconds_elapsed is null or seconds_elapsed<0)
    union all
    select 'missing_state','','','',count(*),0,0,0
    from facts o where o.kind='order' and not exists (select 1 from health_state f where f.order_id=o.order_id)
  ), evidence as (
    select analytics_reporting.commerce_attribution(p_dataset_id,p_variables) as value
  )
  select jsonb_agg(to_jsonb(h)||e.value order by section,first_key,second_key,third_key)
  from health_groups h cross join evidence e;
$$;

create function analytics_reporting.commerce_customers(p_dataset_id text,p_variables jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with selected as (
    select * from analytics_reporting.commerce_selected(p_dataset_id,p_variables)
  ), orders as (
    select * from analytics_reporting.commerce_orders(p_dataset_id,'{}')
  ), buyers as (
    select distinct s.confirmed_buyer as buyer,o.first_purchase_time
    from selected s join orders o on s.order_id=o.oid
    where s.kind='order' and s.confirmed_buyer is not null
  ), flows as (
    select 'lifetime' as population,f.kind,f.payload,o.order_payload as order_basis
    from analytics_reporting.commerce_facts(p_dataset_id) f join orders o on f.order_id=o.oid
    join buyers b on b.buyer=o.buyer
    where f.effective_at<=(p_variables->>'as_of')::timestamptz
    union all
    select 'period',s.kind,s.payload,s.order_basis from selected s join buyers b on b.buyer=s.confirmed_buyer
  ), amounts as (
    select population,analytics_reporting.commerce_amount(payload,'merchandiseCents') *
      case when kind='order' then 1 else -1 end as value,
      case when kind='order' and analytics_reporting.commerce_decomposed(order_basis) then 0
        when kind='refund' and analytics_reporting.commerce_amount(payload,'unallocatedCents')=0
          and payload->>'merchandiseCents' is not null then 0
        else 1 end as missing
    from flows where kind='order' or (kind='refund' and payload->>'status'='completed')
  ), totals as (
    select (select count(*) from buyers) as buyers,
      (select count(*) from buyers b where b.first_purchase_time>=(p_variables->>'start_inclusive')::timestamptz
        and b.first_purchase_time<(p_variables->>'end_exclusive')::timestamptz) as new_buyers,
      (select count(*) from selected s where s.kind='order' and s.confirmed_buyer is null) as missing_buyers,
      coalesce(sum(value) filter (where population='period'),0)::text as period_value,
      count(value) filter (where population='period') as period_known,
      count(*) filter (where population='period' and missing=1) as period_missing,
      coalesce(sum(value) filter (where population='lifetime'),0)::text as lifetime_value,
      count(value) filter (where population='lifetime') as lifetime_known,
      count(*) filter (where population='lifetime' and missing=1) as lifetime_missing
    from amounts
  )
  select jsonb_build_array(to_jsonb(totals)||analytics_reporting.commerce_attribution(p_dataset_id,p_variables))
  from totals;
$$;

create function analytics_reporting.commerce_customer_cohorts(p_dataset_id text,p_variables jsonb)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with orders as (
    select * from analytics_reporting.commerce_orders(p_dataset_id,'{}')
  ), buyers as (
    select distinct s.confirmed_buyer as buyer,o.first_purchase_time
    from analytics_reporting.commerce_selected(p_dataset_id,p_variables) s join orders o on s.order_id=o.oid
    where s.kind='order' and s.confirmed_buyer is not null
      and o.first_purchase_time>=(p_variables->>'start_inclusive')::timestamptz
      and o.first_purchase_time<(p_variables->>'end_exclusive')::timestamptz
  ), buyer_orders as (
    select o.buyer,b.first_purchase_time at time zone 'America/New_York' as first_local,
      o.order_time at time zone 'America/New_York' as purchase_local,
      row_number() over (partition by o.buyer order by o.order_time,o.oid) as seq
    from orders o join buyers b on b.buyer=o.buyer
    where o.order_time<=(p_variables->>'as_of')::timestamptz
  ), repeats as (
    select buyer,seq,to_char(first_local,'YYYY-MM') as cohort,
      ((extract(year from purchase_local)-extract(year from first_local))*12
        + extract(month from purchase_local)-extract(month from first_local))::integer as age
    from buyer_orders
  ), totals as (
    select cohort,age,count(distinct buyer) filter (where seq=1) as buyers,
      count(distinct buyer) filter (where seq>1) as repeaters
    from repeats where age>=0 and age<12 group by cohort,age
  )
  select coalesce(jsonb_agg(to_jsonb(totals) order by cohort,age),'[]'::jsonb) from totals;
$$;

-- A counter advances in the revoking transaction, including when transactions
-- with different revocation timestamps become visible out of timestamp order.
create table analytics_reporting.commerce_privacy_epochs (
  dataset_id text primary key references public.analytics_datasets(dataset_id) on delete cascade,
  epoch bigint not null check (epoch>0)
);
alter table analytics_reporting.commerce_privacy_epochs enable row level security;
revoke all on table analytics_reporting.commerce_privacy_epochs from public,anon,authenticated,service_role;
grant select on table analytics_reporting.commerce_privacy_epochs to service_role;

create function analytics_reporting.advance_commerce_privacy_epoch()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  insert into analytics_reporting.commerce_privacy_epochs as epochs(dataset_id,epoch)
  values (new.dataset_id,1)
  on conflict (dataset_id) do update set epoch=epochs.epoch+1;
  return new;
end
$$;
revoke all on function analytics_reporting.advance_commerce_privacy_epoch() from public,anon,authenticated,service_role;

create trigger analytics_epoch_after_revoked_receipt_insert
after insert on public.analytics_consent_receipts
for each row when (new.revoked_at is not null)
execute function analytics_reporting.advance_commerce_privacy_epoch();

create trigger analytics_epoch_after_receipt_revocation
after update of revoked_at on public.analytics_consent_receipts
for each row when (old.revoked_at is distinct from new.revoked_at)
execute function analytics_reporting.advance_commerce_privacy_epoch();

-- The trigger DDL holds the receipt table lock until this seed is committed.
insert into analytics_reporting.commerce_privacy_epochs(dataset_id,epoch)
select dataset_id,count(*) from public.analytics_consent_receipts
where revoked_at is not null group by dataset_id;

create function public.analytics_report_privacy_epoch(p_dataset_id text)
returns text language plpgsql stable security invoker set search_path = '' as $$
begin
  if not exists (
    select 1 from public.analytics_datasets d
    where d.dataset_id=p_dataset_id and d.dataset_id='sole-'||d.environment and d.activated_at<=statement_timestamp()
  ) then
    raise exception 'Unavailable commerce dataset' using errcode='22023';
  end if;
  return coalesce((
    select e.epoch::text from analytics_reporting.commerce_privacy_epochs e
    where e.dataset_id=p_dataset_id
  ),'none');
end
$$;

create function public.analytics_commerce_query(
  p_dataset_id text,p_operation text,p_variables jsonb,p_limit integer,p_offset integer,p_behavior jsonb default null
)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  names text[];
  data jsonb;
  activation timestamptz;
  start_at timestamptz;
  end_at timestamptz;
  maximum_rows integer;
begin
  maximum_rows := case p_operation
    when 'sales' then 1 when 'sales_series' then 2000 when 'payments' then 7 when 'health' then 512
    when 'customers' then 1 when 'customer_cohorts' then 2000 when 'products' then 25000
    when 'inventory_demand' then 1 when 'sessions' then 5 when 'acquisition' then 20000
    when 'acquisition_series' then 2000 when 'discovery' then 20000 when 'discovery_series' then 2000
  end;
  if maximum_rows is null or p_limit is null or p_limit not between 1 and maximum_rows
    or p_offset is null or p_offset not between 0 and 100000
    or jsonb_typeof(p_variables) is distinct from 'object' or pg_column_size(p_variables)>16384
  then
    raise exception 'Invalid commerce query' using errcode='22023';
  end if;
  if exists (
    select 1 from jsonb_each(p_variables) v
    where v.key not in ('dataset_id','environment','activated_at','start_inclusive','end_exclusive',
      'date_basis','bucket','as_of','behavior_end','inventory_enabled','behavior_enabled',
      'grouping','sort','page_start','page_end','payment_method','fulfillment','customer','status',
      'productid','variantid','brandid','categoryid','sizeid','device','source','channel','campaign')
      or jsonb_typeof(v.value)<>'string' or length(v.value #>> '{}')>256
  ) then
    raise exception 'Invalid commerce variables' using errcode='22023';
  end if;
  if p_variables->>'dataset_id' is distinct from p_dataset_id
    or coalesce(p_variables->>'date_basis','') not in ('activity','order-cohort')
    or coalesce(p_variables->>'bucket','day') not in ('day','week','month')
    or not (p_variables ?& array['activated_at','start_inclusive','end_exclusive'])
    or exists (
      select 1 from jsonb_each_text(p_variables) v
      where v.key in ('activated_at','start_inclusive','end_exclusive','as_of','behavior_end')
        and v.value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$'
    )
  then
    raise exception 'Invalid commerce scope' using errcode='22023';
  end if;
  start_at:=(p_variables->>'start_inclusive')::timestamptz;
  end_at:=(p_variables->>'end_exclusive')::timestamptz;
  select d.activated_at into activation
  from public.analytics_datasets d
  where d.dataset_id=p_dataset_id and d.dataset_id='sole-'||d.environment
    and d.environment=p_variables->>'environment' and d.activated_at<=statement_timestamp();
  if activation is null or activation is distinct from (p_variables->>'activated_at')::timestamptz
    or start_at>=end_at or end_at<=activation
  then
    raise exception 'Unavailable commerce scope' using errcode='22023';
  end if;

  if p_operation not in ('sales','sales_series','payments','health','customers','customer_cohorts') then
    return analytics_reporting.commerce_mixed_query(p_dataset_id,p_operation,p_variables,p_limit,p_offset,p_behavior);
  end if;
  if p_behavior is not null then
    raise exception 'Behavior evidence is unavailable for this operation' using errcode='22023';
  end if;

  case p_operation
    when 'sales' then
      names:=array['period','gross','gross_known','gross_missing','discount',
        'discount_known','discount_missing','merchandise','merchandise_known','merchandise_missing',
        'shipping','shipping_known','shipping_missing','tax','tax_known',
        'tax_missing','refund_merch','refund_merch_known','refund_merch_missing','refund_shipping',
        'refund_shipping_known','refund_shipping_missing','refund_tax','refund_tax_known','refund_tax_missing',
        'observed_financial_facts','captured','refunded','unallocated','orders',
        'buyers','missing_buyers','order_value','missing_values','middle_sum',
        'middle_count','units','missing_lines','returned','missing_returns',
        'line_cost','returned_cost','known_costs','missing_costs','costed_revenue',
        'profit_line_cost','profit_refund','profit_return_cost','known_profit','missing_profit',
        'covered_orders','lines','covered_lines','fees','known_fees',
        'missing_fees','label_cost','missing_labels','bin_0','bin_1',
        'bin_2','bin_3','bin_4','bin_5','eligible_orders',
        'attributed_orders'];
      data:=analytics_reporting.commerce_sales(p_dataset_id,p_variables);
    when 'sales_series' then
      names:=array['period','orders','merchandise','merchandise_known','merchandise_missing',
        'refund_merch','refund_merch_known','refund_merch_missing'];
      data:=analytics_reporting.commerce_sales_series(p_dataset_id,p_variables);
    when 'payments' then
      names:=array['method','paid_orders','original_value','bad_paid','revenue',
        'missing_revenue','known_revenue','fees','known_fees','missing_fees',
        'succeeded','failed','pending','eligible_orders','attributed_orders'];
      data:=analytics_reporting.commerce_payments(p_dataset_id,p_variables);
    when 'health' then
      names:=array['section','first_key','second_key','third_key','observations',
        'middle_sum','middle_count','p90','eligible_orders','attributed_orders'];
      data:=analytics_reporting.commerce_health(p_dataset_id,p_variables);
    when 'customers' then
      names:=array['buyers','new_buyers','missing_buyers','period_value','period_known',
        'period_missing','lifetime_value','lifetime_known','lifetime_missing','eligible_orders',
        'attributed_orders'];
      data:=analytics_reporting.commerce_customers(p_dataset_id,p_variables);
    when 'customer_cohorts' then
      names:=array['cohort','age','buyers','repeaters'];
      data:=analytics_reporting.commerce_customer_cohorts(p_dataset_id,p_variables);
  end case;
  return analytics_reporting.commerce_envelope(names,data,p_limit,p_offset);
end
$$;

-- The reporting namespace already has connector readers. This grant only makes
-- the explicitly granted invoker helpers available to the service role.
grant usage on schema analytics_reporting to service_role;
revoke all on analytics_reporting.commerce_latest_facts
  from public,anon,authenticated,service_role,sole_analytics_staging_reader,sole_analytics_production_reader;
grant select on analytics_reporting.commerce_latest_facts to service_role;
revoke all on type analytics_reporting.commerce_evidence_row from public,anon,authenticated;
grant usage on type analytics_reporting.commerce_evidence_row to service_role;

revoke all on function
  analytics_reporting.commerce_facts(text),
  analytics_reporting.commerce_attempt_resolution(text),
  analytics_reporting.commerce_first_purchase(text,text),
  analytics_reporting.commerce_amount(jsonb,text),
  analytics_reporting.commerce_bucket(timestamptz,text),
  analytics_reporting.commerce_matches(text,text),
  analytics_reporting.commerce_orders(text,jsonb,text),
  analytics_reporting.commerce_orders(text,jsonb,text,text[]),
  analytics_reporting.commerce_evidence(text,jsonb,text),
  analytics_reporting.commerce_selected(text,jsonb,text),
  analytics_reporting.commerce_decomposed(jsonb),
  analytics_reporting.commerce_basis(text,jsonb,text),
  analytics_reporting.commerce_envelope(text[],jsonb,integer,integer),
  analytics_reporting.commerce_attribution(text,jsonb,text),
  analytics_reporting.commerce_sales(text,jsonb),
  analytics_reporting.commerce_sales_series(text,jsonb),
  analytics_reporting.commerce_payments(text,jsonb),
  analytics_reporting.commerce_health(text,jsonb),
  analytics_reporting.commerce_customers(text,jsonb),
  analytics_reporting.commerce_customer_cohorts(text,jsonb),
  public.analytics_report_privacy_epoch(text),
  public.analytics_commerce_query(text,text,jsonb,integer,integer,jsonb)
from public,anon,authenticated;

grant execute on function
  analytics_reporting.commerce_facts(text),
  analytics_reporting.commerce_attempt_resolution(text),
  analytics_reporting.commerce_first_purchase(text,text),
  analytics_reporting.commerce_amount(jsonb,text),
  analytics_reporting.commerce_bucket(timestamptz,text),
  analytics_reporting.commerce_matches(text,text),
  analytics_reporting.commerce_orders(text,jsonb,text),
  analytics_reporting.commerce_orders(text,jsonb,text,text[]),
  analytics_reporting.commerce_evidence(text,jsonb,text),
  analytics_reporting.commerce_selected(text,jsonb,text),
  analytics_reporting.commerce_decomposed(jsonb),
  analytics_reporting.commerce_basis(text,jsonb,text),
  analytics_reporting.commerce_envelope(text[],jsonb,integer,integer),
  analytics_reporting.commerce_attribution(text,jsonb,text),
  analytics_reporting.commerce_sales(text,jsonb),
  analytics_reporting.commerce_sales_series(text,jsonb),
  analytics_reporting.commerce_payments(text,jsonb),
  analytics_reporting.commerce_health(text,jsonb),
  analytics_reporting.commerce_customers(text,jsonb),
  analytics_reporting.commerce_customer_cohorts(text,jsonb),
  public.analytics_report_privacy_epoch(text),
  public.analytics_commerce_query(text,text,jsonb,integer,integer,jsonb)
to service_role;

commit;
