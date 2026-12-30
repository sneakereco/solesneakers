begin;
create table admin_shipping_private.maintenance (
 singleton boolean primary key default true check(singleton),
 last_run_day date
);
insert into admin_shipping_private.maintenance(singleton) values(true);
revoke all on admin_shipping_private.maintenance from public,anon,authenticated;
grant all on admin_shipping_private.maintenance to service_role;
create function public.prune_admin_shipping_diagnostics(p_limit integer default 500)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare remaining integer:=greatest(0,least(coalesce(p_limit,500),500));
 removed_diagnostics integer:=0; attempts integer:=0; quotes integer:=0; last_day date;
 today date:=(clock_timestamp() at time zone 'UTC')::date;
begin
 select last_run_day into last_day from admin_shipping_private.maintenance where singleton=true for update;
 if last_day=today or remaining=0 then return jsonb_build_object('diagnostics',0,'failedAttempts',0,'quotes',0); end if;
 delete from public.admin_shipping_diagnostics where id in(
   select id from public.admin_shipping_diagnostics where created_at<now()-interval '30 days' order by created_at,id limit remaining);
 get diagnostics removed_diagnostics=row_count; remaining:=remaining-removed_diagnostics;
 delete from public.admin_shipping_label_attempts where id in(
   select id from public.admin_shipping_label_attempts where state='failed' and updated_at<now()-interval '30 days' order by updated_at,id limit remaining);
 get diagnostics attempts=row_count; remaining:=remaining-attempts;
 delete from public.admin_shipping_quotes where id in(
   select q.id from public.admin_shipping_quotes q where q.expires_at<now()-interval '24 hours'
     and not exists(select 1 from public.admin_shipping_label_attempts a where a.quote_id=q.id)
   order by q.expires_at,q.id limit remaining);
 get diagnostics quotes=row_count;
 update admin_shipping_private.maintenance set last_run_day=today where singleton=true;
 return jsonb_build_object('diagnostics',removed_diagnostics,'failedAttempts',attempts,'quotes',quotes);
end;
$$;
revoke all on function public.prune_admin_shipping_diagnostics(integer) from public,anon,authenticated;
grant execute on function public.prune_admin_shipping_diagnostics(integer) to service_role;
commit;
