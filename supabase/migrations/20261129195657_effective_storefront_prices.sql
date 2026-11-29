-- Every price predicate and both price sort directions use the same qualifying
-- variant set. Only the requested page's public product details leave the DB.
create function public.list_effectively_priced_products(p_filters jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC'
as $function$
declare
  owner_id uuid := public._single_store_compat_owner();
  observed_at timestamptz := statement_timestamp();
  sort_key text := coalesce(p_filters->>'sort','newest');
  page_number bigint := coalesce((p_filters->>'page')::bigint,1);
  page_limit integer := coalesce((p_filters->>'limit')::integer,20);
  min_cents bigint := (p_filters->>'priceMinCents')::bigint;
  max_cents bigint := (p_filters->>'priceMaxCents')::bigint;
  stock_status text := coalesce(p_filters->>'stockStatus','in_stock');
  query_text text := lower(trim(coalesce(p_filters->>'q','')));
  category_ids text[] := array(select jsonb_array_elements_text(p_filters->'category'));
  condition_names text[] := array(select jsonb_array_elements_text(p_filters->'condition'));
  brand_ids text[] := array(select jsonb_array_elements_text(p_filters->'brandIds'));
  model_ids text[] := array(select jsonb_array_elements_text(p_filters->'modelIds'));
  size_ids text[] := array(select jsonb_array_elements_text(p_filters->'sizeIds'));
  search_ids uuid[] := array(select value::uuid from jsonb_array_elements_text(p_filters->'matchingProductIds') id(value));
  terms text[] := array(select jsonb_array_elements_text(coalesce(p_filters->'searchTerms',jsonb_build_array(query_text))));
  patterns text[] := array(select '%' || trim(regexp_replace(translate(term,'(),','   '),'\s+',' ','g')) || '%' from unnest(terms) t(term));
  result jsonb;
begin
  if jsonb_typeof(p_filters) is distinct from 'object' or pg_column_size(p_filters)>100000
     or page_limit not between 1 and 100 or page_number not between 1 and 9007199254740991
     or sort_key not in ('newest','oldest','name_asc','name_desc','price_asc','price_desc','relevance')
     or stock_status not in ('in_stock','out_of_stock','all') then
    raise exception 'Invalid catalog filters' using errcode='22023';
  end if;
  if stock_status <> 'in_stock' and not coalesce(public.is_admin(),false) then
    stock_status := 'in_stock';
  end if;

  with candidates as materialized (
    select p.id, p.name, p.created_at, p.is_out_of_stock
    from public.products p
    where p.tenant_id=owner_id and p.is_active and p.archived_at is null and p.go_live_at<=observed_at
      and p.category in ('sneakers','clothing','accessories','electronics')
      and (not p_filters ? 'tenantId' or p.tenant_id::text=p_filters->>'tenantId')
      and (stock_status='all' or p.is_out_of_stock=(stock_status='out_of_stock'))
      and (cardinality(category_ids)=0 or p.category=any(category_ids))
      and (cardinality(condition_names)=0 or p.condition=any(condition_names))
      and (cardinality(brand_ids)=0 or p.brand_id::text=any(brand_ids))
      and (cardinality(model_ids)=0 or p.model_id::text=any(model_ids))
      and (not p_filters ? 'matchingProductIds' or p.id=any(search_ids))
      and (query_text='' or p.name ilike any(patterns)
        or p.brand_id in (select b.id from public.tag_brands b where b.is_active and b.canonical_label ilike any(patterns))
        or p.model_id in (select m.id from public.tag_models m where m.is_active and m.canonical_label ilike any(patterns)))
  ), variants as materialized (
    select v.id, v.product_id from public.product_variants v join candidates c on c.id=v.product_id
    where v.tenant_id=owner_id and v.stock>0 and not c.is_out_of_stock
      and (cardinality(size_ids)=0 or v.size_id::text=any(size_ids))
  ), canonical as materialized (
    select pricing_private.resolve_prices(owner_id,array(select id from variants),observed_at) batch
  ), qualifying as materialized (
    select (price->>'productId')::uuid product_id,(price->>'variantId')::uuid variant_id,
      (price->>'unitPriceCents')::bigint net,price
    from canonical cross join lateral jsonb_array_elements(batch->'prices') as resolved(price)
    where (min_cents is null or (price->>'unitPriceCents')::bigint>=min_cents)
      and (max_cents is null or (price->>'unitPriceCents')::bigint<=max_cents)
  ), ranked as (
    select distinct on (product_id) product_id,price,net,
      min(net) over(partition by product_id) <> max(net) over(partition by product_id) as price_varies
    from qualifying order by product_id,net,variant_id
  ), matched as materialized (
    select c.*,r.price,r.net,coalesce(r.price_varies,false) price_varies,
      case when sort_key='relevance' and query_text<>'' then
        case when lower(c.name)=query_text then 1000 else
          (case when starts_with(lower(c.name),query_text) then 500 else 0 end)
          +(case when strpos(lower(c.name),query_text)>0 then 300 else 0 end)
          +coalesce((select (25*count(*) filter(where pos>0)
            +case when count(*)>0 and bool_and(pos>0) then 200 else 0 end
            +15*count(*) filter(where pos>0 and next_pos>pos))
            from (select pos,lead(pos) over(order by ord) next_pos from
                (select strpos(lower(c.name),term) pos,ord from unnest(terms) with ordinality t(term,ord)
                 where term<>query_text) positions) scored),0) end end score
    from candidates c left join ranked r on r.product_id=c.id
    where r.product_id is not null or (cardinality(size_ids)=0 and min_cents is null and max_cents is null)
  ), page_rows as materialized (
    select id,price,price_varies,row_number() over(order by
      case when sort_key='price_asc' then net end asc nulls last,
      case when sort_key='price_desc' then net end desc nulls last,
      score desc nulls last,
      case when sort_key='name_asc' then name end asc,
      case when sort_key='name_desc' then name end desc,
      case when sort_key='oldest' then created_at end asc,
      case when sort_key in ('newest','name_asc','name_desc','relevance') then created_at end desc,id) ordering
    from matched order by ordering limit page_limit offset (page_number-1)*page_limit
  )
  select jsonb_build_object('total',(select count(*) from matched),
    'batch',(select (batch-'prices')||jsonb_build_object('prices',coalesce(
      (select jsonb_agg(q.price order by q.variant_id) from qualifying q join page_rows pg on pg.id=q.product_id),'[]'::jsonb)) from canonical),
    'products',coalesce((select jsonb_agg(jsonb_build_object('id',id,'pricing',price,'priceVaries',price_varies) order by ordering)
      from page_rows),'[]'::jsonb)) into result;
  return result;
end;
$function$;
revoke all on function public.list_effectively_priced_products(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.list_effectively_priced_products(jsonb) to anon,authenticated,service_role;
