begin;

-- Join the bounded native projections to eligible original orders inside the source
-- database. Provider purchase events carry no order identifiers or money amounts.
create function analytics_reporting.commerce_observed_purchases(
  p_dataset_id text, p_variables jsonb, p_mode text, p_purchases jsonb
)
returns table (
  session_id uuid, purchased_at timestamptz, entered_at timestamptz, device text,
  dimensions jsonb, product_id text, ordered boolean, completed_checkout boolean
)
language sql stable security invoker set search_path = '' as $$
  with candidates as (
    select p.*, case p_mode when 'discovery' then p.discovery else p."purchaseSession" end as dimensions
    from jsonb_to_recordset(coalesce(nullif(p_purchases, 'null'::jsonb), '[]'::jsonb)) as p(
      "eventId" uuid, "sessionId" uuid, "purchasedAt" timestamptz, "enteredAt" timestamptz,
      "viewedAt" timestamptz, "addedAt" timestamptz, "checkoutAt" timestamptz,
      "usableCheckoutAt" timestamptz, "productId" text, "firstProductViewAt" timestamptz,
      device text, discovery jsonb, "purchaseSession" jsonb
    )
  ), matched as materialized (
    select p.*, s.order_id
    from candidates p
    join public.analytics_order_context c
      on c.dataset_id = p_dataset_id and p."eventId" = c.tracked_publication_id
      and p."sessionId" = c.session_id
    join analytics_reporting.commerce_selected(p_dataset_id, p_variables, p_mode) s
      on s.kind = 'order' and s.order_id = c.order_id::text
      and p."purchasedAt" = s.confirmed_at and s.has_link = 1
    where p."enteredAt" >= greatest(
      (p_variables->>'start_inclusive')::timestamptz, (p_variables->>'activated_at')::timestamptz
    ) and p."enteredAt" < (p_variables->>'end_exclusive')::timestamptz
      and p."purchasedAt" >= p."enteredAt"
      and p."purchasedAt" < p."enteredAt" + interval '24 hours'
      and p."purchasedAt" < coalesce(
        (p_variables->>'behavior_end')::timestamptz, (p_variables->>'end_exclusive')::timestamptz
      )
      and p."sessionId"::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      and extract(epoch from p."enteredAt") * 1000 =
        ('x' || substr(replace(p."sessionId"::text,'-',''),1,12))::bit(48)::bigint
      and p.device in ('desktop','mobile','tablet','unknown')
      -- The product projection applies behavioral filters to the measured view.
      -- The other projections apply them to the session entry.
      and (p."productId" is not null or (
        analytics_reporting.commerce_matches(p.device,p_variables->>'device')
        and not exists (
          select 1 from unnest(array['source','channel','campaign']) as a(key)
          where not analytics_reporting.commerce_matches(
            coalesce(nullif(p.dimensions->>a.key,''),'unknown'),p_variables->>a.key
          )
        )
      ))
  ), original_products as materialized (
    select distinct l.order_id,l.payload->>'productId' as product_id
    from analytics_reporting.commerce_facts(p_dataset_id) l
    where l.kind = 'line' and exists (
      select 1 from matched p where p.order_id = l.order_id and p."productId" = l.payload->>'productId'
    ) and not exists (
      select 1 from unnest(array['product','variant','brand','category','size']) as a(key)
      where coalesce(p_variables->>(a.key || 'id'),'') <> ''
        and l.payload->>(a.key || 'Id') is distinct from p_variables->>(a.key || 'id')
    )
  )
  select p."sessionId", p."purchasedAt", p."enteredAt", p.device, p.dimensions, p."productId",
    coalesce(p."viewedAt" >= p."enteredAt" and p."addedAt" >= p."viewedAt"
      and p."checkoutAt" >= p."addedAt" and p."checkoutAt" <= p."purchasedAt", false),
    coalesce(p."usableCheckoutAt" between p."enteredAt" and p."purchasedAt", false)
  from matched p
  where p."productId" is null or (
    p."firstProductViewAt" between p."enteredAt" and p."purchasedAt"
    and exists (
      select 1
      from original_products l where l.order_id = p.order_id and l.product_id = p."productId"
    )
  )
$$;

create function analytics_reporting.commerce_acquisition_facts(
  p_dataset_id text, p_variables jsonb, p_mode text
)
returns table (
  report_at timestamptz, dimensions jsonb, confirmed integer,
  revenue numeric, known integer, missing integer
)
language sql stable security invoker set search_path = '' as $$
  select s.report_at,
    case when s.has_link = 1 then case p_mode when 'discovery' then c.discovery else c.purchase_session end
      else '{"source":"unattributed","channel":"unattributed","campaign":"unattributed","placement":"unattributed"}'::jsonb end,
    case when s.kind = 'order' then 1 else 0 end,
    case when s.kind = 'order' then m.amount else -m.amount end,
    case when m.amount is null then 0 else 1 end,
    case when s.kind = 'order' and analytics_reporting.commerce_decomposed(s.order_basis) then 0
      when s.kind = 'refund' and analytics_reporting.commerce_amount(s.payload,'unallocatedCents') = 0
        and m.amount is not null then 0
      else 1 end
  from analytics_reporting.commerce_selected(p_dataset_id,p_variables,p_mode) s
  left join public.analytics_order_context c
    on s.has_link = 1 and c.dataset_id = p_dataset_id and c.order_id = s.order_id::uuid
  cross join lateral (select analytics_reporting.commerce_amount(s.payload,'merchandiseCents') as amount) m
  where s.kind = 'order' or (s.kind = 'refund' and s.payload->>'status' = 'completed')
$$;

create function analytics_reporting.commerce_inventory(p_dataset_id text, p_variables jsonb)
returns table (product_id text, variant_id text, stock numeric, recorded_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  with facts as materialized (select * from analytics_reporting.commerce_facts(p_dataset_id)),
  original_variants as (
    select distinct l.payload->>'variantId' as variant_id
    from facts l
    where l.kind = 'line' and not exists (
      select 1 from unnest(array['product','variant','brand','category','size']) a(key)
      where coalesce(p_variables->>(a.key || 'id'),'') <> ''
        and l.payload->>(a.key || 'Id') is distinct from p_variables->>(a.key || 'id')
    )
  )
  select f.payload->>'productId', f.payload->>'variantId',
    analytics_reporting.commerce_amount(f.payload,'availableUnits'), f.recorded_at
  from facts f
  where f.kind = 'inventory' and p_variables->>'inventory_enabled' = 'yes'
    and f.payload->>'variantId' is not null
    and (
      ((coalesce(p_variables->>'productid','') = '' or f.payload->>'productId' = p_variables->>'productid')
        and (coalesce(p_variables->>'variantid','') = '' or f.payload->>'variantId' = p_variables->>'variantid')
        and coalesce(p_variables->>'brandid','') = '' and coalesce(p_variables->>'categoryid','') = ''
        and coalesce(p_variables->>'sizeid','') = '')
      or f.payload->>'variantId' in (select v.variant_id from original_variants v)
    )
$$;

create function analytics_reporting.commerce_mixed_query(
  p_dataset_id text, p_operation text, p_variables jsonb,
  p_limit integer, p_offset integer, p_behavior jsonb
)
returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_mode text := case when p_operation in ('discovery','discovery_series')
    then 'discovery' else 'purchase_session' end;
  v_section jsonb := nullif(p_behavior->case p_operation
    when 'sessions' then 'sessions'
    when 'acquisition' then 'acquisition'
    when 'discovery' then 'acquisition'
    when 'acquisition_series' then 'acquisitionSeries'
    when 'discovery_series' then 'acquisitionSeries'
    else 'products' end,'null'::jsonb);
  v_purchases jsonb := nullif(p_behavior->'purchases','null'::jsonb);
  v_purchase_consistent boolean := true;
  v_section_items jsonb;
  v_columns text[];
  v_rows jsonb;
  v_page_start integer := coalesce((p_variables->>'page_start')::integer,0);
  v_page_end integer := coalesce((p_variables->>'page_end')::integer,p_limit);
begin
  if p_operation in ('acquisition','discovery','products') and (
    v_page_start not between 0 and 100000 or v_page_end::bigint - v_page_start not between 1 and 5000
  ) then
    raise exception 'Invalid analytics rank page' using errcode = '22023';
  end if;
  if p_behavior is not null and p_behavior <> 'null'::jsonb then
    if jsonb_typeof(p_behavior) <> 'object' or p_behavior->'version' is distinct from '1'::jsonb
        -- JSONB inserts spaces at separators when converting to text. Normalized
        -- evidence strings cannot contain either separator followed by a space.
        or octet_length(replace(replace(p_behavior::text,', ',','),': ',':')) > 2097152 then
      raise exception 'Invalid analytics behavior evidence' using errcode = '22023';
    end if;
  end if;
  if v_purchases is not null and (
    jsonb_typeof(v_purchases) <> 'array' or jsonb_array_length(v_purchases) > 2000
  ) then
    raise exception 'Invalid analytics purchase evidence' using errcode = '22023';
  end if;
  if v_section is not null then
    if jsonb_typeof(v_section) <> 'object'
      or (p_operation in ('acquisition','discovery','acquisition_series','discovery_series')
        and v_section->>'mode' is distinct from v_mode) then
      raise exception 'Invalid analytics behavior section' using errcode = '22023';
    end if;
    v_section_items := v_section->case p_operation
      when 'sessions' then 'devices'
      when 'acquisition_series' then 'buckets'
      when 'discovery_series' then 'buckets'
      else 'groups' end;
    if jsonb_typeof(v_section_items) is distinct from 'array'
      or jsonb_array_length(v_section_items) > (case p_operation
        when 'sessions' then 4 when 'acquisition_series' then 2000 when 'discovery_series' then 2000 else 1999 end) then
      raise exception 'Invalid analytics behavior section size' using errcode = '22023';
    end if;
  end if;

  case p_operation
  when 'sessions' then
    v_columns := array['segment','visitors','sessions','viewed','added','checkout','purchasing',
      'ordered','usable_checkouts','completed_checkouts','invalid_events'];
    if v_section is not null then
      with sessions as (
        select 'total' as segment,v_section->'totals' as counts
        union all
        select d.value->>'device',d.value from jsonb_array_elements(v_section_items) d(value)
      ), converted as (
        select p.device,p.session_id,bool_or(p.ordered) as ordered,
          bool_or(p.completed_checkout or p.ordered) as completed_checkout
        from analytics_reporting.commerce_observed_purchases(p_dataset_id,p_variables,v_mode,v_purchases) p
        where p.product_id is null
        group by grouping sets ((p.device,p.session_id),(p.session_id))
      ), conversion as (
        select coalesce(device,'total') as segment,count(*) as purchasing,
          count(*) filter (where ordered) as ordered,
          count(*) filter (where completed_checkout) as completed_checkouts
        from converted group by device
      ), purchase_check as (
        select not exists (
          select 1 from conversion c left join sessions s on s.segment = c.segment
          where c.purchasing > coalesce((s.counts->>'sessions')::bigint,0)
            or c.ordered > coalesce((s.counts->>'checkout')::bigint,0)
            or c.completed_checkouts > coalesce((s.counts->>'usableCheckouts')::bigint,0)
        ) as valid
      ), result as (
        select s.segment,
          s.counts->'visitors' as visitors,s.counts->'sessions' as sessions,s.counts->'viewed' as viewed,
          s.counts->'added' as added,s.counts->'checkout' as checkout,
          coalesce(c.purchasing,0) as purchasing,coalesce(c.ordered,0) as ordered,
          s.counts->'usableCheckouts' as usable_checkouts,
          coalesce(c.completed_checkouts,0) as completed_checkouts,
          case when s.segment = 'total' then v_section->'invalidEvents' else '0'::jsonb end as invalid_events
        from sessions s cross join purchase_check p
        left join conversion c on c.segment = s.segment and p.valid
      )
      select jsonb_agg(to_jsonb(r) order by (r.segment <> 'total'),r.segment),
        (select p.valid from purchase_check p) into v_rows,v_purchase_consistent
      from result r;
    end if;

  when 'acquisition', 'discovery' then
    v_columns := array['axis','label','sessions','purchasing','confirmed','revenue','known','missing',
      'total','eligible_orders','attributed_orders','invalid_events'];
    with axes(axis) as (values ('source'),('channel'),('campaign'),('placement')),
    attribution as (
      select analytics_reporting.commerce_attribution(p_dataset_id,p_variables,v_mode) as evidence
    ), purchasing_sessions as (
      select distinct on (p.session_id) p.session_id,p.dimensions
      from analytics_reporting.commerce_observed_purchases(p_dataset_id,p_variables,v_mode,v_purchases) p
      where v_section is not null and p.product_id is null
      order by p.session_id,p.purchased_at desc,p.dimensions::text collate "C"
    ), purchasing_by_axis as (
      select a.axis,coalesce(nullif(p.dimensions->>a.axis,''),'unknown') as label,count(*) as purchasing
      from purchasing_sessions p cross join axes a
      group by a.axis,coalesce(nullif(p.dimensions->>a.axis,''),'unknown')
    ), flows as (
      select a.axis,coalesce(nullif(f.dimensions->>a.axis,''),'unknown') as label,
        0::bigint as sessions,f.confirmed,f.revenue,f.known,f.missing
      from analytics_reporting.commerce_acquisition_facts(p_dataset_id,p_variables,v_mode) f cross join axes a
      union all
      select a.axis,g.key,g.sessions,0,0,0,0
      from jsonb_to_recordset(coalesce(v_section_items,'[]'::jsonb)) g(axis text,key text,sessions bigint)
      join axes a on a.axis = g.axis
      where g.key is not null and g.sessions > 0
        and (a.axis = 'placement' or coalesce(p_variables->>a.axis,'') = '' or g.key = p_variables->>a.axis)
    ), grouped as (
      select f.axis,f.label,sum(f.sessions) as sessions,
        sum(f.confirmed) as confirmed,sum(f.revenue) as revenue,sum(f.known) as known,sum(f.missing) as missing
      from flows f group by f.axis,f.label
    ), purchase_check as (
      select not exists (
        select 1 from purchasing_by_axis c left join grouped g using (axis,label)
        where c.purchasing > coalesce(g.sessions,0)
      ) as valid
    ), ranked as (
      select g.*,coalesce(c.purchasing,0) as purchasing,row_number() over (partition by g.axis order by
        case p_variables->>'sort' when 'revenue' then g.revenue when 'confirmedOrders' then g.confirmed
          when 'purchasingSessions' then coalesce(c.purchasing,0) else g.sessions end desc nulls last,
        g.label collate "C") as rank_num,
        count(*) over (partition by g.axis) as total
      from grouped g cross join purchase_check p
      left join purchasing_by_axis c on c.axis = g.axis and c.label = g.label and p.valid
    ), result as (
      select a.axis,case when r.rank_num > v_page_start then r.label end as label,
        r.sessions,r.purchasing,r.confirmed,r.revenue::text,r.known,r.missing,coalesce(r.total,0) as total,
        e.evidence->'eligible_orders' as eligible_orders,e.evidence->'attributed_orders' as attributed_orders,
        coalesce(v_section->'invalidEvents','0'::jsonb) as invalid_events,
        r.rank_num
      from axes a cross join attribution e left join ranked r on a.axis = r.axis
        and (r.rank_num > v_page_start and r.rank_num <= v_page_end or r.rank_num = 1 and r.total <= v_page_start)
    )
    select jsonb_agg(to_jsonb(r) order by r.axis collate "C",r.rank_num),
      (select p.valid from purchase_check p) into v_rows,v_purchase_consistent from result r;

  when 'acquisition_series', 'discovery_series' then
    v_columns := array['period','traffic','bought','orders','net','known_amounts','missing_amounts','visitors'];
    with purchasing_by_period as (
      select analytics_reporting.commerce_bucket(p.entered_at,coalesce(p_variables->>'bucket','day')) as period,
        count(distinct p.session_id) as bought
      from analytics_reporting.commerce_observed_purchases(p_dataset_id,p_variables,v_mode,v_purchases) p
      where v_section is not null and p.product_id is null
      group by 1
    ), flows as (
      select analytics_reporting.commerce_bucket(f.report_at,coalesce(p_variables->>'bucket','day')) as period,
        0::bigint as traffic,f.confirmed as orders,f.revenue as net,
        f.known as known_amounts,f.missing as missing_amounts,0::bigint as visitors
      from analytics_reporting.commerce_acquisition_facts(p_dataset_id,p_variables,v_mode) f
      union all
      select b.period,b.sessions,0,0,0,0,b.visitors
      from jsonb_to_recordset(coalesce(v_section_items,'[]'::jsonb)) b(period text,sessions bigint,visitors bigint)
    ), grouped as (
      select f.period,sum(f.traffic) as traffic,sum(f.orders) as orders,
        sum(f.net)::text as net,sum(f.known_amounts) as known_amounts,sum(f.missing_amounts) as missing_amounts,
        sum(f.visitors) as visitors
      from flows f group by f.period
    ), purchase_check as (
      select not exists (
        select 1 from purchasing_by_period c left join grouped g using (period)
        where c.bought > coalesce(g.traffic,0)
      ) as valid
    ), result as (
      select g.*,coalesce(c.bought,0) as bought from grouped g cross join purchase_check p
      left join purchasing_by_period c on c.period = g.period and p.valid
      order by g.period limit p_limit + p_offset + 1
    )
    select jsonb_agg(to_jsonb(r) order by r.period),
      (select p.valid from purchase_check p) into v_rows,v_purchase_consistent from result r;

  when 'inventory_demand' then
    v_columns := array['variants','known','units','in_stock','out_stock','last_stock','invalid_events',
      'stockouts','unavailable','selections','searches','no_results'];
    select jsonb_build_array(jsonb_build_object(
      'variants',count(*),'known',count(i.stock),'units',sum(i.stock),
      'in_stock',count(*) filter (where i.stock > 0),'out_stock',count(*) filter (where i.stock = 0),
      'last_stock',to_char(max(i.recorded_at) at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'invalid_events',coalesce(v_section->'invalidEvents','0'::jsonb),
      'stockouts',coalesce(v_section#>'{signals,stockouts}','0'::jsonb),
      'unavailable',coalesce(v_section#>'{signals,unavailable}','0'::jsonb),
      'selections',coalesce(v_section#>'{signals,selections}','0'::jsonb),
      'searches',coalesce(v_section#>'{signals,searches}','0'::jsonb),
      'no_results',coalesce(v_section#>'{signals,noResults}','0'::jsonb)
    )) into v_rows
    from analytics_reporting.commerce_inventory(p_dataset_id,p_variables) i;

  when 'products' then
    v_columns := array['axis','item','label','pid','brand','brand_name','category','category_name','size','size_name',
      'orders','sold','net_units','net','missing','unknown_units','views','viewed','converted','stock',
      'known_money','additions','selections','requests','stockouts','total','eligible_orders','attributed_orders',
      'unassigned_orders','unassigned_returns','invalid_events'];
    with axes(axis) as (values ('product'),('variant'),('brand'),('category'),('size')),
    originals as materialized (
      select l.order_id,l.payload->>'lineId' as line_id,l.payload as snapshot
      from analytics_reporting.commerce_facts(p_dataset_id) l where l.kind = 'line'
    ), basis as materialized (
      select b.*,
        analytics_reporting.commerce_amount(b.payload,'merchandiseCents') as revenue,
        analytics_reporting.commerce_amount(b.payload,'quantity') as quantity,
        b.kind = 'refund' and (analytics_reporting.commerce_amount(b.payload,'unallocatedCents') > 0
          or (analytics_reporting.commerce_amount(b.payload,'merchandiseCents') > 0
            and (coalesce(b.detail_count,0) = 0 or b.assigned_merchandise <>
              analytics_reporting.commerce_amount(b.payload,'merchandiseCents')))) as incomplete_return
      from analytics_reporting.commerce_basis(p_dataset_id,p_variables,v_mode) b
      where b.kind in ('order','line','refund','refund_line')
    ), missing_allocation as (
      select count(distinct b.order_id) filter (where b.kind = 'order' and
        (b.incomplete_original_lines = 1 or exists (
          select 1 from originals o where o.order_id = b.order_id and o.snapshot->>'productId' is null
        ))) as unassigned_orders,
        count(distinct (b.order_id,b.payload->>'refundId')) filter (where b.incomplete_return
          or b.kind = 'refund' and b.revenue is null or b.kind = 'refund_line' and not exists (
            select 1 from originals o where o.order_id = b.order_id and o.line_id = b.payload->>'lineId'
              and o.snapshot->>'productId' is not null
          )) as unassigned_returns
      from basis b
    ), purchased as (
      select a.axis,o.snapshot->>(a.axis || 'Id') as item,
        o.snapshot->>case when a.axis in ('product','variant') then 'productName' else a.axis || 'Label' end as label,
        o.snapshot->>'productId' as pid,o.snapshot->>'brandId' as brand,o.snapshot->>'brandLabel' as brand_name,
        o.snapshot->>'categoryId' as category,o.snapshot->>'categoryLabel' as category_name,
        o.snapshot->>'sizeId' as size,o.snapshot->>'sizeLabel' as size_name,
        case when b.kind = 'line' then b.order_id end as oid,
        case when b.kind = 'line' then b.quantity else 0 end as sold,
        case b.kind when 'line' then b.quantity when 'refund_line' then -b.quantity else 0 end as net_units,
        case b.kind when 'line' then b.revenue when 'refund_line' then -b.revenue else 0 end as net,
        case when b.bad_lines = 1 or b.incomplete_return or b.revenue is null then 1 else 0 end as missing,
        case when b.incomplete_original_lines = 1 or b.incomplete_return
          or b.kind = 'refund_line' and b.quantity is null then 1 else 0 end as unknown_units,
        case when b.kind in ('line','refund_line') and b.revenue is not null then 1 else 0 end as known_money
      from basis b
      join originals o on o.order_id = b.order_id and (
        b.kind in ('line','refund_line') and o.line_id = b.payload->>'lineId' or b.incomplete_return
      )
      cross join axes a
      where not exists (
        select 1 from unnest(array['product','variant','brand','category','size']) f(key)
        where coalesce(p_variables->>(f.key || 'id'),'') <> ''
          and o.snapshot->>(f.key || 'Id') is distinct from p_variables->>(f.key || 'id')
      )
    ), stock as (
      select a.axis,case when a.axis = 'product' then i.product_id else i.variant_id end as item,
        i.product_id as pid,i.stock
      from analytics_reporting.commerce_inventory(p_dataset_id,p_variables) i
      cross join (values ('product'),('variant')) a(axis)
    ), behavior_groups as (
      select case when g."variantId" is null then 'product' else 'variant' end as axis,
        coalesce(g."variantId",g."productId") as item,g."productId" as pid,
        g.views,g."viewedSessions" as viewed,g.additions,g.selections,g.unavailable as requests,g.stockouts
      from jsonb_to_recordset(coalesce(v_section_items,'[]'::jsonb)) g(
        "productId" text,"variantId" text,views bigint,"viewedSessions" bigint,additions bigint,
        selections bigint,unavailable bigint,stockouts bigint
      )
      where coalesce(p_variables->>'brandid','') = '' and coalesce(p_variables->>'categoryid','') = ''
        and coalesce(p_variables->>'sizeid','') = ''
        and (coalesce(p_variables->>'productid','') = '' or g."productId" = p_variables->>'productid')
        and (coalesce(p_variables->>'variantid','') = '' or g."variantId" is null
          or g."variantId" = p_variables->>'variantid')
    ), conversions as (
      select p.product_id,count(distinct p.session_id) as converted
      from analytics_reporting.commerce_observed_purchases(p_dataset_id,p_variables,v_mode,v_purchases) p
      where v_section is not null and p.product_id is not null
      group by p.product_id
    ), purchase_check as (
      select not exists (
        select 1 from conversions c
        left join behavior_groups g on g.axis = 'product' and g.item = c.product_id
        where c.converted > coalesce(g.viewed,0)
      ) as valid
    ), activity as (
      select p.*,0::bigint as views,0::bigint as viewed,0::bigint as additions,0::bigint as selections,
        0::bigint as requests,0::bigint as stockouts,null::numeric as stock,false as inventory
      from purchased p where p.item is not null
      union all
      select g.axis,g.item,null,g.pid,null,null,null,null,null,null,null,0,0,0,0,0,0,
        g.views,g.viewed,g.additions,g.selections,g.requests,g.stockouts,null,false
      from behavior_groups g where g.item is not null
      union all
      select s.axis,s.item,null,s.pid,null,null,null,null,null,null,null,0,0,0,0,0,0,0,0,0,0,0,0,s.stock,true
      from stock s where s.item is not null
    ), grouped as (
      select a.axis,a.item,min(a.label) as label,min(a.pid) as pid,min(a.brand) as brand,min(a.brand_name) as brand_name,
        min(a.category) as category,min(a.category_name) as category_name,min(a.size) as size,min(a.size_name) as size_name,
        count(distinct a.oid) as orders,coalesce(sum(a.sold),0) as sold,coalesce(sum(a.net_units),0) as net_units,
        sum(a.net) as net,sum(a.missing) as missing,sum(a.unknown_units) as unknown_units,
        sum(a.views) as views,sum(a.viewed) as viewed,
        case when count(a.stock) = count(*) filter (where a.inventory) then sum(a.stock) end as stock,
        sum(a.known_money) as known_money,sum(a.additions) as additions,sum(a.selections) as selections,
        sum(a.requests) as requests,sum(a.stockouts) as stockouts
      from activity a group by a.axis,a.item
    ), ranked as (
      select g.*,row_number() over (partition by g.axis order by
        case p_variables->>'sort' when 'units' then g.sold when 'netUnits' then g.net_units
          when 'views' then g.views when 'confirmedOrders' then g.orders else g.net end desc nulls last,
        g.item collate "C") as rank_num,
        count(*) over (partition by g.axis) as total
      from grouped g
    ), attribution as (
      select analytics_reporting.commerce_attribution(p_dataset_id,p_variables,v_mode) as evidence
    ), result as (
      select a.axis,case when r.rank_num > v_page_start then r.item end as item,
        r.label,r.pid,r.brand,r.brand_name,r.category,r.category_name,r.size,r.size_name,
        r.orders,r.sold,r.net_units,r.net::text,r.missing,r.unknown_units,r.views,r.viewed,
        coalesce(c.converted,0) as converted,r.stock,r.known_money,r.additions,r.selections,r.requests,r.stockouts,
        coalesce(r.total,0) as total,e.evidence->'eligible_orders' as eligible_orders,
        e.evidence->'attributed_orders' as attributed_orders,m.unassigned_orders,m.unassigned_returns,
        coalesce(v_section->'invalidEvents','0'::jsonb) as invalid_events,r.rank_num
      from axes a cross join missing_allocation m cross join attribution e cross join purchase_check p
      left join ranked r on a.axis = r.axis
        and (r.rank_num > v_page_start and r.rank_num <= v_page_end or r.rank_num = 1 and r.total <= v_page_start)
      left join conversions c on r.axis = 'product' and r.item = c.product_id and p.valid
    )
    select jsonb_agg(to_jsonb(r) order by r.axis collate "C",r.rank_num),
      (select p.valid from purchase_check p) into v_rows,v_purchase_consistent from result r;

  else
    raise exception 'Invalid mixed analytics operation' using errcode = '22023';
  end case;

  return analytics_reporting.commerce_envelope(v_columns,coalesce(v_rows,'[]'::jsonb),p_limit,p_offset)
    || jsonb_build_object('behaviorAvailable',v_section is not null,
      'purchaseEvidenceAvailable',v_purchases is not null and v_purchase_consistent);
end;
$$;

revoke execute on function analytics_reporting.commerce_observed_purchases(text,jsonb,text,jsonb),
  analytics_reporting.commerce_acquisition_facts(text,jsonb,text),
  analytics_reporting.commerce_inventory(text,jsonb),
  analytics_reporting.commerce_mixed_query(text,text,jsonb,integer,integer,jsonb)
  from public, anon, authenticated;
grant execute on function analytics_reporting.commerce_observed_purchases(text,jsonb,text,jsonb),
  analytics_reporting.commerce_acquisition_facts(text,jsonb,text),
  analytics_reporting.commerce_inventory(text,jsonb),
  analytics_reporting.commerce_mixed_query(text,text,jsonb,integer,integer,jsonb)
  to service_role;

commit;
