import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { createWriteStream } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { once } from "node:events";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { startPublicProductFixture } from "../tests/fixtures/public-product-cache.mjs";
import { runProductCacheScenarios, assertProductCacheTraceOutput } from "../tests/integration/public-product-cache.test.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = resolve(
  root,
  ".superpowers/sdd/2026-11-28-production-reliability-followup",
);
async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}
function childEnvironment(fixtureUrl, appUrl) {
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
    PUBLIC_PRODUCT_READ_TRACE: process.env.PUBLIC_PRODUCT_READ_TRACE === "1" ? "1" : "",
  };
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    await once(child, "close");
  } finally {
    clearTimeout(timer);
  }
}
async function main() {
  const args = process.argv.slice(2);
  if (args.some((arg) => !["--scenario=all"].includes(arg)))
    throw new Error("Usage: node scripts/test-public-product-cache.mjs --scenario=all");
  await mkdir(scratch, { recursive: true });
  const fixture = await startPublicProductFixture();
  const appUrl = "http://127.0.0.1:" + (await freePort());
  const env = childEnvironment(fixture.url, appUrl);
  const next = resolve(root, "node_modules/next/dist/bin/next");
  const log = createWriteStream(resolve(scratch, "real-next-cache.log"), { flags: "w" });
  let app;
  let build;
  const abort = async () => {
    await stop(app);
    await stop(build);
  };
  const onSignal = () => {
    void abort().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    {
      console.log(
        "Building actual Next application with loopback-only fixture configuration",
      );
      build = spawn(process.execPath, [next, "build"], {
        cwd: root,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      build.stdout.pipe(log, { end: false });
      build.stderr.pipe(log, { end: false });
      const timer = setTimeout(() => build.kill("SIGKILL"), 600000);
      try {
        const [code] = await once(build, "close");
        if (code !== 0)
          throw new Error("Fixture build failed; see private real-next-cache.log");
      } finally {
        clearTimeout(timer);
      }
    }
    app = spawn(
      process.execPath,
      [next, "start", "--hostname", "127.0.0.1", "--port", new URL(appUrl).port],
      { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    app.stdout.pipe(log, { end: false });
    app.stderr.pipe(log, { end: false });
    let ready = false;
    for (let i = 0; i < 100; i++) {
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
      await delay(250);
    }
    if (!ready) throw new Error("Fixture app readiness timed out");
    const results = await runProductCacheScenarios({
      appUrl,
      fixture,
      progress: (message) => console.log(message),
    });
    await stop(app);
    app = undefined;
    await new Promise((done) => log.write("", done));
    assertProductCacheTraceOutput(await readFile(resolve(scratch, "real-next-cache.log"), "utf8"), env.PUBLIC_PRODUCT_READ_TRACE === "1");
    for (const result of results) console.log(JSON.stringify(result));
    console.log("Real Next product cache scenarios passed: " + results.length);
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await abort();
    await fixture.close();
    await new Promise((done) => log.end(done));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

