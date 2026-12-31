begin;
create table public.admin_shipping_notification_orders (
 notification_id uuid not null references public.checkout_notification_outbox(id) on delete restrict,
 order_id uuid not null references public.orders(id) on delete restrict,
 primary key(notification_id,order_id)
);
create index shipping_notification_order_audit on public.admin_shipping_notification_orders(order_id,notification_id);
alter table public.admin_shipping_notification_orders enable row level security;
revoke all on public.admin_shipping_notification_orders from public,anon,authenticated,service_role;
grant select,insert on public.admin_shipping_notification_orders to service_role;
create function admin_shipping_private.assert_notification_member()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if not exists(select 1 from public.checkout_notification_outbox n
   join public.admin_shipping_label_attempts a on a.order_id=n.order_id and a.state='succeeded'
   where n.id=new.notification_id and n.kind in ('label_created','shipping_update','delivery_confirmation')
    and a.mail_snapshot=n.payload->'shippingTogether' and a.mail_snapshot->'orderIds' ? new.order_id::text) then
  raise exception 'shipping_notification_membership_invalid' using errcode='22023'; end if;
 return new;
end;
$$;
create trigger assert_shipping_notification_member before insert on public.admin_shipping_notification_orders
 for each row execute function admin_shipping_private.assert_notification_member();
create function admin_shipping_private.capture_notification_members()
returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if new.payload ? 'shippingTogether' then
  insert into public.admin_shipping_notification_orders(notification_id,order_id)
   select new.id,value::uuid from jsonb_array_elements_text(new.payload->'shippingTogether'->'orderIds')
   on conflict(notification_id,order_id) do nothing;
 end if;
 return new;
end;
$$;
create trigger capture_shipping_notification_members after insert on public.checkout_notification_outbox
 for each row execute function admin_shipping_private.capture_notification_members();
create function public.insert_admin_shipping_guest_token(p_order_id uuid,p_recipient_email text,p_token_hash text,p_expires_at timestamptz)
returns boolean language plpgsql security invoker set search_path='' as $$
declare o public.orders;
begin
 if p_token_hash !~ '^[0-9a-f]{64}$' or p_expires_at<=now() or p_expires_at>now()+interval '31 days' then
  raise exception 'shipping_guest_token_invalid' using errcode='22023'; end if;
 select * into o from public.orders where id=p_order_id for update;
 if not found or o.user_id is not null or nullif(lower(trim(o.guest_email)),'') is null
  or lower(trim(o.guest_email)) is distinct from lower(trim(p_recipient_email)) then return false; end if;
 insert into public.order_access_tokens(order_id,token_hash,expires_at) values(o.id,p_token_hash,p_expires_at);
 return true;
end;
$$;
revoke all on function public.insert_admin_shipping_guest_token(uuid,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.insert_admin_shipping_guest_token(uuid,text,text,timestamptz) to service_role;
revoke all on all functions in schema admin_shipping_private from public,anon,authenticated;
grant execute on all functions in schema admin_shipping_private to service_role;
commit;
