import { execFileSync } from "node:child_process";
execFileSync(
  process.execPath,
  [
    "--test",
    "--test-concurrency=1",
    "--test-name-pattern",
    "^actual |^lost submission response offers|^stalled processing handoff|^a retired guest credential",
    "tests/browser/checkout-final-payment.mjs",
    "src/Modules/Checkout/Tests/Features/Outcomes/checkout-outcome.browser.mjs",
  ],
  { stdio: "inherit" },
);
