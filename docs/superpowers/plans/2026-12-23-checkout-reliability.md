# Checkout Reliability Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Repair address-decision continuity and stalled payment recovery, then improve submission speed and retain useful private operational evidence.

**Architecture:** Preserve the existing review/final-submit protocol, atomic stock claim and durable financial recovery. Add narrowly scoped address evidence and local provider-operation ownership; remove duplicated work only where existing correctness checks remain intact. Persist sanitized diagnostics asynchronously in the existing Supabase backend.

**Tech Stack:** Next.js 16.3.3, React 19, TypeScript, Square Web Payments/Payments API, Supabase/Postgres, existing Jest and Playwright harnesses.

**Spec:** docs/superpowers/specs/2026-12-23-checkout-reliability-design.md (approved by the user on 2026-12-23 with “Approve and implement all phases”).

## Global Constraints

- Base is c5772602fc78bf14e0c659624ab8c9a736e17f5e; preserve merged Afterpay trusted-click, address and Apple Pay diagnostic fixes.
- Execute address continuity and stalled-payment recovery before submission optimization and durable logging.
- Provider soft delay is 15 seconds; maximum approval wait remains five minutes; route-handoff fallback is ten seconds; outcome observation remains 60 seconds.
- Address decision maximum lifetime is ten minutes and cannot extend an existing confirmation's expiry or the order's eligibility.
- Diagnostic retention is seven days with bounded automated daily deletion and no new paid vendor.
- Preserve owner/device/cart/address/amount bindings, strict apartment checks, stock priority, existing reservation duration, admission controls and a single provider dispatch winner.
- After submission may have started, recover the original financial identity; never automatically retry a payment or treat a timeout as financial proof.
- Retain no raw customer/provider/credential payloads in logs; diagnostic persistence must not delay or alter payment decisions.
- Use existing test frameworks and installed dependencies. Production mutations, deployments, provider settings and live charges are outside branch implementation.
- Worktree has no .codegraph directory: do not initialize or use CodeGraph here. Read relevant installed Next guides before framework edits.

## Review Focus

1. A guest or signed-in owner changes while provider approval is suspended: the late result must never submit under the new identity (Task 2).
2. Address proof survives the real reservation RPC, but a changed apartment or expired proof cannot authorize another address (Task 1).
3. A submission response disappears after dispatch: the same original order remains recoverable with no second provider call (Tasks 2 and 5).
4. An unauthenticated caller floods diagnostics or supplies private fields: storage remains bounded and private, and checkout remains usable (Task 4).
5. Request-local optimization accidentally reuses mutable pause, price, stock or financial state: eligibility must still be freshly checked (Task 3).

---

### Task 1: Preserve the authoritative address decision through payment

**Files:**

- Create: src/Modules/Checkout/Source/Features/Preparation/address-decision.ts
- Modify: src/Modules/Checkout/Source/Features/Preparation/prepare-checkout.ts
- Modify: src/Modules/Checkout/Source/Features/ContractCompatibility/shipping-confirmation-reader.ts (only metadata extraction if required; preserve boolean verification API)
- Modify: src/lib/checkout/shipping-address-confirmation.ts (only if required to expose verified expiry)
- Modify: src/repositories/checkout-reservation-repo.ts
- Modify: src/lib/checkout/create-direct-payment.ts
- Test: tests/unit/prepare-checkout.test.ts
- Test: tests/unit/create-direct-payment.test.ts
- Create/Test: src/Modules/Checkout/Tests/Features/Preparation/address-decision.test.ts
- Create/Test: src/Modules/Checkout/Tests/Features/Preparation/address-decision-flow.test.ts
- Extend the existing reservation database acceptance lane for real JSON evidence storage.

**Interfaces:**

- Consumes existing ShippingAddress normalization, server-verified confirmation, final-preparation cartHash/tenant/device/email/method and protectionEvidence JSON.
- Produces AddressDecision and createAddressDecision(input)/readCurrentAddressDecision(value, context) from address-decision.ts. Types contain kind, canonical address digest, checkout scope, decision/expiry timestamps and version 1. Context carries persisted address, owner/tenant/device/email/method/cart binding and current/order expiry time. Exact field naming is the implementer's choice but must be exported and documented for subsequent tasks.
- PaymentCheckout projects the saved decision and its required bindings. The trusted decision is never read from a browser boolean.

- [x] **Step 1: Add a failing cross-boundary regression.** Drive real preparation through an accepted suggestion, serialize the reserved protection evidence through repository-shaped data, and call final payment with a fixture that would return another suggestion. Assert one original address provider decision, one payment dispatch, and no contradictory final refusal. Keep unconfirmed suggestion rejection as a control.
- [x] **Step 2: Run the targeted regression and record the expected behavioral failure before changing production code.** Command: npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Tests/Features/Preparation/address-decision-flow.test.ts.
- [x] **Step 3: Implement the typed decision and carry it atomically through preparation -> reservation -> repository -> final validation.** A matching fresh decision skips Shippo; absent/invalid/expired evidence follows the compatibility path. Preserve explicit overrides and Apple Pay policy. Do not renew proof on retry. No new migration unless the actual reservation JSON protocol requires it.
- [x] **Step 4: Add boundary cases for changed apartment/address/tenant/owner/device/email/method/cart, expiry, malformed values, receipt expiry inherited from confirmation, legacy rows, provider-valid preparation, explicit override and Apple Pay.** Verify no client boolean bypass and real reservation JSON preservation.
- [x] **Step 5: Run focused preparation/payment/decision tests and typecheck; record database lane evidence separately.** Command: npm run test:jest:unit -- --runInBand --runTestsByPath tests/unit/prepare-checkout.test.ts tests/unit/create-direct-payment.test.ts src/Modules/Checkout/Tests/Features/Preparation/address-decision.test.ts src/Modules/Checkout/Tests/Features/Preparation/address-decision-flow.test.ts. Expected: all pass; no unexpected provider invocation.
- [x] **Step 6: Commit only Task 1 files.** Message: fix(checkout): preserve verified shipping decisions through payment.

### Task 2: Bound stalled approvals and preserve original-order recovery

**Files:**

- Create: src/Modules/Checkout/Source/Features/Payments/approval-lifetime.ts
- Create: src/components/checkout/use-payment-progress.ts
- Modify: src/components/checkout/SquarePaymentMethods.tsx
- Modify: src/components/checkout/CheckoutPaymentDialog.tsx
- Modify: src/components/checkout/CheckoutClient.tsx and src/app/checkout/CheckoutLayoutProviders.tsx only for original-order handoff ownership as needed.
- Modify: src/Modules/Checkout/Source/Features/Operations/browser-diagnostics.ts
- Modify: src/Modules/Checkout/Source/Features/Operations/browser-diagnostic-contract.ts
- Modify: src/Modules/Checkout/Source/Features/Operations/lifecycle-event.ts
- Tests: new approval-lifetime.test.ts beside module, tests/unit/square-payment-methods.test.tsx, tests/unit/checkout-diagnostics.test.ts, tests/browser/checkout-final-payment.mjs, tests/browser/payment-methods.mjs, tests/browser/checkout-progress.mjs.

**Interfaces:**

- Consumes Task 1's unchanged preparation/payment contract and existing captured financial pair/original-order recovery functions.
- Produces an approval lifetime/interaction owner with begin/retire/current checks and absolute expiry. Cancellation invalidates the generation before abort and rejects late completion.
- Produces PaymentProgress with stage and delayed status for the dialog. Existing address/total/detail reviews retain explicit customer decisions. Existing diagnostics gain bounded observed/start, delayed, timed_out and retired vocabulary without raw payloads.

- [x] **Step 1: Write failing tests for a never-settling provider, delayed guidance after 15 seconds, successful approval after 133 seconds, late success after cancellation and suspended/resumed expiry.** Include owner/quote changes and Cash App callback races. Assertions: no source submission from retired generation; one payment on genuine success.
- [x] **Step 2: Run the targeted tests and record the expected behavioral failure.** Command: npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Source/Features/Payments/approval-lifetime.test.ts tests/unit/square-payment-methods.test.tsx.
- [x] **Step 3: Implement the lifetime and explicit progress state, preserving trusted-click SDK invocation and provider focus.** Provide cancel only while pre-submission; retire/recreate a stuck method before reuse; never auto-retry.
- [x] **Step 4: Add a ten-second persistent-provider route handoff fallback that retains the original order/credential and provides an explicit status read.** Preserve existing 15-second network and 60-second outcome bounds. Lost response after dispatch must never enable a new payment.
- [x] **Step 5: Add bounded phase-start/delayed/timeout/retirement diagnostics and extend emitter/endpoint/sink schemas together.** Source no PII, raw errors or tokens. Ensure availability generations remain distinguishable from checkout interactions.
- [x] **Step 6: Run focused unit and relevant Chromium/WebKit browser scenarios for all payment methods, progress, focus, cancellation, late callbacks and route handoff.** Record native Instagram/Safari limits accurately.
- [x] **Step 7: Commit only Task 2 files.** Message: fix(checkout): recover stalled provider approvals safely.

### Task 3: Reduce measured submission overhead

**Files:**

- Modify: src/app/api/checkout/submit/route.ts
- Create: src/Modules/Checkout/Source/Features/Payments/submission-context.ts only if needed for shared immutable lookup
- Modify: src/lib/checkout/prepare-checkout-dependencies.ts and src/lib/checkout/payment-api-dependencies.ts only for request-scoped dependencies/timing.
- Modify: src/Modules/Checkout/Source/Features/Operations/request-metrics.ts and lifecycle-event.ts.
- Tests: tests/unit/checkout-api-routes.test.ts, tests/unit/submit-checkout.test.ts, new submission-context.test.ts if module added.

**Interfaces:**

- Consumes existing submit composition and Task 1 address decision (normal shipping submission must make no redundant final Shippo call).
- Existing submit already shares getSession, verifyBrowser and guest Turnstile within a request: preserve that behavior rather than rebuilding it.
- Produces per-request sharing of the immutable tenant lookup currently independently performed by prepare and permit, plus allowlisted dependency timing. Never share pause/stock/price/financial/capacity eligibility.

- [x] **Step 1: Instrument a deterministic submission fixture with delayed provider/database dependencies and count repeated immutable reads.** Add a failing assertion that tenant discovery is performed once across preparation and permit without sharing between submissions; use the address regression to assert no duplicate Shippo request.
- [x] **Step 2: Run targeted tests and record current counts/timing.** Command: npm run test:jest:unit -- --runInBand --runTestsByPath tests/unit/checkout-api-routes.test.ts tests/unit/submit-checkout.test.ts.
- [x] **Step 3: Reuse the tenant promise inside this submit request only, and add bounded dependency category timing for the remaining preparation/permit/payment work.** Preserve shared identity and single-use verification. Parallelize a read only with a concrete independence proof; no speculative global caches or removed eligibility checks.
- [x] **Step 4: Test two concurrent submissions with different request contexts and mutable pause/stock/price/financial outcomes.** Assert no context leakage and fresh mutable checks. Verify phase and dependency metrics survive sanitization without arguments.
- [x] **Step 5: Run the relevant route/unit/browser tests and compare fixture results, with actual sample counts.** Do not describe synthetic measurements as production percentiles.
- [x] **Step 6: Commit only Task 3 files.** Message: perf(checkout): remove duplicate submission lookups.

### Task 4: Persist bounded private diagnostics and business outcomes

**Files:**

- Create migration via Supabase CLI: checkout_diagnostic_events (generated timestamp; do not invent a filename).
- Create: src/Modules/Checkout/Source/Features/Operations/diagnostic-store.ts
- Create: src/Modules/Checkout/Source/Features/Operations/diagnostic-maintenance.ts
- Modify: src/app/api/checkout/diagnostics/route.ts
- Modify: src/Modules/Checkout/Source/Features/Payments/submit-checkout.ts and Operations/request-metrics.ts.
- Modify: src/Modules/Checkout/Source/Features/Operations/lifecycle-event.ts and health-snapshot.ts as required for bounded outcome/retention health.
- Modify: src/app/api/cron/expire-checkouts/route.ts to schedule independently bounded diagnostic maintenance after recovery, with a daily DB guard.
- Modify: src/types/db/database.types.ts only for new service RPC types.
- Tests: new diagnostic-store.test.ts/diagnostic-maintenance.test.ts, existing checkout-diagnostics/submit-checkout tests, new tests/database/checkout-diagnostic-events.test.mjs in existing database runner.

**Interfaces:**

- Consumes sanitized Task 2 lifecycle events and Task 3 timing, plus authoritative server inner payment outcomes.
- Produces scheduleCheckoutDiagnostic(event): void with a strict server-owned event schema and independent short persistence deadline; logging failures never become payment failures.
- Private Postgres storage is service-only through restricted public RPCs with fixed search_path, explicit privilege revocation, bounded JSON/field validation and RLS. No customer access, raw arguments, credentials or provider messages. Browser event IDs do not authorize financial reads/writes.
- Expose record_checkout_diagnostic_event and maintain_checkout_diagnostic_events service RPCs; maintenance deletes bounded batches older than seven days under a daily guard and records its own heartbeat/progress. These interfaces may be made smaller if a migration test proves the same isolation and bounds.
- The diagnostics endpoint currently bounds request bodies to 2048 bytes but has no explicit per-IP durable-persistence throttle. Add a real bounded admission policy, not an assumed existing throttle. Avoid logging availability-start probes to the durable sink and cap events per interaction; return 204/drop safely on persistence denial without changing checkout.

- [x] **Step 1: Write failing tests for inner HTTP 409 under outer 200, safe address refusal classification, extra private fields, stalled persistence, request flooding and after-response scheduling.** Assert authoritative outcome differs from client telemetry and no payment re-execution occurs.
- [x] **Step 2: Run the focused tests to verify failures before adding the sink/migration.** Command: npm run test:jest:unit -- --runInBand --runTestsByPath tests/unit/checkout-diagnostics.test.ts tests/unit/submit-checkout.test.ts src/Modules/Checkout/Source/Features/Operations/diagnostic-store.test.ts.
- [x] **Step 3: Add private storage and restricted service RPCs with strict bounds, seven-day retention, daily guarded maintenance and least privilege.** Use Supabase CLI migration new and current docs. Test migration locally or in the existing disposable database lane; never apply it to production during implementation.
- [x] **Step 4: Add bounded asynchronous persistence through next/server after with an independent short deadline, and explicit safe server outcome/refusal/timing categories.** Add an actual write budget/admission policy for public diagnostics; unknown/untrusted fields are rejected at every boundary.
- [x] **Step 5: Add retention maintenance after the existing recovery operation without making recovery/checkout success depend on it.** Separate heartbeat and safe failure indication; no deletion of orders/payments or business evidence.
- [x] **Step 6: Run unit, serialization, service privilege/RLS, size/rate bounds and retention database tests.** Verify anon/authenticated roles cannot execute service functions or read raw events, deadlines bound failures and no secrets reach logs.
- [x] **Step 7: Commit only Task 4 files.** Message: feat(checkout): retain bounded private payment diagnostics.

### Task 5: Qualify the whole repair and prepare review

**Files:**

- Add: docs/operations/checkout-reliability-repair-2026-12-23.md
- Update related checkout runbook only for implemented behavior and exact diagnostic/retention operations.
- Modify only fixtures genuinely invalidated by these repairs; behavior fixes go back to their owning task implementer for review.

**Interfaces:**

- Consumes all four completed tasks and their commit/test evidence.
- Produces a concise change/validation/release-limit record and a reviewable draft PR description. Raw evidence remains private outside Git.

- [x] **Step 1: Run all unit/integration commands required by the project, typecheck, lint, formatting and diff checks.** Preserve named failures and baseline evidence rather than hiding unrelated failures.
- [x] **Step 2: Run full relevant checkout Chromium and WebKit/browser and disposable database acceptance gates.** Include owner/cart/quote changes, duplicate submissions, held responses, original-order recovery, address persistence, delayed/late provider returns and logging outage.
- [x] **Step 3: Compare submission work counts and available staging timing with the baseline; report real Square Sandbox and native-device evidence only if actually completed.** Respect existing fixture cleanup and provider-cost boundaries.
- [x] **Step 4: Record implementation, exact checks, migration requirements and remaining release gates in the operations document.** Mark the design approved and plan checkboxes with the actual completed status.
- [x] **Step 5: Commit documentation and only necessary qualification fixes, then obtain whole-branch review.** No production release or migration.
- [x] **Step 6: Prepare a draft PR with all changes absent from origin/main and accurate verification.** If published under the user's authorized repair scope, verify remote CI; do not merge or release without separate authorization.

### Controller checkpoint

All five implementation tasks and the final correction review are complete. The whole-branch review and its single scoped correction review addressed all four Important and seven Minor findings. Final application qualification is recorded at `9a0731ac`; this closing checkpoint changes documentation only. The complete draft PR body is prepared with historical and current evidence separated. Publication and exact-candidate remote CI are pending at this commit and will be recorded on the PR. Merge, hosted staging, provider/native verification and production release remain separate gates.
