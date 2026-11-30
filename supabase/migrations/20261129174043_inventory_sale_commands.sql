begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The optional in-memory rule replaces its stored counterpart during an edit
-- preview. Both paths use the same eligibility, rounding, and winner order.
create function pricing_private.resolve_prices_with_proposal(
  owner uuid, variant_ids uuid[], observed_at timestamptz,
  proposal pricing_private.sale_rules, proposed_exclusions uuid[], detail_variant_ids uuid[]
)
returns jsonb language sql stable security invoker set search_path = '' set timezone = 'UTC'
as $function$
  with variants as materialized (
    select v.id as variant_id, p.id as product_id, p.category, v.sale_price_cents as regular,
      (($4).id is not null and ($4).owner_id = $1
        and (($4).product_id = p.id or ($4).category = p.category)
        and (($4).ends_at is null or ($4).ends_at > $3)
        and not (p.id = any($5))) as proposal_eligible
    from public.product_variants v
    join public.products p on p.id = v.product_id and p.tenant_id = $1
    where v.tenant_id = $1 and v.id = any($2)
  ), candidates as (
    select v.variant_id, v.regular, s.id, s.name, s.percentage, s.revision, s.created_at,
      s.starts_at, s.ends_at, s.product_id is null as category_rule,
      greatest(1::bigint, (v.regular::bigint * (100 - s.percentage) + 50) / 100) as net
    from variants v
    cross join lateral (
      select stored.id, stored.name, stored.percentage, stored.revision, stored.created_at,
        stored.starts_at, stored.ends_at, stored.product_id
      from pricing_private.sale_rules stored
      where (select sales_enabled from pricing_private.pricing_state where singleton)
        and stored.owner_id = $1 and stored.id is distinct from ($4).id
        and (stored.product_id = v.product_id or stored.category = v.category)
        and stored.stopped_at is null and (stored.ends_at is null or stored.ends_at > $3)
        and (stored.product_id is not null or not exists (
          select 1 from pricing_private.sale_rule_exclusions x
          where x.sale_id = stored.id and x.product_id = v.product_id
        ))
      union all
      select ($4).id, ($4).name, ($4).percentage, ($4).revision, ($4).created_at,
        ($4).starts_at, ($4).ends_at, ($4).product_id
      where v.proposal_eligible
    ) s
    where v.regular > 0 and v.category in ('sneakers','clothing','accessories','electronics')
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
      where $6 is null or v.variant_id = any($6)
    ), '[]'::jsonb)
  ) || case when ($4).id is not null then (
    select jsonb_build_object(
      'proposalAppliedVariantCount', count(*) filter (where w.id = ($4).id),
      'proposalBeatenVariantCount', count(*) filter (where w.id <> ($4).id)
    )
    from winners w join variants v using (variant_id)
    where v.proposal_eligible and ($4).starts_at <= $3
  ) else '{}'::jsonb end;
$function$;

create or replace function pricing_private.resolve_prices(owner uuid, variant_ids uuid[], observed_at timestamptz)
returns jsonb language sql stable strict security invoker set search_path = '' set timezone = 'UTC'
as $function$
  select pricing_private.resolve_prices_with_proposal($1, $2, $3, null, '{}'::uuid[], null);
$function$;

create function pricing_private.sale_status(rule pricing_private.sale_rules, observed_at timestamptz)
returns text language sql immutable strict set search_path = ''
as $function$
  select case
    when ($1).stopped_at is not null then 'stopped'
    when ($1).ends_at <= $2 then 'ended'
    when ($1).starts_at > $2 then 'scheduled'
    else 'active'
  end;
$function$;

create function pricing_private.sale_record(rule pricing_private.sale_rules, observed_at timestamptz)
returns jsonb language sql stable strict set search_path = '' set timezone = 'UTC'
as $function$
  select jsonb_build_object(
    'id', ($1).id, 'name', ($1).name, 'percentage', ($1).percentage,
    'scope', case when ($1).product_id is not null
      then jsonb_build_object('kind', 'product', 'productId', ($1).product_id)
      else jsonb_build_object('kind', 'category', 'category', ($1).category)
    end,
    'startsAt', ($1).starts_at, 'endsAt', ($1).ends_at,
    'createdAt', ($1).created_at, 'stoppedAt', ($1).stopped_at,
    'revision', ($1).revision, 'status', pricing_private.sale_status($1, $2),
    'excludedProductIds', coalesce((
      select jsonb_agg(x.product_id order by x.product_id)
      from pricing_private.sale_rule_exclusions x where x.sale_id = ($1).id
    ), '[]'::jsonb)
  );
$function$;

-- Canonicalize the request independently of DB time and catalog membership so
-- an old accepted request remains replayable after time or inventory changes.
create function pricing_private.normalize_sale_draft(draft jsonb)
returns jsonb language plpgsql stable set search_path = '' set timezone = 'UTC'
as $function$
declare
  scope jsonb := draft -> 'scope';
  sale_name text;
  start_time timestamptz;
  end_time timestamptz;
  exclusions jsonb;
  field text;
  raw_date text;
  uuid_pattern constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
begin
  if jsonb_typeof(draft) is distinct from 'object'
    or draft - array['scope','name','percentage','startsAt','endsAt','excludedProductIds'] <> '{}'::jsonb
    or jsonb_typeof(scope) is distinct from 'object'
    or jsonb_typeof(draft -> 'name') is distinct from 'string'
    or jsonb_typeof(draft -> 'percentage') is distinct from 'number'
    or jsonb_typeof(draft -> 'excludedProductIds') is distinct from 'array'
    or not (draft ?& array['startsAt','endsAt']) then
    raise exception 'Invalid sale draft' using errcode = '22023';
  end if;

  -- Match the whitespace accepted by the HTTP name parser.
  sale_name := btrim(draft ->> 'name', U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
  if char_length(sale_name) not between 1 and 100
    or (draft ->> 'percentage')::numeric not between 1 and 99
    or mod((draft ->> 'percentage')::numeric, 1) <> 0 then
    raise exception 'Invalid sale name or percentage' using errcode = '22023';
  end if;

  case scope ->> 'kind'
    when 'product' then
      if scope - array['kind','productId'] <> '{}'::jsonb
        or coalesce(scope ->> 'productId' !~* uuid_pattern, true)
        or jsonb_array_length(draft -> 'excludedProductIds') <> 0 then
        raise exception 'Invalid product sale scope' using errcode = '22023';
      end if;
      scope := jsonb_build_object('kind', 'product', 'productId', (scope ->> 'productId')::uuid);
    when 'category' then
      if scope - array['kind','category'] <> '{}'::jsonb
        or coalesce(scope ->> 'category' not in ('sneakers','clothing','accessories','electronics'), true) then
        raise exception 'Invalid category sale scope' using errcode = '22023';
      end if;
    else
      raise exception 'Invalid sale scope' using errcode = '22023';
  end case;

  if exists (
    select 1 from jsonb_array_elements_text(draft -> 'excludedProductIds') as elem(value)
    where value is null or value !~* uuid_pattern
  ) then
    raise exception 'Invalid product exclusions' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(distinct value::uuid order by value::uuid), '[]'::jsonb)
    into exclusions from jsonb_array_elements_text(draft -> 'excludedProductIds') as elem(value);

  foreach field in array array['startsAt','endsAt'] loop
    raw_date := draft ->> field;
    if raw_date is not null and raw_date !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]{1,6})?)?(Z|[+]00:00)$' then
      raise exception 'Invalid sale date' using errcode = '22023';
    end if;
  end loop;
  start_time := (draft ->> 'startsAt')::timestamptz;
  end_time := (draft ->> 'endsAt')::timestamptz;
  if end_time <= start_time then
    raise exception 'Sale end must follow start' using errcode = '22023';
  end if;

  return jsonb_build_object(
    'scope', scope, 'name', sale_name, 'percentage', (draft ->> 'percentage')::numeric::integer,
    'startsAt', start_time, 'endsAt', end_time, 'excludedProductIds', exclusions
  );
exception when invalid_datetime_format or datetime_field_overflow then
  raise exception 'Invalid sale date' using errcode = '22023';
end;
$function$;

create function pricing_private.read_editable_sale(
  owner uuid, sale_id uuid, expected_revision integer, observed_at timestamptz
)
returns pricing_private.sale_rules language plpgsql stable set search_path = ''
as $function$
declare
  existing pricing_private.sale_rules;
begin
  select s.* into existing from pricing_private.sale_rules s
    where s.id = sale_id and s.owner_id = owner;
  if not found then
    raise exception 'sale_not_found' using errcode = 'PT404';
  end if;
  if existing.revision is distinct from expected_revision then
    raise exception 'sale_revision_changed' using errcode = 'PT409';
  end if;
  if pricing_private.sale_status(existing, observed_at) not in ('scheduled','active') then
    raise exception 'sale_inactive' using errcode = 'PT409';
  end if;
  return existing;
end;
$function$;

create function pricing_private.propose_sale(
  owner uuid, draft jsonb, existing pricing_private.sale_rules, observed_at timestamptz
)
returns pricing_private.sale_rules language plpgsql stable set search_path = '' set timezone = 'UTC'
as $function$
declare
  proposed pricing_private.sale_rules;
  requested_start timestamptz := (draft ->> 'startsAt')::timestamptz;
begin
  proposed.owner_id := owner;
  proposed.name := draft ->> 'name';
  proposed.product_id := (draft #>> '{scope,productId}')::uuid;
  proposed.category := draft #>> '{scope,category}';
  proposed.percentage := (draft ->> 'percentage')::smallint;
  proposed.starts_at := coalesce(requested_start, observed_at);
  proposed.ends_at := (draft ->> 'endsAt')::timestamptz;
  proposed.created_at := coalesce(existing.created_at, observed_at);
  proposed.revision := coalesce(existing.revision, 0) + 1;

  if (requested_start <= observed_at and requested_start is distinct from existing.starts_at)
    or proposed.ends_at <= greatest(proposed.starts_at, observed_at) then
    raise exception 'Invalid sale schedule' using errcode = '22023';
  end if;

  if proposed.product_id is not null and not exists (
    select 1 from public.products p
    where p.id = proposed.product_id and p.tenant_id = owner
      and p.category in ('sneakers','clothing','accessories','electronics')
  ) then
    raise exception 'Invalid sale product' using errcode = '22023';
  end if;

  if exists (
    select 1 from jsonb_array_elements_text(draft -> 'excludedProductIds') as elem(id)
    where not exists (
      select 1 from public.products p
      where p.id = elem.id::uuid and p.tenant_id = owner and p.category = proposed.category
    )
    and not exists (
      select 1 from pricing_private.sale_rule_exclusions x
      where x.sale_id = existing.id and x.product_id = elem.id::uuid
        and existing.category = proposed.category
    )
  ) then
    raise exception 'Invalid sale exclusions' using errcode = '22023';
  end if;

  return proposed;
end;
$function$;

create function pricing_private.apply_sale_mutation(
  actor_id uuid, mutation_id uuid, action text, sale_id uuid,
  expected_revision integer, expected_pricing_revision text, draft jsonb
)
returns jsonb language plpgsql volatile set search_path = '' set timezone = 'UTC'
as $function$
declare
  owner uuid;
  state_revision bigint;
  accepted_at timestamptz;
  normalized jsonb;
  payload jsonb;
  prior pricing_private.sale_mutations;
  existing pricing_private.sale_rules;
  proposed pricing_private.sale_rules;
  saved pricing_private.sale_rules;
  result jsonb;
begin
  if actor_id is null or mutation_id is null
    or coalesce(action not in ('create','update','stop'), true)
    or (action = 'create' and (sale_id is not null or expected_revision is not null))
    or (action <> 'create' and (sale_id is null or coalesce(expected_revision < 1, true)))
    or (action <> 'stop' and coalesce(expected_pricing_revision !~ '^[1-9][0-9]{0,18}$', true))
    or (action = 'stop' and (draft is not null or expected_pricing_revision is not null)) then
    raise exception 'Invalid sale mutation' using errcode = '22023';
  end if;
  if action <> 'stop' then
    normalized := pricing_private.normalize_sale_draft(draft);
  end if;
  payload := jsonb_build_object(
    'action', action, 'saleId', sale_id, 'expectedRevision', expected_revision,
    'expectedPricingRevision', expected_pricing_revision, 'draft', normalized
  );

  -- The singleton serializes sale writers (including first rule creation) and
  -- prevents a same-identity replay from racing the first ledger insertion.
  select s.revision into strict state_revision from pricing_private.pricing_state s
    where s.singleton for update;
  owner := public._single_store_compat_owner();
  accepted_at := clock_timestamp();

  select m.* into prior from pricing_private.sale_mutations m
    where m.actor_id = $1 and m.mutation_id = $2;
  if found then
    if prior.owner_id <> owner or
      sha256(convert_to(prior.request::text, 'UTF8')) <> sha256(convert_to(payload::text, 'UTF8')) then
      raise exception 'mutation_conflict' using errcode = 'PT409';
    end if;
    return prior.result;
  end if;

  if sale_id is not null then
    existing := pricing_private.read_editable_sale(owner, sale_id, expected_revision, accepted_at);
  end if;
  if action <> 'stop' then
    if state_revision::text is distinct from expected_pricing_revision then
      raise exception 'pricing_revision_changed' using errcode = 'PT409';
    end if;
    proposed := pricing_private.propose_sale(owner, normalized, existing, accepted_at);
  end if;

  if action = 'create' then
    insert into pricing_private.sale_rules (
      owner_id, name, product_id, category, percentage, starts_at, ends_at,
      created_at, updated_at, created_by, updated_by
    ) values (
      owner, proposed.name, proposed.product_id, proposed.category, proposed.percentage,
      proposed.starts_at, proposed.ends_at, accepted_at, accepted_at, actor_id, actor_id
    ) returning * into saved;
  elsif action = 'update' then
    update pricing_private.sale_rules s set
      name = proposed.name, product_id = proposed.product_id, category = proposed.category,
      percentage = proposed.percentage, starts_at = proposed.starts_at, ends_at = proposed.ends_at,
      revision = proposed.revision, updated_at = accepted_at, updated_by = actor_id
    where s.id = existing.id returning * into saved;

    delete from pricing_private.sale_rule_exclusions x where x.sale_id = saved.id;
  else
    update pricing_private.sale_rules s set stopped_at = accepted_at,
      revision = s.revision + 1, updated_at = accepted_at, updated_by = actor_id
    where s.id = existing.id returning * into saved;
  end if;

  if action <> 'stop' then
    insert into pricing_private.sale_rule_exclusions(sale_id, product_id)
      select saved.id, elem.id::uuid
      from jsonb_array_elements_text(normalized -> 'excludedProductIds') as elem(id);
  end if;

  update pricing_private.pricing_state set revision = state_revision + 1 where singleton;
  result := pricing_private.sale_record(saved, accepted_at);
  insert into pricing_private.sale_mutations(
    actor_id, mutation_id, owner_id, sale_id, action, request, result, created_at
  ) values ($1, $2, owner, saved.id, $3, payload, result, accepted_at);
  return result;
end;
$function$;

create function public.apply_inventory_sale_mutation(
  p_actor_id uuid, p_mutation_id uuid, p_action text, p_sale_id uuid default null,
  p_expected_revision integer default null, p_expected_pricing_revision text default null,
  p_draft jsonb default null
)
returns jsonb language sql volatile security definer set search_path = ''
as $function$
  select pricing_private.apply_sale_mutation($1, $2, $3, $4, $5, $6, $7);
$function$;

create function public.read_inventory_sale_mutation(p_actor_id uuid, p_mutation_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $function$
  select m.result from pricing_private.sale_mutations m
  where m.owner_id = public._single_store_compat_owner() and m.actor_id = $1 and m.mutation_id = $2;
$function$;

create function public.list_inventory_sales(
  p_status text default 'all', p_page integer default 1, p_limit integer default 25
)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC'
as $function$
declare
  owner uuid;
  observed_at timestamptz := statement_timestamp();
begin
  if coalesce(p_status not in ('all','scheduled','active','ended','stopped'), true)
    or coalesce(p_page < 1, true) or coalesce(p_limit not between 1 and 100, true) then
    raise exception 'Invalid sale history query' using errcode = '22023';
  end if;
  owner := public._single_store_compat_owner();

  return (
    with matching as materialized (
      select s as sale, s.id, s.created_at,
        case pricing_private.sale_status(s, observed_at)
          when 'active' then 0 when 'scheduled' then 1 else 2 end as priority
      from pricing_private.sale_rules s
      where s.owner_id = owner
        and (p_status = 'all' or pricing_private.sale_status(s, observed_at) = p_status)
    ), paged as (
      select * from matching order by priority, created_at desc, id
      offset ((p_page - 1::bigint) * p_limit) limit p_limit
    )
    select jsonb_build_object(
      'total', (select count(*) from matching),
      'sales', coalesce(jsonb_agg(
        pricing_private.sale_record(sale, observed_at) || jsonb_build_object(
          'createdBy', (sale).created_by, 'updatedBy', (sale).updated_by, 'updatedAt', (sale).updated_at
        ) order by priority, created_at desc, id
      ), '[]'::jsonb)
    ) from paged
  );
end;
$function$;

create function public.preview_inventory_sale(
  p_draft jsonb, p_page integer default 1, p_limit integer default 25,
  p_sale_id uuid default null, p_expected_revision integer default null
)
returns jsonb language plpgsql stable security definer set search_path = '' set timezone = 'UTC'
as $function$
declare
  owner uuid;
  observed_at timestamptz := statement_timestamp();
  evaluated_at timestamptz;
  normalized jsonb;
  existing pricing_private.sale_rules;
  proposed pricing_private.sale_rules;
  exclusions uuid[];
begin
  if coalesce(p_page < 1, true) or coalesce(p_limit not between 1 and 100, true)
    or ((p_sale_id is null) <> (p_expected_revision is null))
    or p_expected_revision < 1 then
    raise exception 'Invalid sale preview query' using errcode = '22023';
  end if;
  owner := public._single_store_compat_owner();
  normalized := pricing_private.normalize_sale_draft(p_draft);
  if p_sale_id is not null then
    existing := pricing_private.read_editable_sale(owner, p_sale_id, p_expected_revision, observed_at);
  end if;
  proposed := pricing_private.propose_sale(owner, normalized, existing, observed_at);
  proposed.id := coalesce(existing.id, '00000000-0000-0000-0000-000000000000'::uuid);
  evaluated_at := greatest(observed_at, proposed.starts_at);
  exclusions := array(select id::uuid from jsonb_array_elements_text(normalized -> 'excludedProductIds') as elem(id));

  return (
    with members as materialized (
      select p.id, p.name, p.id = any(exclusions) as excluded,
        p.is_active and p.archived_at is null and p.go_live_at <= evaluated_at
          and not p.is_out_of_stock as available
      from public.products p
      where p.tenant_id = owner and (p.id = proposed.product_id or p.category = proposed.category)
    ), variants as materialized (
      select v.id, v.product_id, v.stock
      from public.product_variants v join members m on m.id = v.product_id
      where v.tenant_id = owner
    ), paged as materialized (
      select * from members order by name, id
      offset ((p_page - 1::bigint) * p_limit) limit p_limit
    ), selection as (
      select array(select v.id from variants v join paged p on p.id = v.product_id) as detail_ids
    ), overlay as materialized (
      select pricing_private.resolve_prices_with_proposal(
        owner, array(select id from variants), evaluated_at, proposed, exclusions, detail_ids
      ) batch from selection
    ), baseline as materialized (
      select pricing_private.resolve_prices(owner, detail_ids, evaluated_at) batch from selection
    ), after_by_product as (
      select (row ->> 'productId')::uuid as id, jsonb_agg(row order by row ->> 'variantId') as prices
      from overlay cross join lateral jsonb_array_elements(batch -> 'prices') as priced(row)

      group by row ->> 'productId'
    ), before_by_product as (
      select (row ->> 'productId')::uuid as id, jsonb_agg(row order by row ->> 'variantId') as prices
      from baseline cross join lateral jsonb_array_elements(batch -> 'prices') as priced(row)
      group by row ->> 'productId'
    )
    select jsonb_build_object(
      'pricingRevision', batch -> 'pricingRevision',
      'evaluatedAt', evaluated_at, 'page', p_page, 'limit', p_limit,
      'total', (select count(*) from members),
      'membershipProductCount', (select count(*) from members),
      'purchasableProductCount', (
        select count(distinct m.id) from members m join variants v on v.product_id = m.id
        where m.available and v.stock > 0
      ),
      'excludedProductCount', (select count(*) from members where excluded),
      'discountedVariantCount', batch -> 'proposalAppliedVariantCount',
      'betterSaleVariantCount', batch -> 'proposalBeatenVariantCount',
      'products', coalesce((
        select jsonb_agg(jsonb_build_object(
          'productId', p.id, 'name', p.name, 'excluded', p.excluded,
          'before', coalesce(b.prices, '[]'::jsonb), 'after', coalesce(a.prices, '[]'::jsonb)
        ) order by p.name, p.id)
        from paged p left join before_by_product b using (id) left join after_by_product a using (id)
      ), '[]'::jsonb)
    ) from overlay
  );
end;
$function$;

revoke all on all functions in schema pricing_private from public, anon, authenticated, service_role;

revoke all on function public.apply_inventory_sale_mutation(uuid, uuid, text, uuid, integer, text, jsonb),
  public.read_inventory_sale_mutation(uuid, uuid), public.list_inventory_sales(text, integer, integer),
  public.preview_inventory_sale(jsonb, integer, integer, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.apply_inventory_sale_mutation(uuid, uuid, text, uuid, integer, text, jsonb),
  public.read_inventory_sale_mutation(uuid, uuid), public.list_inventory_sales(text, integer, integer),
  public.preview_inventory_sale(jsonb, integer, integer, uuid, integer) to service_role;
commit;
