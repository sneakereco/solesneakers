import assert from "node:assert/strict";
import { createServer } from "node:net";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startPublicProductFixture } from "../tests/fixtures/public-product-cache.mjs";
import {
  spawnOwnedProcess,
  stopOwnedProcess,
  waitForOwnedProcess,
} from "../tests/fixtures/public-product-cache-process.mjs";
import {
  runProductCacheScenarios,
  assertProductCacheTraceOutput,
} from "../tests/integration/public-product-cache.test.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = resolve(root, ".superpowers/public-product-cache");
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}
function childEnvironment(fixtureUrl, appUrl, networkLog, lifecycleLog) {
  const env = {};
  for (const key of Object.keys(process.env)) {
    if (
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(
        key,
      )
    )
      env[key] = process.env[key];
  }
  return {
    ...env,
    NODE_ENV: "production",
    CI: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_OPTIONS:
      "--import=" +
      pathToFileURL(resolve(root, "tests/fixtures/public-product-cache-network.mjs"))
        .href,
    PRODUCT_CACHE_FIXTURE_ORIGINS: fixtureUrl + "," + appUrl,
    PRODUCT_CACHE_FIXTURE_NETWORK_LOG: networkLog,
    PRODUCT_CACHE_FIXTURE_LIFECYCLE_LOG: lifecycleLog,
    NEXT_PUBLIC_SITE_URL: appUrl,
    NEXT_PUBLIC_SUPABASE_URL: fixtureUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-public-key",
    SUPABASE_SECRET_KEY: "fixture-secret-key",
    SUPABASE_DB_URL: "postgresql://fixture:fixture@127.0.0.1:1/fixture",
    UPSTASH_REDIS_REST_URL: fixtureUrl,
    UPSTASH_REDIS_REST_TOKEN: "fixture-redis",
    ADMIN_SESSION_SECRET: "fixture-admin-secret",
    ORDER_ACCESS_TOKEN_SECRET: "fixture-order-secret",
    CHECKOUT_IDENTITY_HMAC_SECRET: "fixture-checkout-identity-secret-32",
    CRON_SECRET: "fixture-cron-secret-at-least-32-characters",
    SES_SMTP_HOST: "127.0.0.1",
    SES_SMTP_USER: "fixture",
    SES_SMTP_PASS: "fixture",
    SHIPPO_API_TOKEN: "fixture",
    SHIPPO_WEBHOOK_TOKEN: "fixture",
    SQUARE_ENVIRONMENT: "sandbox",
    SQUARE_APPLICATION_ID: "fixture",
    SQUARE_LOCATION_ID: "fixture",
    SQUARE_ACCESS_TOKEN: "fixture",
    TURNSTILE_SECRET_KEY: "fixture",
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: "fixture",
    PUBLIC_PRODUCT_READ_TRACE: "",
  };
}
async function finishLog(log) {
  if (!log || log.writableEnded) return;
  await new Promise((done, reject) =>
    log.end((error) => (error ? reject(error) : done())),
  );
}
async function main() {
  const args = process.argv.slice(2);
  if (
    args.some(
      (arg) =>
        ![
          "--scenario=all",
          "--trace=both",
          "--trace=on",
          "--trace=off",
          "--webpack",
        ].includes(arg),
    )
  )
    throw new Error(
      "Usage: node scripts/test-public-product-cache.mjs --scenario=all --trace=both [--webpack]",
    );
  const selection = args.find((arg) => arg.startsWith("--trace="))?.slice(8) ?? "both";
  const modes = selection === "both" ? ["off", "on"] : [selection];
  await mkdir(scratch, { recursive: true });
  const networkLog = resolve(scratch, "cache-network-violations.jsonl");
  const lifecycleLog = resolve(scratch, "cache-request-lifetimes.jsonl");
  await writeFile(networkLog, "", { mode: 0o600 });
  await writeFile(lifecycleLog, "", { mode: 0o600 });
  const fixture = await startPublicProductFixture();
  const appUrl = "http://127.0.0.1:" + (await freePort());
  const baseEnv = childEnvironment(fixture.url, appUrl, networkLog, lifecycleLog);
  const next = resolve(root, "node_modules/next/dist/bin/next");
  const controller = new AbortController();
  let app, build, output;
  const abort = async () => {
    await Promise.all([stopOwnedProcess(app), stopOwnedProcess(build)]);
  };
  const onSignal = () => {
    controller.abort(new DOMException("Interrupted", "AbortError"));
    void abort().catch(() => {});
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  const assertNetwork = async () => {
    assert.equal(
      (await readFile(networkLog, "utf8")).trim(),
      "",
      "A child attempted a forbidden fetch or redirect; see private network report",
    );
  };
  try {
    console.log(
      "Building actual Next application with loopback-only fixture configuration",
    );
    output = createWriteStream(resolve(scratch, "real-next-cache-build.log"), {
      flags: "w",
    });
    build = spawnOwnedProcess(
      process.execPath,
      [next, "build", ...(args.includes("--webpack") ? ["--webpack"] : [])],
      {
        cwd: root,
        env: { ...baseEnv, PRODUCT_CACHE_FIXTURE_LIFECYCLE_LOG: "" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    build.stdout.pipe(output, { end: false });
    build.stderr.pipe(output, { end: false });
    const result = await waitForOwnedProcess(build, 600000);
    await finishLog(output);
    output = undefined;
    if (result.code !== 0) throw new Error("Fixture build failed; see private build log");
    await assertNetwork();
    for (const mode of modes) {
      controller.signal.throwIfAborted();
      const appLog = resolve(scratch, "real-next-cache-" + mode + ".log");
      output = createWriteStream(appLog, { flags: "w" });
      app = spawnOwnedProcess(
        process.execPath,
        [next, "start", "--hostname", "127.0.0.1", "--port", new URL(appUrl).port],
        {
          cwd: root,
          env: { ...baseEnv, PUBLIC_PRODUCT_READ_TRACE: mode === "on" ? "1" : "" },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      app.stdout.pipe(output, { end: false });
      app.stderr.pipe(output, { end: false });
      let ready = false;
      for (let i = 0; i < 100; i++) {
        controller.signal.throwIfAborted();
        if (app.exitCode !== null || app.signalCode !== null)
          throw new Error("Fixture app exited before readiness");
        try {
          const response = await fetch(appUrl + "/robots.txt", {
            signal: AbortSignal.timeout(1000),
            redirect: "manual",
          });
          await response.arrayBuffer();
          if (response.status < 500) {
            ready = true;
            break;
          }
        } catch {
          /* startup only */
        }
        await delay(250, undefined, { signal: controller.signal });
      }
      if (!ready) throw new Error("Fixture app readiness timed out");
      console.log("Running real cache scenarios; tracing=" + mode);
      const results = await runProductCacheScenarios({
        appUrl,
        fixture,
        signal: controller.signal,
        progress: (message) => console.log(message),
        readLifecycle: async () =>
          (await readFile(lifecycleLog, "utf8"))
            .trim()
            .split(/\r?\n/)
            .filter(Boolean)
            .map((line) => JSON.parse(line)),
      });
      // Wait for all admitted fills to settle while the process is still alive.
      const settlementDeadline = Date.now() + 10000;
      for (;;) {
        try {
          await new Promise((done) => output.write("", done));
          assertProductCacheTraceOutput(await readFile(appLog, "utf8"), mode === "on");
          break;
        } catch (error) {
          if (Date.now() >= settlementDeadline) throw error;
          await delay(100, undefined, { signal: controller.signal });
        }
      }
      await stopOwnedProcess(app);
      app = undefined;
      await finishLog(output);
      output = undefined;
      assertProductCacheTraceOutput(await readFile(appLog, "utf8"), mode === "on");
      await assertNetwork();
      for (const scenario of results)
        console.log(JSON.stringify({ trace: mode, ...scenario }));
      console.log(
        "Real Next product cache scenarios passed: " +
          results.length +
          " (trace " +
          mode +
          ")",
      );
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    try {
      await abort();
    } finally {
      await fixture.close();
      await finishLog(output);
    }
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = error.name === "AbortError" ? 130 : 1;
});
