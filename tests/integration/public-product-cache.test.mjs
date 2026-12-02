import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { get } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { computeCacheBustingSearchParam } from "next/dist/shared/lib/router/utils/cache-busting-search-param.js";

async function until(check, message, timeout = 22000, signal) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (await check()) return;
    await delay(100, undefined, { signal });
  }
  assert.fail(message);
}
async function disconnectResponse(url, signal, headers) {
  return new Promise((resolve, reject) => {
    let intentional = false;
    const timer = setTimeout(() => {
      request.destroy();
      reject(new Error("Disconnect probe timed out"));
    }, 5000);
    const request = get(url, { signal, headers }, (response) => {
      const incomplete = !response.complete;
      intentional = true;
      response.once("close", () => {
        clearTimeout(timer);
        resolve({ status: response.statusCode, incomplete, endedAt: Date.now() });
      });
      response.destroy();
    });
    request.once("error", (error) => {
      clearTimeout(timer);
      if (!intentional) reject(error);
    });
  });
}
export function assertOriginalRefreshCompleted(
  read,
  requesterEndedAt,
  actualCount,
  expectedCount,
) {
  assert.equal(read.aborted, false, "original refresh was aborted");
  assert.ok(
    read.closedAt > requesterEndedAt,
    "original refresh did not outlive its requester",
  );
  assert.equal(
    actualCount,
    expectedCount,
    "a replacement fetch hid the original refresh outcome",
  );
}
export function assertColdProductFailure(result, read, elapsedMs) {
  const html = result.html.replaceAll('\\"', '"');
  assert.notEqual(result.status, 404, "cold failure rendered a not-found response");
  assert.doesNotMatch(
    html,
    /NEXT_HTTP_ERROR_FALLBACK;404|NEXT_NOT_FOUND|<h1[^>]*>\s*We couldn(?:'|&apos;|&#x27;)t find this page|<title>Product Not Found/i,
    "cold failure rendered a not-found boundary",
  );
  const boundary =
    /data-dgst="\d+"|:E\{"digest":"\d+"|<h1[^>]*>\s*Something went wrong\s*<\/h1>/.test(
      html,
    );
  assert.ok(
    (result.status >= 500 && result.status <= 599) || (result.status === 200 && boundary),
    "cold failure must produce a real error boundary or HTTP 5xx",
  );
  assert.equal(read.aborted, true, "cold deadline did not cancel outgoing read");
  assert.equal(read.headersSent, true);
  assert.ok(
    read.closedAt - read.startedAt < 18000 && elapsedMs < 19000,
    "cold failure exceeded its finite budget",
  );
}
export async function runProductCacheScenarios({
  appUrl,
  fixture,
  signal,
  progress = () => {},
  readLifecycle,
}) {
  // Each trace mode gets fresh keys even when the production build is reused.
  const ids = Array.from({ length: 13 }, () => randomUUID());
  const results = [];
  const wait = (ms) => delay(ms, undefined, { signal });
  const waitUntil = (check, message, timeout) => until(check, message, timeout, signal);
  const reads = (id) => fixture.reads.filter((read) => read.productId === id);
  const count = (id) => reads(id).length;
  const request = async (id) => {
    const deadline = AbortSignal.timeout(22000);
    const response = await fetch(appUrl + "/store/" + id, {
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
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
    await waitUntil(async () => {
      const result = await request(id);
      if (!result.html.includes("<title>CacheV2Product" + index)) return false;
      hasProduct(result, "CacheV2Product" + index);
      return true;
    }, "refresh did not expose changed product " + index);
  };
  const warmWithoutReplacement = async (id, index, expectedCount) => {
    // Let SDK decoding and Next's asynchronous cache write finish after HTTP close.
    await wait(500);
    hasProduct(await request(id), "CacheV2Product" + index);
    await wait(100);
    assert.equal(count(id), expectedCount, "a replacement fetch populated the cache");
  };
  for (const [index, id] of ids.entries())
    fixture.setProduct(id, "CacheV1Product" + index);
  progress("Filling ordinary product caches through actual page and metadata");
  for (const [index, id] of ids.entries()) {
    if (index === 8) continue;
    hasProduct(await request(id), "CacheV1Product" + index);
    const filled = count(id);
    hasProduct(await request(id), "CacheV1Product" + index);
    assert.equal(count(id), filled, "warm cache hit fetched the product");
    assert.equal(filled, 1, "metadata and page did not share a cold read");
  }
  results.push({ scenario: "cold_fill_and_warm_hit", passed: true });
  for (const [index, id] of ids.entries())
    fixture.setProduct(id, "CacheV2Product" + index);
  progress("Waiting for the production 60-second cache interval");
  await wait(62000);
  hasProduct(await request(ids[0]), "CacheV1Product0");
  await recover(ids[0], 0);
  results.push({ scenario: "refresh_replaces_changed_content", passed: true });

  progress("Checking platform lifetime retention for RSC navigation and prefetch");
  for (const [index, prefetch, disconnect] of [
    [10, false, false],
    [11, true, false],
    [12, true, true],
  ]) {
    const id = ids[index];
    const probeId = randomUUID();
    const before = count(id);
    const release = fixture.holdProduct(id);
    const headers = {
      RSC: "1",
      ...(prefetch ? { "Next-Router-Prefetch": "1" } : {}),
      "x-product-cache-lifecycle": probeId,
    };
    const rscUrl = new URL("/store/" + id, appUrl);
    rscUrl.searchParams.set(
      "_rsc",
      await computeCacheBustingSearchParam(prefetch ? "1" : undefined),
    );
    try {
      let requesterEndedAt;
      if (disconnect) {
        const ended = await disconnectResponse(rscUrl, signal, headers);
        assert.equal(ended.status, 200);
        assert.equal(ended.incomplete, true);
        requesterEndedAt = ended.endedAt;
      } else {
        const response = await fetch(rscUrl, {
          headers,
          signal: AbortSignal.timeout(5000),
          redirect: "manual",
        });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("content-type"), /text\/x-component/);
        assert.match(await response.text(), new RegExp("CacheV1Product" + index));
        requesterEndedAt = Date.now();
      }
      await waitUntil(() => count(id) > before, "RSC background fill did not start");
      const original = reads(id)[before];
      await waitUntil(
        async () =>
          (await readLifecycle()).some(
            (row) => row.id === probeId && row.phase === "response_closed",
          ),
        "RSC response did not close",
      );
      const closed = (await readLifecycle()).find(
        (row) => row.id === probeId && row.phase === "response_closed",
      );
      assert.ok(
        closed.pending > 0,
        "RSC refresh was orphaned at response close: no platform waitUntil retained it",
      );
      await wait(300);
      assert.equal(
        original.closedAt,
        undefined,
        "RSC refresh settled before the held read was released",
      );
      assert.equal(
        (await readLifecycle()).filter((row) => row.id === probeId).at(-1).pending > 0,
        true,
      );
      release();
      await waitUntil(
        async () =>
          (await readLifecycle()).filter((row) => row.id === probeId).at(-1)?.pending ===
          0,
        "RSC platform lifetime did not settle after refresh",
      );
      assertOriginalRefreshCompleted(original, requesterEndedAt, count(id), before + 1);
      await warmWithoutReplacement(id, index, before + 1);
      const unrelated = await fetch(appUrl + "/refunds", {
        signal: AbortSignal.timeout(5000),
      });
      assert.equal(unrelated.status, 200);
      await unrelated.text();
      results.push({
        scenario: disconnect
          ? "rsc_prefetch_disconnect_retains_refresh"
          : prefetch
            ? "rsc_prefetch_retains_refresh"
            : "rsc_navigation_retains_refresh",
        passed: true,
      });
    } finally {
      release();
    }
  }

  progress("Proving the original fill survives response completion and disconnect");
  for (const [index, disconnect] of [
    [2, false],
    [9, true],
  ]) {
    const id = ids[index];
    const before = count(id);
    const release = fixture.holdProduct(id);
    try {
      let requesterEndedAt;
      if (disconnect) {
        const ended = await disconnectResponse(appUrl + "/store/" + id, signal);
        assert.equal(ended.status, 200);
        assert.equal(
          ended.incomplete,
          true,
          "probe consumed the whole response instead of disconnecting",
        );
        requesterEndedAt = ended.endedAt;
      } else {
        hasProduct(await request(id), "CacheV1Product" + index);
        requesterEndedAt = Date.now();
      }
      await waitUntil(() => count(id) > before, "original background fill did not start");
      const original = reads(id)[before];
      await wait(500);
      assert.equal(
        original.closedAt,
        undefined,
        "original fill stopped while held after requester ended",
      );
      release();
      await waitUntil(
        () => original.closedAt,
        "original fill did not settle after release",
      );
      assertOriginalRefreshCompleted(original, requesterEndedAt, count(id), before + 1);
      await warmWithoutReplacement(id, index, before + 1);
      results.push({
        scenario: disconnect
          ? "disconnect_does_not_cancel_background_fill"
          : "response_end_does_not_cancel_background_fill",
        passed: true,
      });
    } finally {
      release();
    }
  }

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
  progress("Checking finite stale failures and recovery");
  for (const { id, index, mode, before } of failed) {
    await waitUntil(
      () =>
        count(id) > before &&
        reads(id)
          .slice(before)
          .every((read) => read.closedAt),
      "fault did not settle: " + mode,
    );
    const faultReads = reads(id).slice(before);
    if (mode.startsWith("stall_")) {
      assert.equal(faultReads.length, 1, "a timeout was retried outside its budget");
      assert.equal(
        faultReads[0].aborted,
        true,
        "deadline did not cancel outgoing HTTP stream",
      );
      assert.ok(faultReads[0].closedAt - faultReads[0].startedAt < 18000);
      assert.equal(faultReads[0].headersSent, mode === "stall_body");
    } else if (mode === "http_403")
      assert.equal(faultReads.length, 1, "authorization error was retried");
    else assert.ok(faultReads.length <= 2, "network retry limit exceeded");
    fixture.setMode(id, "ok");
    hasProduct(await request(id), "CacheV1Product" + index);
    await recover(id, index);
    results.push({
      scenario: "stale_failure_retains_then_recovers",
      fault: mode,
      passed: true,
    });
  }

  progress("Holding one product while another refreshes to changed content");
  const releaseBlocked = fixture.holdProduct(ids[6]);
  const overlapBefore = [count(ids[6]), count(ids[7])];
  try {
    const requests = Array.from({ length: 20 }, (_, i) => request(ids[i < 10 ? 6 : 7]));
    const overlap = await Promise.all(requests);
    for (const result of overlap) assert.equal(result.status, 200);
    await waitUntil(() => count(ids[6]) > overlapBefore[0], "held product did not start");
    await waitUntil(
      () =>
        count(ids[7]) > overlapBefore[1] &&
        reads(ids[7])
          .slice(overlapBefore[1])
          .every((read) => read.closedAt),
      "unrelated product was blocked by a pending refresh",
      5000,
    );
    assert.ok(
      reads(ids[6])
        .slice(overlapBefore[0])
        .every((read) => !read.closedAt),
      "blocked product was released prematurely",
    );
    await warmWithoutReplacement(ids[7], 7, count(ids[7]));
    assert.ok(
      reads(ids[6])
        .slice(overlapBefore[0])
        .every((read) => !read.closedAt),
      "independence was checked after releasing the blocker",
    );
    releaseBlocked();
    await waitUntil(
      () =>
        reads(ids[6])
          .slice(overlapBefore[0])
          .every((read) => read.closedAt),
      "held refreshes did not settle",
    );
    assert.ok(
      reads(ids[6])
        .slice(overlapBefore[0])
        .every((read) => !read.aborted),
    );
    await warmWithoutReplacement(ids[6], 6, count(ids[6]));
    results.push({
      scenario: "same_and_different_product_overlap",
      passed: true,
      outgoingReads: [count(ids[6]) - overlapBefore[0], count(ids[7]) - overlapBefore[1]],
    });
  } finally {
    releaseBlocked();
  }

  fixture.setMode(ids[8], "stall_body");
  const coldStartedAt = Date.now();
  const coldFailure = await request(ids[8]);
  await waitUntil(() => reads(ids[8])[0]?.closedAt, "cold request was not cancelled");
  assert.equal(count(ids[8]), 1, "cold timeout retried unexpectedly");
  assertColdProductFailure(coldFailure, reads(ids[8])[0], Date.now() - coldStartedAt);
  fixture.setMode(ids[8], "ok");
  hasProduct(await request(ids[8]), "CacheV2Product8");
  assert.equal(count(ids[8]), 2, "cold failure was cached or recovery used extra reads");
  results.push({ scenario: "cold_failure_is_not_cached_as_missing", passed: true });
  assert.deepEqual(fixture.unexpected, [], "unimplemented provider endpoint");
  return results;
}

export function assertProductCacheTraceOutput(output, enabled) {
  const records = output
    .split(/\r?\n/)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    })
    .filter((entry) => entry.event === "public_product_read" && entry.cacheReadId);
  if (!enabled) {
    assert.equal(records.length, 0, "tracing enabled without opt-in");
    return 0;
  }
  assert.ok(
    records.some(
      (entry) => entry.outcome === "completed" && entry.cacheReadStage === "complete",
    ),
    "production compilation lost successful observations",
  );
  for (const stage of ["before_headers", "after_headers"])
    assert.ok(
      records.some(
        (entry) =>
          entry.outcome === "failed" &&
          entry.cacheReadStage === stage &&
          entry.abortSource === "deadline",
      ),
      "missing production trace for timed out " + stage,
    );
  const groups = new Map();
  for (const entry of records) {
    assert.match(entry.cacheReadId, /^[a-f0-9-]{36}$/i);
    assert.ok(
      ["before_headers", "after_headers", "complete"].includes(entry.cacheReadStage),
    );
    assert.ok(["deadline", "parent", "none"].includes(entry.abortSource));
    if (!groups.has(entry.cacheReadId)) groups.set(entry.cacheReadId, []);
    groups.get(entry.cacheReadId).push(entry);
  }
  for (const rows of groups.values()) {
    assert.equal(
      rows.filter(
        (entry) =>
          entry.outcome === "observe" && entry.cacheReadStage === "before_headers",
      ).length,
      1,
      "each admitted fill needs exactly one start",
    );
    assert.equal(
      rows.filter((entry) => entry.outcome === "completed" || entry.outcome === "failed")
        .length,
      1,
      "unsettled or duplicate application terminal event",
    );
    assert.ok(
      rows.filter((entry) => entry.outcome !== "retry").length <= 4,
      "observation budget exceeded",
    );
  }
  return records.length;
}
