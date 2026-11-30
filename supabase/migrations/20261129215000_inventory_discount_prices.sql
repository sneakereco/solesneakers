begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The staff inventory includes unpublished, archived and sold-out sizes.
create function public.resolve_inventory_discount_prices(p_owner uuid, p_product_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if p_owner is null or p_owner is distinct from public._single_store_compat_owner()
     or p_product_ids is null or cardinality(p_product_ids) > 100 then
    raise exception using errcode = '22023', message = 'Invalid inventory price selection';
  end if;
  return (
    with members as materialized (
      select p.id, p.name from public.products p
      where p.tenant_id = p_owner and p.id = any(p_product_ids)
    ), variants as materialized (
      select v.id, v.product_id, size.canonical_label, v.sort_order
      from public.product_variants v join members m on m.id = v.product_id
      join public.tag_sizes size on size.id = v.size_id
      where v.tenant_id = p_owner
    ), batch as materialized (
      select pricing_private.resolve_prices(p_owner, array(select id from variants), statement_timestamp()) as prices
    ), details as (
      select v.product_id, jsonb_agg(jsonb_build_object(
        'size', v.canonical_label, 'price', price,
        'winningScope', case when s.id is null then null when s.product_id is null then 'category' else 'product' end
      ) order by v.sort_order, v.id) as sizes
      from batch cross join lateral jsonb_array_elements(prices -> 'prices') as priced(price)
      join variants v on v.id = (price ->> 'variantId')::uuid
      left join pricing_private.sale_rules s on s.owner_id = p_owner and s.id = (price #>> '{appliedSale,id}')::uuid
      group by v.product_id
    )
    select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name,
      'sizes', coalesce(d.sizes, '[]'::jsonb)) order by m.id), '[]'::jsonb)
    from members m left join details d on d.product_id = m.id
  );
end;
$$;
revoke all on function public.resolve_inventory_discount_prices(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.resolve_inventory_discount_prices(uuid, uuid[]) to service_role;

create function public.search_inventory_discount_products(p_category text, p_query text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  owner uuid := public._single_store_compat_owner();
  needle text := lower(btrim(p_query));
begin
  if p_category is null or p_category not in ('sneakers','clothing','accessories','electronics')
    or p_page is null or p_page < 1 or needle is null or char_length(needle) > 200 then
    raise exception using errcode = '22023', message = 'Invalid category exclusions query';
  end if;
  return (
    with members as materialized (
      select p.id, p.name from public.products p
      where p.tenant_id = owner and p.category = p_category and (
        needle = '' or strpos(lower(p.name), needle) > 0 or exists (
          select 1 from public.product_variants v where v.tenant_id = owner and v.product_id = p.id
          and strpos(lower(v.sku), needle) > 0
        )
      )
    ), paged as (
      select * from members order by name, id limit 15 offset ((p_page::bigint - 1) * 15)
    )
    select jsonb_build_object('total', (select count(*) from members),
      'products', coalesce(jsonb_agg(to_jsonb(paged) order by name, id), '[]'::jsonb)) from paged
  );
end;
$$;
revoke all on function public.search_inventory_discount_products(text, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.search_inventory_discount_products(text, text, integer) to service_role;

create function public.read_inventory_discount_sale(p_sale_id uuid)
returns jsonb language sql stable security definer set search_path = '' set timezone = 'UTC' as $$
  select pricing_private.sale_record(s, statement_timestamp()) from pricing_private.sale_rules s
  where s.owner_id = public._single_store_compat_owner() and s.id = p_sale_id;
$$;
revoke all on function public.read_inventory_discount_sale(uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_inventory_discount_sale(uuid) to service_role;
commit;
