# Apple Pay Failure Recovery and Diagnostics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Make Apple Pay setup failures visible and retain safe SDK failure evidence without a physical device.

**Architecture:** Extend the existing bounded diagnostic contract and reporter, then wire an explicit availability/error state into the existing Apple Pay lifecycle. Preserve the existing Instagram notice and its browser-switch guard. Exercise real React lifecycles with only the external Square SDK mocked.

**Tech Stack:** TypeScript, React, Next.js, Zod, existing Jest and Playwright harnesses.

**Spec:** `docs/superpowers/specs/2026-12-22-apple-pay-failure-diagnostics-design.md`

## Global Constraints

- No raw provider messages, stacks, full user agents, private checkout fields, or payment payloads in telemetry.
- No automatic payment retry, payment authorization changes, production deployment, or provider configuration changes.
- Preserve shipping validation, payment recovery, ownership, trusted-click behavior and alternative payment methods.
- Simulated browser coverage is separate from native iPhone/Instagram verification.

## Review Focus

- Unknown/custom SDK errors remain bounded and still show recovery.
- Retired generations and cleanup failures never replace a healthy current method with an error.
- Unresolved financial recovery blocks browser switching and retry actions that can disturb checkout.
- Private fields cannot cross any diagnostic serialization boundary.
- Observability errors never change payment outcomes or introduce extra provider calls.

### Task 1: Bounded SDK diagnostics

**Files:** `src/Modules/Checkout/Source/Features/Operations/{error-diagnostics,browser-diagnostic-contract,browser-diagnostics,lifecycle-event}.ts`, `src/app/api/checkout/diagnostics/route.ts`, `tests/unit/checkout-diagnostics.test.ts`.

**Interfaces:** Keep `reportCheckoutDiagnostic(input)` and `createCheckoutDiagnostics(method)` compatible. Add optional `sdkStage`, `secureContext`, `applePaySessionAvailable`, `topLevel` and `userActivation` fields. Export `createApplePayAvailabilityDiagnostics()` returning `stage(stage)`, `finish(outcome,error?)`, `cleanupFailure(error)`.

- [x] Add failing end-to-end serialization tests for recognized Square/DOM errors, setup stages/correlation, capabilities and warning severity, including rejection/removal of arbitrary private data.
- [x] Run the focused Jest diagnostics suite and confirm assertion failures.
- [x] Implement literal SDK classifications, strict bounded fields, best-effort availability tracking and failure warning severity.
- [x] Run diagnostic and lifecycle sanitizer suites; confirm passing assertions.

### Task 2: Visible recovery and lifecycle regression

**Files:** `src/components/checkout/{SquarePaymentMethods,ExpressCheckoutMethods}.tsx`, `tests/unit/express-checkout-methods.test.tsx`, `tests/browser/payment-methods.mjs`.

**Interfaces:** Add `applePayError?: "unavailable" | "unsupported"` to ExpressCheckoutMethods. Consume Task 1's tracker in the Apple Pay availability effect. Keep existing guarded InstagramCheckoutNotice.

- [x] Add failing tests for non-timeout initialization rejection, supported retry, successful retry clearing the error, unsupported behavior, cleanup failure, stale initialization and recovery-disabled retry. Confirm alternative payment methods remain available.
- [x] Run focused component tests and the browser regression to witness the silent-failure assertion fail.
- [x] Implement explicit current-generation failure state, staged setup/cleanup diagnostics and guarded retry. Do not change tokenization timing or authorization.
- [x] Run focused unit suites and Chromium/WebKit payment-method browser regressions.

### Task 3: Verify and review the complete change

- [x] Run TypeScript, ESLint and formatting checks appropriate to changed files; fix regressions.
- [x] Run the complete unit suite and relevant shipping/payment browser regressions.
- [x] Review the complete diff with a fresh reviewer, including Review Focus above; resolve material findings with regression tests.
- [x] Commit the verified change on `codex/apple-pay-diagnostics` and report evidence and native-device limitations.

## Execution Notes

The user approved the design and said to go ahead. Execute inline without another approval round. Use existing installed dependencies; invoke Node entry points directly because npm is unavailable in managed PowerShell. Use a Windows-native scratch ledger instead of bash-only bookkeeping scripts.

## Completed Verification

- Complete Jest unit suite: 253 suites and 2,008 tests passed.
- Payment lifecycle and Apple Pay recovery regression: passed in Chromium and WebKit with simulated SDK errors.
- Shipping validation/continuation regression: passed.
- TypeScript, changed-file ESLint, Prettier and git diff whitespace checks: passed.
- Fresh independent whole-change review completed. All three Important findings were reproduced and fixed: post-token shipping was mislabeled as SDK failure; unusual/falsy rejection handling interrupted diagnostics or recovery; TokenizationError was unclassified.
- The late-cleanup observation finding was treated as material to the approved diagnostic scope and fixed with an optional lifecycle observer; a failing observer cannot disturb the current method. An additional regression keeps simultaneous initialization and cleanup failures distinct.
- The browser fixture now retires held Afterpay/Cash App payment routes and waits for the intended processing navigation before the next case. This removes a confirmed fixture race without changing checkout behavior.
- Native iPhone/Instagram and real Apple Pay provider execution remain unverified. No production configuration or deployment changed.

Future production logs can be filtered by paymentMethod=applePay, outcome=failed and warning severity. Inspect sdkStage, errorType, errorCode and capability flags; correlate setup events by interactionId. Shipping/contact review failures after an accepted token use phase=review rather than sdkStage=tokenize. Unknown SDK reasons remain unknown instead of exposing arbitrary provider content.
