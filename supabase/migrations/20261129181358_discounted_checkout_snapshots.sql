begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The WHEN conditions use the DML caller's privileges, before entering the
-- definer trigger. Owners/service routines bypass RLS; authenticated staff use
-- the same predicate as the catalog write policies.
create function pricing_private.guard_price_statement() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform singleton from pricing_private.pricing_state where singleton for update;
  if not found then raise exception 'pricing_state_missing'; end if;
  return null;
end;
$$;
revoke all on function pricing_private.guard_price_statement() from public,anon,authenticated,service_role;
create trigger guard_product_price before insert or delete or update of id,tenant_id,category
  on public.products for each statement
  when (not pg_catalog.row_security_active('public.products') or public.is_admin())
  execute function pricing_private.guard_price_statement();
create trigger guard_variant_price before insert or delete or update of id,tenant_id,product_id,sale_price_cents
  on public.product_variants for each statement
  when (not pg_catalog.row_security_active('public.product_variants') or public.is_admin())
  execute function pricing_private.guard_price_statement();
create trigger guard_sale_price before insert or update or delete
  on pricing_private.sale_rules for each statement execute function pricing_private.guard_price_statement();
create trigger guard_exclusion_price before insert or update or delete
  on pricing_private.sale_rule_exclusions for each statement execute function pricing_private.guard_price_statement();

-- Only material changes publish a revision, while the pre-statement lock is
-- still held. Stock-only checkout updates touch neither the guard nor revision.
create function pricing_private.advance_price_revision() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update pricing_private.pricing_state set revision=revision+1 where singleton;
  return null;
end;
$$;
revoke all on function pricing_private.advance_price_revision() from public,anon,authenticated,service_role;
create trigger product_price_membership after insert or delete on public.products
  for each row execute function pricing_private.advance_price_revision();
create trigger product_price_change after update of id,tenant_id,category on public.products
  for each row when ((old.id,old.tenant_id,old.category) is distinct from (new.id,new.tenant_id,new.category))
  execute function pricing_private.advance_price_revision();
create trigger variant_price_membership after insert or delete on public.product_variants
  for each row execute function pricing_private.advance_price_revision();
create trigger variant_price_change after update of id,tenant_id,product_id,sale_price_cents on public.product_variants
  for each row when ((old.id,old.tenant_id,old.product_id,old.sale_price_cents)
    is distinct from (new.id,new.tenant_id,new.product_id,new.sale_price_cents))
  execute function pricing_private.advance_price_revision();
create trigger sale_price_membership after insert or delete on pricing_private.sale_rules
  for each row execute function pricing_private.advance_price_revision();
create trigger sale_price_change after update on pricing_private.sale_rules
  for each row when ((old.id,old.owner_id,old.name,old.product_id,old.category,old.percentage,old.starts_at,old.ends_at,old.stopped_at,old.revision)
    is distinct from (new.id,new.owner_id,new.name,new.product_id,new.category,new.percentage,new.starts_at,new.ends_at,new.stopped_at,new.revision))
  execute function pricing_private.advance_price_revision();
create trigger exclusion_price_membership after insert or delete on pricing_private.sale_rule_exclusions
  for each row execute function pricing_private.advance_price_revision();
create trigger exclusion_price_change after update on pricing_private.sale_rule_exclusions
  for each row when (old.* is distinct from new.*)
  execute function pricing_private.advance_price_revision();

-- The specialty creator takes its campaign lock before inserting catalog rows. Acquire
-- the exclusive guard at entry. Existing specialty edits change stock and display fields.
alter function public.save_specialty_product(uuid,jsonb,uuid,uuid) set schema pricing_private;
revoke all on function pricing_private.save_specialty_product(uuid,jsonb,uuid,uuid) from public,anon,authenticated,service_role;
create function public.save_specialty_product(p_product_id uuid,p_input jsonb,p_actor_id uuid,p_compatibility_tenant_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if p_product_id is null then
    perform singleton from pricing_private.pricing_state where singleton for update;
  end if;
  return pricing_private.save_specialty_product(p_product_id,p_input,p_actor_id,p_compatibility_tenant_id);
end;
$$;
revoke all on function public.save_specialty_product(uuid,jsonb,uuid,uuid) from public,anon,authenticated;
grant execute on function public.save_specialty_product(uuid,jsonb,uuid,uuid) to service_role;

alter table public.order_items add column pricing_snapshot jsonb;
grant select (pricing_snapshot) on public.order_items to anon, authenticated;

create function pricing_private.valid_order_price(s jsonb, pid uuid, vid uuid, unit numeric, qty integer, total numeric)
returns boolean language plpgsql immutable set search_path='' as $$
declare
  attribution jsonb:=s->'appliedSale';
  id_pattern constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  keys constant text[]:=array['version','productId','variantId','regularUnitCents','savingsUnitCents','unitPriceCents','appliedSale'];
begin
  if s is null then return true; end if;
  if jsonb_typeof(s)<>'object' or not s ?& keys or s-keys<>'{}'::jsonb then return false; end if;
  return coalesce(s->'version'='1'::jsonb
    and s->>'productId' ~ id_pattern and s->>'variantId' ~ id_pattern
    and (pid is null or s->>'productId'=pid::text) and (vid is null or s->>'variantId'=vid::text)
    and jsonb_typeof(s->'unitPriceCents')='number' and jsonb_typeof(s->'regularUnitCents')='number'
    and jsonb_typeof(s->'savingsUnitCents')='number'
    and s->>'regularUnitCents' ~ '^(0|[1-9][0-9]{0,9})$' and s->>'savingsUnitCents' ~ '^(0|[1-9][0-9]{0,9})$'
    and s->>'unitPriceCents' ~ '^(0|[1-9][0-9]{0,9})$'
    and (s->>'regularUnitCents')::numeric<=2147483647 and (s->>'unitPriceCents')::numeric=unit*100
    and (s->>'regularUnitCents')::numeric=unit*100+(s->>'savingsUnitCents')::numeric
    and (unit>0 or (s->>'regularUnitCents')::numeric=0) and qty>0 and total=unit*qty
    and case when s->'savingsUnitCents'='0'::jsonb then attribution='null'::jsonb
      else jsonb_typeof(attribution)='object' and attribution ?& array['id','revision','name','percentage']
        and attribution-array['id','revision','name','percentage']='{}'::jsonb and attribution->>'id' ~ id_pattern
        and jsonb_typeof(attribution->'name')='string' and char_length(attribution->>'name') between 1 and 100
        and jsonb_typeof(attribution->'revision')='number' and attribution->>'revision' ~ '^[1-9][0-9]{0,9}$'
        and (attribution->>'revision')::numeric<=2147483647
        and jsonb_typeof(attribution->'percentage')='number' and attribution->>'percentage' ~ '^[1-9][0-9]?$'
      end,false);
end;
$$;
alter table public.order_items add constraint order_item_price_snapshot_valid
  check(pricing_private.valid_order_price(pricing_snapshot,product_id,variant_id,unit_price,quantity,line_total));

create function pricing_private.keep_order_price() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception 'checkout_price_snapshot_immutable' using errcode='23514';
end;
$$;
revoke all on function pricing_private.keep_order_price() from public,anon,authenticated,service_role;
create trigger keep_order_price before update of pricing_snapshot on public.order_items
  for each row when (old.pricing_snapshot is distinct from new.pricing_snapshot)
  execute function pricing_private.keep_order_price();

create or replace function public.reserve_square_checkout_inventory_with_address(
 p_tenant_id uuid,p_user_id uuid,p_guest_email text,p_currency text,p_fulfillment text,p_idempotency_key text,p_cart_hash text,
 p_expires_at timestamptz,p_subtotal_cents integer,p_shipping_cents integer,p_tax_cents integer,p_total_cents integer,
 p_tax_calculation_id text,p_customer_state text,p_shipping_address jsonb,p_items jsonb,p_protection_evidence jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key,713));
 if exists(select 1 from public.orders where idempotency_key=p_idempotency_key and checkout_attempt_guarded)
 then raise exception 'checkout_idempotency_conflict'; end if;
 -- All historical service overloads and their analytics wrapper reach this entry.
 if not exists(select 1 from public.orders where idempotency_key=p_idempotency_key) then
   if (select sales_enabled from pricing_private.pricing_state where singleton for share) then
     raise exception 'checkout_preparation_changed' using errcode='PC410';
   end if;
 end if;
 return checkout_preparation_private.reserve_square_checkout_inventory_with_address(
   p_tenant_id,p_user_id,p_guest_email,p_currency,p_fulfillment,p_idempotency_key,p_cart_hash,p_expires_at,
   p_subtotal_cents,p_shipping_cents,p_tax_cents,p_total_cents,p_tax_calculation_id,p_customer_state,
   p_shipping_address,p_items,p_protection_evidence);
end;
$$;
revoke all on function public.reserve_square_checkout_inventory_with_address(uuid,uuid,text,text,text,text,text,timestamptz,integer,integer,integer,integer,text,text,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.reserve_square_checkout_inventory_with_address(uuid,uuid,text,text,text,text,text,timestamptz,integer,integer,integer,integer,text,text,jsonb,jsonb,jsonb) to service_role;

create function checkout_preparation_private.reserve_inventory(r jsonb, protocol integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 current_prices jsonb;
 sales_active boolean;
 mode text:=r->>'action';
 uuid_pattern constant text:='^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
 base_keys constant text[]:=array['version','action','tenantId','idempotencyKey','items'];
 full_keys constant text[]:=array['userId','guestEmail','ownerBinding','currency','fulfillment','paymentMethod','cartHash',
    'subtotalCents','shippingCents','taxCents','totalCents','taxCalculationId','customerState','shippingAddress',
    'billingAddress','pickupContact','protectionEvidence'];
 item_keys constant text[]:=array['productId','variantId','quantity'];
 amount_keys constant text[]:=array['subtotalCents','shippingCents','taxCents','totalCents'];
 evidence jsonb:=r->'protectionEvidence';
 bill jsonb:=r->'billingAddress';
 ship jsonb:=r->'shippingAddress';
 pickup jsonb:=r->'pickupContact';
 lines jsonb:=r->'items';
 tenant uuid;
 principal uuid;
 guest_hash text;
 o public.orders;
 i jsonb;
 conflicts jsonb;
 held_until timestamptz;
 observed_at timestamptz;
 owner_binding text:=r->>'ownerBinding';
 changed boolean;
begin
 if mode is null or mode not in ('reserve','inspect') or r->'version' is distinct from to_jsonb(protocol)
   or not checkout_preparation_private.shape(r,base_keys||(case when mode='reserve' then full_keys else '{}'::text[] end),array['otherGuestContexts','ownerBinding'])
   or coalesce(r->>'tenantId','') !~ uuid_pattern or coalesce(r->>'idempotencyKey','') !~ uuid_pattern
   or jsonb_typeof(lines) is distinct from 'array' then raise exception 'invalid_checkout_request' using errcode='22023'; end if;
 if mode='inspect' and r ? 'ownerBinding' and (owner_binding is null or not (
   owner_binding ~ '^guest:[a-f0-9]{64}$' or (left(owner_binding,8)='account:' and substr(owner_binding,9) ~ uuid_pattern)))
 then raise exception 'invalid_checkout_owner' using errcode='22023'; end if;
 if r ? 'otherGuestContexts' then
   if jsonb_typeof(r->'otherGuestContexts')<>'array' or coalesce(owner_binding,'') !~ '^guest:[a-f0-9]{64}$'
   then raise exception 'invalid_checkout_contexts' using errcode='22023'; end if;
   if jsonb_array_length(r->'otherGuestContexts') not between 1 and 15 or exists(
       select 1 from jsonb_array_elements(r->'otherGuestContexts') h
       where jsonb_typeof(h)<>'string' or h#>>'{}' !~ '^[a-f0-9]{64}$')
   then raise exception 'invalid_checkout_contexts' using errcode='22023'; end if;
 end if;
 tenant:=(r->>'tenantId')::uuid;
 if jsonb_array_length(lines) not between 1 and 10 or (select count(distinct lower(j->>'variantId')) from jsonb_array_elements(lines) j)<>jsonb_array_length(lines)
 then raise exception 'invalid_checkout_lines' using errcode='22023'; end if;
 for i in select * from jsonb_array_elements(lines) loop
   if not checkout_preparation_private.shape(i,item_keys||(case when mode='reserve' then
     array['unitPriceCents','unitCostCents','lineTotalCents','variantSku','productName','brand','model','category','condition','sizeLabel'] || (case when protocol=3 then array['pricing'] else '{}'::text[] end) else '{}'::text[] end))
     or coalesce(i->>'productId','') !~ uuid_pattern or coalesce(i->>'variantId','') !~ uuid_pattern
     or jsonb_typeof(i->'quantity') is distinct from 'number' or i->>'quantity' !~ '^[1-5]$'
   then raise exception 'invalid_checkout_line' using errcode='22023'; end if;
   if mode='reserve' and (exists(select 1 from unnest(array['unitPriceCents','unitCostCents','lineTotalCents']) k
      where not checkout_preparation_private.cents(i->k))
      or exists(select 1 from unnest(array['variantSku','productName','brand','category','condition','sizeLabel']) k
        where jsonb_typeof(i->k)<>'string' or length(i->>k)>1000)
      or jsonb_typeof(i->'model') not in ('string','null')
      or (i->>'quantity')::numeric*(i->>'unitPriceCents')::numeric<>(i->>'lineTotalCents')::numeric)
   then raise exception 'invalid_checkout_snapshot' using errcode='22023'; end if;
 end loop;
 if mode='reserve' then
   if r->>'currency' is distinct from 'USD' or coalesce(r->>'paymentMethod','') not in ('card','afterpay','applePay','cashAppPay')
      or coalesce(r->>'fulfillment','') not in ('ship','pickup') or coalesce(r->>'customerState','') !~ '^[A-Z]{2}$'
      or r->>'taxCalculationId' is distinct from 'square:calculated' or coalesce(r->>'cartHash','') !~ '^[0-9a-f]{64}$'
      or exists(select 1 from unnest(amount_keys) k where not checkout_preparation_private.cents(r->k))
      or (r->>'totalCents')::numeric<>(r->>'subtotalCents')::numeric+(r->>'shippingCents')::numeric+(r->>'taxCents')::numeric
      or (r->>'subtotalCents')::numeric<=0 or (r->>'subtotalCents')::numeric<>(select sum((j->>'lineTotalCents')::numeric) from jsonb_array_elements(lines) j)
      or not checkout_preparation_private.shape(evidence,array['version','device_session_id','payment_method','bot_verdict','client_ip_masked','normalized_email_hmac','created_at','shipping_address_override_confirmed'])
      or evidence->'version' is distinct from '2'::jsonb or coalesce(evidence->>'device_session_id','') !~ uuid_pattern
      or evidence->>'payment_method' is distinct from r->>'paymentMethod'
      or (evidence ? 'bot_verdict' and evidence->>'bot_verdict' is distinct from 'passed')
      or (evidence ? 'normalized_email_hmac' and coalesce(evidence->>'normalized_email_hmac','') !~ '^[0-9a-f]{64}$')
      or (evidence ? 'shipping_address_override_confirmed' and jsonb_typeof(evidence->'shipping_address_override_confirmed')<>'boolean')
      or (evidence ? 'client_ip_masked' and coalesce(evidence->>'client_ip_masked','') !~ '^([0-9.]{1,15}/24|[a-fA-F0-9:]{2,40}/64|unparseable)$')
      or (evidence ? 'created_at' and coalesce(evidence->>'created_at','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{8,12}Z$')
   then raise exception 'invalid_checkout_quote' using errcode='22023'; end if;
   if (checkout_preparation_private.valid_address(bill,true)) is not true or
      (r->>'fulfillment'='ship' and (checkout_preparation_private.valid_address(ship,false) is not true
        or ship->>'state' is distinct from r->>'customerState' or pickup<>'null')) or
      (r->>'fulfillment'='pickup' and (ship<>'null' or (r->>'shippingCents')::integer<>0
        or not checkout_preparation_private.shape(pickup,array['name','phone'])
        or coalesce(length(trim(pickup->>'name')),0) not between 1 and 100
        or coalesce(pickup->>'phone','') !~ '^[+0-9 ().-]{7,30}$'
        or regexp_replace(pickup->>'phone','[^0-9]','','g') !~ '^[0-9]{7,15}$'))
   then raise exception 'invalid_checkout_address' using errcode='22023'; end if;
   if r->'userId'='null' then
     if coalesce(r->>'ownerBinding','') !~ '^guest:[a-f0-9]{64}$' or coalesce(r->>'guestEmail','') !~ '^[^ @]+@[^ @]+$'
       or length(r->>'guestEmail')>254 then raise exception 'invalid_checkout_owner' using errcode='22023'; end if;
     guest_hash:=substr(r->>'ownerBinding',7);
   else
     if coalesce(r->>'userId','') !~ uuid_pattern or r->>'ownerBinding' is distinct from 'account:'||(r->>'userId')
       or r->'guestEmail'<>'null' then raise exception 'invalid_checkout_owner' using errcode='22023'; end if;
     principal:=(r->>'userId')::uuid;
   end if;
 end if;

 perform pg_advisory_xact_lock(hashtextextended(r->>'idempotencyKey',713));
 select * into o from public.orders where idempotency_key=r->>'idempotencyKey' for update;
 if found then
   perform a.id from public.checkout_payment_attempts a where a.order_id=o.id order by a.sequence for update;
   if mode='inspect' or not o.checkout_attempt_guarded or o.tenant_id is distinct from tenant
      or o.user_id is distinct from principal or o.checkout_guest_context_hash is distinct from guest_hash
      or o.guest_email is distinct from r->>'guestEmail'
      or o.checkout_protection_evidence->>'device_session_id' is distinct from evidence->>'device_session_id'
   then raise exception 'checkout_recovery_required' using errcode='PC410'; end if;
   if o.cart_hash is distinct from r->>'cartHash' or o.checkout_protection_evidence->>'payment_method' is distinct from r->>'paymentMethod'
      or o.fulfillment is distinct from r->>'fulfillment' or o.status is distinct from 'pending' or o.failure_reason='preparation_quote_rejected'
      or o.subtotal*100 is distinct from (r->>'subtotalCents')::integer or o.shipping*100 is distinct from (r->>'shippingCents')::integer
      or o.tax_amount*100 is distinct from (r->>'taxCents')::integer or o.total*100 is distinct from (r->>'totalCents')::integer
      or o.pickup_name is distinct from pickup->>'name' or o.pickup_phone is distinct from pickup->>'phone'
      or not exists(select 1 from public.order_billing b where b.order_id=o.id and
        row(b.name,b.phone,b.line1,b.line2,b.city,b.state,b.postal_code,b.country) is not distinct from
        row(concat_ws(' ',bill->>'givenName',bill->>'familyName'),bill->>'phone',bill->>'line1',bill->>'line2',bill->>'city',bill->>'state',bill->>'postalCode','US'::text))
      or (o.fulfillment='ship' and not exists(select 1 from public.order_shipping s where s.order_id=o.id and
        row(s.name,s.phone,s.line1,s.line2,s.city,s.state,s.postal_code,s.country) is not distinct from
        row(ship->>'name',ship->>'phone',ship->>'line1',ship->>'line2',ship->>'city',ship->>'state',ship->>'postalCode','US'::text)))
      or exists(select 1 from (select * from public.order_items where order_id=o.id) oi
        full join jsonb_array_elements(lines) j on oi.variant_id=(j->>'variantId')::uuid
        where oi.product_id is distinct from (j->>'productId')::uuid or oi.quantity is distinct from (j->>'quantity')::integer
          or oi.unit_price*100 is distinct from (j->>'unitPriceCents')::integer
          or (protocol=3 and oi.pricing_snapshot is distinct from nullif(j->'pricing','null'::jsonb))
          or row(oi.variant_sku,oi.product_name,oi.size_label) is distinct from row(j->>'variantSku',j->>'productName',j->>'sizeLabel'))
   then raise exception 'checkout_preparation_changed' using errcode='PC410'; end if;
   perform h.id from public.inventory_reservations h where h.order_id=o.id order by h.id for update;
   if o.expires_at is null or o.expires_at<=clock_timestamp() or exists(
     select 1 from (select * from public.inventory_reservations where order_id=o.id) h
     full join jsonb_array_elements(lines) j on h.variant_id=(j->>'variantId')::uuid
     where h.status is distinct from 'active' or h.quantity is distinct from (j->>'quantity')::integer or h.expires_at<=clock_timestamp())
   then raise exception 'checkout_preparation_changed' using errcode='PC410'; end if;
   return jsonb_build_object('kind','reserved','orderId',o.id,'expiresAt',o.expires_at,'reused',true);
 end if;

 -- Recovery above uses only accepted order/hold evidence. New allocations take the
 -- shared guard before any catalog tuple lock. Stock-only statements do not upgrade it.
 select sales_enabled into strict sales_active from pricing_private.pricing_state where singleton for share;
 if mode='reserve' and protocol=2 and sales_active then
   raise exception 'checkout_preparation_changed' using errcode='PC410';
 end if;
 -- Lock parents before variants; stock updates also write their parent's aggregate flag.
 perform p.id from public.products p where p.tenant_id=tenant and p.id in (select (j->>'productId')::uuid from jsonb_array_elements(lines) j) order by p.id for update;
 perform v.id from public.product_variants v where v.tenant_id=tenant and v.id in (select (j->>'variantId')::uuid from jsonb_array_elements(lines) j) order by v.id for update;
 perform h.id from public.inventory_reservations h where h.tenant_id=tenant and h.status='active' and h.variant_id in
   (select (j->>'variantId')::uuid from jsonb_array_elements(lines) j) order by h.id for update;
 if mode='reserve' and r->>'fulfillment'='ship' then
   perform s.id from public.shipping_defaults s where s.tenant_id=tenant and s.category in
     (select j->>'category' from jsonb_array_elements(lines) j) order by s.category for share;
 end if;
 -- Volatile PL/pgSQL obtains a new statement snapshot after every lock wait.
 observed_at:=clock_timestamp();
 if mode='reserve' and protocol=3 then
   select pricing_private.resolve_prices(tenant,array(select (j->>'variantId')::uuid from jsonb_array_elements(lines) j),observed_at)->'prices'
     into current_prices;
 end if;
 with requested as (
   select (j->>'productId')::uuid pid,(j->>'variantId')::uuid vid,(j->>'quantity')::integer qty,(j->>'unitPriceCents')::integer price,(j->>'unitCostCents')::integer cost,j->>'category' category
   from jsonb_array_elements(lines) j
 ), availability as (
   select requested.*,v.sale_price_cents,v.unit_cost_cents,p.category current_category,v.stock,
     (p.id is not null and p.category <> 'specialty' and p.is_active and p.go_live_at<=observed_at and v.id is not null
       and (protocol=2 or p.archived_at is null)
       and (not p.is_out_of_stock or v.stock=0)) as eligible,
     held.active_quantity,held.other_quantity
   from requested left join public.products p on p.id=pid and p.tenant_id=tenant
   left join public.product_variants v on v.id=vid and v.product_id=pid and v.tenant_id=tenant
   cross join lateral (
     select coalesce(sum(h.quantity),0) active_quantity, coalesce(sum(h.quantity) filter(where
       h.expires_at>observed_at and ho.expires_at>observed_at and ho.status='pending'
       and ho.checkout_attempt_guarded and ho.tenant_id=tenant and (
         (left(owner_binding,8)='account:' and ho.user_id is not null and 'account:'||ho.user_id<>owner_binding)
         or (left(owner_binding,6)='guest:' and ho.checkout_guest_context_hash is not null
           and 'guest:'||ho.checkout_guest_context_hash<>owner_binding
           and not (coalesce(r->'otherGuestContexts','[]') ? ho.checkout_guest_context_hash))
       )),0) other_quantity
     from public.inventory_reservations h join public.orders ho on ho.id=h.order_id
     where h.variant_id=vid and h.tenant_id=tenant and h.status='active'
   ) held
 )
 select jsonb_agg(jsonb_build_object('productId',pid,'variantId',vid,'requestedQuantity',qty,
   'availableQuantity',case when eligible then stock else 0 end,'reason',case when eligible is not true then 'unavailable'
   when stock+other_quantity>=qty then 'reserved_by_other'
   when stock=0 and active_quantity=0 then 'sold_out' else 'unavailable' end) order by pid,vid) filter(where eligible is not true or stock<qty),
   bool_or((protocol=2 and sale_price_cents is distinct from price) or unit_cost_cents is distinct from cost or category is distinct from current_category) into conflicts,changed from availability;
 if conflicts is not null then raise exception 'checkout_inventory_conflict' using errcode='PC409',detail=conflicts::text; end if;
 if mode='inspect' or changed then raise exception 'checkout_preparation_changed' using errcode='PC410'; end if;

 if protocol=3 and exists(
   select 1 from jsonb_array_elements(lines) j
   left join jsonb_array_elements(current_prices) actual on actual->>'variantId'=lower(j->>'variantId')
   where actual is null or (actual || '{"version":1}'::jsonb) is distinct from j->'pricing'
     or actual->'unitPriceCents' is distinct from j->'unitPriceCents'
     or actual->>'productId' <> lower(j->>'productId')
 ) then raise exception 'checkout_preparation_changed' using errcode='PC410'; end if;

 if r->>'fulfillment'='ship' then
   if exists(select 1 from (select distinct j->>'category' category from jsonb_array_elements(lines) j) cats
      left join public.shipping_defaults s on s.category=cats.category and s.tenant_id=tenant where s.shipping_cost_cents is null)
      or (select max(s.shipping_cost_cents) from public.shipping_defaults s where s.tenant_id=tenant and s.category in
         (select j->>'category' from jsonb_array_elements(lines) j)) is distinct from (r->>'shippingCents')::int
   then raise exception 'checkout_preparation_changed' using errcode='PC410'; end if;
 end if;
 held_until:=clock_timestamp()+interval '15 minutes';
 insert into public.orders(tenant_id,user_id,guest_email,checkout_guest_context_hash,checkout_attempt_guarded,
   currency,fulfillment,status,idempotency_key,cart_hash,expires_at,subtotal,shipping,tax_amount,total,
   tax_calculation_id,customer_state,checkout_protection_evidence,pickup_name,pickup_phone)
 values(tenant,principal,r->>'guestEmail',guest_hash,true,'USD',r->>'fulfillment','pending',r->>'idempotencyKey',
   r->>'cartHash',held_until,(r->>'subtotalCents')::numeric/100,(r->>'shippingCents')::numeric/100,
   (r->>'taxCents')::numeric/100,(r->>'totalCents')::numeric/100,r->>'taxCalculationId',r->>'customerState',evidence,
   pickup->>'name',pickup->>'phone') returning * into o;
 insert into public.order_billing(order_id,name,phone,line1,line2,city,state,postal_code,country)
 values(o.id,concat_ws(' ',bill->>'givenName',bill->>'familyName'),bill->>'phone',bill->>'line1',bill->>'line2',bill->>'city',bill->>'state',bill->>'postalCode','US');
 if o.fulfillment='ship' then
   insert into public.order_shipping(order_id,name,phone,line1,line2,city,state,postal_code,country)
   values(o.id,ship->>'name',ship->>'phone',ship->>'line1',ship->>'line2',ship->>'city',ship->>'state',ship->>'postalCode','US');
 end if;
 for i in select j from jsonb_array_elements(lines) j order by j->>'variantId' loop
   update public.product_variants set stock=stock-(i->>'quantity')::integer where id=(i->>'variantId')::uuid;
   insert into public.order_items(order_id,product_id,variant_id,quantity,unit_price,unit_cost,line_total,variant_sku,
     product_name,brand,model,category,condition,size_label,pricing_snapshot)
   values(o.id,(i->>'productId')::uuid,(i->>'variantId')::uuid,(i->>'quantity')::integer,
     (i->>'unitPriceCents')::numeric/100,(i->>'unitCostCents')::numeric/100,(i->>'lineTotalCents')::numeric/100,
     i->>'variantSku',i->>'productName',i->>'brand',i->>'model',i->>'category',i->>'condition',i->>'sizeLabel',
     (select actual || '{"version":1}'::jsonb from jsonb_array_elements(current_prices) actual where actual->>'variantId'=lower(i->>'variantId')));
   insert into public.inventory_reservations(tenant_id,order_id,variant_id,quantity,expires_at)
   values(tenant,o.id,(i->>'variantId')::uuid,(i->>'quantity')::integer,held_until);
 end loop;
 perform public.enqueue_checkout_recovery('expire_reservation','expire_reservation:'||o.id,held_until,'reservation_expiring',o.id);
 return jsonb_build_object('kind','reserved','orderId',o.id,'expiresAt',held_until,'reused',false);
end;
$$;
create function checkout_preparation_private.record_reservation_analytics(result jsonb,p_request jsonb,p_analytics jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  o public.orders; ds text; tracking jsonb; receipt uuid; basis jsonb;
begin
  if (result->>'reused')::boolean then return result; end if;
  begin
    select * into strict o from public.orders where id=(result->>'orderId')::uuid;
    ds:=analytics_source.dataset(o.created_at);
    if ds is null then return result; end if;
    basis:=jsonb_build_object('grossMerchandiseCents',round(o.subtotal*100),'discountCents',0,
      'merchandiseCents',round(o.subtotal*100),'shippingCents',round(o.shipping*100),
      'taxCents',round(o.tax_amount*100),'totalCollectedCents',round(o.total*100),
      'paymentMethod',p_request->'paymentMethod','fulfillment',o.fulfillment,'status','pending');
    tracking:=case when p_analytics->>'datasetId'=ds then p_analytics->'tracking' end;
    if tracking->>'receiptId' is not null then
      select receipt_id into receipt from public.analytics_consent_receipts
        where dataset_id=ds and receipt_id::text=tracking->>'receiptId' and revoked_at is null
          and granted_at<=clock_timestamp() for share skip locked;
    end if;
    if receipt is not null and (
      coalesce(tracking->>'visitorId','') !~ '^(?:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}|sole-buyer:v1:[a-f0-9]{64})$'
      or coalesce(tracking->>'sessionId','') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      or coalesce(tracking->>'device','') not in ('desktop','mobile','tablet','unknown')
      or public.analytics_valid_acquisition(nullif(tracking->'discovery','null')) is false
      or public.analytics_valid_acquisition(nullif(tracking->'purchaseSession','null')) is false
    ) then receipt:=null; end if;
    if receipt is null then tracking:=null; end if;
    insert into public.analytics_order_context(dataset_id,order_id,buyer_key,line_snapshots,order_snapshot,
      receipt_id,visitor_id,session_id,device,discovery,purchase_session)
    values(ds,o.id,case when p_analytics->>'datasetId'=ds then p_analytics->>'buyerKey' end,
      analytics_source.lines(o.id),basis,receipt,tracking->>'visitorId',(tracking->>'sessionId')::uuid,
      tracking->>'device',nullif(tracking->'discovery','null'),nullif(tracking->'purchaseSession','null'));
  exception when others then
    raise warning 'checkout_analytics_reservation_unavailable';
  end;
  return result;
end;
$fn$;

revoke all on function checkout_preparation_private.reserve_inventory(jsonb,integer),
  checkout_preparation_private.record_reservation_analytics(jsonb,jsonb,jsonb) from public,anon,authenticated,service_role;

create or replace function public.reserve_checkout_inventory_v2(p_request jsonb) returns jsonb
language sql volatile security definer set search_path='' as $$
  select checkout_preparation_private.reserve_inventory(p_request,2);
$$;

create or replace function public.reserve_checkout_inventory_v2_with_analytics(p_request jsonb,p_analytics jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare decision jsonb;
begin
  decision:=checkout_preparation_private.reserve_inventory(p_request,2);
  return checkout_preparation_private.record_reservation_analytics(decision,p_request,p_analytics);
end;
$$;

create function public.reserve_checkout_inventory_v3(r jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare decision jsonb;
begin
  decision:=checkout_preparation_private.reserve_inventory(r-'analyticsContext',3);
  if r->>'action'='reserve' then
    return checkout_preparation_private.record_reservation_analytics(decision,r,r->'analyticsContext');
  end if;
  return decision;
end;
$$;
revoke all on function public.reserve_checkout_inventory_v3(jsonb) from public,anon,authenticated;
grant execute on function public.reserve_checkout_inventory_v3(jsonb) to service_role;
notify pgrst,'reload schema';
commit;
