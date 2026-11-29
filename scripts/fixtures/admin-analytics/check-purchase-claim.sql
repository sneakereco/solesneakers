begin;

insert into public.analytics_datasets(dataset_id, environment, activated_at)
values ('purchase-claim-test', 'staging', '2024-01-01Z'),
  ('purchase-claim-other', 'production', '2024-01-01Z');

-- Earlier timestamps ensure a legacy FIFO claim selects this backlog first.
insert into public.analytics_fact_versions(dataset_id, fact_id, revision, kind, effective_at, recorded_at, fact)
select 'purchase-claim-test', 'inventory:' || gen_random_uuid(), 1, 'inventory', now(), now(), '{}'
from generate_series(1, 1000);
insert into public.analytics_publication_outbox(dataset_id, fact_id, revision, next_attempt_at)
select dataset_id, fact_id, revision, now() - interval '2 days'
from public.analytics_fact_versions where dataset_id = 'purchase-claim-test';

do $$
declare
  purchase_id uuid;
  other_id uuid;
  packet jsonb;
  original_lease uuid;
  retry_lease uuid;
  candidate jsonb;
  at_time text := '2024-01-02T00:00:00Z';
  order_id uuid := gen_random_uuid();
begin
  if has_function_privilege('anon', 'public.analytics_claim_purchase_batch(text,integer,integer)', 'execute')
    or has_function_privilege('authenticated', 'public.analytics_claim_purchase_batch(text,integer,integer)', 'execute')
    or not has_function_privilege('service_role', 'public.analytics_claim_purchase_batch(text,integer,integer)', 'execute') then
    raise exception 'purchase claim does not have service-only ACL';
  end if;
  begin
    perform public.analytics_claim_purchase_batch('purchase-claim-test', 0, 30);
    raise exception 'invalid claim limit accepted';
  exception when invalid_parameter_value then null;
  end;
  packet := public.analytics_claim_purchase_batch('purchase-claim-test', 1, 30);
  if packet <> '{"exhausted":0,"jobs":[]}' then
    raise exception 'finance-only backlog produced a purchase lease: %', packet;
  end if;
  candidate := jsonb_build_object(
    'datasetId', 'purchase-claim-test', 'factId', 'order:' || order_id,
    'revision', 1, 'kind', 'order', 'effectiveAt', at_time, 'recordedAt', at_time,
    'currency', 'USD', 'buyerKey', null, 'orderId', order_id,
    'payload', jsonb_build_object('grossMerchandiseCents', 100, 'discountCents', 0,
      'merchandiseCents', 100, 'shippingCents', 0, 'taxCents', 0, 'totalCollectedCents', 100,
      'paymentMethod', 'card', 'fulfillment', 'ship', 'status', 'paid')
  );
  purchase_id := public.analytics_append_fact(candidate);
  if public.analytics_append_fact(candidate) is distinct from purchase_id then
    raise exception 'legacy append replay changed the publication ID';
  end if;
  perform public.analytics_append_fact(candidate || '{"revision":2}'::jsonb);
  other_id := public.analytics_append_fact(candidate || '{"datasetId":"purchase-claim-other"}'::jsonb);
  packet := public.analytics_claim_purchase_batch('purchase-claim-test', 1, 30);
  original_lease := (packet#>>'{jobs,0,lease_token}')::uuid;
  if jsonb_array_length(packet->'jobs') <> 1 or original_lease is null
    or (packet#>>'{jobs,0,publication_id}')::uuid is distinct from purchase_id
    or (packet#>>'{jobs,0,attempt}')::int <> 1 then
    raise exception 'first revision behind backlog not claimed';
  end if;
  if public.analytics_claim_purchase_batch('purchase-claim-test', 2, 30) <> '{"exhausted":0,"jobs":[]}' then
    raise exception 'active lease or later revision returned as a new claim';
  end if;
  if (select status from public.analytics_publication_outbox where id = other_id) <> 'pending' then
    raise exception 'claim mutated a different dataset';
  end if;
  if not public.analytics_fail_publication('purchase-claim-test', purchase_id, original_lease, 'network', false, 0) then
    raise exception 'purchase retry could not be scheduled';
  end if;
  update public.analytics_publication_outbox set next_attempt_at = now() where id = purchase_id;
  packet := public.analytics_claim_purchase_batch('purchase-claim-test', 1, 30);
  retry_lease := (packet#>>'{jobs,0,lease_token}')::uuid;
  if retry_lease is null or retry_lease = original_lease
    or (packet#>>'{jobs,0,publication_id}')::uuid is distinct from purchase_id
    or (packet#>>'{jobs,0,attempt}')::int <> 2
    or public.analytics_complete_publication('purchase-claim-test', purchase_id, original_lease) then
    raise exception 'retry did not preserve stable ID and fence stale lease tokens';
  end if;

  update public.analytics_publication_outbox set attempts = 8, lease_expires_at = now() - interval '1 minute'
  where id = purchase_id;
  packet := public.analytics_claim_purchase_batch('purchase-claim-test', 1, 30);
  if packet <> '{"exhausted":1,"jobs":[]}'
    or (select failure_category from public.analytics_publication_outbox where id = purchase_id) <> 'lease-exhausted' then
    raise exception 'exhausted purchase lease not accounted for';
  end if;
  if (select count(*) from public.analytics_publication_outbox
      where dataset_id = 'purchase-claim-test' and status = 'pending' and attempts = 0) <> 1001 then
    raise exception 'purchase claim touched excluded revisions or business queue rows';
  end if;
  packet := public.analytics_claim_batch('purchase-claim-test', 1, 30);
  if jsonb_array_length(packet->'jobs') <> 1
    or (packet#>'{jobs,0,fact}') is distinct from '{}'::jsonb then
    raise exception 'legacy claim did not pick finance backlog first';
  end if;
end;
$$;

select 'PASS purchase claim ACL, finance backlog exclusion, first revision, retries, fencing, exhaustion, and legacy compatibility';

rollback;
