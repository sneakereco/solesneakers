begin;

insert into public.analytics_datasets(dataset_id,environment,activated_at,financial_source)
values ('sole-staging','staging','2024-01-01Z','warehouse');

set local role service_role;

do $$
declare
  legacy_receipt uuid;
  upgraded_receipt uuid;
  replacement_receipt uuid;
  original_granted_at timestamptz;
  accepted_at timestamptz;
  recorded_version integer;
  recorded_time timestamptz;
  linked_order constant uuid := '10000000-0000-4000-8000-00000000000b';
begin
  -- This is the complete legacy writer: the database must not grant replay.
  insert into public.analytics_consent_receipts(dataset_id)
  values ('sole-staging')
  returning receipt_id,granted_at,consent_version,current_accepted_at
  into legacy_receipt,original_granted_at,recorded_version,recorded_time;

  if recorded_version is distinct from 1 or recorded_time is not null then
    raise exception 'A legacy writer must issue version 1 only';
  end if;

  insert into public.analytics_order_context
    (dataset_id,order_id,line_snapshots,receipt_id,visitor_id,session_id,device)
  values ('sole-staging',linked_order,'[]',legacy_receipt,gen_random_uuid()::text,
    gen_random_uuid(),'desktop');

  begin
    perform public.analytics_accept_current_consent('sole-staging',1,legacy_receipt);
    raise exception 'Stale consent version was accepted';
  exception when invalid_parameter_value then
    null;
  end;

  upgraded_receipt := public.analytics_accept_current_consent('sole-staging',2,legacy_receipt);
  if upgraded_receipt is distinct from legacy_receipt then
    raise exception 'Explicit upgrade must keep the previous active receipt';
  end if;
  select consent_version,current_accepted_at into recorded_version,accepted_at
  from public.analytics_consent_receipts
  where dataset_id='sole-staging' and receipt_id=legacy_receipt
    and granted_at=original_granted_at and revoked_at is null;
  if recorded_version is distinct from 2 or accepted_at is null then
    raise exception 'Explicit upgrade must record the accepted version and time without changing the original grant';
  end if;

  perform pg_sleep(0.01);
  upgraded_receipt := public.analytics_accept_current_consent('sole-staging',2,legacy_receipt);
  select current_accepted_at into recorded_time from public.analytics_consent_receipts
  where dataset_id='sole-staging' and receipt_id=legacy_receipt;
  if upgraded_receipt is distinct from legacy_receipt or recorded_time is distinct from accepted_at then
    raise exception 'Current acceptance must be idempotent';
  end if;

  if not public.analytics_revoke_receipt('sole-staging',legacy_receipt) then
    raise exception 'Withdrawal must revoke the active receipt';
  end if;
  if not exists (
    select 1 from public.analytics_order_context o
    join public.analytics_consent_receipts c using (dataset_id,receipt_id)
    where o.dataset_id='sole-staging' and o.order_id=linked_order and c.revoked_at is not null
  ) then
    raise exception 'Withdrawal must revoke the receipt attached to earlier orders';
  end if;

  replacement_receipt := public.analytics_accept_current_consent('sole-staging',2,legacy_receipt);
  if replacement_receipt is null or replacement_receipt=legacy_receipt or not exists (
    select 1 from public.analytics_consent_receipts
    where dataset_id='sole-staging' and receipt_id=replacement_receipt
      and consent_version=2 and current_accepted_at is not null and revoked_at is null
  ) then
    raise exception 'Explicit reacceptance must leave the withdrawn receipt revoked';
  end if;

  if public.analytics_accept_current_consent('sole-staging',2) is null then
    raise exception 'Current acceptance must issue a receipt for a first-time visitor';
  end if;
end;
$$;

reset role;

do $$
begin
  if has_function_privilege('anon','public.analytics_accept_current_consent(text,integer,uuid)','execute')
    or has_function_privilege('authenticated','public.analytics_accept_current_consent(text,integer,uuid)','execute')
    or has_column_privilege('service_role','public.analytics_consent_receipts','consent_version','update') then
    raise exception 'Receipt upgrades must go through the service-only operation';
  end if;
end;
$$;

rollback;
