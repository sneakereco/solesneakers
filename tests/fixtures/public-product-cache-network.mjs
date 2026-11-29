// Loaded before Next's fetch patch. Reject external fetches; never load live credentials.
const original = globalThis.fetch;
const allowed = new Set((process.env.PRODUCT_CACHE_FIXTURE_ORIGINS ?? "").split(","));
globalThis.fetch = function fixtureFetch(input, init) {
  const url = new URL(
    typeof input === "string" || input instanceof URL ? input : input.url,
  );
  if (!allowed.has(url.origin)) throw new Error("Cache fixture blocked external fetch");
  return original.call(this, input, init);
};
