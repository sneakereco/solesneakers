import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { withCheckoutDatabase } from "./fixtures/checkout-hardening.mjs";

const browser = {
  kind: "browser",
  phase: "tokenize",
  outcome: "timed_out",
  requestId: randomUUID(),
  interactionId: randomUUID(),
  paymentMethod: "applePay",
  latencyMs: 300000,
  environment: "preview",
  release: "a".repeat(40),
  browserFamily: "safari",
  browserContainer: "instagram",
  sdkStage: "tokenize",
  errorType: "TimeoutError",
  errorCode: "timeout",
  secureContext: true,
};
const submission = {
  kind: "submission",
  requestId: randomUUID(),
  orderId: randomUUID(),
  phase: "payment",
  outcome: "not_submitted",
  paymentMethod: "card",
  latencyMs: 55,
  status: 409,
  environment: "production",
  browserFamily: "other",
  browserContainer: "unidentified",
  addressResult: "invalid",
};
const timing = {
  kind: "dependency",
  requestId: randomUUID(),
  phase: "prepare",
  outcome: "completed",
  dependency: "database",
  latencyMs: 15,
  environment: "development",
};
const record = async (client, event) =>
  (
    await client.query(
      "select public.record_checkout_diagnostic_event($1::jsonb) as accepted",
      [event],
    )
  ).rows[0].accepted;
const maintain = async (client) =>
  (await client.query("select public.maintain_checkout_diagnostic_events() as result"))
    .rows[0].result;
const run = (name, fn) =>
  test(name, () =>
    withCheckoutDatabase(process.env.CHECKOUT_LEDGER_MODE ?? "fresh", async (ctx) => {
      await ctx.admin.query(
        "truncate checkout_diagnostics.events; update checkout_diagnostics.budgets set retained=0,writes=0",
      );
      await fn(ctx);
    }),
  );

run(
  "only service functions write isolated RLS storage and maintenance",
  async ({ admin, connect }) => {
    const tables = await admin.query(
      "select relname,relrowsecurity from pg_class where relnamespace='checkout_diagnostics'::regnamespace and relkind='r'",
    );
    assert.equal(tables.rowCount, 3);
    assert.ok(tables.rows.every((r) => r.relrowsecurity));
    for (const role of ["anon", "authenticated"]) {
      const client = await connect(role);
      for (const table of tables.rows)
        await assert.rejects(
          client.query("select * from checkout_diagnostics." + table.relname),
          { code: "42501" },
        );
      await assert.rejects(record(client, browser), { code: "42501" });
      await assert.rejects(maintain(client), { code: "42501" });
    }
    const service = await connect("service_role");
    await assert.rejects(service.query("delete from checkout_diagnostics.events"), {
      code: "42501",
    });
    const functions = await admin.query(
      "select proconfig,prosecdef from pg_proc where pronamespace='public'::regnamespace and proname in ('record_checkout_diagnostic_event','maintain_checkout_diagnostic_events')",
    );
    assert.equal(functions.rowCount, 2);
    assert.ok(
      functions.rows.every((f) => !f.prosecdef && f.proconfig.includes('search_path=""')),
    );
    assert.equal(await record(service, browser), true);
    assert.equal(
      (await service.query("select payload from checkout_diagnostics.events")).rowCount,
      1,
    );
  },
);
run(
  "validates every field, origin and size without storing rejected private details",
  async ({ admin, connect }) => {
    const service = await connect("service_role");
    for (const event of [
      null,
      [],
      {},
      { ...browser, sourceId: "PRIVATE" },
      { ...browser, guestAccessToken: "PRIVATE" },
      { ...browser, interactionId: null },
      { ...browser, interactionId: "PRIVATE" },
      { ...browser, release: "PRIVATE" },
      { ...browser, phase: "create", outcome: "observed" },
      { ...browser, orderId: randomUUID() },
      { ...browser, outcome: "succeeded" },
      { ...browser, latencyMs: 86400001 },
      { ...browser, latencyMs: "22" },
      { ...browser, secureContext: "true" },
      { ...browser, errorCode: "PRIVATE" },
      { ...browser, phase: "x".repeat(2049) },
      { ...submission, addressResult: "PRIVATE" },
      { ...submission, status: null },
      { ...submission, environment: "PRIVATE" },
      { ...timing, dependency: "PRIVATE" },
      { ...timing, phase: "verification" },
    ])
      assert.equal(
        await record(service, event),
        false,
        JSON.stringify(event)?.slice(0, 100),
      );
    for (const event of [
      browser,
      submission,
      timing,
      {
        kind: "phase",
        requestId: randomUUID(),
        phase: "verification",
        outcome: "denied",
        status: 403,
        latencyMs: 2,
        environment: "unknown",
      },
    ])
      assert.equal(await record(service, event), true);
    const saved = await admin.query("select payload from checkout_diagnostics.events");
    assert.equal(saved.rowCount, 4);
    assert.doesNotMatch(JSON.stringify(saved.rows), /PRIVATE/);
  },
);
run(
  "serializes interaction, minute and retained caps while reserving financial capacity",
  async ({ admin, connect }) => {
    const clients = await Promise.all(
      Array.from({ length: 4 }, () => connect("service_role")),
    );
    const service = clients[0];
    for (let i = 0; i < 11; i++) assert.equal(await record(service, browser), true);
    const race = (event) => Promise.all(clients.map((client) => record(client, event)));
    assert.equal((await race(browser)).filter(Boolean).length, 1);
    assert.equal(
      await record(service, {
        ...browser,
        interactionId: browser.interactionId.toUpperCase(),
      }),
      false,
    );
    // Only compare winners when priming and all writes share the same DB minute.
    let stableMinute = false;
    for (let trial = 0; trial < 2 && !stableMinute; trial++) {
      const primed = await admin.query(
        "update checkout_diagnostics.budgets set window_start=date_trunc('minute',clock_timestamp()),writes=239 where lane='browser' returning window_start",
      );
      const winners = (await race({ ...browser, interactionId: randomUUID() })).filter(
        Boolean,
      );
      const end = await admin.query(
        "select date_trunc('minute',clock_timestamp()) as minute",
      );
      stableMinute =
        primed.rows[0].window_start.getTime() === end.rows[0].minute.getTime();
      if (stableMinute) assert.equal(winners.length, 1);
    }
    assert.ok(stableMinute, "minute quota race needs a stable database minute");
    const another = { ...browser, interactionId: randomUUID() };
    await admin.query(
      "update checkout_diagnostics.budgets set window_start=now()-interval '2 minutes',retained=79999 where lane='browser'",
    );
    assert.equal((await race(another)).filter(Boolean).length, 1);
    assert.equal(await record(service, timing), true);
    assert.equal(await record(service, submission), true);
    await admin.query(
      "update checkout_diagnostics.budgets set retained=case lane when 'submission' then 40000 else 120000 end where lane<>'browser'",
    );
    assert.equal(await record(service, timing), false);
    assert.equal(await record(service, submission), false);
  },
);
run(
  "deletes only expired diagnostics in bounded batches, guards completion and reports independent progress",
  async ({ admin, connect }) => {
    const service = await connect("service_role");
    assert.equal(await record(service, browser), true);
    await admin.query(
      "insert into checkout_diagnostics.events(lane,payload,created_at) select 'browser', $1::jsonb,now()-interval '8 days' from generate_series(1,1002)",
      [browser],
    );
    await admin.query(
      "update checkout_diagnostics.budgets set retained=1003 where lane='browser'",
    );
    const before = await admin.query("select count(*) from public.orders");
    assert.equal(await maintain(service), "backlog");
    const status = async () =>
      (
        await admin.query(
          "select last_seen_at is not null as seen, completed_day is not null as complete,last_deleted from checkout_diagnostics.maintenance",
        )
      ).rows[0];
    assert.deepEqual(await status(), { seen: true, complete: false, last_deleted: 1000 });
    assert.equal(await maintain(service), "complete");
    assert.deepEqual(await status(), { seen: true, complete: true, last_deleted: 2 });
    assert.equal(await maintain(service), "skipped");
    assert.equal(
      (await admin.query("select payload from checkout_diagnostics.events")).rowCount,
      1,
    );
    assert.equal(
      (
        await admin.query(
          "select retained from checkout_diagnostics.budgets where lane='browser'",
        )
      ).rows[0].retained,
      1,
    );
    assert.deepEqual(
      (await admin.query("select count(*) from public.orders")).rows,
      before.rows,
    );
  },
);
