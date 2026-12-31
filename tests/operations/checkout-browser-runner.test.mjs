import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const runnerUrl = new URL("../browser/checkout-hardening.mjs", import.meta.url);
async function runner() {
  assert.match(
    await readFile(runnerUrl, "utf8"),
    /export async function runCheckoutBrowserChecks/,
    "The aggregate runner must expose its gate execution boundary",
  );
  return (await import(runnerUrl.href)).runCheckoutBrowserChecks;
}
async function collect(flags = []) {
  const calls = [];
  await (
    await runner()
  )((...args) => {
    calls.push(args);
    return Promise.resolve();
  }, flags);
  return calls;
}

test("runs every unique browser suite once and keeps both runtime/fault controls", async () => {
  const calls = await collect();
  assert.deepEqual(calls, [
    [
      "chromium-runtime",
      [
        "--input-type=module",
        "-e",
        'import {chromium} from "@playwright/test"; const b=await chromium.launch(); await b.close()',
      ],
    ],
    [
      "original-basket-row-disappeared",
      [
        "--test",
        "--test-reporter=tap",
        "src/Modules/Cart/Tests/Features/ManageBasket/retained-cart.browser.mjs",
      ],
      {
        env: { CHECKOUT_GATE_FAULT: "cart" },
        expectedFailure: "original basket row disappeared before confirmation",
        propagateFailure: false,
      },
    ],
    [
      "retained-cart",
      [
        "--test",
        "src/Modules/Cart/Tests/Features/ManageBasket/retained-cart.browser.mjs",
      ],
    ],
    ["fixture", ["--test", "tests/browser/checkout-hardening-fixture.test.mjs"]],
    [
      "identity-and-validation",
      ["--test", "src/Modules/Cart/Tests/Features/ManageBasket/basket-state.browser.mjs"],
    ],
    [
      "original-units",
      [
        "--test",
        "src/Modules/Cart/Tests/Features/ManageBasket/purchase-capture.browser.mjs",
      ],
    ],
    [
      "availability",
      [
        "--test",
        "src/Modules/Cart/Tests/Features/ValidateBasket/availability.browser.mjs",
      ],
    ],
    [
      "discount-flow",
      [
        "--test",
        "src/Modules/Pricing/Tests/Features/ResolvePrices/discount-flow.browser.test.mjs",
      ],
    ],
    [
      "price-freshness",
      [
        "--test",
        "src/Modules/Pricing/Tests/Features/ResolvePrices/price-freshness.browser.test.mjs",
      ],
    ],
    [
      "guest-context",
      [
        "--test",
        "src/Modules/Checkout/Tests/Features/Preparation/guest-context.browser.test.mjs",
      ],
    ],
    [
      "observations",
      [
        "--test",
        "src/Modules/Checkout/Tests/Features/Outcomes/checkout-outcome.browser.mjs",
      ],
    ],
    ["final-payment", ["--test", "tests/browser/checkout-final-payment.mjs"]],
    ...[
      "payment-methods",
      "checkout-ui",
      "shipping-validation",
      "admin-transaction-detail",
      "admin-button-contrast",
      "shipping-settings-modal",
      "admin-shipping-addresses",
      "admin-shipping-together",
      "admin-shipping-review",
      "ux-checkout",
      "ux-receipt-authority",
      "ux-account-auth",
      "checkout-next-handoff",
    ].map((name) => [name, ["tests/browser/" + name + ".mjs"]]),
  ]);
  assert.deepEqual(
    calls.map(([name]) => name),
    [
      "chromium-runtime",
      "original-basket-row-disappeared",
      "retained-cart",
      "fixture",
      "identity-and-validation",
      "original-units",
      "availability",
      "discount-flow",
      "price-freshness",
      "guest-context",
      "observations",
      "final-payment",
      "payment-methods",
      "checkout-ui",
      "shipping-validation",
      "admin-transaction-detail",
      "admin-button-contrast",
      "shipping-settings-modal",
      "admin-shipping-addresses",
      "admin-shipping-together",
      "admin-shipping-review",
      "ux-checkout",
      "ux-receipt-authority",
      "ux-account-auth",
      "checkout-next-handoff",
    ],
  );
  const commands = calls.map(([, args]) => args);
  const outcome =
    "src/Modules/Checkout/Tests/Features/Outcomes/checkout-outcome.browser.mjs";
  assert.deepEqual(
    commands.filter((args) => args.includes(outcome)),
    [["--test", outcome]],
  );
  assert.ok(
    commands.every(
      (args) => !args.some((arg) => /checkout-(success|progress)\.mjs$/.test(arg)),
    ),
  );
  for (const args of commands.filter(([first]) => first !== "--input-type=module")) {
    const file = args.at(-1);
    assert.ok(
      (await readFile(new URL("../../" + file, import.meta.url), "utf8")).length,
      file,
    );
  }
  for (const [wrapper, pattern] of [
    ["checkout-success", "^receipt "],
    ["checkout-progress", "^actual "],
  ]) {
    const source = await readFile(
      new URL(`../browser/${wrapper}.mjs`, import.meta.url),
      "utf8",
    );
    assert.ok(source.includes(outcome) && source.includes(pattern), wrapper);
  }
});

test("keeps the original basket fault injection and explicit broken-gate behavior", async () => {
  const normal = (await collect())[1];
  const broken = (await collect(["--break-cart"]))[1];
  assert.equal(
    normal[2].expectedFailure,
    "original basket row disappeared before confirmation",
  );
  assert.equal(normal[2].env.CHECKOUT_GATE_FAULT, "cart");
  assert.equal(normal[2].propagateFailure, false);
  assert.equal(broken[2].propagateFailure, true);
});

test("ordinary suite failures stop the runner and remain failures", async () => {
  const visited = [];
  const failure = Error("fixture suite failed");
  await assert.rejects(
    (await runner())((name) => {
      visited.push(name);
      return name === "observations" ? Promise.reject(failure) : Promise.resolve();
    }),
    (error) => error === failure,
  );
  assert.equal(visited.at(-1), "observations");
});

test("invalid arguments cannot bypass the browser checks", async () => {
  let calls = 0;
  await assert.rejects(
    (await runner())(() => {
      calls++;
      return Promise.resolve();
    }, ["--skip"]),
    /Unexpected checkout browser arguments/,
  );
  assert.equal(calls, 0);
});

test("four browser shards retain the exact complete commands and fault options", async () => {
  const full = await collect();
  const combined = [];
  for (const shard of [1, 2, 3, 4]) {
    const calls = await collect([`--shard=${shard}/4`]);
    assert.deepEqual(calls[0], full[0]);
    assert.ok(calls.length > 1);
    combined.push(...calls.slice(1));
  }
  const ordered = (calls) => [...calls].sort(([a], [b]) => a.localeCompare(b));
  assert.deepEqual(ordered(combined), ordered(full.slice(1)));
  assert.equal(new Set(combined.map(([name]) => name)).size, 24);
});

test("browser fault injection remains a failing gate on its owning shard", async () => {
  const calls = await collect(["--shard=1/4", "--break-cart"]);
  assert.equal(
    calls.find(([name]) => name === "original-basket-row-disappeared")[2]
      .propagateFailure,
    true,
  );
});

for (const flags of [
  ["--shard=0/4"],
  ["--shard=5/4"],
  ["--shard=1/3"],
  ["--shard="],
  ["--shard=01/4"],
  ["--shard=1/4", "--shard=2/4"],
  ["--break-cart", "--break-cart"],
  ["--shard=2/4", "--break-cart"],
]) {
  test(`browser rejects ${flags.join(" ")} before executing any gate`, async () => {
    let visited = 0;
    await assert.rejects(
      (await runner())(async () => {
        visited++;
      }, flags),
    );
    assert.equal(visited, 0);
  });
}
