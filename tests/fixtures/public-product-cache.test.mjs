import assert from "node:assert/strict";
import test from "node:test";
import { startPublicProductFixture } from "./public-product-cache.mjs";

const id = "10000000-0000-4000-8000-000000000001";
test("product fixture serves changes and records incomplete-body cancellation", async () => {
  const fixture = await startPublicProductFixture();
  try {
    fixture.setProduct(id, "First");
    const url = fixture.url + "/rest/v1/products?id=eq." + id;
    assert.equal((await (await fetch(url)).json())[0].name, "First");
    fixture.setProduct(id, "Changed");
    assert.equal((await (await fetch(url)).json())[0].name, "Changed");
    fixture.setMode(id, "stall_body");
    const controller = new AbortController();
    const response = await fetch(url, { signal: controller.signal });
    const body = response.text();
    controller.abort();
    await assert.rejects(body, { name: "AbortError" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(fixture.reads.at(-1).headersSent, true);
    assert.equal(fixture.reads.at(-1).aborted, true);
    assert.deepEqual(fixture.unexpected, []);
  } finally {
    await fixture.close();
  }
});
test("product fixture rejects unknown routes and never forwards them", async () => {
  const fixture = await startPublicProductFixture();
  try {
    assert.equal((await fetch(fixture.url + "/unexpected")).status, 500);
    assert.deepEqual(fixture.unexpected, [{ method: "GET", path: "/unexpected" }]);
  } finally {
    await fixture.close();
  }
});
