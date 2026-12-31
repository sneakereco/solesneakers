begin;
alter table public.orders add column shipping_revision bigint not null default 0;
create schema admin_shipping_private;
revoke all on schema admin_shipping_private from public, anon, authenticated;
grant usage on schema admin_shipping_private to service_role;

create table public.admin_shipping_address_overrides (
  order_id uuid primary key references public.orders(id) on delete restrict,
  address jsonb not null check(jsonb_typeof(address)='object'),
  created_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now()
);
create table public.admin_shipping_quotes (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  actor_id uuid not null references auth.users(id),
  context jsonb not null, parcel jsonb not null,
  shipment_id text not null, rate_ids text[] not null,
  carrier_config jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '10 minutes'
);
create table public.admin_shipping_label_attempts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  actor_id uuid not null references auth.users(id),
  quote_id uuid not null references public.admin_shipping_quotes(id) on delete restrict,
  rate_id text not null,
  state text not null check(state in ('submitting','failed','unknown','purchased','succeeded')),
  evidence jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index admin_shipping_one_purchase on public.admin_shipping_label_attempts(order_id)
  where state in ('submitting','unknown','purchased','succeeded');
create index admin_shipping_attempt_quote on public.admin_shipping_label_attempts(quote_id);
create unique index admin_shipping_transaction_receipt on public.admin_shipping_label_attempts((evidence->>'transactionId'))
 where state in ('purchased','succeeded') and nullif(evidence->>'transactionId','') is not null;
create table public.admin_shipping_diagnostics (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  actor_id uuid not null references auth.users(id),
  stage text not null check(stage in ('validation','rates','purchase','recovery')),
  details jsonb not null,
  created_at timestamptz not null default now()
);
create index admin_shipping_diagnostics_retention on public.admin_shipping_diagnostics(created_at,id);
alter table public.admin_shipping_address_overrides enable row level security;
alter table public.admin_shipping_quotes enable row level security;
alter table public.admin_shipping_label_attempts enable row level security;
alter table public.admin_shipping_diagnostics enable row level security;
revoke all on public.admin_shipping_address_overrides, public.admin_shipping_quotes,
  public.admin_shipping_label_attempts, public.admin_shipping_diagnostics from public,anon,authenticated;
grant all on public.admin_shipping_address_overrides, public.admin_shipping_quotes,
  public.admin_shipping_label_attempts, public.admin_shipping_diagnostics to service_role;

create function admin_shipping_private.assert_actor(p_order_id uuid,p_actor_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
begin
  if not exists(select 1 from public.orders o join public.profiles p on p.tenant_id=o.tenant_id
    where o.id=p_order_id and p.id=p_actor_id and p.role in ('admin','super_admin','dev')) then
    raise exception 'shipping_forbidden' using errcode='42501';
  end if;
end;
$$;
create function admin_shipping_private.clean(p_value text)
returns text language sql immutable set search_path='' as $$
  select regexp_replace(trim(coalesce(p_value,'')),'\s+',' ','g');
$$;
create function admin_shipping_private.address(p_value jsonb,p_sender boolean default false)
returns jsonb language sql immutable set search_path='' as $$
 select jsonb_strip_nulls(jsonb_build_object(
   'name',coalesce(nullif(admin_shipping_private.clean(p_value->>'name'),''),
     case when p_sender then admin_shipping_private.clean(p_value->>'company') else '' end),
   'company',nullif(admin_shipping_private.clean(p_value->>'company'),''),
   'phone',case when coalesce(p_value->>'phone','') !~ '^[+0-9()[:space:].-]+$' then admin_shipping_private.clean(p_value->>'phone')
     else (case when length(regexp_replace(coalesce(p_value->>'phone',''),'[^0-9]','','g'))=10 then '+1' else '+' end)
       ||regexp_replace(coalesce(p_value->>'phone',''),'[^0-9]','','g') end,
   'line1',admin_shipping_private.clean(p_value->>'line1'),
   'line2',nullif(admin_shipping_private.clean(p_value->>'line2'),''),
   'city',admin_shipping_private.clean(p_value->>'city'),
   'state',upper(admin_shipping_private.clean(p_value->>'state')),
   'postalCode',admin_shipping_private.clean(coalesce(p_value->>'postalCode',p_value->>'postal_code')),
   'country',upper(admin_shipping_private.clean(p_value->>'country'))
 )) || jsonb_build_object('line2',nullif(admin_shipping_private.clean(p_value->>'line2'),''));
$$;
create function admin_shipping_private.assert_ready(p_order_id uuid)
returns void language plpgsql security invoker set search_path='' as $$
declare o public.orders;
begin
 select * into strict o from public.orders where id=p_order_id;
 if o.status is distinct from 'paid' or o.fulfillment is distinct from 'ship'
   or o.tracking_number is not null or o.label_url is not null or o.label_created_at is not null
   or coalesce(o.fulfillment_status,'') in ('ready_to_ship','shipped','delivered')
   or not exists(select 1 from public.order_shipping where order_id=o.id and square_synced_at is not null)
   or exists(select 1 from public.admin_shipping_label_attempts where order_id=o.id
     and state in ('submitting','unknown','purchased','succeeded')) then
   raise exception 'shipping_order_not_ready' using errcode='PT409';
 end if;
end;
$$;
create function public.read_admin_shipping_context(p_order_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare o public.orders; original jsonb; effective jsonb; origin jsonb; email text; attention text[]='{}';
begin
 perform admin_shipping_private.assert_actor(p_order_id,p_actor_id);
 select * into strict o from public.orders where id=p_order_id;
 select admin_shipping_private.address(to_jsonb(s)) into original from public.order_shipping s where s.order_id=o.id;
 original:=coalesce(original,admin_shipping_private.address('{}'::jsonb));
 select a.address into effective from public.admin_shipping_address_overrides a where a.order_id=o.id;
 select admin_shipping_private.address(to_jsonb(s),true) into origin from public.shipping_origins s order by s.created_at,s.id limit 1;
 select lower(trim(coalesce(p.email,o.guest_email,''))) into email from (select 1) seed
   left join public.profiles p on p.id=o.user_id;
 if exists(select 1 from public.admin_shipping_label_attempts a where a.order_id=o.id
   and a.state in ('submitting','unknown','purchased')) then attention:=array_append(attention,'label_purchase_requires_review'); end if;
 if o.status is distinct from 'paid' then attention:=array_append(attention,'order_not_paid'); end if;
 if not exists(select 1 from public.order_shipping where order_id=o.id and square_synced_at is not null) then
   attention:=array_append(attention,'shipping_address_not_square_synced'); end if;
 if o.fulfillment is distinct from 'ship' or o.label_created_at is not null or o.label_url is not null
   or o.tracking_number is not null or coalesce(o.fulfillment_status,'') in ('ready_to_ship','shipped','delivered') then
   attention:=array_append(attention,'label_already_created_or_not_shipping'); end if;
 return jsonb_build_object('primaryOrderId',o.id,'orderIds',jsonb_build_array(o.id),'revision',o.shipping_revision,
   'original',original,'recipient',coalesce(effective,original),
   'origin',coalesce(origin,admin_shipping_private.address('{}'::jsonb,true)),
   'recipientEmail',email,'attention',to_jsonb(attention),
   'carrierConfig',coalesce((select to_jsonb(enabled_carriers) from public.shipping_carriers order by created_at,id limit 1),'[]'::jsonb));
end;
$$;
create function public.save_admin_shipping_address(p_order_id uuid,p_actor_id uuid,p_expected_revision bigint,p_address jsonb,p_affected_order_ids uuid[],p_reviewed_context jsonb default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare o public.orders;
begin
 perform admin_shipping_private.assert_actor(p_order_id,p_actor_id);
 if p_reviewed_context is not null and p_reviewed_context is distinct from public.read_admin_shipping_context(p_order_id,p_actor_id) then
  raise exception 'shipping_context_changed' using errcode='PT409'; end if;
 select * into strict o from public.orders where id=p_order_id for update;
 perform admin_shipping_private.assert_ready(p_order_id);
 if o.shipping_revision<>p_expected_revision or p_affected_order_ids is distinct from array[p_order_id] then
   raise exception 'shipping_context_changed' using errcode='PT409'; end if;
 if jsonb_typeof(p_address) is distinct from 'object' or p_address->>'country' is distinct from 'US'
   or coalesce(p_address->>'name','')='' or coalesce(p_address->>'phone','') !~ '^\+1[0-9]{10}$'
   or length(coalesce(p_address->>'line1','')) not between 3 and 100
   or length(coalesce(p_address->>'line2',''))>50 or length(coalesce(p_address->>'city','')) not between 2 and 64
   or coalesce(p_address->>'state','') !~ '^[A-Z]{2}$' or coalesce(p_address->>'postalCode','') !~ '^[0-9]{5}(-[0-9]{4})?$' then
   raise exception 'shipping_address_incomplete' using errcode='22023'; end if;
 insert into public.admin_shipping_address_overrides(order_id,address,created_by)
   values(o.id,admin_shipping_private.address(p_address),p_actor_id)
   on conflict(order_id) do update set address=excluded.address,created_by=excluded.created_by,updated_at=now()
   where public.admin_shipping_address_overrides.order_id=excluded.order_id;
 update public.orders set shipping_revision=shipping_revision+1 where id=o.id;
 insert into public.order_events(order_id,type,message,created_by)
   values(o.id,'shipping_address_corrected','Admin saved an effective shipping address; original retained.',p_actor_id);
 return public.read_admin_shipping_context(o.id,p_actor_id);
end;
$$;
create function public.save_admin_shipping_quote(p_actor_id uuid,p_context jsonb,p_parcel jsonb,p_shipment_id text,p_rate_ids text[])
returns jsonb language plpgsql security invoker set search_path='' as $$
declare o public.orders; current_context jsonb; q public.admin_shipping_quotes; carriers jsonb;
begin
 perform admin_shipping_private.assert_actor((p_context->>'primaryOrderId')::uuid,p_actor_id);
 select * into strict o from public.orders where id=(p_context->>'primaryOrderId')::uuid for update;
 perform admin_shipping_private.assert_ready(o.id);
 current_context:=public.read_admin_shipping_context(o.id,p_actor_id);
 if current_context is distinct from p_context then raise exception 'shipping_context_changed' using errcode='PT409'; end if;
 if nullif(p_shipment_id,'') is null or cardinality(p_rate_ids) not between 1 and 100
   or jsonb_typeof(p_parcel) is distinct from 'object'
   or (p_parcel->>'weight')::numeric<=0 or (p_parcel->>'length')::numeric<=0
   or (p_parcel->>'width')::numeric<=0 or (p_parcel->>'height')::numeric<=0
   or not (p_parcel ?& array['weight','length','width','height']) then
   raise exception 'shipping_quote_invalid' using errcode='22023'; end if;
 select to_jsonb(enabled_carriers) into carriers from public.shipping_carriers order by created_at,id limit 1;
 insert into public.admin_shipping_quotes(order_id,actor_id,context,parcel,shipment_id,rate_ids,carrier_config)
   values(o.id,p_actor_id,current_context,p_parcel,p_shipment_id,p_rate_ids,coalesce(carriers,'[]'::jsonb)) returning * into q;
 return jsonb_build_object('id',q.id,'context',q.context,'parcel',q.parcel,'shipmentId',q.shipment_id,'rateIds',q.rate_ids,'expiresAt',q.expires_at);
end;
$$;
create function public.begin_admin_shipping_label_purchase(p_actor_id uuid,p_quote_id uuid,p_rate_id text,p_expected_revision bigint)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare q public.admin_shipping_quotes; o public.orders; a public.admin_shipping_label_attempts; carriers jsonb; current_context jsonb;
begin
 select * into strict q from public.admin_shipping_quotes where id=p_quote_id;
 perform admin_shipping_private.assert_actor(q.order_id,p_actor_id);
 select * into strict o from public.orders where id=q.order_id for update;
 perform admin_shipping_private.assert_ready(o.id);
 current_context:=public.read_admin_shipping_context(o.id,p_actor_id);
 select to_jsonb(enabled_carriers) into carriers from public.shipping_carriers order by created_at,id limit 1;
 if q.actor_id<>p_actor_id or q.expires_at<=clock_timestamp() or not(p_rate_id=any(q.rate_ids))
   or o.shipping_revision<>p_expected_revision or q.context is distinct from current_context
   or q.carrier_config is distinct from coalesce(carriers,'[]'::jsonb) then
   raise exception 'shipping_quote_stale' using errcode='PT409'; end if;
 insert into public.admin_shipping_label_attempts(order_id,actor_id,quote_id,rate_id,state)
   values(o.id,p_actor_id,q.id,p_rate_id,'submitting') returning * into a;
 update public.orders set shipping_revision=shipping_revision+1 where id=o.id;
 return jsonb_build_object('attemptId',a.id,'quote',jsonb_build_object('id',q.id,'context',q.context,'parcel',q.parcel,
   'shipmentId',q.shipment_id,'rateIds',q.rate_ids,'expiresAt',q.expires_at));
end;
$$;
create function public.read_admin_shipping_quote(p_quote_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare q public.admin_shipping_quotes;
begin
 select * into strict q from public.admin_shipping_quotes where id=p_quote_id;
 perform admin_shipping_private.assert_actor(q.order_id,p_actor_id);
 return jsonb_build_object('id',q.id,'context',q.context,'parcel',q.parcel,
   'shipmentId',q.shipment_id,'rateIds',q.rate_ids,'expiresAt',q.expires_at);
end;
$$;
create function public.record_admin_shipping_label_evidence(p_attempt_id uuid,p_state text,p_evidence jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.admin_shipping_label_attempts; field text;
begin
 select * into strict a from public.admin_shipping_label_attempts where id=p_attempt_id for update;
 if a.state='succeeded' then return jsonb_build_object('attemptId',a.id,'state',a.state,'evidence',a.evidence); end if;
 if p_state not in ('failed','unknown','purchased','succeeded') or jsonb_typeof(p_evidence) is distinct from 'object'
   or (p_state='failed' and (p_evidence->>'providerStatus' is distinct from 'ERROR' or nullif(p_evidence->>'transactionId','') is null))
   or (p_state='failed' and (nullif(p_evidence->>'trackingNumber','') is not null or nullif(p_evidence->>'labelUrl','') is not null))
   or (p_state in ('purchased','succeeded') and (p_evidence->>'providerStatus' is distinct from 'SUCCESS' or nullif(p_evidence->>'transactionId','') is null))
   or (a.state='purchased' and p_state in ('failed','unknown')) then
   raise exception 'shipping_evidence_invalid' using errcode='22023'; end if;
 if p_evidence->>'rateId' is distinct from a.rate_id
   or (a.state='purchased' and p_evidence->>'transactionId' is distinct from a.evidence->>'transactionId') then
   raise exception 'shipping_evidence_invalid' using errcode='22023'; end if;
 if nullif(a.evidence->>'transactionId','') is not null and a.evidence->>'transactionId'=p_evidence->>'transactionId' then
  foreach field in array array['carrier','costCents','trackingNumber','trackingUrl','labelUrl'] loop
   if nullif(a.evidence->>field,'') is not null then p_evidence:=jsonb_set(p_evidence,array[field],a.evidence->field); end if;
  end loop;
 end if;
 update public.admin_shipping_label_attempts set state=p_state,evidence=p_evidence,updated_at=now() where id=a.id returning * into a;
 return jsonb_build_object('attemptId',a.id,'state',a.state,'evidence',a.evidence);
end;
$$;
create function public.finalize_admin_shipping_label_purchase(p_attempt_id uuid,p_evidence jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.admin_shipping_label_attempts; result jsonb; o public.orders;
begin
 select * into strict a from public.admin_shipping_label_attempts where id=p_attempt_id for update;
 if a.state='succeeded' then return jsonb_build_object('attemptId',a.id,'state',a.state,'evidence',a.evidence); end if;
 result:=public.record_admin_shipping_label_evidence(a.id,'purchased',p_evidence);
 p_evidence:=result->'evidence';
 if p_evidence->>'providerStatus' is distinct from 'SUCCESS' or nullif(p_evidence->>'transactionId','') is null
   or p_evidence->>'rateId' is distinct from a.rate_id
   or nullif(p_evidence->>'trackingNumber','') is null or nullif(p_evidence->>'labelUrl','') is null then
   raise exception 'shipping_evidence_invalid' using errcode='22023'; end if;
 select * into strict o from public.orders where id=a.order_id for update;
 if o.label_created_at is not null or o.label_url is not null or o.tracking_number is not null then
   raise exception 'shipping_order_not_ready' using errcode='PT409'; end if;
 result:=public.record_admin_shipping_label_evidence(a.id,'succeeded',p_evidence);
 update public.orders set fulfillment_status='ready_to_ship',
   shipping_carrier=p_evidence->>'carrier', tracking_number=p_evidence->>'trackingNumber',
   tracking_url=p_evidence->>'trackingUrl',label_url=p_evidence->>'labelUrl',
   label_created_at=now(),label_created_by=a.actor_id,actual_shipping_cost_cents=(p_evidence->>'costCents')::integer,
   shipping_revision=shipping_revision+1 where id=o.id;
 insert into public.order_events(order_id,type,message,created_by)
   values(o.id,'shipping_label_created','Shipping label purchase recorded.',a.actor_id);
 return result;
end;
$$;
create function public.read_admin_shipping_label_attempt(p_order_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare a public.admin_shipping_label_attempts;
begin
 perform admin_shipping_private.assert_actor(p_order_id,p_actor_id);
 select * into a from public.admin_shipping_label_attempts where order_id=p_order_id order by created_at desc,id desc limit 1;
 if not found then return null; end if;
 return jsonb_build_object('attemptId',a.id,'state',a.state,'evidence',a.evidence,'quoteId',a.quote_id,'rateId',a.rate_id);
end;
$$;
create function public.record_admin_shipping_diagnostic(p_actor_id uuid,p_order_id uuid,p_stage text,p_details jsonb)
returns void language plpgsql security invoker set search_path='' as $$
declare safe jsonb; issues jsonb;
begin
 perform admin_shipping_private.assert_actor(p_order_id,p_actor_id);
 if p_stage not in ('validation','rates','purchase','recovery') then raise exception 'shipping_stage_invalid' using errcode='22023'; end if;
 select coalesce(jsonb_agg(jsonb_build_object('side',v->>'side','code',v->>'code','field',v->>'field')),'[]'::jsonb)
 into issues from (select value v from jsonb_array_elements(coalesce(p_details->'issues','[]'::jsonb)) limit 12) x
 where v->>'side' in ('sender','recipient','package','rate','carrier','provider','unknown')
   and v->>'code' in ('contact_required','phone_invalid','address_incomplete','country_unsupported','address_rejected','unit_missing','address_suggestion','validation_unavailable','rate_expired','insufficient_funds','carrier_unavailable','provider_rejected','package_invalid')
   and (v->>'field' is null or v->>'field' in ('name','company','phone','line1','line2','city','state','postalCode','country','weight','length','width','height'));
 safe:=jsonb_build_object('issues',issues);
 -- Provider references are opaque identifiers, never arbitrary error strings or URLs.
 if coalesce(p_details->>'attemptId','') ~ '^[0-9a-f-]{36}$' then safe:=safe||jsonb_build_object('attemptId',p_details->>'attemptId'); end if;
 if coalesce(p_details->>'shipmentId','') ~ '^[A-Za-z0-9_-]{1,128}$' then safe:=safe||jsonb_build_object('shipmentId',p_details->>'shipmentId'); end if;
 if coalesce(p_details->>'rateId','') ~ '^[A-Za-z0-9_-]{1,128}$' then safe:=safe||jsonb_build_object('rateId',p_details->>'rateId'); end if;
 if coalesce(p_details->>'transactionId','') ~ '^[A-Za-z0-9_-]{1,128}$' then safe:=safe||jsonb_build_object('transactionId',p_details->>'transactionId'); end if;
 insert into public.admin_shipping_diagnostics(order_id,actor_id,stage,details) values(p_order_id,p_actor_id,p_stage,safe);
end;
$$;
revoke all on all functions in schema admin_shipping_private from public,anon,authenticated;
grant execute on all functions in schema admin_shipping_private to service_role;
do $$
declare operation regprocedure;
begin
 for operation in select p.oid::regprocedure from pg_proc p where p.pronamespace='public'::regnamespace
   and p.proname in ('read_admin_shipping_context','save_admin_shipping_address','save_admin_shipping_quote',
     'begin_admin_shipping_label_purchase','record_admin_shipping_label_evidence','read_admin_shipping_label_attempt','record_admin_shipping_diagnostic',
     'read_admin_shipping_quote','finalize_admin_shipping_label_purchase')
 loop
   execute format('revoke all on function %s from public,anon,authenticated',operation);
   execute format('grant execute on function %s to service_role',operation);
 end loop;
end;
$$;
commit;
