import assert from "node:assert/strict";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createCheckoutGate } from "./checkout-gate.mjs";

const marker = "stock stayed at 1 after the database rejected a negative balance";
test("browser failure diagnostics expose only bounded owned source locations and codes", async () => {
  const { browserFailureDiagnostics } = await import("./checkout-gate.mjs");
  const output = browserFailureDiagnostics(
    [
      "AssertionError [ERR_ASSERTION]: private-provider-payload",
      "    at TestContext.<anonymous> (file:///home/runner/work/solesneakers/solesneakers/src/Modules/Cart/Tests/Features/ManageBasket/purchase-capture.browser.mjs:123:9)",
      "    at file:///home/runner/work/solesneakers/solesneakers/tests/browser/measurement-sdk-boundary.mjs:456:2",
      "    at C:\\repo\\tests\\browser\\checkout-ui.mjs:123:9",
      "    at C:\\private\\customer-record.mjs:30:1",
      "    at /repo/tests/browser/private-secret.mjs:9:1",
      "    at /repo/tests/browser/measurement-sdk-boundary.mjs:0:2",
      "    at /repo/tests/browser/measurement-sdk-boundary.mjs:456:2",
      "TimeoutError: private-token",
    ].join("\n"),
  );
  assert.deepEqual(output, {
    errorTypes: ["AssertionError", "TimeoutError"],
    codes: ["ERR_ASSERTION"],
    locations: [
      "src/Modules/Cart/Tests/Features/ManageBasket/purchase-capture.browser.mjs:123:9",
      "tests/browser/measurement-sdk-boundary.mjs:456:2",
      "tests/browser/checkout-ui.mjs:123:9",
    ],
  });
  assert.doesNotMatch(JSON.stringify(output), /private|provider|payload|token|customer/);
});
test("measurement diagnostics identify the replay assertion and last completed suite", async () => {
  const { browserFailureDiagnostics } = await import("./checkout-gate.mjs");
  const output = browserFailureDiagnostics(
    [
      "PASS browser trigger sites: storefront, safe search, size selection with mouse and keyboard, stockout, cart, checkout",
      "PASS installed PostHog boundary: sanitized event dispatched; SDK failure preserved cart and checkout",
      "Installed PostHog checkout replay wire and lifecycle checks passed. private-value",
      "AssertionError [ERR_ASSERTION]: private-payload",
      "    at file:///home/runner/work/solesneakers/solesneakers/tests/browser/checkout-replay.mjs:387:14 {",
      "    at /other/tests/browser/checkout-replay-secret.mjs:38:1",
    ].join("\n"),
  );
  assert.deepEqual(output, {
    errorTypes: ["AssertionError"],
    codes: ["ERR_ASSERTION"],
    locations: ["tests/browser/checkout-replay.mjs:387:14"],
    lastCompletedMeasurementSuite: "measurement-sdk-boundary",
  });
  assert.doesNotMatch(JSON.stringify(output), /private|secret|home|runner/);
});
test("failed browser gates retain failure status and publish safe assertion locations", async (t) => {
  const gate = await createCheckoutGate("browser");
  const logs = t.mock.method(console, "log", () => {});
  await assert.rejects(
    gate("diagnostic-probe", [
      "--input-type=module",
      "-e",
      'const e=Error("private-provider-payload");e.stack="Error: private-provider-payload\\n    at /repo/tests/browser/measurement-sdk-boundary.mjs:777:8";throw e;',
    ]),
    /browser gate failed/,
  );
  const output = logs.mock.calls.map(({ arguments: args }) => args.join(" ")).join("\n");
  assert.match(output, /measurement-sdk-boundary\.mjs:777:8/);
  assert.doesNotMatch(output, /private-provider-payload/);
});
const runner = await createCheckoutGate("diagnostic-regression");
const child = `
  import test from "node:test";
  const {CHECKOUT_PROBE_SCENARIO:scenario, CHECKOUT_PROBE_MARKER:marker} = process.env;
  test("stock", () => {
    if (scenario === "incidental-marker" || scenario === "outside-record") {
      console.log(marker);
      throw Error("unrelated failure");
    }
    if (scenario === "misleading-summary") console.log("fail 1");
    throw Error(marker);
  });
  if (["additional-failure","misleading-summary"].includes(scenario)) test("independent", () => { throw Error("second failure"); });
`;
const dir = await mkdtemp(join(tmpdir(), "checkout-tap-probe-"));
const file = join(dir, "probe.test.mjs");
await writeFile(file, child, { flag: "wx", mode: 0o600 });
test.after(async () => {
  await unlink(file);
  await rmdir(dir);
});
const supervised = ["--test", "--test-reporter=tap", file];
// The DB launcher prints fixture diagnostics before forwarding the child TAP.
// An error-looking line outside the TAP record must never identify its cause.
const wrapper = `
  import {spawnSync} from "node:child_process";
  console.log("  error: '"+process.env.CHECKOUT_PROBE_MARKER+"'");
  const child = spawnSync(process.execPath,process.argv.slice(1),{stdio:"inherit"});
  process.exitCode=child.status ?? 2;
`;
const run = (scenario) =>
  runner(
    scenario,
    scenario === "outside-record"
      ? ["--input-type=module", "-e", wrapper, "--", ...supervised]
      : supervised,
    {
      expectedFailure: marker,
      env: {
        NODE_TEST_CONTEXT: undefined,
        CHECKOUT_PROBE_SCENARIO: scenario,
        CHECKOUT_PROBE_MARKER: marker,
      },
    },
  );

for (const scenario of [
  "incidental-marker",
  "additional-failure",
  "misleading-summary",
  "outside-record",
]) {
  test("fault gate refuses " + scenario, async () => {
    await assert.rejects(run(scenario), /fault injection inconclusive/);
  });
}
test("fault gate recognizes the single identified error", () =>
  run("identified-rejection"));

const fixtureDiagnostics = `
  if (process.env.CHECKOUT_GATE_DIAGNOSTICS !== "true") process.exit(2);
  const lines = [
    "CHECKOUT_FIXTURE_PHASE done docker-start",
    "CHECKOUT_FIXTURE_PHASE start clone",
    "CHECKOUT_FIXTURE_PHASE done clone private-phase-value",
    "CHECKOUT_FIXTURE_PHASE done directory-cleanup",
    "CHECKOUT_FIXTURE_ERROR AssertionError ERR_ASSERTION tests/database/fixtures/checkout-hardening.mjs:123",
    "CHECKOUT_FIXTURE_ERROR Error 57014 -",
    "CHECKOUT_FIXTURE_ERROR Error ECONNREFUSED /private/path.mjs:10",
    "CHECKOUT_FIXTURE_ERROR Error UNRECOGNIZED_CODE scripts/test-checkout-hardening-db.mjs:12",
    "CHECKOUT_FIXTURE_ERROR Error ECONNRESET scripts/test-checkout-hardening-db.mjs:12 private-context",
    "private-raw-error",
  ];
  for (const line of lines) console.error(line);
  process.exitCode = 1;
`;

for (const expectedFailure of [marker, undefined]) {
  const gate = expectedFailure ? "fault" : "required";
  test(
    gate + " gate reports only validated fixture diagnostics when it fails",
    async (t) => {
      const logs = t.mock.method(console, "log", () => {});
      await assert.rejects(
        runner(
          gate + "-setup-failure",
          ["--input-type=module", "-e", fixtureDiagnostics],
          {
            expectedFailure,
          },
        ),
        expectedFailure ? /fault injection inconclusive/ : /gate failed/,
      );
      const output = logs.mock.calls
        .map(({ arguments: args }) => args.join(" "))
        .join("\n");
      assert.match(output, /fixture=clone:start cleanup=directory-cleanup:done/);
      assert.match(output, /exit=1 tap=absent/);
      assert.match(
        output,
        /AssertionError:ERR_ASSERTION@tests\/database\/fixtures\/checkout-hardening\.mjs:123/,
      );
      assert.match(output, /Error:57014@-/);
      assert.doesNotMatch(output, /private-|ECONNRESET|ECONNREFUSED|UNRECOGNIZED_CODE/);
    },
  );
}
