begin;
set local lock_timeout = '5s';

create function public.set_inventory_sales_enabled(p_enabled boolean, p_expected_revision bigint)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  current_revision bigint;
begin
  if p_enabled is null or p_expected_revision is null or p_expected_revision < 1 then
    raise exception 'Invalid inventory sales configuration' using errcode = '22023';
  end if;

  -- Sale writers take this same exclusive guard; reservations hold it for share.
  select revision into strict current_revision
    from pricing_private.pricing_state where singleton for update;
  if current_revision <> p_expected_revision then
    raise exception 'pricing_revision_changed' using errcode = 'PT409';
  end if;
  update pricing_private.pricing_state
     set sales_enabled = p_enabled, revision = current_revision + 1
   where singleton returning revision into current_revision;
  return jsonb_build_object('salesEnabled', p_enabled, 'pricingRevision', current_revision::text);
end;
$$;

revoke all on function public.set_inventory_sales_enabled(boolean,bigint)
  from public, anon, authenticated;
grant execute on function public.set_inventory_sales_enabled(boolean,bigint) to service_role;
commit;
