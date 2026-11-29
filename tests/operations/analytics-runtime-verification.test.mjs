import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import {
  verifyAnalyticsRuntime,
  vercelAnalyticsTransport,
} from "../../scripts/verify-analytics-runtime.mjs";
import {
  analyticsConfigurationFingerprint,
  analyticsPublicBuildFingerprint,
} from "../../src/Modules/Analytics/Source/Features/Configuration/deployment-identity.ts";
import {
  readNativeRetentionPolicy,
  rollingNativeRetentionFloor,
} from "../../src/Modules/Analytics/Source/Features/Configuration/native-retention.ts";

test("native retention accepts strict UTC instants and preserves microseconds", () => {
  for (const retainedFrom of [
    "2026-11-27T18:00:00Z",
    "2024-02-29T23:59:59.123456Z",
    "2000-02-29T00:00:00.1Z",
    "0000-01-01T00:00:00Z",
  ]) {
    assert.deepEqual(
      readNativeRetentionPolicy({
        POSTHOG_NATIVE_RETENTION_MONTHS: "none",
        POSTHOG_NATIVE_RETAINED_FROM: retainedFrom,
      }),
      { months: null, retainedFrom },
    );
  }
});

test("native retention rejects invalid calendar dates, times and UTC syntax", () => {
  for (const retainedFrom of [
    undefined,
    "2026-02-29T00:00:00Z",
    "1900-02-29T00:00:00Z",
    "2026-04-31T00:00:00Z",
    "2026-13-01T00:00:00Z",
    "2026-11-27T24:00:00Z",
    "2026-11-27T18:60:00Z",
    "2026-11-27T18:00:60Z",
    "2026-11-27T18:00Z",
    "2026-11-27T18:00:00+00:00",
    "2026-11-27T18:00:00.1234567Z",
    "2026-11-27T18:00:00Z\n",
  ]) {
    assert.equal(
      readNativeRetentionPolicy({
        POSTHOG_NATIVE_RETENTION_MONTHS: "none",
        POSTHOG_NATIVE_RETAINED_FROM: retainedFrom,
      }),
      null,
      String(retainedFrom),
    );
  }
});
const env = {
  VERCEL_PROJECT_ID: "prj_1WYPAufHsDO7qrv5FOhSynqeZski",
  CRON_SECRET: "synthetic-secret",
  DEPLOYMENT_URL: "https://soles-stg.vercel.app",
  NEXT_PUBLIC_POSTHOG_ENABLED: "true",
  NEXT_PUBLIC_MEASUREMENT_ENVIRONMENT: "staging",
  NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com",
  NEXT_PUBLIC_POSTHOG_PROJECT_KEY: "phc_fixture",
  POSTHOG_QUERY_API_KEY: "synthetic-private-query",
  ANALYTICS_IDENTITY_SECRET: "synthetic-private-identity",
};
const identity = {
  enabled: true,
  environment: "staging",
  configurationSha256: analyticsConfigurationFingerprint(env),
  publicBuildSha256: analyticsPublicBuildFingerprint({
    environment: "staging",
    host: env.NEXT_PUBLIC_POSTHOG_HOST,
    projectKey: env.NEXT_PUBLIC_POSTHOG_PROJECT_KEY,
  }),
};
test("verifies effective private settings and compiled public settings with an authenticated read", async () => {
  let calls = 0;
  const result = await verifyAnalyticsRuntime("staging", env, async (url, options) => {
    calls++;
    assert.equal(url.pathname, "/api/cron/analytics");
    assert.equal(url.search, "?inspect=1");
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + env.CRON_SECRET);
    return Response.json(identity);
  });
  assert.equal(calls, 1);
  assert.equal(result.runtimeVerified, true);
  assert.doesNotMatch(JSON.stringify(result), /synthetic|phc_fixture/);
});
test("requires both deployed replay settings to match an explicit enablement", async () => {
  const replay = { ...env, NEXT_PUBLIC_POSTHOG_REPLAY_ENABLED: "true" };
  for (const settings of [
    { replayEnabled: false, runtimeReplayEnabled: true },
    { replayEnabled: true, runtimeReplayEnabled: false },
    {},
  ]) {
    await assert.rejects(
      verifyAnalyticsRuntime("staging", replay, () =>
        Promise.resolve(Response.json({ ...identity, ...settings })),
      ),
      /analytics_runtime_configuration_mismatch/,
    );
  }
  await verifyAnalyticsRuntime("staging", replay, () =>
    Promise.resolve(
      Response.json({
        ...identity,
        replayEnabled: true,
        runtimeReplayEnabled: true,
      }),
    ),
  );
});
test("requires the active native retention policy to match deployment", async () => {
  const retainedFrom = "2026-11-27T18:00:00Z";
  const retained = {
    ...env,
    POSTHOG_NATIVE_RETENTION_MONTHS: "none",
    POSTHOG_NATIVE_RETAINED_FROM: retainedFrom,
  };
  await assert.rejects(
    verifyAnalyticsRuntime("staging", retained, () =>
      Promise.resolve(Response.json(identity)),
    ),
    /analytics_runtime_configuration_mismatch/,
  );
  await verifyAnalyticsRuntime("staging", retained, () =>
    Promise.resolve(
      Response.json({
        ...identity,
        nativeRetention: { months: null, retainedFrom },
      }),
    ),
  );
});

test("rolling native retention stays monotonic across a clamped UTC midnight", () => {
  assert.equal(
    rollingNativeRetentionFloor(new Date("2026-03-30T23:59:59.999Z"), 1),
    "2026-02-28T23:59:59.999999Z",
  );
  assert.equal(
    rollingNativeRetentionFloor(new Date("2026-03-31T00:00:00Z"), 1),
    "2026-02-28T23:59:59.999999Z",
  );
  assert.equal(
    rollingNativeRetentionFloor(new Date("2026-04-01T00:00:00Z"), 1),
    "2026-03-01T00:00:00.000Z",
  );
});
for (const [name, change] of [
  [
    "stale runtime secret",
    {
      configurationSha256: analyticsConfigurationFingerprint({
        ...env,
        POSTHOG_QUERY_API_KEY: "different",
      }),
    },
  ],
  [
    "stale disabled public bundle",
    { publicBuildSha256: analyticsPublicBuildFingerprint(null) },
  ],
  ["wrong environment", { environment: "production" }],
  ["disabled server delivery", { enabled: false }],
])
  test("rejects " + name, async () => {
    await assert.rejects(
      verifyAnalyticsRuntime("staging", env, () =>
        Promise.resolve(Response.json({ ...identity, ...change })),
      ),
      /analytics_runtime_configuration_mismatch/,
    );
  });
test("rejects wrong project/origin before sending credentials", async () => {
  const transport = () => {
    assert.fail("unexpected request");
  };
  await assert.rejects(
    verifyAnalyticsRuntime("production", env, transport),
    /scope_invalid/,
  );
  await assert.rejects(
    verifyAnalyticsRuntime(
      "staging",
      { ...env, DEPLOYMENT_URL: "https://attacker.example" },
      transport,
    ),
    /origin_invalid/,
  );
});

test("preserves production's explicitly disabled fallback when public configuration is incomplete", async () => {
  const partial = {
    ...env,
    VERCEL_PROJECT_ID: "prj_ROOpjgDuPj2405JzeR1yG4iRtFMf",
    DEPLOYMENT_URL: "https://www.solesneakersnc.com",
    NEXT_PUBLIC_MEASUREMENT_ENVIRONMENT: "production",
    NEXT_PUBLIC_POSTHOG_PROJECT_KEY: "",
    NEXT_PUBLIC_POSTHOG_REPLAY_ENABLED: "true",
  };
  const result = await verifyAnalyticsRuntime("production", partial, () =>
    Promise.resolve(
      Response.json({
        enabled: false,
        environment: null,
        configurationSha256: "unused_disabled_settings",
        publicBuildSha256: analyticsPublicBuildFingerprint(null),
      }),
    ),
  );
  assert.equal(result.enabled, false);
});

const cliEnv = {
  ...env,
  VERCEL_TOKEN: "synthetic-vercel-credential",
  VERCEL_ORG_ID: "team_yj8Rl9ibCXwtdttRrYPhnLcD",
};
test("authenticates the exact protected deployment through Vercel without forwarding the CLI token as a curl argument", async () => {
  let calls = 0;
  const transport = vercelAnalyticsTransport(cliEnv, async (command, args, options) => {
    calls++;
    assert.equal(command, "vercel");
    assert.deepEqual(args.slice(0, 4), [
      "curl",
      env.DEPLOYMENT_URL + "/api/cron/analytics?inspect=1",
      "--scope",
      cliEnv.VERCEL_ORG_ID,
    ]);
    assert.ok(args.includes("Authorization: Bearer " + env.CRON_SECRET));
    assert.ok(args.includes("--fail"));
    assert.ok(args.includes("--max-redirs"));
    for (const unsafe of [
      "--token",
      cliEnv.VERCEL_TOKEN,
      "--location",
      "-L",
      "--config",
      "--next",
      "--yes",
    ])
      assert.equal(args.includes(unsafe), false);
    assert.equal(options.env.VERCEL_TOKEN, cliEnv.VERCEL_TOKEN);
    assert.ok(options.timeout <= 45000);
    return { stdout: JSON.stringify(identity) + "\n200" };
  });
  assert.equal(
    (await verifyAnalyticsRuntime("staging", cliEnv, transport)).runtimeVerified,
    true,
  );
  assert.equal(calls, 1);
});
test("keeps provider process errors and credential-bearing output out of verification failures", async () => {
  const transport = vercelAnalyticsTransport(cliEnv, () => {
    throw Error("private " + cliEnv.VERCEL_TOKEN + " " + env.CRON_SECRET);
  });
  await assert.rejects(verifyAnalyticsRuntime("staging", cliEnv, transport), (error) => {
    assert.equal(error.message, "analytics_runtime_inspection_unavailable");
    assert.doesNotMatch(String(error), /synthetic|private/);
    return true;
  });
});
test("rejects invalid protected-access credentials before launching a process", () => {
  for (const candidate of [
    { ...cliEnv, VERCEL_TOKEN: "" },
    { ...cliEnv, VERCEL_ORG_ID: "team_other" },
  ])
    assert.throws(
      () => vercelAnalyticsTransport(candidate, () => assert.fail("unexpected process")),
      /scope_invalid/,
    );
});
test("keeps project and origin validation ahead of authenticated CLI access", async () => {
  const transport = vercelAnalyticsTransport(cliEnv, () =>
    assert.fail("unexpected process"),
  );
  await assert.rejects(
    verifyAnalyticsRuntime("production", cliEnv, transport),
    /scope_invalid/,
  );
  await assert.rejects(
    verifyAnalyticsRuntime(
      "staging",
      { ...cliEnv, DEPLOYMENT_URL: "https://attacker.example" },
      transport,
    ),
    /origin_invalid/,
  );
});
test("does not count redirects or malformed CLI output as a verified deployment", async () => {
  for (const stdout of [
    "redirect\n302",
    JSON.stringify(identity),
    JSON.stringify(identity) + "\ninvalid",
  ]) {
    const transport = vercelAnalyticsTransport(cliEnv, async () => ({ stdout }));
    await assert.rejects(
      verifyAnalyticsRuntime("staging", cliEnv, transport),
      /inspection_unavailable/,
    );
  }
});

test("both deployment guards run in a fresh checkout without application packages", (t) => {
  const root = mkdtempSync(join(tmpdir(), "sole-analytics-bootstrap-"));
  t.after(() => {
    assert.equal(dirname(root), tmpdir());
    assert.ok(basename(root).startsWith("sole-analytics-bootstrap-"));
    rmSync(root, { recursive: true, force: true });
  });
  for (const file of [
    "scripts/check-analytics-deployment.mjs",
    "scripts/verify-analytics-runtime.mjs",
    "src/Modules/Analytics/Source/Features/Configuration/native-retention.ts",
    "src/Modules/Analytics/Source/Features/Configuration/deployment-identity.ts",
  ]) {
    const target = join(root, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(resolve(file), target);
  }
  writeFileSync(
    join(root, "bootstrap.mjs"),
    `import { checkDeployment } from "./scripts/check-analytics-deployment.mjs";
import { verifyAnalyticsRuntime } from "./scripts/verify-analytics-runtime.mjs";
import { analyticsPublicBuildFingerprint } from "./src/Modules/Analytics/Source/Features/Configuration/deployment-identity.ts";
const env = {
  NEXT_PUBLIC_POSTHOG_ENABLED: "false",
  POSTHOG_NATIVE_RETENTION_MONTHS: "none",
  POSTHOG_NATIVE_RETAINED_FROM: "2026-11-27T18:00:00Z",
  VERCEL_PROJECT_ID: "prj_ROOpjgDuPj2405JzeR1yG4iRtFMf",
  CRON_SECRET: "synthetic-bootstrap",
  DEPLOYMENT_URL: "https://www.solesneakersnc.com",
};
checkDeployment("production", env, { NEXT_PUBLIC_POSTHOG_ENABLED: "false" });
await verifyAnalyticsRuntime("production", env, async () => Response.json({
  enabled: false,
  environment: null,
  publicBuildSha256: analyticsPublicBuildFingerprint(null),
}));
console.log("Both deployment guards passed without application packages.");
`,
  );
  const result = spawnSync(process.execPath, [join(root, "bootstrap.mjs")], {
    cwd: root,
    env: { SystemRoot: process.env.SystemRoot, NODE_NO_WARNINGS: "1" },
    encoding: "utf8",
    timeout: 10000,
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Both deployment guards passed/);
});
