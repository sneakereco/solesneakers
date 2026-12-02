import { appendFileSync } from "node:fs";
import "./public-product-cache-lifecycle.mjs";

// Preloaded in every owned Node child before Next's fetch patch.
const original = globalThis.fetch;
const allowed = new Set((process.env.PRODUCT_CACHE_FIXTURE_ORIGINS ?? "").split(","));
const logPath = process.env.PRODUCT_CACHE_FIXTURE_NETWORK_LOG;
function blocked(reason) {
  if (!logPath) throw new Error("Cache fixture network report is missing");
  appendFileSync(logPath, JSON.stringify({ reason }) + "\n", { mode: 0o600 });
  throw new Error("Cache fixture blocked network operation");
}
globalThis.fetch = async function fixtureFetch(input, init) {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? input : input.url,
  );
  if (!allowed.has(url.origin)) blocked("forbidden_origin");
  const response = await original.call(this, input, { ...init, redirect: "manual" });
  if (response.status >= 300 && response.status < 400) blocked("redirect");
  return response;
};
