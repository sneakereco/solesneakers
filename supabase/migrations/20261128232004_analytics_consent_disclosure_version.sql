alter table public.analytics_consent_receipts
  add column consent_version smallint not null default 1,
  add column current_accepted_at timestamptz,
  add constraint analytics_receipt_disclosure_acceptance check (
    (consent_version = 1 and current_accepted_at is null)
    or (consent_version >= 2 and current_accepted_at is not null and current_accepted_at >= granted_at)
  );

comment on column public.analytics_consent_receipts.consent_version is
  'Explicit disclosure version. Inserts from older deployments retain the version 1 default.';
comment on column public.analytics_consent_receipts.current_accepted_at is
  'Explicit acceptance of the stored disclosure since version 2. granted_at retains the original receipt time.';

create function public.analytics_accept_current_consent(
  p_dataset_id text,
  p_consent_version integer,
  p_prior_receipt_id uuid default null
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  prior_version integer;
  new_receipt_id uuid;
begin
  if p_consent_version is distinct from 2 then
    raise exception 'Unsupported analytics consent version' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.analytics_datasets d
    where d.dataset_id = p_dataset_id and d.activated_at <= clock_timestamp()
      and ((d.dataset_id = 'sole-staging' and d.environment = 'staging')
        or (d.dataset_id = 'sole-production' and d.environment = 'production'))
  ) then
    raise exception 'Analytics dataset unavailable' using errcode = '22023';
  end if;

  -- Serialize against withdrawal and leave an existing current receipt unchanged.
  select c.consent_version into prior_version
  from public.analytics_consent_receipts c
  where c.dataset_id = p_dataset_id and c.receipt_id = p_prior_receipt_id and c.revoked_at is null
  for update;
  if found then
    if prior_version = 1 then
      update public.analytics_consent_receipts
      set consent_version = p_consent_version, current_accepted_at = clock_timestamp()
      where dataset_id = p_dataset_id and receipt_id = p_prior_receipt_id;
    elsif prior_version <> p_consent_version then
      raise exception 'Cannot replace a newer analytics consent version' using errcode = '22023';
    end if;
    return p_prior_receipt_id;
  end if;

  insert into public.analytics_consent_receipts(dataset_id,consent_version,current_accepted_at)
  values (p_dataset_id,p_consent_version,clock_timestamp())
  returning receipt_id into new_receipt_id;
  return new_receipt_id;
end;
$$;

revoke all on function public.analytics_accept_current_consent(text,integer,uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.analytics_accept_current_consent(text,integer,uuid) to service_role;
