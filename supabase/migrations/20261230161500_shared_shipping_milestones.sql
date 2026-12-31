begin;
alter table public.admin_shipping_label_attempts add column mail_snapshot jsonb;
alter table public.orders add column shipping_group_order_count integer not null default 1 check(shipping_group_order_count>=1);
create function admin_shipping_private.refresh_group_count()
returns trigger language plpgsql security invoker set search_path='' as $$
declare root uuid; roots uuid[];
begin
 roots:=array[coalesce(old.ships_with_order_id,old.id),coalesce(new.ships_with_order_id,new.id)];
 foreach root in array roots loop
  update public.orders set shipping_group_order_count=(
   select count(*) from public.orders where id=root or ships_with_order_id=root)
   where id=root or ships_with_order_id=root;
 end loop;
 return new;
end;
$$;
create trigger shipping_group_count after update of ships_with_order_id on public.orders
 for each row when(old.ships_with_order_id is distinct from new.ships_with_order_id)
 execute function admin_shipping_private.refresh_group_count();
update public.orders o set shipping_group_order_count=(
 select count(*) from public.orders m where m.id=coalesce(o.ships_with_order_id,o.id) or m.ships_with_order_id=coalesce(o.ships_with_order_id,o.id))
 where o.ships_with_order_id is not null or exists(select 1 from public.orders c where c.ships_with_order_id=o.id);

create function admin_shipping_private.queue_group_notification(p_attempt_id uuid,p_kind text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare a public.admin_shipping_label_attempts; queued integer; store uuid;
begin
 select * into strict a from public.admin_shipping_label_attempts where id=p_attempt_id and state='succeeded';
 if a.mail_snapshot is null or p_kind not in ('label_created','shipping_update','delivery_confirmation') then
  raise exception 'shipping_snapshot_missing' using errcode='22023'; end if;
 select tenant_id into strict store from public.orders where id=a.order_id;
 insert into public.checkout_notification_outbox(event_key,order_id,tenant_id,kind,payload)
  values('shipping:'||(a.mail_snapshot->>'transactionId')||':'||p_kind,a.order_id,store,p_kind,
    jsonb_build_object('trackingNumber',a.mail_snapshot->'trackingNumber','carrier',a.mail_snapshot->'carrier',
      'trackingUrl',a.mail_snapshot->'trackingUrl','shippingTogether',a.mail_snapshot))
  on conflict(event_key) do nothing;
 get diagnostics queued=row_count;
 return queued=1;
end;
$$;
create or replace function public.queue_label_created_notification()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 if current_setting('app.admin_shipping_finalize',true)='on' then return new; end if;
 if new.fulfillment='ship' and new.status='paid' and new.fulfillment_status='ready_to_ship'
  and nullif(new.label_url,'') is not null and nullif(new.tracking_number,'') is not null
  and (old.label_url is distinct from new.label_url or old.tracking_number is distinct from new.tracking_number) then
  insert into public.checkout_notification_outbox(event_key,order_id,tenant_id,kind,payload)
   values('label_created:'||new.id::text||':'||new.tracking_number,new.id,new.tenant_id,'label_created',
    jsonb_build_object('trackingNumber',new.tracking_number,'carrier',new.shipping_carrier,'trackingUrl',new.tracking_url))
   on conflict(event_key) do nothing;
 end if;
 return new;
end;
$$;
alter function public.finalize_admin_shipping_label_purchase(uuid,jsonb) set schema admin_shipping_private;
create function public.finalize_admin_shipping_label_purchase(p_attempt_id uuid,p_evidence jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.admin_shipping_label_attempts; q public.admin_shipping_quotes; result jsonb; ids uuid[]; store uuid; old_flag text;
begin
 select * into strict a from public.admin_shipping_label_attempts where id=p_attempt_id;
 select tenant_id into strict store from public.orders where id=a.order_id;
 perform pg_advisory_xact_lock(hashtextextended('admin-shipping:'||store::text,0));
 select * into strict q from public.admin_shipping_quotes where id=a.quote_id;
 select array_agg(value::uuid) into ids from jsonb_array_elements_text(q.context->'orderIds');
 perform 1 from public.orders where id=any(ids) order by id for update;
 select * into strict a from public.admin_shipping_label_attempts where id=p_attempt_id for update;
 if a.state='succeeded' and a.mail_snapshot is not null then
  return jsonb_build_object('attemptId',a.id,'state',a.state,'evidence',a.evidence); end if;
 if (select array_agg(id order by id) from unnest(ids) id) is distinct from
    (select array_agg(id order by id) from unnest(admin_shipping_private.member_ids(a.order_id)) id) then
  raise exception 'shipping_group_changed' using errcode='PT409'; end if;
 old_flag:=coalesce(current_setting('app.admin_shipping_finalize',true),'');
 perform set_config('app.admin_shipping_finalize','on',true);
 result:=admin_shipping_private.finalize_admin_shipping_label_purchase(p_attempt_id,p_evidence);
 p_evidence:=result->'evidence';
 update public.admin_shipping_label_attempts set mail_snapshot=jsonb_build_object(
  'primaryOrderId',a.order_id,'orderIds',q.context->'orderIds','recipientEmail',q.context->>'recipientEmail',
  'transactionId',p_evidence->>'transactionId','trackingNumber',p_evidence->>'trackingNumber',
  'carrier',p_evidence->'carrier','trackingUrl',p_evidence->'trackingUrl') where id=a.id;
 update public.orders set fulfillment_status='ready_to_ship',shipping_carrier=p_evidence->>'carrier',
  tracking_number=p_evidence->>'trackingNumber',tracking_url=p_evidence->>'trackingUrl',
  shipping_revision=shipping_revision+1,shipping_group_order_count=cardinality(ids)
  where id=any(ids) and id<>a.order_id;
 update public.orders set shipping_group_order_count=cardinality(ids) where id=a.order_id;
 perform admin_shipping_private.queue_group_notification(a.id,'label_created');
 perform set_config('app.admin_shipping_finalize',old_flag,true);
 return result;
end;
$$;
create function public.advance_admin_shipping_group(p_primary_order_id uuid,p_status text,p_actor_id uuid default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.admin_shipping_label_attempts; ids uuid[]; store uuid; kind text; queued boolean; target uuid;
begin
 if p_status not in ('shipped','delivered') or p_status is null then raise exception 'shipping_status_invalid' using errcode='22023'; end if;
 if p_actor_id is not null then perform admin_shipping_private.assert_actor(p_primary_order_id,p_actor_id); end if;
 select tenant_id into strict store from public.orders where id=p_primary_order_id;
 perform pg_advisory_xact_lock(hashtextextended('admin-shipping:'||store::text,0));
 select * into a from public.admin_shipping_label_attempts where order_id=p_primary_order_id and state='succeeded' and mail_snapshot is not null;
 if not found then raise exception 'shipping_label_not_finalized' using errcode='PT409'; end if;
 select array_agg(value::uuid) into ids from jsonb_array_elements_text(a.mail_snapshot->'orderIds');
 perform 1 from public.orders where id=any(ids) order by id for update;
 if p_status='shipped' and exists(select 1 from public.orders where id=any(ids) and fulfillment_status='delivered') then
  return jsonb_build_object('matched',true,'queued',false,'stale',true,'orderId',a.order_id); end if;
 update public.orders set fulfillment_status=p_status,shipped_at=coalesce(shipped_at,now())
  where id=any(ids) and fulfillment_status is distinct from p_status;
 foreach target in array ids loop
  insert into public.order_events(order_id,type,message,created_by)
   select target,p_status,case when p_status='delivered' then 'Package delivered.' else 'Package is in transit.' end,p_actor_id
   where not exists(select 1 from public.order_events where order_id=target and type=p_status);
 end loop;
 kind:=case when p_status='delivered' then 'delivery_confirmation' else 'shipping_update' end;
 queued:=admin_shipping_private.queue_group_notification(a.id,kind);
 return jsonb_build_object('matched',true,'queued',queued,'orderId',a.order_id);
end;
$$;
alter function public.write_staff_order_fulfillment(uuid,text,uuid,text,text) set schema admin_shipping_private;
create function public.write_staff_order_fulfillment(p_order_id uuid,p_action text,p_actor_id uuid,p_carrier text default null,p_tracking_number text default null)
returns setof public.orders language plpgsql security invoker set search_path='' as $$
declare root uuid; a public.admin_shipping_label_attempts; ids uuid[];
begin
 root:=admin_shipping_private.lock_group(p_order_id,p_actor_id);
 ids:=admin_shipping_private.member_ids(root);
 select * into a from public.admin_shipping_label_attempts where order_id=root and state='succeeded' and mail_snapshot is not null;
 if p_action='fulfill' and (cardinality(ids)>1 or found) then
  if a.id is null then raise exception 'shipping_label_not_finalized' using errcode='PT409'; end if;
  if (p_tracking_number is not null and p_tracking_number is distinct from a.mail_snapshot->>'trackingNumber')
   or (p_carrier is not null and nullif(a.mail_snapshot->>'carrier','') is not null and lower(p_carrier) is distinct from lower(a.mail_snapshot->>'carrier')) then
   raise exception 'shipping_tracking_mismatch' using errcode='22023'; end if;
  perform public.advance_admin_shipping_group(root,'shipped',p_actor_id);
  return query select * from public.orders where id=p_order_id;
 else
  return query select * from admin_shipping_private.write_staff_order_fulfillment(p_order_id,p_action,p_actor_id,p_carrier,p_tracking_number);
 end if;
end;
$$;
alter function public.record_shippo_tracking_update(text,text,text,text) set schema admin_shipping_private;
create function public.record_shippo_tracking_update(p_tracking_number text,p_status text,p_carrier text,p_tracking_url text)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare root uuid; matches integer; store uuid; stores integer; target uuid; captured_carrier text;
begin
 -- Take the same store lock as finalization before resolving ownership. A callback
 -- which precedes any visible order tracking is unmatched and requests replay.
 select count(distinct tenant_id),(array_agg(tenant_id))[1] into stores,store
  from public.orders where tracking_number=p_tracking_number and fulfillment='ship';
 if stores<>1 then return jsonb_build_object('matched',false,'ambiguous',stores>1); end if;
 perform pg_advisory_xact_lock(hashtextextended('admin-shipping:'||store::text,0));
 select count(*),(array_agg(order_id))[1] into matches,root from public.admin_shipping_label_attempts
  where state='succeeded' and mail_snapshot is not null and mail_snapshot->>'trackingNumber'=p_tracking_number;
 if matches=1 then
  select mail_snapshot->>'carrier' into captured_carrier from public.admin_shipping_label_attempts where order_id=root and state='succeeded';
  if nullif(p_carrier,'') is not null and nullif(captured_carrier,'') is not null and lower(p_carrier)<>lower(captured_carrier) then
   return jsonb_build_object('matched',false,'carrierMismatch',true); end if;
  return public.advance_admin_shipping_group(root,p_status,null);
 end if;
 if matches>1 then return jsonb_build_object('matched',false,'ambiguous',true); end if;
 select id into target from public.orders where tracking_number=p_tracking_number and fulfillment='ship' order by id limit 1 for update;
 if target is null or exists(select 1 from public.admin_shipping_label_attempts a join public.admin_shipping_quotes q on q.id=a.quote_id
   where a.state in ('submitting','unknown','purchased','succeeded') and (a.order_id=target or q.context->'orderIds' ? target::text)) then
  return jsonb_build_object('matched',false); end if;
 return admin_shipping_private.record_shippo_tracking_update(p_tracking_number,p_status,p_carrier,p_tracking_url);
end;
$$;
revoke all on all functions in schema admin_shipping_private from public,anon,authenticated;
grant execute on all functions in schema admin_shipping_private to service_role;
revoke all on function public.finalize_admin_shipping_label_purchase(uuid,jsonb),
 public.advance_admin_shipping_group(uuid,text,uuid),public.write_staff_order_fulfillment(uuid,text,uuid,text,text),
 public.record_shippo_tracking_update(text,text,text,text) from public,anon,authenticated;
grant execute on function public.finalize_admin_shipping_label_purchase(uuid,jsonb),
 public.advance_admin_shipping_group(uuid,text,uuid),public.write_staff_order_fulfillment(uuid,text,uuid,text,text),
 public.record_shippo_tracking_update(text,text,text,text) to service_role;
commit;
