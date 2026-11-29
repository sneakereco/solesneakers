-- Run against the owned analytics fixture. Every test row is rolled back.
begin;

insert into public.analytics_datasets(dataset_id, environment, activated_at)
values ('purchase-outbox-retirement-test', 'staging', '2024-01-01Z');

do $$
declare
  ds constant text := 'purchase-outbox-retirement-test';
  at_time constant text := '2024-01-02T00:00:00Z';
  inventory_id uuid := gen_random_uuid();
  order_id uuid := gen_random_uuid();
  inventory jsonb;
  old_inventory jsonb;
  purchase jsonb;
  finance_id uuid;
  legacy_id uuid;
  purchase_id uuid;
  packet jsonb;
begin
  inventory := jsonb_build_object(
    'datasetId', ds, 'factId', 'inventory:' || inventory_id,
    'revision', 1, 'kind', 'inventory', 'effectiveAt', at_time, 'recordedAt', at_time,
    'currency', 'USD', 'buyerKey', null, 'orderId', null,
    'payload', jsonb_build_object('productId', gen_random_uuid(),
      'variantId', inventory_id, 'availableUnits', 1)
  );
  finance_id := public.analytics_append_fact(inventory);
  if finance_id is null or public.analytics_append_fact(inventory) is distinct from finance_id
    or not exists (select from public.analytics_fact_versions
      where dataset_id = ds and fact_id = inventory->>'factId' and fact = inventory) then
    raise exception 'new finance fact did not append or return a stable UUID';
  end if;
  if exists (select from public.analytics_publication_outbox where dataset_id = ds) then
    raise exception 'new finance-only fact created an outbox row';
  end if;

  old_inventory := inventory || jsonb_build_object('revision', 2);
  -- Seed the same ledger row and random outbox UUID the previous release wrote.
  insert into public.analytics_fact_versions(dataset_id, fact_id, revision, kind, effective_at, recorded_at, fact)
  values (ds, old_inventory->>'factId', 2, 'inventory', at_time::timestamptz, at_time::timestamptz, old_inventory);
  insert into public.analytics_publication_outbox(dataset_id, fact_id, revision)
  values (ds, old_inventory->>'factId', 2) returning id into legacy_id;
  if public.analytics_append_fact(old_inventory) is distinct from legacy_id then
    raise exception 'existing finance outbox UUID changed on exact replay';
  end if;
  begin
    perform public.analytics_append_fact(inventory || jsonb_build_object('recordedAt', '2024-01-03T00:00:00Z'));
    raise exception 'conflicting replay was accepted';
  exception when unique_violation then null;
  end;
  begin
    perform public.analytics_append_fact(inventory || jsonb_build_object('payload', '{}'::jsonb));
    raise exception 'invalid payload was accepted';
  exception when check_violation then null;
  end;

  purchase := jsonb_build_object(
    'datasetId', ds, 'factId', 'order:' || order_id,
    'revision', 1, 'kind', 'order', 'effectiveAt', at_time, 'recordedAt', at_time,
    'currency', 'USD', 'buyerKey', null, 'orderId', order_id,
    'payload', jsonb_build_object('grossMerchandiseCents', 100, 'discountCents', 0,
      'merchandiseCents', 100, 'shippingCents', 0, 'taxCents', 0, 'totalCollectedCents', 100,
      'paymentMethod', 'card', 'fulfillment', 'ship', 'status', 'paid')
  );
  begin
    perform public.analytics_append_fact(purchase);
    raise exception 'simulate rollback' using errcode = 'P0002';
  exception when no_data_found then null;
  end;
  if exists (select from public.analytics_fact_versions where dataset_id = ds and kind = 'order')
    or (select count(*) from public.analytics_publication_outbox where dataset_id = ds) <> 1 then
    raise exception 'rollback leaked a purchase fact or queue row';
  end if;
  purchase_id := public.analytics_append_fact(purchase);
  if purchase_id = finance_id or purchase_id = legacy_id
    or public.analytics_append_fact(purchase) is distinct from purchase_id then
    raise exception 'purchase append returned an incorrect or unstable UUID';
  end if;
  if public.analytics_append_fact(purchase || '{"revision":2}'::jsonb) = purchase_id
    or (select count(*) from public.analytics_publication_outbox where dataset_id = ds) <> 2 then
    raise exception 'a late revision or replay changed purchase queue cardinality';
  end if;

  packet := public.analytics_claim_purchase_batch(ds, 2, 30);
  if jsonb_array_length(packet->'jobs') <> 1
    or (packet#>>'{jobs,0,publication_id}')::uuid is distinct from purchase_id then
    raise exception 'the initial purchase did not receive exactly one stable lease';
  end if;
  if not public.analytics_complete_publication(ds, purchase_id, (packet#>>'{jobs,0,lease_token}')::uuid)
    or (select status from public.analytics_publication_outbox where id = legacy_id) <> 'pending' then
    raise exception 'purchase completion or historical finance queue preservation failed';
  end if;
  if has_function_privilege('anon', 'public.analytics_append_fact(jsonb)', 'execute')
    or has_function_privilege('authenticated', 'public.analytics_append_fact(jsonb)', 'execute')
    or not has_function_privilege('service_role', 'public.analytics_append_fact(jsonb)', 'execute') then
    raise exception 'append requires service-only ACLs';
  end if;
end;
$$;

select 'PASS commerce-only append, exact replay, historical UUID, atomic purchase queue, and ACLs';

rollback;
