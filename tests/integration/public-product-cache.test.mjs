import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const ids = Array.from({ length: 9 }, () => randomUUID());
async function until(check, message, timeout = 22000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail(message);
}
export async function runProductCacheScenarios({ appUrl, fixture, progress = () => {} }) {
  const results = [];
  const count = (id) => fixture.reads.filter((read) => read.productId === id).length;
  const request = async (id) => {
    const response = await fetch(appUrl + "/store/" + id, {
      signal: AbortSignal.timeout(22000),
      redirect: "manual",
    });
    return { status: response.status, html: await response.text() };
  };
  const hasProduct = (result, name) => {
    assert.equal(result.status, 200);
    assert.match(result.html, new RegExp("<title>" + name));
    assert.match(result.html, new RegExp("<h1[^>]*>\\s*" + name + "\\s*</h1>"));
  };
  const recover = async (id, index) => {
    fixture.setMode(id, "ok");
    fixture.setDelay(id, 0);
    await until(async () => {
      const result = await request(id);
      if (!result.html.includes("<title>CacheV2Product" + index)) return false;
      hasProduct(result, "CacheV2Product" + index);
      return true;
    }, "refresh did not expose changed product " + index);
  };
  for (const [index, id] of ids.entries())
    fixture.setProduct(id, "CacheV1Product" + index);
  progress("Filling ordinary product caches through real page/metadata rendering");
  for (const [index, id] of ids.slice(0, 8).entries()) {
    hasProduct(await request(id), "CacheV1Product" + index);
    const filled = count(id);
    hasProduct(await request(id), "CacheV1Product" + index);
    assert.equal(count(id), filled, "warm cache hit unexpectedly fetched the product");
    assert.equal(filled, 1, "metadata and page did not share a cold read");
  }
  results.push({ scenario: "cold_fill_and_warm_hit", passed: true });
  for (const [index, id] of ids.entries())
    fixture.setProduct(id, "CacheV2Product" + index);
  progress("Waiting for the production 60-second cache interval");
  await delay(62000);

  hasProduct(await request(ids[0]), "CacheV1Product0");
  await recover(ids[0], 0);
  results.push({ scenario: "refresh_replaces_changed_content", passed: true });

  const failed = [];
  for (const [index, mode] of [
    [1, "stall_body"],
    [3, "stall_headers"],
    [4, "network_reset"],
    [5, "http_403"],
  ]) {
    const id = ids[index];
    fixture.setMode(id, mode);
    const before = count(id);
    hasProduct(await request(id), "CacheV1Product" + index);
    failed.push({ id, index, mode, before });
  }
  progress("Observing bounded stale refresh failures and request disconnect");
  fixture.setDelay(ids[2], 2000);
  const disconnectBefore = count(ids[2]);
  const controller = new AbortController();
  const disconnected = fetch(appUrl + "/store/" + ids[2], { signal: controller.signal })
    .then((response) => response.text())
    .catch((error) => {
      if (error.name !== "AbortError") throw error;
    });
  await until(() => count(ids[2]) > disconnectBefore, "disconnect refresh never started");
  controller.abort();
  await disconnected;
  await until(
    () => fixture.reads.filter((read) => read.productId === ids[2]).at(-1)?.closedAt,
    "background refresh did not finish after requester disconnect",
  );
  await recover(ids[2], 2);
  results.push({ scenario: "disconnect_does_not_cancel_background_fill", passed: true });

  for (const { id, index, mode, before } of failed) {
    await until(
      () =>
        count(id) > before &&
        fixture.reads
          .filter((read) => read.productId === id)
          .slice(before)
          .every((read) => read.closedAt),
      "fault did not settle: " + mode,
    );
    const faultReads = fixture.reads
      .filter((read) => read.productId === id)
      .slice(before);
    if (mode.startsWith("stall_")) {
      assert.equal(faultReads.length, 1, "a timeout was retried outside its budget");
      assert.equal(
        faultReads[0].aborted,
        true,
        "deadline did not reach outgoing HTTP stream",
      );
      assert.ok(
        faultReads[0].closedAt - faultReads[0].startedAt < 18000,
        "read exceeded deadline tolerance",
      );
      assert.equal(faultReads[0].headersSent, mode === "stall_body");
    } else if (mode === "http_403") {
      assert.equal(faultReads.length, 1, "authorization errors must not be retried");
    } else {
      assert.ok(
        faultReads.length <= 2,
        "transport retries exceeded the finite retry limit",
      );
    }
    fixture.setMode(id, "ok");
    // The next stale read must retain the last success while initiating recovery.
    hasProduct(await request(id), "CacheV1Product" + index);
    await recover(id, index);
    results.push({
      scenario: "stale_failure_retains_then_recovers",
      fault: mode,
      passed: true,
    });
  }

  fixture.setDelay(ids[6], 900);
  fixture.setDelay(ids[7], 50);
  const overlapBefore = [count(ids[6]), count(ids[7])];
  const requests = Array.from({ length: 20 }, (_, i) => request(ids[i < 10 ? 6 : 7]));
  const overlap = await Promise.all(requests);
  for (let i = 0; i < overlap.length; i++) assert.equal(overlap[i].status, 200);
  await recover(ids[7], 7);
  await recover(ids[6], 6);
  results.push({
    scenario: "same_and_different_product_overlap",
    passed: true,
    outgoingReads: [count(ids[6]) - overlapBefore[0], count(ids[7]) - overlapBefore[1]],
  });

  fixture.setMode(ids[8], "stall_body");
  const coldFailure = await request(ids[8]);
  assert.notEqual(coldFailure.status, 404, "upstream failure became a false 404");
  fixture.setMode(ids[8], "ok");
  await recover(ids[8], 8);
  results.push({ scenario: "cold_failure_is_not_cached_as_missing", passed: true });
  assert.deepEqual(fixture.unexpected, [], "app used an unimplemented provider endpoint");
  return results;
}

export function assertProductCacheTraceOutput(output, enabled) {
  const records = output.split(/\r?\n/).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  }).filter((entry) => entry.event === "public_product_read" && entry.cacheReadId);
  if (!enabled) {
    assert.equal(records.length, 0, "tracing unexpectedly enabled without opt-in");
    return 0;
  }
  assert.ok(records.some((entry) => entry.outcome === "completed" && entry.cacheReadStage === "complete"),
    "production compilation lost successful trace observations");
  for (const stage of ["before_headers", "after_headers"]) {
    assert.ok(records.some((entry) => entry.outcome === "failed" &&
      entry.cacheReadStage === stage && entry.abortSource === "deadline"),
      "missing production trace for timed out " + stage);
  }
  const terminalCounts = new Map();
  const observationCounts = new Map();
  for (const entry of records) {
    assert.match(entry.cacheReadId, /^[a-f0-9-]{36}$/i);
    assert.ok(["before_headers", "after_headers", "complete"].includes(entry.cacheReadStage));
    assert.ok(["deadline", "parent", "none"].includes(entry.abortSource));
    if (entry.outcome === "completed" || entry.outcome === "failed")
      terminalCounts.set(entry.cacheReadId, (terminalCounts.get(entry.cacheReadId) ?? 0) + 1);
    if (entry.outcome !== "retry")
      observationCounts.set(entry.cacheReadId, (observationCounts.get(entry.cacheReadId) ?? 0) + 1);
  }
  for (const count of terminalCounts.values()) assert.equal(count, 1, "duplicate application terminal event");
  for (const count of observationCounts.values()) assert.ok(count <= 4, "trace exceeded observation budget");
  return records.length;
}

