-- Hosted PostgREST sessions enforce safe-update protection. Target the exact
-- singleton row so the maintenance RPC works with that protection enabled.
-- Preserve the applied migration, function privileges, bounded batches and
-- financial data; only the maintenance predicate changes.
create or replace function checkout_diagnostics.maintain_events() returns text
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
    last_deleted=deleted,completed_day=case when backlog then completed_day else today end
    where singleton = true;
  return case when backlog then 'backlog' else 'complete' end;
end $$;
