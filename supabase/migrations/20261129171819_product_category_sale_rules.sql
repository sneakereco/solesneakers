begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

create schema pricing_private;
revoke all on schema pricing_private from public, anon, authenticated, service_role;

-- One store-wide switch and revision, including on fresh replays with no owner yet.
create table pricing_private.pricing_state (
  singleton boolean primary key default true check (singleton),
  sales_enabled boolean not null default false,
  revision bigint not null default 1 check (revision > 0)
);
insert into pricing_private.pricing_state default values;

create table pricing_private.sale_rules (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.tenants(id),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 100),
  -- Logical targets survive deletion of catalog products so staff can read history.
  product_id uuid,
  category text check (category in ('sneakers','clothing','accessories','electronics')),
  check (num_nonnulls(product_id, category) = 1),
  percentage smallint not null check (percentage between 1 and 99),
  starts_at timestamptz not null check (isfinite(starts_at)),
  ends_at timestamptz check (isfinite(ends_at) and ends_at > starts_at),
  stopped_at timestamptz,
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  created_by uuid not null,
  updated_by uuid not null
);
create index sale_rules_product_idx on pricing_private.sale_rules(owner_id, product_id, starts_at)
  where stopped_at is null and product_id is not null;
create index sale_rules_category_idx on pricing_private.sale_rules(owner_id, category, starts_at)
  where stopped_at is null and category is not null;

create table pricing_private.sale_rule_exclusions (
  sale_id uuid not null references pricing_private.sale_rules(id),
  product_id uuid not null,
  primary key (sale_id, product_id)
);

create table pricing_private.sale_mutations (
  actor_id uuid not null,
  mutation_id uuid not null,
  owner_id uuid not null references public.tenants(id),
  sale_id uuid not null references pricing_private.sale_rules(id),
  action text not null check (action in ('create','update','stop')),
  request jsonb not null check (jsonb_typeof(request) = 'object'),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  created_at timestamptz not null default statement_timestamp(),
  primary key (actor_id, mutation_id)
);
create index sale_mutations_history_idx on pricing_private.sale_mutations(sale_id, created_at, mutation_id);

alter table pricing_private.pricing_state enable row level security;
alter table pricing_private.sale_rules enable row level security;
alter table pricing_private.sale_rule_exclusions enable row level security;
alter table pricing_private.sale_mutations enable row level security;
revoke all on all tables in schema pricing_private from public, anon, authenticated, service_role;

-- Internal callers select their own visible or authorized catalog set and instant.
-- Always restrict BOTH catalog relations and rules to the supplied store.
create function pricing_private.resolve_prices(owner uuid, variant_ids uuid[], observed_at timestamptz)
returns jsonb language sql stable strict security invoker set search_path = '' set timezone = 'UTC'
as $function$
  with variants as materialized (
    select v.id as variant_id, p.id as product_id, p.category, v.sale_price_cents as regular
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.tenant_id = $1
    where v.tenant_id = $1 and v.id = any($2)
  ), candidates as (
    select v.variant_id, v.regular, s.id, s.name, s.percentage, s.revision, s.created_at,
      s.starts_at, s.ends_at, s.product_id is null as category_rule,
      greatest(1::bigint, (v.regular::bigint * (100 - s.percentage) + 50) / 100) as net
    from variants v
    join pricing_private.sale_rules s on s.owner_id = $1
      and (s.product_id = v.product_id or s.category = v.category)
    where (select sales_enabled from pricing_private.pricing_state where singleton)
      and v.regular > 0 and v.category in ('sneakers','clothing','accessories','electronics')
      and s.stopped_at is null and (s.ends_at is null or s.ends_at > $3)
      and (s.product_id is not null or not exists (
        select 1 from pricing_private.sale_rule_exclusions x
        where x.sale_id = s.id and x.product_id = v.product_id
      ))
  ), saving_candidates as materialized (
    select * from candidates where net < regular
  ), winners as materialized (
    select distinct on (variant_id) *
    from saving_candidates where starts_at <= $3
    order by variant_id, net, category_rule, created_at, id
  ), boundaries as (
    select ends_at as at from winners where ends_at is not null
    union all
    select future.starts_at
    from saving_candidates future left join winners w using (variant_id)
    where future.starts_at > $3 and (
      w.id is null or (future.net, future.category_rule, future.created_at, future.id)
        < (w.net, w.category_rule, w.created_at, w.id)
    )
  )
  select jsonb_build_object(
    'evaluatedAt', $3,
    'pricingRevision', (select revision::text from pricing_private.pricing_state where singleton),
    'nextChangeAt', (select min(at) from boundaries),
    'prices', coalesce((
      select jsonb_agg(jsonb_build_object(
        'productId', v.product_id, 'variantId', v.variant_id, 'regularUnitCents', v.regular,
        'unitPriceCents', coalesce(w.net, v.regular), 'savingsUnitCents', v.regular - coalesce(w.net, v.regular),
        'appliedSale', case when w.id is not null then jsonb_build_object(
          'id', w.id, 'revision', w.revision, 'name', w.name, 'percentage', w.percentage
        ) end
      ) order by v.product_id, v.variant_id)
      from variants v left join winners w using (variant_id)
    ), '[]'::jsonb)
  );
$function$;

revoke all on function pricing_private.resolve_prices(uuid, uuid[], timestamptz)
  from public, anon, authenticated, service_role;

create function public.resolve_current_prices(p_selection jsonb)
returns jsonb language plpgsql stable security definer set search_path = ''
as $function$
declare
  selection_key text;
  ids uuid[];
  visible_variants uuid[];
  owner_id uuid;
  observed_at timestamptz := statement_timestamp();
begin
  if jsonb_typeof(p_selection) is distinct from 'object' then
    raise exception 'Invalid price selection' using errcode = '22023';
  end if;
  selection_key := case when p_selection ? 'productIds' then 'productIds' else 'variantIds' end;
  if p_selection - selection_key <> '{}'::jsonb
    or jsonb_typeof(p_selection -> selection_key) is distinct from 'array' then
    raise exception 'Expected one productIds or variantIds array' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements_text(p_selection -> selection_key) as elem(value)
    where value is null or value !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ) then
    raise exception 'Invalid price selection ID' using errcode = '22023';
  end if;
  select array_agg(distinct value::uuid) into ids
    from jsonb_array_elements_text(p_selection -> selection_key) as elem(value);
  if ids is null or cardinality(ids) > (case selection_key when 'productIds' then 100 else 200 end) then
    raise exception 'Invalid price selection size' using errcode = '22023';
  end if;
  owner_id := public._single_store_compat_owner();
  select coalesce(array_agg(v.id), '{}'::uuid[]) into visible_variants
    from public.products p join public.product_variants v on v.product_id = p.id
    where p.tenant_id = owner_id and v.tenant_id = owner_id
      and p.is_active and p.archived_at is null and p.go_live_at <= observed_at
      and p.category in ('sneakers','clothing','accessories','electronics')
      and ((selection_key = 'productIds' and p.id = any(ids))
        or (selection_key = 'variantIds' and v.id = any(ids)));
  return pricing_private.resolve_prices(owner_id, visible_variants, observed_at);
end;
$function$;
revoke all on function public.resolve_current_prices(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.resolve_current_prices(jsonb) to anon, authenticated, service_role;
commit;
