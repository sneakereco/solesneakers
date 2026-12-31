begin;
alter table public.orders add column ships_with_order_id uuid references public.orders(id) on delete restrict;
alter table public.orders add constraint shipping_no_self_link check(ships_with_order_id is distinct from id);
create index orders_shipping_primary on public.orders(ships_with_order_id) where ships_with_order_id is not null;

create function admin_shipping_private.lock_group(p_order_id uuid,p_actor_id uuid)
returns uuid language plpgsql security invoker set search_path='' as $$
declare store uuid; primary_id uuid;
begin
 perform admin_shipping_private.assert_actor(p_order_id,p_actor_id);
 select tenant_id into strict store from public.orders where id=p_order_id;
 -- One short store-scoped coordination lock; never held across a provider call.
 perform pg_advisory_xact_lock(hashtextextended('admin-shipping:'||store::text,0));
 select coalesce(ships_with_order_id,id) into strict primary_id from public.orders where id=p_order_id;
 perform 1 from public.orders where id=primary_id or ships_with_order_id=primary_id order by id for update;
 perform admin_shipping_private.assert_actor(primary_id,p_actor_id);
 return primary_id;
end;
$$;
create function admin_shipping_private.member_ids(p_primary_id uuid)
returns uuid[] language sql stable set search_path='' as $$
 select array_agg(id order by (id=p_primary_id) desc,id) from public.orders where id=p_primary_id or ships_with_order_id=p_primary_id;
$$;
create function admin_shipping_private.assert_mutable(p_ids uuid[])
returns void language plpgsql security invoker set search_path='' as $$
begin
 if exists(select 1 from public.orders where id=any(p_ids) and
   (label_url is not null or label_created_at is not null or tracking_number is not null
    or coalesce(fulfillment_status,'') in ('ready_to_ship','shipped','delivered')))
   or exists(select 1 from public.admin_shipping_label_attempts where order_id=any(p_ids)
    and state in ('submitting','unknown','purchased','succeeded')) then
   raise exception 'shipping_group_frozen' using errcode='PT409'; end if;
end;
$$;
alter function public.read_admin_shipping_context(uuid,uuid) set schema admin_shipping_private;
create function admin_shipping_private.same_destination(a jsonb,b jsonb)
returns boolean language sql immutable set search_path='' as $$
 select nullif(lower(trim(a->>'recipientEmail')),'') is not null
  and lower(trim(a->>'recipientEmail'))=lower(trim(b->>'recipientEmail'))
  and not exists(select 1 from unnest(array['name','line1','line2','city','state','postalCode','country']) k
   where lower(admin_shipping_private.clean(a->'recipient'->>k))<>lower(admin_shipping_private.clean(b->'recipient'->>k))
     or (k<>'line2' and admin_shipping_private.clean(a->'recipient'->>k)=''));
$$;
create function public.read_admin_shipping_context(p_order_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare root uuid; result jsonb; member jsonb; members jsonb:='[]'; ids uuid[]; member_id uuid; attention text[];
begin
 perform admin_shipping_private.assert_actor(p_order_id,p_actor_id);
 select coalesce(ships_with_order_id,id) into strict root from public.orders where id=p_order_id;
 result:=admin_shipping_private.read_admin_shipping_context(root,p_actor_id);
 ids:=admin_shipping_private.member_ids(root);
 select coalesce(array_agg(value),'{}') into attention from jsonb_array_elements_text(result->'attention');
 foreach member_id in array ids loop
   member:=admin_shipping_private.read_admin_shipping_context(member_id,p_actor_id);
   members:=members||jsonb_build_array(jsonb_build_object('orderId',member_id,'revision',member->'revision',
    'recipient',member->'recipient','original',member->'original','recipientEmail',member->'recipientEmail','attention',member->'attention'));
   if member_id<>root and exists(select 1 from jsonb_array_elements_text(member->'attention') issue
    where issue<>'label_already_created_or_not_shipping' or not exists(select 1 from public.admin_shipping_label_attempts where order_id=root and state='succeeded')) then
    attention:=array_append(attention,'companion_requires_review'); end if;
   if member_id<>root and not admin_shipping_private.same_destination(result,member) then
    attention:=array_append(attention,'companion_destination_mismatch'); end if;
 end loop;
 if p_order_id<>root then attention:=array_append(attention,'shipping_companion_order'); end if;
 return result||jsonb_build_object('orderIds',to_jsonb(ids),'members',members,'attention',to_jsonb(attention));
end;
$$;
create function admin_shipping_private.assert_group_ready(p_order_id uuid,p_actor_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare context jsonb; member_id uuid;
begin
 context:=public.read_admin_shipping_context(p_order_id,p_actor_id);
 if jsonb_array_length(context->'attention')>0 then raise exception 'shipping_group_not_ready' using errcode='PT409'; end if;
 foreach member_id in array admin_shipping_private.member_ids(p_order_id) loop
   perform admin_shipping_private.assert_ready(member_id);
 end loop;
end;
$$;
create function public.read_admin_shipping_group(p_order_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare context jsonb; frozen boolean; own_revision bigint;
begin
 context:=public.read_admin_shipping_context(p_order_id,p_actor_id);
 select shipping_revision into strict own_revision from public.orders where id=p_order_id;
 select exists(select 1 from public.admin_shipping_label_attempts where order_id=(context->>'primaryOrderId')::uuid and state in ('submitting','unknown','purchased','succeeded'))
   or exists(select 1 from public.orders where id=(context->>'primaryOrderId')::uuid and (label_created_at is not null or tracking_number is not null)) into frozen;
 return jsonb_build_object('primaryOrderId',context->'primaryOrderId','orderIds',context->'orderIds',
   'revision',own_revision,'canRestore',not frozen and p_order_id<>(context->>'primaryOrderId')::uuid,'attention',context->'attention',
   'items',(select coalesce(jsonb_agg(jsonb_build_object('orderId',i.order_id,'name',coalesce(nullif(i.product_name,''),'Item'),
     'quantity',i.quantity,'sizeLabel',i.size_label) order by i.order_id,i.id),'[]') from public.order_items i
     where i.order_id=any(admin_shipping_private.member_ids((context->>'primaryOrderId')::uuid))));
end;
$$;
create function public.attach_admin_shipping_companion(p_order_id uuid,p_primary_order_id uuid,p_actor_id uuid,p_expected_revision bigint)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare source public.orders; target public.orders; ids uuid[]; source_context jsonb; target_context jsonb;
begin
 perform admin_shipping_private.lock_group(p_order_id,p_actor_id);
 perform admin_shipping_private.lock_group(p_primary_order_id,p_actor_id);
 select * into strict source from public.orders where id=p_order_id;
 select * into strict target from public.orders where id=p_primary_order_id;
 if source.id=target.id or source.tenant_id<>target.tenant_id or source.ships_with_order_id is not null
  or target.ships_with_order_id is not null or source.shipping_revision<>p_expected_revision
  or exists(select 1 from public.orders where ships_with_order_id=source.id) then
   raise exception 'shipping_group_changed' using errcode='PT409'; end if;
 ids:=admin_shipping_private.member_ids(target.id)||source.id;
 perform admin_shipping_private.assert_mutable(ids);
 perform admin_shipping_private.assert_group_ready(source.id,p_actor_id);
 perform admin_shipping_private.assert_group_ready(target.id,p_actor_id);
 source_context:=public.read_admin_shipping_context(source.id,p_actor_id);
 target_context:=public.read_admin_shipping_context(target.id,p_actor_id);
 if not admin_shipping_private.same_destination(source_context,target_context) then
   raise exception 'shipping_destination_mismatch' using errcode='PT409'; end if;
 update public.orders set ships_with_order_id=target.id where id=source.id;
 update public.orders set shipping_revision=shipping_revision+1 where id=any(ids);
 insert into public.order_events(order_id,type,message,created_by)
   values(source.id,'shipping_linked','Shipping with order '||target.id::text||'.',p_actor_id),
    (target.id,'shipping_companion_added','Added order '||source.id::text||' to this package.',p_actor_id);
 return public.read_admin_shipping_group(source.id,p_actor_id);
end;
$$;
create function public.restore_admin_shipping_companion(p_order_id uuid,p_actor_id uuid,p_expected_revision bigint)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare root uuid; source public.orders; ids uuid[];
begin
 root:=admin_shipping_private.lock_group(p_order_id,p_actor_id);
 select * into strict source from public.orders where id=p_order_id;
 if source.ships_with_order_id is null or source.shipping_revision<>p_expected_revision then
   raise exception 'shipping_group_changed' using errcode='PT409'; end if;
 ids:=admin_shipping_private.member_ids(root);
 perform admin_shipping_private.assert_mutable(ids);
 -- Detaching repairs a pre-purchase group even when the child was refunded.
 update public.orders set ships_with_order_id=null where id=source.id;
 update public.orders set shipping_revision=shipping_revision+1 where id=any(ids);
 insert into public.order_events(order_id,type,message,created_by)
   values(source.id,'shipping_restored','Removed pre-purchase shipping link.',p_actor_id),
    (root,'shipping_companion_removed','Removed order '||source.id::text||' from this package.',p_actor_id);
 return public.read_admin_shipping_group(source.id,p_actor_id);
end;
$$;
create function public.list_admin_shipping_candidates(p_order_id uuid,p_actor_id uuid,p_query text default '',p_page integer default 1)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare source_context jsonb; orders jsonb; matches integer; q text:=lower(trim(coalesce(p_query,'')));
begin
 perform admin_shipping_private.assert_actor(p_order_id,p_actor_id);
 if length(q)>64 or p_page not between 1 and 100 then raise exception 'shipping_query_invalid' using errcode='22023'; end if;
 source_context:=public.read_admin_shipping_context(p_order_id,p_actor_id);
 perform admin_shipping_private.assert_group_ready(p_order_id,p_actor_id);
 with eligible as (
  select o.id,o.created_at,o.shipping_revision from public.orders o
  where o.tenant_id=(select tenant_id from public.orders where id=p_order_id)
   and o.id<>p_order_id and o.ships_with_order_id is null and o.status='paid' and o.fulfillment='ship'
   and (q='' or o.id::text like q||'%')
   and jsonb_array_length(public.read_admin_shipping_context(o.id,p_actor_id)->'attention')=0
   and admin_shipping_private.same_destination(source_context,public.read_admin_shipping_context(o.id,p_actor_id))
 ), page as (
  select * from eligible order by created_at desc,id limit 21 offset (p_page-1)*20
 )
 select (select count(*) from eligible),coalesce(jsonb_agg(jsonb_build_object('orderId',id,'createdAt',created_at,'revision',shipping_revision,
   'itemCount',(select coalesce(sum(quantity),0) from public.order_items where order_id=page.id))),'[]') into matches,orders from page;
 return jsonb_build_object('orders',case when jsonb_array_length(orders)>20 then orders-20 else orders end,
  'hasMore',jsonb_array_length(orders)>20,'ambiguous',q<>'' and matches>1);
end;
$$;
create or replace function public.save_admin_shipping_address(p_order_id uuid,p_actor_id uuid,p_expected_revision bigint,p_address jsonb,p_affected_order_ids uuid[],p_reviewed_context jsonb default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare root uuid; ids uuid[]; member_id uuid; revision bigint;
begin
 root:=admin_shipping_private.lock_group(p_order_id,p_actor_id);
 if root<>p_order_id then raise exception 'shipping_companion_order' using errcode='PT409'; end if;
 if p_reviewed_context is not null and p_reviewed_context is distinct from public.read_admin_shipping_context(root,p_actor_id) then
  raise exception 'shipping_context_changed' using errcode='PT409'; end if;
 ids:=admin_shipping_private.member_ids(root);
 foreach member_id in array ids loop perform admin_shipping_private.assert_ready(member_id); end loop;
 select shipping_revision into revision from public.orders where id=root;
 if revision<>p_expected_revision
  or (select array_agg(id order by id) from unnest(ids) id) is distinct from (select array_agg(id order by id) from unnest(p_affected_order_ids) id) then
   raise exception 'shipping_context_changed' using errcode='PT409'; end if;
 if p_address->>'country' is distinct from 'US' or coalesce(p_address->>'name','')=''
  or coalesce(p_address->>'phone','') !~ '^\+1[0-9]{10}$'
  or length(coalesce(p_address->>'line1','')) not between 3 and 100 or length(coalesce(p_address->>'line2',''))>50
  or length(coalesce(p_address->>'city','')) not between 2 and 64 or coalesce(p_address->>'state','') !~ '^[A-Z]{2}$'
  or coalesce(p_address->>'postalCode','') !~ '^[0-9]{5}(-[0-9]{4})?$' then
   raise exception 'shipping_address_incomplete' using errcode='22023'; end if;
 foreach member_id in array ids loop
  insert into public.admin_shipping_address_overrides(order_id,address,created_by) values(member_id,admin_shipping_private.address(p_address),p_actor_id)
   on conflict(order_id) do update set address=excluded.address,created_by=excluded.created_by,updated_at=now()
   where public.admin_shipping_address_overrides.order_id=excluded.order_id;
  insert into public.order_events(order_id,type,message,created_by)
   values(member_id,'shipping_address_corrected','Admin saved the effective package address; original retained.',p_actor_id);
 end loop;
 update public.orders set shipping_revision=shipping_revision+1 where id=any(ids);
 return public.read_admin_shipping_context(root,p_actor_id);
end;
$$;
alter function public.save_admin_shipping_quote(uuid,jsonb,jsonb,text,text[]) set schema admin_shipping_private;
create function public.save_admin_shipping_quote(p_actor_id uuid,p_context jsonb,p_parcel jsonb,p_shipment_id text,p_rate_ids text[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare root uuid;
begin
 root:=admin_shipping_private.lock_group((p_context->>'primaryOrderId')::uuid,p_actor_id);
 perform admin_shipping_private.assert_group_ready(root,p_actor_id);
 return admin_shipping_private.save_admin_shipping_quote(p_actor_id,p_context,p_parcel,p_shipment_id,p_rate_ids);
end;
$$;
alter function public.begin_admin_shipping_label_purchase(uuid,uuid,text,bigint) set schema admin_shipping_private;
create function public.begin_admin_shipping_label_purchase(p_actor_id uuid,p_quote_id uuid,p_rate_id text,p_expected_revision bigint)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare order_id uuid; root uuid;
begin
 select q.order_id into strict order_id from public.admin_shipping_quotes q where q.id=p_quote_id;
 root:=admin_shipping_private.lock_group(order_id,p_actor_id);
 if root<>order_id then raise exception 'shipping_group_changed' using errcode='PT409'; end if;
 perform admin_shipping_private.assert_group_ready(root,p_actor_id);
 return admin_shipping_private.begin_admin_shipping_label_purchase(p_actor_id,p_quote_id,p_rate_id,p_expected_revision);
end;
$$;
revoke all on all functions in schema admin_shipping_private from public,anon,authenticated;
grant execute on all functions in schema admin_shipping_private to service_role;
do $$ declare operation regprocedure; begin
 for operation in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace
  and proname in ('read_admin_shipping_context','read_admin_shipping_group','attach_admin_shipping_companion',
   'restore_admin_shipping_companion','list_admin_shipping_candidates','save_admin_shipping_address','save_admin_shipping_quote','begin_admin_shipping_label_purchase')
 loop execute format('revoke all on function %s from public,anon,authenticated',operation);
  execute format('grant execute on function %s to service_role',operation); end loop;
end $$;
commit;
