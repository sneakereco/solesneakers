import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";
import { transform } from "next/dist/build/swc/index.js";
import configModule from "next/dist/server/config.js";

test("production compiler retains sanitized observations and removes raw info", async () => {
  for (const key of [
    "NEXT_PUBLIC_SUPABASE_URL",
    "UPSTASH_REDIS_REST_URL",
    "NEXT_PUBLIC_SITE_URL",
  ])
    process.env[key] ??= "https://fixture.invalid";
  for (const key of [
    "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    "SUPABASE_SECRET_KEY",
    "SUPABASE_DB_URL",
    "SHIPPO_API_TOKEN",
    "SHIPPO_WEBHOOK_TOKEN",
    "UPSTASH_REDIS_REST_TOKEN",
    "SES_SMTP_HOST",
    "SES_SMTP_USER",
    "SES_SMTP_PASS",
    "ADMIN_SESSION_SECRET",
    "ORDER_ACCESS_TOKEN_SECRET",
  ])
    process.env[key] ??= "fixture-1234567890abcdef";
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  let config;
  try {
    config = await configModule.default("phase-production-build", process.cwd());
  } finally {
    process.env.NODE_ENV = previous;
  }
  const bundled = await build({
    entryPoints: ["src/lib/utils/log.ts"],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
  });
  const { code } = await transform(
    `${bundled.outputFiles[0].text}\nconsole.info("RAW_PRIVATE_MESSAGE");`,
    {
      filename: "logger.js",
      jsc: { parser: { syntax: "ecmascript" }, target: "es2022" },
      module: { type: "commonjs" },
      removeConsole: config.compiler.removeConsole,
    },
  );
  const lines = [];
  const compiledModule = { exports: {} };
  vm.runInNewContext(code, {
    module: compiledModule,
    exports: compiledModule.exports,
    URL,
    process: { env: {} },
    console: { info: (s) => lines.push(s), warn() {}, error() {} },
  });
  compiledModule.exports.log({
    level: "info",
    layer: "frontend",
    event: "catalog_read",
    route: "/store?q=PRIVATE_SEARCH",
    message: "PRIVATE_MESSAGE",
    email: "PRIVATE_EMAIL",
  });
  assert.equal(lines.length, 1);
  assert.equal(JSON.parse(lines[0]).event, "catalog_read");
  assert.equal(JSON.parse(lines[0]).route, "/store");
  assert.ok(!lines.join().includes("PRIVATE"));
});
