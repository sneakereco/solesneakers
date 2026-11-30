import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { assertProductCacheTraceOutput } from "../integration/public-product-cache.test.mjs";

function traceRecords() {
  const rows = [];
  for (const [index, stage] of [
    "complete",
    "before_headers",
    "after_headers",
  ].entries()) {
    const id = "10000000-0000-4000-8000-" + String(index + 1).padStart(12, "0");
    rows.push({
      event: "public_product_read",
      cacheReadId: id,
      cacheReadStage: "before_headers",
      abortSource: "none",
      outcome: "observe",
    });
    rows.push({
      event: "public_product_read",
      cacheReadId: id,
      cacheReadStage: stage,
      abortSource: stage === "complete" ? "none" : "deadline",
      outcome: stage === "complete" ? "completed" : "failed",
    });
  }
  return rows;
}
test("compiled trace validation rejects orphan starts", () => {
  const rows = traceRecords();
  rows.push({
    event: "public_product_read",
    cacheReadId: "10000000-0000-4000-8000-000000000099",
    cacheReadStage: "before_headers",
    abortSource: "none",
    outcome: "observe",
  });
  assert.throws(
    () => assertProductCacheTraceOutput(rows.map(JSON.stringify).join("\n"), true),
    /unsettled/,
  );
});
test("compiled trace validation rejects duplicate starts", () => {
  const rows = traceRecords();
  rows.push(rows[0]);
  assert.throws(
    () => assertProductCacheTraceOutput(rows.map(JSON.stringify).join("\n"), true),
    /start/,
  );
});
test("original-refresh verification rejects aborted, replaced, or prematurely closed reads", async () => {
  const { assertOriginalRefreshCompleted } = await import(
    "../integration/public-product-cache.test.mjs"
  );
  const completed = { closedAt: 30, aborted: false };
  assert.doesNotThrow(() => assertOriginalRefreshCompleted(completed, 20, 1, 1));
  assert.throws(
    () => assertOriginalRefreshCompleted({ ...completed, aborted: true }, 20, 1, 1),
    /aborted/,
  );
  assert.throws(() => assertOriginalRefreshCompleted(completed, 20, 2, 1), /replacement/);
  assert.throws(
    () => assertOriginalRefreshCompleted({ ...completed, closedAt: 10 }, 20, 1, 1),
    /requester/,
  );
});
test("cold failure verification rejects successful generic and streamed not-found responses", async () => {
  const { assertColdProductFailure } = await import(
    "../integration/public-product-cache.test.mjs"
  );
  const aborted = { aborted: true, headersSent: true, startedAt: 0, closedAt: 15000 };
  assert.doesNotThrow(() =>
    assertColdProductFailure({ status: 500, html: "Server error" }, aborted, 15050),
  );
  assert.throws(
    () =>
      assertColdProductFailure({ status: 200, html: "generic fallback" }, aborted, 15050),
    /error boundary/,
  );
  assert.throws(
    () =>
      assertColdProductFailure(
        {
          status: 200,
          html: '<template data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"></template>',
        },
        aborted,
        15050,
      ),
    /not.found/i,
  );
});

async function runNetworkProbe(url, allowedOrigin, logPath) {
  const guard = fileURLToPath(
    new URL("./public-product-cache-network.mjs", import.meta.url),
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(guard).href,
      "--input-type=module",
      "-e",
      "try { await fetch(" +
        JSON.stringify(url) +
        "); console.log('returned'); } catch { console.log('caught'); }",
    ],
    {
      env: {
        ...process.env,
        PRODUCT_CACHE_FIXTURE_ORIGINS: allowedOrigin,
        PRODUCT_CACHE_FIXTURE_NETWORK_LOG: logPath,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  const timer = setTimeout(() => child.kill(), 5000);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  try {
    const [code] = await once(child, "close");
    assert.equal(code, 0);
    return output;
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
test("network guard independently records a swallowed disallowed request", async () => {
  const dir = await mkdtemp(join(tmpdir(), "public-cache-network-"));
  const logPath = join(dir, "violations.jsonl");
  try {
    assert.match(
      await runNetworkProbe("http://127.0.0.1:1/never", "http://127.0.0.1:2", logPath),
      /caught/,
    );
    const log = await readFile(logPath, "utf8").catch(() => "");
    assert.match(log, /forbidden_origin/);
    assert.doesNotMatch(log, /127\.0\.0\.1/);
  } finally {
    await unlink(logPath).catch(() => {});
    await rmdir(dir);
  }
});
test("network guard rejects redirects without contacting their destination", async () => {
  let destinationHits = 0;
  const destination = createServer((_req, res) => {
    destinationHits++;
    res.end("external");
  });
  const redirect = createServer((_req, res) => {
    res.writeHead(302, {
      location: "http://127.0.0.1:" + destination.address().port + "/outside",
    });
    res.end();
  });
  const dir = await mkdtemp(join(tmpdir(), "public-cache-network-"));
  const logPath = join(dir, "violations.jsonl");
  try {
    destination.listen(0, "127.0.0.1");
    await once(destination, "listening");
    redirect.listen(0, "127.0.0.1");
    await once(redirect, "listening");
    const origin = "http://127.0.0.1:" + redirect.address().port;
    assert.match(await runNetworkProbe(origin + "/redirect", origin, logPath), /caught/);
    assert.equal(destinationHits, 0);
    assert.match(await readFile(logPath, "utf8"), /redirect/);
  } finally {
    await new Promise((done) => redirect.close(done));
    await new Promise((done) => destination.close(done));
    await unlink(logPath).catch(() => {});
    await rmdir(dir);
  }
});
test("owned process timeout terminates descendants that hold inherited pipes", async () => {
  const { spawnOwnedProcess, waitForOwnedProcess } = await import(
    "./public-product-cache-process.mjs"
  );
  const program =
    "const {spawn}=require('node:child_process'); const p=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:['ignore','inherit','inherit']}); console.log(p.pid); setInterval(()=>{},1000);";
  const child = spawnOwnedProcess(process.execPath, ["-e", program], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let descendant;
  try {
    const [data] = await once(child.stdout, "data");
    descendant = Number(String(data).trim());
    assert.ok(descendant > 0);
    await assert.rejects(waitForOwnedProcess(child, 200), /timed out/);
    let gone = false;
    for (let i = 0; i < 30; i++) {
      try {
        process.kill(descendant, 0);
      } catch {
        gone = true;
        break;
      }
      await new Promise((done) => setTimeout(done, 100));
    }
    assert.equal(gone, true, "owned descendant survived timeout");
  } finally {
    child.kill();
    if (descendant) {
      try {
        process.kill(descendant);
      } catch {}
    }
  }
});
