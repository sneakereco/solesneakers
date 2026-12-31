import { randomUUID } from "node:crypto";
import { seedActor } from "./specialty-claims.mjs";

export const fixtureAddress = {
  name: "Fixture Buyer",
  phone: "+19195550123",
  line1: "10 Fixture Road",
  line2: "Apt 2",
  city: "Raleigh",
  state: "NC",
  postalCode: "27601",
  country: "US",
};
export async function seedAdminShipping({ admin }, { orders = 1 } = {}) {
  const { actor, owner } = await seedActor(admin);
  await admin.query(
    "insert into public.profiles(id,email,role,tenant_id) values($1::uuid,$1::uuid::text||'@staff.example.invalid','admin',$2) on conflict(id) do update set role='admin',tenant_id=excluded.tenant_id",
    [actor, owner],
  );
  await admin.query(
    "insert into public.shipping_origins(name,phone,line1,city,state,postal_code,country) select 'Fixture Shop','9195550124','20 Fixture Road','Raleigh','NC','27601','US' where not exists(select 1 from public.shipping_origins)",
  );
  const orderIds = [];
  await admin.query(
    "insert into public.shipping_carriers(enabled_carriers) select array['USPS'] where not exists(select 1 from public.shipping_carriers)",
  );
  for (let index = 0; index < orders; index++) {
    const id = randomUUID();
    await admin.query(
      "insert into public.orders(id,tenant_id,subtotal,shipping,total,status,fulfillment,guest_email,currency) values($1,$2,100,10,110,'pending','ship','buyer@example.invalid','USD')",
      [id, owner],
    );
    await admin.query("update public.orders set status='paid' where id=$1", [id]);
    await admin.query(
      "insert into public.order_shipping(order_id,name,phone,line1,line2,city,state,postal_code,country,square_synced_at) values($1,'Fixture Buyer','9195550123','10 Fixture Road','Apt 2','Raleigh','NC','27601','US',now())",
      [id],
    );
    orderIds.push(id);
  }
  return { actorId: actor, tenantId: owner, orderIds };
}
export async function readContext(db, orderId, actorId) {
  return (
    await db.query("select public.read_admin_shipping_context($1,$2) result", [
      orderId,
      actorId,
    ])
  ).rows[0].result;
}
export async function saveFixtureQuote(db, orderId, actorId) {
  const context = await readContext(db, orderId, actorId);
  return (
    await db.query("select public.save_admin_shipping_quote($1,$2,$3,$4,$5) result", [
      actorId,
      context,
      { weight: 16, length: 12, width: 12, height: 12 },
      "fixture-shipment",
      ["fixture-rate"],
    ])
  ).rows[0].result;
}
