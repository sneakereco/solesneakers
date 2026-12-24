-- All evidence stays outside the Data API schemas. Only the service may read
-- directly. Mutations must pass through the bounded functions below.
create schema checkout_diagnostics;
revoke all on schema checkout_diagnostics from public, anon, authenticated, service_role;
grant usage on schema checkout_diagnostics to service_role;

create table checkout_diagnostics.budgets (
  lane text primary key check (lane in ('browser', 'timing', 'submission')),
  window_start timestamptz not null default '-infinity',
  writes integer not null default 0 check (writes >= 0),
  retained integer not null default 0 check (retained >= 0)
);
insert into checkout_diagnostics.budgets(lane) values ('browser'), ('timing'), ('submission');

create table checkout_diagnostics.events (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default clock_timestamp(),
  lane text not null references checkout_diagnostics.budgets(lane),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and octet_length(payload::text) <= 1536)
);
create index checkout_diagnostic_expiry on checkout_diagnostics.events(created_at, id);
create index checkout_diagnostic_interaction on checkout_diagnostics.events
  (lower(payload->>'interactionId')) where lane = 'browser';

create table checkout_diagnostics.maintenance (
  singleton boolean primary key default true check (singleton),
  last_seen_at timestamptz,
  completed_day date,
  last_deleted integer not null default 0
);
insert into checkout_diagnostics.maintenance default values;

alter table checkout_diagnostics.events enable row level security;
alter table checkout_diagnostics.budgets enable row level security;
alter table checkout_diagnostics.maintenance enable row level security;
revoke all on all tables in schema checkout_diagnostics from public, anon, authenticated, service_role;
revoke all on all sequences in schema checkout_diagnostics from public, anon, authenticated, service_role;
grant select on checkout_diagnostics.events, checkout_diagnostics.maintenance to service_role;

-- Mirror the strict browser and server contracts. Do not accept open-ended
-- strings, nested data, JSON nulls, or authority fields on browser events.
create function checkout_diagnostics.valid_event(e jsonb) returns boolean
language plpgsql immutable security invoker set search_path = '' as $$
declare
  kind text := e->>'kind';
  required text[] := array['kind','requestId','latencyMs','environment','phase','outcome'];
  optional text[] := array['release'];
  k text;
  v jsonb;
  s text;
begin
  if e is null or jsonb_typeof(e) <> 'object' or octet_length(e::text) > 1536 then return false; end if;
  if kind = 'browser' then
    required := required || array['interactionId','paymentMethod','browserFamily','browserContainer'];
    optional := optional || array['sdkStage','errorCode','errorType','secureContext',
      'applePaySessionAvailable','topLevel','userActivation','addressResult','addressAction'];
    if e->>'phase' not in ('load','create','attach','identity','review','tokenize','submission')
      or e->>'outcome' not in ('observed','delayed','timed_out','retired','completed','failed','canceled','review')
      or (e->>'phase' in ('load','create','attach') and e->>'outcome' = 'observed') then return false; end if;
  elsif kind = 'submission' then
    required := required || array['paymentMethod','status','browserFamily','browserContainer'];
    optional := optional || array['orderId','attemptId','addressResult'];
    if e->>'phase' not in ('verification','prepare','permit','payment')
      or e->>'outcome' not in ('not_submitted','unknown','pending','succeeded','declined','canceled','denied') then return false; end if;
  elsif kind = 'phase' then
    required := required || array['status'];
    if e->>'phase' not in ('verification','prepare','permit','payment')
      or e->>'outcome' not in ('completed','failed','denied') then return false; end if;
  elsif kind = 'dependency' then
    required := required || array['dependency'];
    if e->>'phase' not in ('prepare','permit','payment')
      or e->>'outcome' not in ('completed','failed') then return false; end if;
  else return false;
  end if;
  if not (e ?& required) or e - (required || optional) <> '{}'::jsonb then return false; end if;

  for k,v in select * from jsonb_each(e) loop
    s := e->>k;
    if k in ('latencyMs','status') then
      if jsonb_typeof(v) <> 'number' or s !~ '^[0-9]{1,8}$' then return false; end if;
      if (k = 'latencyMs' and s::int > 86400000) or (k = 'status' and s::int not between 100 and 599) then return false; end if;
    elsif k in ('secureContext','applePaySessionAvailable','topLevel','userActivation') then
      if jsonb_typeof(v) <> 'boolean' then return false; end if;
    elsif jsonb_typeof(v) <> 'string' or not (case
      when k in ('kind','phase','outcome') then true -- checked by kind above
      when k in ('interactionId','orderId','attemptId','requestId') then
        s ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      when k = 'environment' then s in ('production','preview','development','unknown')
      when k = 'release' then s ~* '^[0-9a-f]{40}$'
      when k = 'dependency' then s in ('provider','database')
      when k = 'browserFamily' then s in ('safari','chromium','firefox','other')
      when k = 'browserContainer' then s in ('instagram','unidentified')
      when k = 'paymentMethod' then s in ('card','afterpay','applePay','cashAppPay')
      when k = 'addressResult' then s in ('valid','invalid','suggestion','unavailable')
      when k = 'addressAction' then s in ('shown','corrected','accepted_suggestion','kept_entered','canceled')
      when k = 'sdkStage' then s in ('payment_request','shipping_events','initialize','cleanup','tokenize')
      when k = 'errorCode' then s in (
        'unclassified',
        'timeout',
        'aborted',
        'network_unavailable',
        'catalog_range_invalid',
        'auth_session_rejected',
        'auth_unavailable',
        'database_unique_conflict',
        'database_reference_conflict',
        'database_check_conflict',
        'database_serialization',
        'database_deadlock',
        'database_capacity',
        'database_timeout',
        'database_unavailable',
        'checkout_provider_busy',
        'checkout_provider_lease_elapsed',
        'checkout_protection_unavailable',
        'checkout_inventory_unavailable',
        'checkout_resume_inconsistent',
        'checkout_retry_qualification_unavailable',
        'square_configuration_invalid',
        'square_merchant_configuration_invalid',
        'square_browser_unsupported',
        'square_method_unsupported',
        'square_feature_disabled',
        'square_payment_request_invalid',
        'square_event_callback_failed',
        'square_method_destroyed',
        'square_sdk_unexpected',
        'square_insecure_context',
        'browser_security_restriction',
        'browser_invalid_access',
        'square_tokenization_failed',
        'terminal_attempt_outcome',
        'invalid_verified_payment',
        'missing_recovery_attempt',
        'square_checkout_order_not_cancelable',
        'analytics_configuration_unavailable',
        'analytics_dataset_unavailable',
        'analytics_claim_unavailable')
      when k = 'errorType' then s in (
        'Error',
        'TypeError',
        'RangeError',
        'TimeoutError',
        'AbortError',
        'SquareError',
        'ZodError',
        'BrowserNotSupportedError',
        'PaymentMethodUnsupportedError',
        'FeatureDisabledError',
        'InvalidPaymentRequestError',
        'InvalidPaymentRequestUpdateError',
        'InvalidConfigurationValueError',
        'InvalidEventListenerCallbackError',
        'PaymentMethodAlreadyDestroyedError',
        'UnexpectedError',
        'WebSdkEmbedError',
        'SecurityError',
        'InvalidAccessError',
        'TokenizationError',
        'unknown')
      else false end) then return false;
    end if;
  end loop;
  return true;
end $$;

create function checkout_diagnostics.record_event(p_event jsonb) returns boolean
language plpgsql security definer set search_path = '' set lock_timeout = '200ms' as $$
declare
  target text;
  budget checkout_diagnostics.budgets%rowtype;
  bucket timestamptz;
begin
  if checkout_diagnostics.valid_event(p_event) is not true then return false; end if;
  target := case p_event->>'kind' when 'browser' then 'browser' when 'submission' then 'submission' else 'timing' end;
  -- Serialize admissions in each lane. Floods cannot spend another lane's
  -- financial capacity, and rejections do not write a quota or event row.
  select * into strict budget from checkout_diagnostics.budgets where lane = target for update;
  bucket := date_trunc('minute', clock_timestamp());
  if budget.window_start <> bucket then budget.writes := 0; end if;
  if budget.writes >= (case target when 'browser' then 240 when 'submission' then 120 else 600 end)
    or budget.retained >= (case target when 'browser' then 80000 when 'submission' then 40000 else 120000 end)
    then return false; end if;
  if target = 'browser' and exists (
    select 1 from checkout_diagnostics.events
    where lane = 'browser' and lower(payload->>'interactionId') = lower(p_event->>'interactionId')
    offset 11 limit 1
  ) then return false; end if;
  update checkout_diagnostics.budgets set window_start = bucket, writes = budget.writes + 1,
    retained = budget.retained + 1 where lane = target;
  insert into checkout_diagnostics.events(lane,payload) values (target,p_event);
  return true;
end $$;

create function checkout_diagnostics.maintain_events() returns text
language plpgsql security definer set search_path = '' set lock_timeout = '300ms' as $$
declare
  today date := (clock_timestamp() at time zone 'UTC')::date;
  cutoff timestamptz := clock_timestamp() - interval '168 hours';
  deleted integer;
  backlog boolean;
begin
  perform 1 from checkout_diagnostics.maintenance
    where completed_day is distinct from today for update;
  if not found then return 'skipped'; end if;
  with expired as (
    select id from checkout_diagnostics.events where created_at < cutoff order by created_at,id limit 1000
  ), removed as (
    delete from checkout_diagnostics.events e using expired x where e.id=x.id returning e.lane
  ), totals as (
    select lane,count(*)::integer as n from removed group by lane
  ), adjusted as (
    update checkout_diagnostics.budgets b set retained=b.retained-t.n
      from totals t where b.lane=t.lane returning t.n
  ) select coalesce(sum(n),0) into deleted from adjusted;
  select exists(select 1 from checkout_diagnostics.events where created_at < cutoff) into backlog;
  update checkout_diagnostics.maintenance set last_seen_at=clock_timestamp(),
    last_deleted=deleted,completed_day=case when backlog then completed_day else today end;
  return case when backlog then 'backlog' else 'complete' end;
end $$;

create function public.record_checkout_diagnostic_event(p_event jsonb) returns boolean
language sql security invoker set search_path = '' as $$
  select checkout_diagnostics.record_event(p_event);
$$;
create function public.maintain_checkout_diagnostic_events() returns text
language sql security invoker set search_path = '' as $$
  select checkout_diagnostics.maintain_events();
$$;
revoke all on all functions in schema checkout_diagnostics from public, anon, authenticated, service_role;
revoke all on function public.record_checkout_diagnostic_event(jsonb), public.maintain_checkout_diagnostic_events()
  from public, anon, authenticated, service_role;
grant execute on function checkout_diagnostics.record_event(jsonb), checkout_diagnostics.maintain_events(),
  public.record_checkout_diagnostic_event(jsonb), public.maintain_checkout_diagnostic_events() to service_role;
