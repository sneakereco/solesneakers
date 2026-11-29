import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { buildManifest } from "../../scripts/admin-analytics-manifest.mjs";
import {
  planProvisioning,
  provisionAnalytics,
} from "../../scripts/provision-admin-analytics.mjs";

const args = { environment: "staging", at: "2026-12-01T12:00:00Z" };
const projectKey = "phc_fixturecapturekey0123456789";
const runtimeKey = "phs_fixtureruntimekey0123456789";
const operatorKey = "phx_fixtureoperatorkey0123456789";
const provisionKey = "phx_fixtureprovisionkey0123456789";
const canary = "PROVIDER_SECRET_CANARY";
const org = "80d87d84-6ef4-4c36-8dfd-d616292c5a72";
const host = "https://us.posthog.com";
const base = "/api/projects/501/";
const activeName = "sole_analytics_active";
const behaviorNames = [
  "sole_behavior_acquisition",
  "sole_behavior_acquisition_series",
  "sole_behavior_active",
  "sole_behavior_product_activity",
  "sole_behavior_purchase_evidence",
  "sole_behavior_sessions",
  "sole_behavior_visitor_series",
];
const env = {
  NEXT_PUBLIC_MEASUREMENT_ENVIRONMENT: "staging",
  NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
  NEXT_PUBLIC_POSTHOG_PROJECT_KEY: projectKey,
  POSTHOG_API_HOST: host,
  POSTHOG_PROJECT_ID: "501",
  POSTHOG_QUERY_API_KEY: runtimeKey,
  ANALYTICS_IDENTITY_SECRET: "01234567890123456789012345678901",
  POSTHOG_OWNER_ORGANIZATION_ID: org,
  POSTHOG_OWNER_STAGING_PROJECT_ID: "501",
  POSTHOG_OWNER_PRODUCTION_PROJECT_ID: "502",
  POSTHOG_OPERATOR_API_KEY: operatorKey,
  POSTHOG_PROVISIONING_KEY: provisionKey,
};

function provider() {
  const variables = new Map();
  const endpoints = new Map();
  const writes = [];
  const reads = [];
  const control = {};
  const no = (status) => Response.json({ detail: canary }, { status });
  const fetch = async (raw, init) => {
    const url = new URL(raw);
    assert.equal(url.origin, host);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    if (url.pathname === `/api/organizations/${org}/projects/501/`) {
      assert.equal(init.headers.Authorization, "Bearer " + operatorKey);
      assert.equal(init.method, "GET");
      return Response.json({
        id: control.foreignProject ? 502 : 501,
        organization: org,
        api_token: projectKey,
        anonymize_ips: true,
      });
    }
    assert.equal(init.headers.Authorization, "Bearer " + provisionKey);
    if (init.method === "POST") {
      const body = JSON.parse(init.body);
      writes.push({ method: init.method, path: url.pathname, body });
      if (url.pathname === base + "insight_variables/") {
        const variable = {
          ...body,
          code_name: body.name,
          id: `11a87d84-6ef4-4c36-8dfd-${String(71 + variables.size).padStart(12, "0")}`,
        };
        assert.equal(variables.has(body.name), false);
        variables.set(body.name, variable);
        return control.variableConflict
          ? no(400)
          : Response.json(variable, { status: 201 });
      }
      assert.equal(url.pathname, base + "endpoints/");
      if (control.rejectWithoutWrite) return no(409);
      assert.equal(endpoints.has(body.name), false);
      for (const [id, binding] of Object.entries(body.query.variables)) {
        const variable = variables.get(binding.code_name);
        assert.equal(id, variable.id);
        assert.equal(binding.variableId, id);
        assert.equal(binding.value, variable.default_value);
        assert.equal("type" in binding, false);
      }
      endpoints.set(body.name, {
        ...body,
        version: 1,
        version_id: "stored-version",
        endpoint_is_active: true,
        materialization: { enabled: false },
        query: { ...body.query, limit: null },
      });
      if (control.lostResponse) throw new Error(canary);
      if (control.endpointConflict) return no(409);
      return Response.json({ name: body.name, current_version: 1 }, { status: 201 });
    }
    assert.equal(init.method, "GET");
    reads.push(url.pathname + url.search);
    if (url.pathname === base + "insight_variables/") {
      if (control.oversizedPage) {
        return new Response(canary.repeat(200000));
      }
      if (control.next) {
        return Response.json({ results: [], next: control.next });
      }
      const rows = [...variables.values()];
      if (control.paginate && rows.length > 3 && !url.search)
        return Response.json({
          results: rows.slice(0, 3),
          next: base + "insight_variables/?offset=3",
        });
      return Response.json({ results: url.search ? rows.slice(3) : rows, next: null });
    }
    assert.match(
      url.pathname,
      /^\/api\/projects\/501\/endpoints\/sole_(?:analytics|behavior)_\w+\/$/,
    );
    const name = url.pathname.split("/").at(-2);
    const endpoint = endpoints.get(name);
    if (!endpoint) return no(404);
    if (url.search && control.pinnedDelayed && !control.pinnedSeen) {
      control.pinnedSeen = true;
      return no(404);
    }
    if (!url.search) {
      return Response.json({
        name,
        current_version: control.currentVersion ?? endpoint.version,
      });
    }
    const version = Number(url.searchParams.get("version"));
    const pinned = version === endpoint.version ? endpoint : null;
    if (pinned && control.advanceOnPinned === name)
      endpoints.set(name, { ...pinned, version: version + 1 });
    return pinned ? Response.json(pinned) : no(404);
  };
  return { variables, endpoints, writes, reads, control, fetch };
}

function write(p, settings = env, scope = {}) {
  return provisionAnalytics({
    ...args,
    ...scope,
    write: true,
    env: settings,
    fetch: p.fetch,
    sleep: async () => {},
  });
}

test("default installs and verifies only the seven native behavior definitions", async () => {
  const p = provider();
  const existingLegacy = { version: 2, query: { query: "legacy query" } };
  p.endpoints.set(activeName, existingLegacy);
  const manifest = buildManifest({
    environment: args.environment,
    datasetId: "sole-staging",
    activatedAt: args.at,
    schemaVersion: 2,
  });
  const preview = await provisionAnalytics({
    ...args,
    env: new Proxy({}, { get: () => assert.fail("dry run read credentials") }),
    fetch: () => assert.fail("dry run accessed network"),
  });
  assert.equal(preview.mode, "dry-run");
  assert.deepEqual(preview.manifest, manifest);
  assert.equal(Object.hasOwn(manifest, "optionalMinimizedArchiveSql"), false);
  assert.equal(Object.hasOwn(manifest.scope, "financialSource"), false);
  assert.equal(Object.hasOwn(manifest.scope, "behaviorArchiveCutoff"), false);
  const first = await write(p);
  assert.equal(first.createdEndpoints, 7);
  assert.equal(first.verifiedEndpoints, 7);
  assert.deepEqual(
    p.writes
      .filter(({ path }) => path.endsWith("/endpoints/"))
      .map(({ body }) => body.name)
      .sort(),
    behaviorNames,
  );
  assert.equal(p.endpoints.get(activeName), existingLegacy);
  assert.equal(
    p.reads.some((path) => path.includes("/endpoints/sole_analytics_")),
    false,
  );
  for (const name of behaviorNames) {
    const definition = manifest.endpoints.find((candidate) => candidate.name === name);
    const stored = p.endpoints.get(name);
    assert.equal(stored.version, 1);
    assert.equal(stored.is_materialized, false);
    assert.equal(stored.query.query, definition.sql);
    assert.match(stored.query.query, /\bFROM events\b/);
    assert.doesNotMatch(
      stored.query.query,
      /analytics_(?:financial|purchase_link|behavior)_export|sole_analytics_probe_v1/,
    );
    assert.ok(p.reads.includes(base + `endpoints/${name}/?version=1`));
  }
  const priorWrites = p.writes.length;
  assert.equal((await write(p)).verifiedEndpoints, 7);
  assert.equal(p.writes.length, priorWrites);
});

test("default refuses a conflicting pinned native definition before adding any endpoint", async () => {
  const p = provider();
  await write(p);
  p.writes.length = 0;
  p.endpoints.delete("sole_behavior_sessions");
  const stale = p.endpoints.get("sole_behavior_active");
  p.endpoints.set("sole_behavior_active", {
    ...stale,
    query: { ...stale.query, query: "SELECT 0" },
  });
  await assert.rejects(write(p), /pinned PostHog Endpoint definition/);
  assert.equal(p.writes.length, 0);
});

test("foreign project, key reuse, foreign pagination and invalid variable type fail before writes", async () => {
  const p = provider();
  p.control.foreignProject = true;
  await assert.rejects(write(p), /pairing/);
  p.control.foreignProject = false;
  await assert.rejects(
    write(p, { ...env, POSTHOG_PROVISIONING_KEY: operatorKey }),
    /credential/,
  );
  for (const next of [
    "https://foreign.example" + base + "insight_variables/?offset=1",
    host + "/api/projects/502/insight_variables/?offset=1",
    host + base + "insight_variables/",
  ]) {
    p.control.next = next;
    await assert.rejects(write(p), /pagination/);
  }
  p.control.next = null;
  p.variables.set("start_inclusive", {
    code_name: "start_inclusive",
    id: "11a87d84-6ef4-4c36-8dfd-987654321000",
    type: "Boolean",
  });
  await assert.rejects(write(p), /variable/);
  assert.equal(p.writes.length, 0);
});

test("rejects oversize streamed JSON before entering the write phase", async () => {
  const p = provider();
  p.control.oversizedPage = true;
  await assert.rejects(write(p), (error) => {
    assert.match(error.message, /response size/);
    assert.doesNotMatch(error.message, new RegExp(canary));
    return true;
  });
  assert.equal(p.writes.length, 0);
});

test("existing query, pins and activity/materialization conflicts stay untouched", async () => {
  const p = provider();
  await write(p);
  p.writes.length = 0;
  const target = "sole_behavior_sessions";
  const good = p.endpoints.get(target);
  for (const diff of [
    { query: { ...good.query, query: "SELECT 1" } },
    { query: { ...good.query, variables: {} } },
    { version: 2 },
    { is_active: false },
    { endpoint_is_active: false },
    { is_materialized: true },
    { materialization: { enabled: true } },
  ]) {
    p.endpoints.set(target, { ...good, ...diff });
    await assert.rejects(write(p), /definition/);
  }
  p.endpoints.set(target, good);
  p.control.currentVersion = 2;
  await assert.rejects(write(p), /definition/);
  assert.equal(p.writes.length, 0);
});

test("reconciles variable duplicates and ambiguous endpoint writes using GET only", async () => {
  for (const key of ["lostResponse", "endpointConflict"]) {
    const p = provider();
    p.control.variableConflict = true;
    p.control.pinnedDelayed = true;
    p.control[key] = true;
    assert.equal((await write(p)).verifiedEndpoints, 7);
    assert.equal(p.writes.length, 7 + p.variables.size);
  }
});

test("an unresolved write never triggers another POST or exposes response bodies", async () => {
  const p = provider();
  p.control.rejectWithoutWrite = true;
  await assert.rejects(write(p), (error) => {
    assert.match(error.message, /unconfirmed/);
    assert.doesNotMatch(error.stack, new RegExp(canary));
    return true;
  });
  assert.equal(p.writes.filter((r) => r.path.endsWith("/endpoints/")).length, 1);
});

test("rejects legacy provisioning flags before contacting a provider", () => {
  const run = (...flags) =>
    spawnSync(
      process.execPath,
      [
        "scripts/provision-admin-analytics.mjs",
        "--environment",
        args.environment,
        "--at",
        args.at,
        ...flags,
      ],
      { encoding: "utf8" },
    );
  for (const flags of [["--legacy"], ["--archive-cutoff", args.at]]) {
    const result = run(...flags);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Invalid analytics provisioning arguments/);
  }
  assert.equal(JSON.parse(run().stdout).manifest.endpoints.length, 7);
});

test("keeps the seven deployed v1 definitions and bindings byte-for-byte", () => {
  const pinned = {
    staging: "8439ff0d3b66636521c8c9fdad1cbdf1fd83c74f4b85c204acd44db942567cd4",
    production: "f47cf5b08e7b5bfdb136a4a736fc1de0f707d636b3e99e8ad3d01cee9352e9cd",
  };
  for (const [environment, fingerprint] of Object.entries(pinned)) {
    const { manifest, variables } = planProvisioning({
      environment,
      at: "2026-11-27T18:00:00Z",
    });
    assert.equal(
      createHash("sha256")
        .update(JSON.stringify({ endpoints: manifest.endpoints, variables }))
        .digest("hex"),
      fingerprint,
    );
  }
});

test("detects a competing native revision during pinned readback before making writes", async () => {
  const p = provider();
  await write(p);
  p.writes.length = 0;
  p.control.advanceOnPinned = "sole_behavior_active";
  await assert.rejects(write(p), /current PostHog Endpoint definition/);
  assert.equal(p.writes.length, 0);
});
