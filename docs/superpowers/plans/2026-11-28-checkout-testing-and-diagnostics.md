# Checkout Testing and Diagnostics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Catch checkout defects with repeatable browser journeys before production and make customer failures diagnosable through safe, correlated operational records.

**Architecture:** Extend the existing checkout diagnostics and controlled browser/database gates, then add Playwright Test journeys through an isolated production build and the actual staging/Square Sandbox stack. A server-owned run registry controls synthetic fixtures, notification recording, and recoverable cleanup. A provenance-checked staging receipt gates the exact production candidate before migrations.

**Tech Stack:** Existing Next.js 16.3.3/React/TypeScript, Playwright Test, Jest, Node test runner, Supabase/PostgreSQL/PostgREST, Square Web Payments SDK/Sandbox, Redis, Vercel, GitHub Actions, and Doppler. Use repository-locked versions; do not upgrade or add a paid service as part of this plan.

**Spec:** `docs/superpowers/specs/2026-11-28-checkout-testing-and-diagnostics-design.md` (approved 2026-11-28).

## Global Constraints

- Preserve existing checkout/database negative controls, financial identity/idempotency, cents-based totals, final-submission stock allocation, cart ownership/revision, recovery authorization, and shipping/pickup/contact rules.
- Distinguish `component-controlled`, `application-controlled`, `database`, `hosted-sandbox`, and `native-device` evidence. A substituted API or provider response is never real provider qualification.
- Operational journal retention: **14 days**. Checkout-tab correlation lifetime: **24 hours**. Sanitized artifact retention: **seven days**. Release receipt freshness: **24 hours**.
- Diagnostic ingress: **8 KiB**, **16 events per batch**, **64 events per flow**, at most **one bounded retry** with stable event IDs; checkout must work when diagnostics fail.
- No raw error messages/stacks, request/response bodies, full URLs/query strings, card/customer details, user IDs, credentials, access/payment/Turnstile tokens, or browser auth state in operational logs or published artifacts.
- Hosted mutation starts with **one worker**, a shared staging lease, independently owned synthetic fixtures, no automatic payment-test retries, and no public fault-injection routes or disabled production protections.
- No global staging reset, borrowed stock/customers, real charges/refunds, shipping-label purchases, real customer/reseller test emails, production release, or paid device/logging service.
- New feature logic and unit/database tests stay together under `src/Modules/Checkout/...`; framework routes and executable entry points stay thin.
- Read installed Next.js testing/error-handling/`after` guides and current Supabase/provider guidance before implementing the relevant task. Generate migrations with the locked CLI, not an invented timestamp.
- Reconcile the shared workspace and use an isolated execution worktree. Never reset, stage, copy as completed, or commit another workstream's unfinished incident changes. Commit each deliverable with explicit paths.

## Review Focus

1. Storage denied, corrupt, or duplicated across tabs: maintain useful per-tab diagnostics without crossing account/financial scopes (Task 4).
2. Native wallet activation loses its browser gesture when an awaited diagnostic call is inserted: reporting must remain synchronous/nonblocking at activation (Task 4).
3. Create succeeds but its response or runner dies before bookkeeping: recover exact ownership without adopting prefix-matched ordinary data (Tasks 6 and 8).
4. A late callback or ambiguous payment arrives during cleanup: preserve financial/deduplication evidence, quarantine uncertainty, and never restore sold inventory blindly (Tasks 8 and 12).
5. A valid-looking artifact comes from the wrong workflow, commit, or failed cleanup: reject it before production migration, including unsafe path/ZIP input (Task 15).

## Starting evidence and execution order

The design commit is `6f38a146`. At planning time this checkout is `codex/production-incident-fixes` with concurrent edits; `browser-diagnostic-contract.ts`, `browser-diagnostics.ts`, `/api/checkout/diagnostics`, and phase-metric tests already exist as unfinished incident work. Inspect their committed state at execution start. Their current signatures are `reportCheckoutDiagnostic(input)`, `createCheckoutDiagnostics(paymentMethod)`, `observeCheckoutRequest(...)`, and `observeCheckoutPhase(...)`. Extend/adapt these rather than creating a parallel collector. Do not count these files as verified or deployed from their presence alone.

This is one plan because correlation, fixture ownership, outcome assertions, and qualification receipts share contracts. Execute Tasks 1–8 for diagnostic/fixture capabilities, 9–13 for test coverage, and 14–16 for reporting, CI, and hosted qualification. Each task has its own failing-test/minimal-implementation/verification/commit cycle. A newly reproduced product defect gets a focused regression and root-cause fix in its owning task; do not guess at the reported Safari failure.

## File structure and responsibilities

All paths below are relative to the repository root.

| Area                       | Files and responsibility                                                                                                                                                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Diagnostic contract/client | Extend `src/Modules/Checkout/Source/Features/Operations/browser-diagnostic-contract.ts` and `browser-diagnostics.ts`; add `diagnostic-flow.ts`, `diagnostic-reference.ts`, and `CheckoutDiagnosticsBoundary.tsx` for strict data, per-tab lifecycle, support references, and checkout-scoped runtime capture.      |
| Diagnostic server          | Add `diagnostic-journal.ts`, `diagnostic-ingress.ts`, `diagnostic-context.ts`, and `diagnostic-retention.ts` in that Operations directory. Extend `lifecycle-event.ts`, `request-metrics.ts`, and `health-snapshot.ts`; adapt `src/app/api/checkout/diagnostics/route.ts` and existing checkout/order/cron routes. |
| Staging ownership/mail     | Add `src/Modules/Checkout/Source/Features/Testing/{run-contract,run-repository,run-ownership,mail-sink}.ts`; extend mail delivery only for server-proven staging fixtures. No public fixture API.                                                                                                                  |
| Schema                     | Two additive locked-CLI-generated migration files named `*_checkout_diagnostic_journal.sql` and `*_checkout_test_runs.sql`; update `src/types/db/database.types.ts` from an owned local fixture. Tables/grants are specified in Tasks 2 and 6.                                                                     |
| Feature tests              | Colocate `.test.ts`, `.postgres.test.mjs`, and targeted `.browser.mjs` files under `src/Modules/Checkout/Tests/Features/{Operations,Testing,Outcomes,Payments,Recovery}`. Retain existing legacy test files.                                                                                                       |
| Browser infrastructure     | Add `playwright.checkout.config.ts`, `tests/e2e/checkout/{fixtures,helpers,reporters}/`, scenario inventory `scenarios.ts`, and the `.spec.ts` files named in Tasks 10–13.                                                                                                                                         |
| Runner/release             | Add `scripts/checkout-e2e.mjs`, `scripts/checkout-test-schema.mjs`, and focused helpers under `scripts/checkout-testing/` for target verification, leases, setup, cleanup, diagnosis, and qualification. Add Node operation tests under `tests/operations/`.                                                       |
| Workflows/docs             | Extend `.github/workflows/{ci,staging,production}.yml`, `scripts/checkout-validation-scope.mjs`, and current gate runners; add `.github/workflows/checkout-qualification.yml` for safe manual/native verification, plus operational runbooks and a real qualification report.                                      |

## Shared contracts

Task owners must use these names; define each in the named owning task before consumers use it.

- Task 1 owns `CheckoutDiagnosticMethod = "card" | "applePay" | "googlePay" | "cashAppPay" | "afterpay"`; it is a diagnostic/display distinction, not an expansion of the financial wire enum (Google Pay may submit the existing `card` contract).
- Task 1 owns `DiagnosticEvent` with `version: 1`, `flowId`, `eventId`, `sequence`, `step`, `phase`, `outcome`, `elapsedMs`, and optional allowlisted method/fulfillment/identity/browser/frame metadata; `DiagnosticBatch = { version: 1; events: DiagnosticEvent[] }`. Server receipt time, environment/release, `source: "browser" | "server"`, request/order/attempt IDs and trust level are server-enriched `JournalEvent` fields, never authoritative browser inputs. Browser events require a valid flow UUID. Trusted async events may initially have `flowId: null` with an authoritative order ID; flow lookup joins them through the eventual server-owned order link.
- Task 4 owns `DiagnosticFlow = { flowId: string; reference: string; record(event: DiagnosticInput): void; flush(): void; headers(): Record<string,string>; finish(outcome: DiagnosticOutcome): void; dispose(): void }` and `getCheckoutDiagnosticFlow(scope: FlowScope, deps?: FlowDependencies): DiagnosticFlow`. `FlowScope` contains verified owner generation, basket revision/fingerprint, and original-recovery association for local rotation decisions; those values are not transmitted as personal data.
- Task 6 owns `VerifiedTarget = { kind: "local" | "staging"; origin; deploymentId; sourceSha; suiteSha; vercelProjectId; supabaseProjectRef; schemaFingerprint; environmentFingerprint; squareEnvironment: "sandbox"; squareApplicationId; squareLocationId }` and `RunManifest = { version: 1; runId; target: VerifiedTarget; cases; resources; state; leaseExpiresAt; createdAt }`. Runtime credentials/lease tokens are separate `RunSecrets`, excluded from serializable manifest/report types.
- Task 8 owns `CleanupReceipt = { runId; state: "clean" | "cleanup_required"; removedCounts; retainedTerminalIds; quarantinedIds; pendingHolds; pendingJobs; sensitivePayloadCount; sentinelUnchanged; completedAt }`.
- Task 9 owns `CheckoutCaseContext = { page; browserContext; run: RunManifest; caseId; mode; catalog; customer; outcomeReader; diagnosticsReader }`. `OutcomeEvidence` contains independently read app financial state, order totals/snapshots, reservations/inventory, notification metadata, and browser basket observations; Sandbox provider evidence is attached separately.
- Task 15 owns `QualificationReceipt = { version: 1; sourceSha; suiteSha; deploymentId; targetFingerprints; coverage; capabilities; coreResult; cleanup: CleanupReceipt; diagnosticChecks; workflowRunId; createdAt; expiresAt }`. Only verified trusted workflow provenance can make it a release gate input.

### Task 1: Version and sanitize the existing diagnostic contract

**Files:** Extend Operations `browser-diagnostic-contract.ts`, `lifecycle-event.ts`, `error-diagnostics.ts`; create `diagnostic-reference.ts`; test `src/Modules/Checkout/Tests/Features/Operations/diagnostic-contract.test.ts`; retain `tests/unit/checkout-diagnostics.test.ts` if committed by incident work.

**Interfaces:** Produce `DiagnosticInput`, `DiagnosticEvent`, `DiagnosticBatch`, `JournalEvent`, `DiagnosticOutcome`, `parseDiagnosticBatch(input: unknown): DiagnosticBatch | null`, `sanitizeJournalEvent(input: unknown, context: TrustedDiagnosticContext): JournalEvent | null`, `supportReference(flowId: string): string`, and `parseSupportReference(reference: string): string | null`.

- [ ] **Step 1: Write failing `rejects_forbidden_fields_and_client_server_claims`, `preserves_google_pay_without_changing_payment_identity`, and `round_trips_full_entropy_support_reference` tests.** Assertions: arbitrary message/body/token/orderId/source fields fail browser parsing; allowed duration/UUID/enums survive; invalid or duplicate event IDs are rejected/deduplicated as specified; reference encodes all 128 UUID bits as `CK-` plus 26 Crockford Base32 characters and decodes exactly. Include multibyte payload sizing and raw stack/URL rejection.

  ```ts
  expect(
    parseDiagnosticBatch({ version: 1, events: [{ ...validEvent, source: "server" }] }),
  ).toBeNull();
  expect(parseSupportReference(supportReference(flowId))).toBe(flowId);
  ```

- [ ] **Step 2: Run the focused Jest test by path.** `npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Tests/Features/Operations/diagnostic-contract.test.ts`. Expect the new behavior to fail before implementation.
- [ ] **Step 3: Implement strict version-1 types/parsers and reference encoding.** Steps are `bootstrap`, `sdk`, `verification`, `identity`, `validation`, `quote`, `review`, `address_review`, `provider`, `tokenize`, `prepare`, `permit`, `submission`, `status`, `webhook`, `reconciliation`, `notification`, `receipt`, `runtime`; phases are `start`/`end`; outcomes are `observed`, `completed`, `failed`, `canceled`, `rejected`, `pending`, `unavailable`. Define bounds and finite reason enums alongside the existing diagnostics vocabulary. Preserve the exact existing unversioned payload parser as a rollout adapter: legacy `interactionId` is untrusted/local correlation, missing fields are not invented, and legacy records are explicitly version 0. No broad permissive object parser.
- [ ] **Step 4: Rerun the focused test and existing lifecycle/incident diagnostic tests.** All pass; financial schemas and hashes are unchanged. A synthetic forbidden-value corpus yields no value at the sanitized sink.
- [ ] **Step 5: Commit only the contract, reference helper, and tests.** Message: `feat(checkout): version safe diagnostic events`.

### Task 2: Retain diagnostics and authoritative associations safely

**Files:** Create Operations `diagnostic-journal.ts` and `diagnostic-retention.ts`; create the CLI-generated `*_checkout_diagnostic_journal.sql`; modify database types; create `scripts/checkout-test-schema.mjs`; test Operations `diagnostic-journal.postgres.test.mjs` and `diagnostic-journal.test.ts`.

**Interfaces:** Produce `appendDiagnosticEvents(admin, events: JournalEvent[]): Promise<{ stored: number; duplicates: number }>`, `readDiagnosticFlow(admin, flowId: string): Promise<JournalEvent[]>`, `associateDiagnosticOrder(admin, {flowId, requestId, orderId, attemptId?}): Promise<void>`, `readDiagnosticOrderFlow(admin, orderId: string): Promise<string | null>`, and `pruneDiagnosticHistory(admin, {now, limit}): Promise<number>`. Produce `withOwnedCheckoutSchema(work: (lease) => Promise<void>)` in the schema runner, wrapping the existing checkout fixture for migration/type work.

- [ ] **Step 1: Write failing real-Postgres tests.** `denies_anon_and_authenticated_access` checks all new tables/functions through actual roles; `deduplicates_same_event_and_preserves_order_trust` inserts an event twice and checks one stored row; `prunes_only_expired_journal_and_associations` keeps rows at 14 days minus one millisecond, deletes strictly older rows in bounded batches, and preserves financial/order tables.

  ```js
  await assert.rejects(anon.query("select * from public.checkout_diagnostic_events"), {
    code: "42501",
  });
  assert.equal((await appendDiagnosticEvents(admin, [event, event])).stored, 1);
  ```

- [ ] **Step 2: Run the PostgreSQL file with the existing owned runner.** `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Operations/diagnostic-journal.postgres.test.mjs`. Expect missing schema/behavior, not an environment failure.
- [ ] **Step 3: Use locked CLI `migration new checkout_diagnostic_journal` and implement the additive schema/repositories.** Tables: `checkout_diagnostic_events` (unique event ID, flow/receipt-time indexes, strict safe payload, server provenance), `checkout_diagnostic_order_links` (server-only order/attempt mapping), and `checkout_diagnostic_health` (bounded last-success/failure/retention heartbeat). RLS on; revoke PUBLIC/anon/authenticated access; grant only needed service-role operations. No diagnostic failure can change financial state. Generate database types through `checkout-test-schema.mjs types` against its allocated local URL, not the default developer Supabase target; keep output off logs except the reviewed type file.
- [ ] **Step 4: Run the PostgreSQL test in both `fresh` and `populated` modes, plus repository Jest tests.** Assert existing populated data/permissions survive; pruning bounds are enforced; expired flow/order links cannot return misleading later associations.
- [ ] **Step 5: Commit the migration, types, repository/retention helpers, schema runner, and tests.** Message: `feat(checkout): retain restricted diagnostic history`.

### Task 3: Extend central ingress with bounded, independent delivery

**Files:** Create Operations `diagnostic-ingress.ts`; extend `src/app/api/checkout/diagnostics/route.ts`, `src/proxy/rate-limit.ts`, `src/config/security.ts`, and Operations `health-snapshot.ts`; test Operations `diagnostic-ingress.test.ts`, `diagnostic-ingress.postgres.test.mjs`, and `tests/operations/production-observability.test.mjs`.

**Interfaces:** Consume Tasks 1–2. Produce `handleDiagnosticIngress(request: Request, deps: DiagnosticIngressDependencies): Promise<Response>` and `DiagnosticIngressDependencies` with clock, same-origin check, dedicated admission, sanitized log sink, bounded journal writer, and `defer(work: () => Promise<void>): void` (the route supplies Next.js `after`). Return 204 for accepted/deduplicated batches, 400 malformed, 403 cross-origin, 413 oversized, 429 rate-limited, or 503 diagnostic-only unavailability.

- [ ] **Step 1: Write failing tests `rejects_streamed_8193_bytes_and_seventeenth_event`, `rejects_forged_origin_and_untrusted_server_fields`, `accepts_shared_network_flows_independently_of_payment_quota`, and `survives_journal_failure_without_recursive_logging`.** Check UTF-8 bytes, chunked/no Content-Length input, invalid/truncated JSON, 16-event success, repeated stable IDs, and delayed/reordered batches. Verify accepted events are centrally retrievable and source remains `browser`.

  ```ts
  expect((await handleDiagnosticIngress(streamed8193ByteRequest, deps)).status).toBe(413);
  expect(journalWrites).toHaveLength(0);
  ```

- [ ] **Step 2: Run focused Jest and PostgreSQL tests.** Run `npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Tests/Features/Operations/diagnostic-ingress.test.ts` and `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Operations/diagnostic-ingress.postgres.test.mjs`. Expect failure at the new ingress boundary.
- [ ] **Step 3: Implement ingress and a separate rate bucket.** Body read/delivery deadline 2 seconds; atomic per-flow 64 unique events/24 hours; initial per-source ceiling 1,200 batches/minute with a burst of 200, unrelated to payment admission keys. Test 100 legitimate flows sharing one source. Coarsen browser metadata server-side and discard raw user-agent values. Defer journal persistence with `after`; retain the explicit best-effort semantics and emit a fixed, bounded collector-health failure when storage is down. Keep existing proxy CSRF/origin enforcement; do not add a CSRF bypass. Support legacy single events within their original stricter size bound during rollout.
- [ ] **Step 4: Rerun tests plus the production compiler sink test.** Assert safe info events remain emitted by the actual production compiler, arbitrary raw info remains removed, and the endpoint cannot modify order/payment/authorization data.
- [ ] **Step 5: Commit ingress, admission/health wiring, and tests.** Message: `feat(checkout): collect bounded browser diagnostics centrally`.

### Task 4: Instrument the complete browser journey without changing payment behavior

**Files:** Create Operations `diagnostic-flow.ts` and `CheckoutDiagnosticsBoundary.tsx`; extend `browser-diagnostics.ts`, `src/app/checkout/layout.tsx`, `src/app/checkout/error.tsx` (create if absent), `src/components/checkout/{CheckoutClient,SquarePaymentMethods}.tsx`, and Outcomes `CheckoutOutcome.tsx`; test Operations `diagnostic-flow.test.ts`, `diagnostic-flow.browser.mjs`, and current checkout progress/payment tests.

**Interfaces:** Produce the shared `DiagnosticFlow`/`FlowScope` API. Keep existing `createCheckoutDiagnostics(method)` as an interaction adapter over the shared flow. `headers()` produces only `x-checkout-flow-id`; `record`, `flush`, and wallet entry paths return synchronously. The boundary initializes before provider effects and records only scoped exceptions with safe own-bundle frame metadata.

- [ ] **Step 1: Write failing lifecycle tests.** `persists_for_24h_but_rotates_on_terminal_or_verified_owner_change` checks exact TTL and original-financial-recovery retention. `isolates_duplicated_tabs_and_restricts_scope` detects cloned sessionStorage using a per-live-tab ownership claim; `works_when_storage_crypto_or_collector_fails` verifies a volatile fallback without payment interruption. `wallet_activation_has_no_awaited_diagnostic_boundary` checks provider activation occurs before the first asynchronous diagnostic completion. `retains_terminal_event_when_budget_is_exhausted` reserves eight of the 64 event slots for terminal/error outcomes and reuses IDs on retry.

  ```ts
  expect(reloadedWithin24h.flowId).toBe(original.flowId);
  expect(rotatedAfterOwnerChange.flowId).not.toBe(original.flowId);
  expect(activationOrder).toEqual(["provider-activation", "diagnostic-delivery"]);
  ```

- [ ] **Step 2: Run `npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Tests/Features/Operations/diagnostic-flow.test.ts` and `node --test src/Modules/Checkout/Tests/Features/Operations/diagnostic-flow.browser.mjs`.** Reproduce the missing flow persistence/nonblocking guarantees before changing components.
- [ ] **Step 3: Implement flow lifetime, a bounded batch queue, and instrumentation.** Flush at checkout/provider/submit/status transitions, pagehide best effort, and terminal outcomes; max 16 events and 8 KiB per batch; one retry after 250 ms within a 2-second deadline, without extending payment waits. Record start/end/cancel separately. Include support reference in existing failure/prolonged-processing feedback; leave normal checkout fields, validations, recovery controls, dialog focus, and spinner continuity intact. Filter global error/unhandledrejection listeners to the active checkout boundary and own frame identifiers; never forward arbitrary strings. Reporting remains independent of visitor measurement and analytics consent.
- [ ] **Step 4: Run lifecycle, payment-method, progress, and outcome browser regressions.** Verify accepted/rejected/withdrawn analytics consent does not leak visitor identity or turn measurement on; local SDK/load failures before any order are recorded. Browser close and blocked JavaScript are explicitly missing-evidence cases, not claimed observed failures.
- [ ] **Step 5: Commit browser diagnostics and tests.** Message: `feat(checkout): trace browser journey and support reference`.

### Task 5: Correlate server and asynchronous phases with operator lookup

**Files:** Create Operations `diagnostic-context.ts`; extend `request-metrics.ts`, checkout `{quote,review,prepare,payment-permit,pay,submit}/route.ts`, `src/app/api/orders/[orderId]/route.ts`, `src/app/api/webhooks/square/route.ts`, `src/app/api/cron/{expire-checkouts,checkout-notifications,checkout-health}/route.ts`, preparation/payment dependency factories, and Recovery `recovery-worker.ts`; create `scripts/checkout-testing/diagnose.mjs`; test Operations `diagnostic-context.test.ts` and `diagnostic-async-link.postgres.test.mjs`.

**Interfaces:** Produce `readDiagnosticContext(headers: Headers, trusted: {requestId; release; environment}): DiagnosticContext`, `observeDiagnosticPhase<T>(context, input, work: () => Promise<T>): Promise<T>`, and `recordTrustedOrderLink(context, financial: {orderId; attemptId?}): void`. Extend `observeCheckoutRequest` compatibly with an optional context, preserving callers' return/throw behavior. Produce `diagnoseFlow({flowIdOrReference, admin, limit}): Promise<FlowTimeline>` in the operator helper.

- [ ] **Step 1: Write failing `links_preorder_request_to_order_and_async_completion`, `webhook_precedes_deferred_order_link`, `ignores_malformed_or_forged_correlation`, and `logging_failure_preserves_response_and_financial_identity` tests.** Assert header correlation never enters cart hashes, signed permits, idempotency keys, trackingContext retry identity, or authorization. An early server error includes flow/request correlation without inventing an order. Webhook/reconciliation/mail events link through a trusted stored association, not webhook-provided arbitrary flow data. Persist early async events by authoritative order ID and join them after the deferred link arrives, without adding a financial-path await.

  ```ts
  expect(responseAfterCollectorFailure).toEqual(originalResponse);
  expect((await readDiagnosticFlow(admin, flowId)).map((e) => e.eventId)).toContain(
    earlyWebhookEventId,
  );
  expect(financialRequestAfterDiagnostics).toEqual(originalFinancialRequest);
  ```

- [ ] **Step 2: Run `npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Tests/Features/Operations/diagnostic-context.test.ts` and `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Operations/diagnostic-async-link.postgres.test.mjs`.** Expect the correlation requirement to fail before implementation; retain existing submit/phase tests as the immediate regression set.
- [ ] **Step 3: Implement optional context propagation and bounded deferred journal/log writes.** Preserve existing phase metrics; attach authoritative IDs after handlers know them, with no network await before dispatch/native activation and no dependency on successful logging. Run retention from existing checkout operational maintenance and surface stale/failing pruning via `health-snapshot`. `diagnose.mjs` accepts an operator-supplied reference and existing protected server credentials; output safe chronological receipt-time/sequence records, missing steps, release, and authoritative state references. Never provide a public lookup endpoint.
- [ ] **Step 4: Rerun tests, targeted build/type checks, and an isolated CLI lookup test.** Assert diagnostic failures do not affect response bytes/status or payment decisions; a pre-order error and later async completion are independently retrievable. Test diagnostic retention/degradation health without claiming logging gaps are payment failures.
- [ ] **Step 5: Commit server correlation, health/lookup integration, and tests.** Message: `feat(checkout): correlate server recovery and diagnostic timelines`.

### Task 6: Create verifiable staging targets and durable fixture ownership

**Files:** Create Testing `run-contract.ts`, `run-repository.ts`, and `run-ownership.ts`; CLI-generated `*_checkout_test_runs.sql`; `scripts/checkout-testing/{target,registry,seed}.mjs`; database types; Testing `run-ownership.postgres.test.mjs`; Node test `tests/operations/checkout-target.test.mjs`.

**Interfaces:** Produce shared target/manifest/secret types; `verifyCheckoutTarget(input: TargetInput, observers: TargetObservers): Promise<VerifiedTarget>`; `createCheckoutTestRun(target, cases, deps): Promise<{manifest: RunManifest; secrets: RunSecrets}>`; `registerResourceIntent(runId, resource): Promise<void>`; `reconcileRunResources(runId, deps): Promise<OwnedResource[]>`; `resolveOwnedCheckoutRun(admin, orderId: string): Promise<RunOwnership | null>`. Resource proof uses immutable preallocated IDs or admin-owned Auth app metadata plus exact buyer/variant membership, not editable user metadata or email/name prefixes.

- [ ] **Step 1: Write failing `rejects_production_and_split_target_fingerprints_before_mutation`, `adopts_created_resource_after_lost_response_only_with_exact_ownership`, `does_not_claim_prefix_matched_or_mixed_variant_orders`, and `honors_live_lease_after_worker_restart` tests.** Use fake metadata observers for production-refusal tests; do not probe mutations against production. Include paginated Auth recovery and a partial seeded-run crash.

  ```js
  await assert.rejects(verifyCheckoutTarget(productionInput, observers));
  assert.equal(createdResources, 0);
  assert.equal(await resolveOwnedCheckoutRun(admin, ordinaryOrderId), null);
  ```

- [ ] **Step 2: Run `node --import tsx --test tests/operations/checkout-target.test.mjs` and `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Testing/run-ownership.postgres.test.mjs`.** Expect missing ownership/target validation to fail.
- [ ] **Step 3: Generate the migration and implement registry/seed/lease semantics.** Tables: `checkout_test_target_marker`, `checkout_test_runs`, `checkout_test_resources`, and `checkout_test_mail_deliveries`; all service-role only with RLS/no public policies. The marker is explicitly provisioned only after matching authenticated staging Vercel/Supabase/Square evidence; it is never automatically stamped from an origin variable. Runtime fixture resolution refuses production/no-marker targets even if someone supplies a run ID. Run lease TTL 10 minutes, heartbeat every 30 seconds, compare-and-set ownership; reserve registry state before resource creation. Preallocate products/variants, give Auth users server-controlled run metadata, seed a sentinel outside the run, and recover application-created orders only when buyer plus every purchased variant prove the same run. Give each run isolated stock/shipping/pickup-compatible catalog fixtures.
- [ ] **Step 4: Run fresh/populated registry tests and target observer tests.** Verify public roles cannot provision markers or claim fixtures; partial setup/reconciliation excludes unrelated resources; manifest serialization has no credentials or lease token. Target verification checks the immutable deployment/source SHA and schema/environment fingerprints before setup.
- [ ] **Step 5: Commit schema, fixture ownership/target tooling, and tests.** Message: `feat(testing): own and verify checkout staging fixtures`.

### Task 7: Route synthetic notifications through an auditable staging sink

**Files:** Create Testing `mail-sink.ts`; extend `src/lib/checkout/checkout-notification-dependencies.ts`, `src/lib/email/mailer.ts`, `src/services/order-email-service.ts`, and `src/services/refund-notification-service.ts` only at transport-selection seams; test Testing `mail-sink.test.ts` and `mail-sink.postgres.test.mjs`, plus existing notification drain/reseller/pickup tests.

**Interfaces:** Consume `resolveOwnedCheckoutRun`. Produce `selectCheckoutTestTransport(admin, {orderId, notificationId, kind}): Promise<CheckoutTestTransport | null>` and `recordTestMail(input: SyntheticMailInput, delivery?: MailDelivery): Promise<{messageId: string; transport: "staging_recording"}>`. The normal send functions retain their current signatures; pass an optional server-selected transport through their existing delivery context, never select it from browser payloads.

- [ ] **Step 1: Write failing `records_customer_pickup_and_fixed_reseller_notifications_without_smtp`, `fails_closed_for_owned_order_if_sink_is_unavailable`, `cannot_select_sink_in_production_or_for_unowned_order`, and `deduplicates_after_accepted_sink_response_is_lost` tests.** Check template/totals/intended recipient and `delivery.begin()` ordering, one durable sink receipt per notification, normal sent-audit/outbox behavior, and zero SMTP socket attempts for run-owned orders. Check sensitive guest-link content stays in the restricted sink only.

  ```ts
  expect(smtpSocketAttempts).toBe(0);
  expect(recordedDelivery.transport).toBe("staging_recording");
  expect(deliveriesForNotification).toHaveLength(1);
  ```

- [ ] **Step 2: Run `npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Tests/Features/Testing/mail-sink.test.ts` and `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Testing/mail-sink.postgres.test.mjs`.** Expect real-SMTP selection or missing sink behavior to fail.
- [ ] **Step 3: Implement the recording transport using Task 6 ownership proof.** Preserve normal template generation, worker leasing/handoff, deduplication, and the fixed intended reseller recipient in assertions. Sink message IDs use `staging-recording:<notification-UUID>`; reports label synthetic acceptance. For owned runs, ambiguous/absent routing must fail the notification job rather than fall back to SES. Ordinary production/unowned notifications retain the existing SMTP path. Add controlled local SMTP refusal/timeout tests without using real recipients or credentials.
- [ ] **Step 4: Run the focused tests and existing checkout notification/reseller/refund regressions.** Assert journal/artifacts omit full message bodies and guest links; a sink failure remains retryable under the existing worker protocol and does not undo payment.
- [ ] **Step 5: Commit sink selection, mail transport seam, and tests.** Message: `feat(testing): capture staging checkout notifications safely`.

### Task 8: Recover and clean failed or interrupted runs

**Files:** Create `scripts/checkout-testing/{cleanup,recover}.mjs`; extend Testing ownership/repository helpers; test `tests/operations/checkout-cleanup.test.mjs` and Testing `run-cleanup.postgres.test.mjs`.

**Interfaces:** Produce `cleanupCheckoutRun(manifest: RunManifest, deps: CleanupDependencies): Promise<CleanupReceipt>` and `recoverExpiredCheckoutRuns(target: VerifiedTarget, deps): Promise<CleanupReceipt[]>`. Both independently reverify target, durable ownership, lease, and current financial facts; no caller-supplied raw IDs authorize deletion.

- [ ] **Step 1: Write failing `cleanup_is_idempotent_and_preserves_sentinel`, `quarantines_uncertain_payment_without_restocking`, `retains_terminal_financial_rows_for_late_callbacks`, and `recovers_after_cleanup_transaction_or_runner_crash` tests.** Require `state === "clean"`, zero active holds/dispatchable jobs/sensitive sink payloads/reusable visible test stock, and unchanged sentinel. Inject failure before/after each durable transition. Verify an active lease, edited manifest, mismatched target, junction/path escape, or prefix-only row cannot be reclaimed.

  ```js
  assert.equal(uncertainReceipt.state, "cleanup_required");
  assert.equal(stockAfterUncertainCleanup, stockBefore);
  assert.equal(cleanReceipt.sentinelUnchanged, true);
  assert.equal(cleanReceipt.sensitivePayloadCount, 0);
  ```

- [ ] **Step 2: Run `node --import tsx --test tests/operations/checkout-cleanup.test.mjs` and `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Testing/run-cleanup.postgres.test.mjs`.** Expect unsafe/incomplete cleanup to fail.
- [ ] **Step 3: Implement staged collection → reconciliation → cleanup.** Stop submissions; snapshot permitted evidence; use established financial recovery/expiry transitions for run-owned terminal work; quarantine unknown/dispatched states. Remove sensitive sink payloads and cancel pending owned test notifications. Archive settled synthetic products and retain needed order/attempt/webhook-deduplication rows. Remove other eligible dependent rows in checked transactions, then disposable synthetic users only when references and session revocation permit. Verify the clean definition, list retained terminal audit IDs, and atomically update the manifest. Subsequent pruning requires verified terminal state and the current documented Sandbox callback retry window; no blind stock assignment or broad delete.
- [ ] **Step 4: Repeat cleanup, recover expired leases, and rerun all cleanup tests in fresh/populated modes.** Exit nonzero on `cleanup_required`; emit a safe exact recovery command by manifest ID. A new isolated run may proceed without reusing quarantined fixtures, but the failed run never yields a green qualification receipt.
- [ ] **Step 5: Commit recovery/cleanup tooling and tests.** Message: `feat(testing): recover and clean owned checkout runs`.

### Task 9: Build the full-application and hosted Playwright runner

**Files:** Create `playwright.checkout.config.ts`; `tests/e2e/checkout/fixtures/{checkout,local-runtime,hosted-runtime}.ts`; `tests/e2e/checkout/helpers/{shopper,card,outcomes,diagnostics}.ts`; `tests/e2e/checkout/reporters/safe-report.ts` (minimal safe status reporter); `tests/e2e/checkout/scenarios.ts`; `scripts/checkout-e2e.mjs`; extend `package.json`, `.gitignore`, `eslint.config.mjs`, and current owned database fixture only where its public lease API needs extension; test `tests/operations/checkout-e2e-runner.test.mjs` and `tests/e2e/checkout/runner-contract.spec.ts`.

**Interfaces:** Consume Tasks 1–8 and produce `test`/`expect` fixtures with `CheckoutCaseContext`; `openShopper(ctx, {identity, fulfillment}): Promise<void>`; `fillSandboxCard(page, kind: "success" | "decline"): Promise<void>`; `readOutcomeEvidence(run, caseId): Promise<OutcomeEvidence>`; `assertCheckoutOutcome(evidence, expected: ExpectedOutcome): void`; `listCheckoutScenarios(): ScenarioDefinition[]`. Each `ScenarioDefinition` declares stable ID, modes, `targets: ("local"|"staging")[]`, browser projects, required capability, evidence boundaries, core/extended tier, and test file/title. Each new test title starts with its stable ID for filtering. The CLI exposes `list`, `controlled`, `staging`, `inspect`, `diagnose`, `cleanup`, and `recover` subcommands; setup secrets are never command-line flags.

- [ ] **Step 1: Write failing runner-contract/operation tests.** `refuses_hosted_mutation_without_verified_target`, `hosted_cases_cannot_install_purchase_or_sdk_response_mocks`, `cleanup_runs_after_failed_setup_and_assertions`, and `required_inventory_matches_discovered_tests` assert target verification precedes fixture mutation, callbacks always enter teardown, every declared scenario resolves to a real discovered test/capability entry, and no required test silently skips. A deliberately false outcome assertion must fail the run even when a success page is visible.

  ```ts
  expect(() =>
    assertCheckoutOutcome(
      { ...paidEvidence, acceptedPaymentCount: 2 },
      expectedOnePayment,
    ),
  ).toThrow();
  expect(cleanupAttemptedAfterAssertionFailure).toBe(true);
  expect(requiredScenarioIdsWithoutDiscoveredCases).toEqual([]);
  ```

- [ ] **Step 2: Run `node --import tsx --test tests/operations/checkout-e2e-runner.test.mjs` and `npx playwright test --config playwright.checkout.config.ts --list`.** Expect missing runner/config behavior to fail. At this stage `--list` need not mutate a database or require hosted secrets.
- [ ] **Step 3: Implement the runtimes and thin CLI.** New scripts: `test:checkout:controlled = node --import tsx scripts/checkout-e2e.mjs controlled`, `test:checkout:staging = node --import tsx scripts/checkout-e2e.mjs staging`, `test:checkout:recover = node --import tsx scripts/checkout-e2e.mjs recover`. Build/start actual Next.js production output in an owned temporary artifact directory; no concurrent `.next` builds in the shared checkout. Reuse checkout Docker/PostgREST ownership primitives. Controlled full-app tests may use explicitly labeled synthetic auth/Square/browser API adapters and route faults, following existing local-service patterns; retain genuine Next routing/rendering and local persisted reads for any boundary claimed real. Database gates cover actual transactional behavior, and hosted cases cover actual auth/handlers/provider integration. No fixture switch or security bypass is deployed with product code. Git/ESLint ignore only generated private runtime/report output directories; retain linting of actual test source.
- [ ] **Step 4: Implement hosted setup and independent readers.** Verify immutable deployment, supported deployment-protection access, actual bot-test capability, staging marker, schema, and Square Sandbox credentials before seeding. Use normal test-customer auth sessions through the existing Supabase session/callback path; service-role credentials stay in the runner. Authentication fixture setup is explicitly outside the purchase journey, not a claim of signup testing. Real hosted card entry uses the provider iframe and current documented test values. Read order/attempt/reservation/notification facts directly through scoped privileged runner access and read provider results separately. Configure Chromium/Firefox/WebKit desktop plus mobile Chromium/WebKit extended projects; hosted `workers: 1`, `retries: 0`, `trace: "off"`, `video: "off"`, and the new minimal `SafeCheckoutReporter`, which emits only scenario ID/status/reason codes without arbitrary exception content. Task 14 extends this reporter with full artifact reporting; Task 9 must run independently of those later helpers. Do not silently treat deployment-protection access as a BotID/Turnstile test exemption; unavailable automation capability is a concrete blocked preflight result.
- [ ] **Step 5: Run local runner contracts and `npx playwright test --config playwright.checkout.config.ts --list`.** Assert scenario selection, evidence modes, browser projects, private runtime state directories, and cleanup failure exit codes. At least one genuine local Next route renders via the production build. Commit: `feat(testing): add checkout Playwright application runner`.

### Task 10: Implement hosted purchase and outcome qualification

**Files:** Create `tests/e2e/checkout/{purchase,decline-retry,refresh-recovery,last-unit}.spec.ts`; extend scenario inventory and outcome helpers; add Testing `outcome-oracle.test.ts` for independently computed expectations.

**Interfaces:** Consume `CheckoutCaseContext`, shopper/card helpers, `readOutcomeEvidence`, and `assertCheckoutOutcome`. `ExpectedOutcome` includes purchased fixture lines, fulfillment, contact source, expected terminal/unknown state, accepted-payment count, inventory delta, basket quantities, required notification kinds, and correlation availability. Expected fixture subtotals come from immutable seed quantities/prices; compare displayed/app/provider charge totals with authoritative pricing snapshots without reimplementing different tax rules.

- [ ] **Step 1: Write failing scenario assertions and oracle negative tests.** Stable IDs `CORE-01` through `CORE-04` cover guest/account × ship/pickup; `CORE-05` real decline/recovery; `CORE-06` rapid repeated click/Enter; `CORE-07` reload/status recovery; `CORE-08` two-shopper last unit; `CORE-09` sink notification/deduplication; `CORE-10` central diagnostic lookup; `CORE-11` cleanup. Oracle tests deliberately corrupt payment count, cents, inventory, owner, receipt state, and basket consumption and must reject each corruption.

  ```ts
  expect(evidence.acceptedPaymentCount).toBe(1);
  expect(evidence.app.totalCents).toBe(evidence.square.amountCents);
  expect(evidence.inventoryDelta).toEqual(expected.purchasedLines);
  expect(evidence.unrelatedBasketItems).toEqual(before.unrelatedBasketItems);
  ```

- [ ] **Step 2: Run `npm run test:jest:unit -- --runInBand --runTestsByPath src/Modules/Checkout/Tests/Features/Testing/outcome-oracle.test.ts` and `npm run test:checkout:controlled -- --grep "^CORE-"`.** They must fail missing or wrong independent outcomes; a browser success label alone cannot make a test pass.
- [ ] **Step 3: Implement real shopper interactions and core scenarios.** Navigate storefront/search to the run-owned product, select variant/quantity, add to cart, open checkout, supply required contact/address/billing, review and pay, then verify receipt. Run the four identity/fulfillment purchases in each desktop engine; assign independently owned cases to other core scenarios. Use explicit before/after database and provider observations. Hosted duplicate clicks reach normal application protections; no success/SDK/checkout response mock is allowed. Reload a real submitted journey and accept only its correctly verified state without another charge. Synchronize two shoppers with browser-side readiness barriers, never a shipped backdoor, for the last-unit race.
- [ ] **Step 4: Run the local equivalents and a verified staging preflight.** Hosted execution happens only on a staged candidate containing these changes, under the existing protected staging workflow or its authorized manual dispatch. If preflight lacks real bot/provider access, report the exact prerequisite and continue controlled/tooling work; never record hosted pass. Confirm core notification checks mean recording-sink acceptance, not SES/inbox delivery.
- [ ] **Step 5: Commit the scenarios, scenario inventory, and independent oracle tests.** Message: `test(checkout): qualify real staging purchase outcomes`.

### Task 11: Cover identity, cart, navigation, contact, and quote transitions

**Files:** Create `tests/e2e/checkout/{identity-cart,contact-quote,navigation}.spec.ts`; extend `tests/browser/ux-checkout.mjs` and Cart/Checkout colocated browser tests only for missing cases; extend existing owner/quote/database tests where a persisted invariant needs coverage.

**Interfaces:** Consume the runner/context and outcome/diagnostic contracts. Add only test helpers `changeShopperIdentity(ctx, target): Promise<void>` and `assertBasketOwnership(ctx, expected): Promise<void>` under `helpers/shopper.ts`; use real auth/session transitions in hosted capability cases and declared synthetic ones in controlled cases.

- [ ] **Step 1: Write failing cases `ID-01..06`, `CART-01..05`, `CONTACT-01..08`, and `NAV-01..04`.** Assert guest→account, logout, A→B, same-account revalidation, expiry during review/approval/processing, cross-tab edit/clear, retained original units, empty/saved/direct checkout, back/reload, and stale validation do not leak or overwrite another scope. Contact cases assert invalid/missing fields, pickup billing, address suggestion accept/edit/reject, state/ZIP equivalents, changed fulfillment/address/quantity, and stale quote all preserve explicit review and block invalid submission. Include mixed products/quantity >1 and an account switch while a delayed callback is held.

  ```ts
  expect(afterIdentityChange.visibleContact).toEqual(accountBContact);
  expect(afterStaleCallback.accountABasket).toEqual(accountABasketBefore);
  expect(submissionsUsingStaleQuote).toHaveLength(0);
  ```

- [ ] **Step 2: Run `npm run test:checkout:controlled -- --grep "^(ID|CART|CONTACT|NAV)-"` and `node tests/browser/ux-checkout.mjs`.** A new regression must fail before any product fix; mark already-covered cases as linked existing tests instead of writing redundant tests. Add the exact affected cart/quote/owner Jest paths to that task's execution record after source reconciliation.
- [ ] **Step 3: Implement missing test cases and minimal root-cause fixes only after reproduction.** Inspect and preserve current business rules. Keep unknown financial attempts in original-order recovery; do not solve test failures by merging guest/account carts, weakening contact requirements, bypassing consent, or clearing session storage globally. Link every case to inventory and evidence mode.
- [ ] **Step 4: Run these specs across desktop engines and narrow mobile projects, plus affected unit/database gates.** Condition waits must be tied to actual state/requests. Verify diagnostics name the correct identity/quote boundary without customer data. When any product defect is fixed, rerun its original failing case and immediate checkout dependents.
- [ ] **Step 5: Commit the scenario coverage and each confirmed product fix separately.** Coverage message: `test(checkout): cover basket identity and quote transitions`.

### Task 12: Cover provider lifecycle, uncertain payments, and asynchronous recovery

**Files:** Create `tests/e2e/checkout/{provider-lifecycle,payment-recovery,async-completion}.spec.ts`; extend existing `checkout-final-payment.mjs`, `checkout-progress.mjs`, `payment-methods.mjs`, and the relevant Payments/Recovery/Outcomes unit/PostgreSQL tests; add `helpers/provider-capabilities.ts` and native-device evidence template `docs/operations/checkout-native-device-qualification.md`.

**Interfaces:** Produce `detectCheckoutCapabilities(ctx): Promise<CapabilityResult[]>`, where `CapabilityResult = {capability; method; mode; status: "available"|"blocked"; reasonCode; evidenceBoundary}`. Consume existing financial recovery handlers, attempt repository, webhook inbox, and mail drain through ordinary application entry points. No capability result can call `test.skip` for required qualification.

- [ ] **Step 1: Write failing `SDK-01..06`, `METHOD-<method>-01..05`, `PAY-01..08`, `STOCK-01..05`, `ASYNC-01..05`, and `RECEIPT-01..06` cases.** Cover blocked/slow SDK/iframe/create/attach, verification expiry, unsupported wallets, popup/focus handoff, success/cancel/decline/tokenization error/late callback for every enabled method; missing headers/response after acceptance, malformed replies and 4xx/5xx, repeat callbacks, close/reopen, prolonged polling and denied guest reads; stock/price change and declined last-unit retry; duplicate/delayed/out-of-order webhook and missing-webhook reconciliation; failed/canceled/paid receipts with unrelated basket edits. Check explicit cancel versus incomplete approval, unknown versus unpaid, and no second accepted charge.

  ```ts
  expect(afterLostResponse.acceptedPaymentCount).toBe(1);
  expect(afterLostResponse.recoveredOrderId).toBe(originalOrderId);
  expect(canceledApproval.reservationsCreated).toBe(0);
  expect(unknownPayment.cart).toEqual(cartBefore);
  ```

- [ ] **Step 2: Run `npm run test:checkout:controlled -- --grep "^(SDK|METHOD|PAY|STOCK|ASYNC|RECEIPT)-"` and `node --test tests/browser/checkout-final-payment.mjs`.** Demonstrate a deliberately duplicated accepted payment or fabricated paid receipt fails assertions. Retain existing negative financial facts and guarded expiry tests; simulated Square fixtures must meet the actual handler contracts rather than relax production validation. Run newly extended PostgreSQL files through `node scripts/test-checkout-hardening-db.mjs --mode fresh --test <exact-colocated-file>` and record each concrete path in the execution checklist.
- [ ] **Step 3: Implement deterministic faults at the declared boundary and expand local transaction tests.** Component/application-controlled browser interception may delay/drop responses and hold SDK callbacks; real database tests exercise attempt/reservation/expiry/webhook races. A test dropping the response after actual handler/provider acceptance must first prove acceptance and then assert original-attempt recovery. Do not inject unknown evidence directly into a real hosted financial record. Diagnose any reproduced product failure, pin it with a failing regression, and apply a focused fix.
- [ ] **Step 4: Add real Sandbox provider capability cases and native checklist evidence.** Use current Web Payments SDK documentation and actual configured capability; capture a real signed Sandbox webhook where supported. Provider API-only tokens do not qualify browser approval. Native Apple Pay/Google Pay/device/account/biometric approval remains separately recorded on supported devices. Checklist records candidate SHA/deployment, OS/browser/device family, method, fulfillment, approval/cancel/recovery outcome, reference IDs, and reviewer attestation without personal account/card data. Missing device/prerequisite is `blocked`, never inferred success from mobile emulation.
- [ ] **Step 5: Run all new controlled/database cases and available staging extended scenarios, then commit coverage and confirmed fixes separately.** Coverage message: `test(checkout): exercise provider failures and financial recovery`. Every required design matrix row must now map to an implemented test or explicit native-device entry, with no invented hosted result.

### Task 13: Prove diagnostics explain failures and survive outages

**Files:** Create `tests/e2e/checkout/diagnostics.spec.ts`; extend Operations diagnostic tests, `tests/operations/checkout-diagnostic-negative-controls.test.mjs`, and `tests/e2e/checkout/scenarios.ts`.

**Interfaces:** Consume Task 4 flow/reference API and Task 5 `diagnoseFlow`; produce `assertDiagnosticTimeline(timeline, expected: DiagnosticExpectation): void` under `helpers/diagnostics.ts`. Expectations distinguish explicit failure/cancel from missing completion and require trusted IDs only after server association.

- [ ] **Step 1: Write failing `DIAG-01..09` cases.** Inject pre-order SDK failure, local validation rejection, provider cancel, client response loss, server rejection, status outage, receipt failure, collector failure, and storage failure. Assert the centrally read timeline's last successful boundary, failed/incomplete step, allowed reason, duration, release, and support-reference lookup. Explicitly test accepted/rejected/withdrawn analytics consent and untrusted client claims about payment success. No raw canary token/email/address/error string may appear in any emitted/journal/query-output record.

  ```ts
  expect(timeline.lastFailedStep).toBe("sdk");
  expect(timeline.trustedOrderIds).toEqual([]);
  expect(JSON.stringify(timeline)).not.toContain(forbiddenCanary);
  expect(purchaseDuringCollectorOutage.state).toBe("paid");
  ```

- [ ] **Step 2: Run `npm run test:checkout:controlled -- --grep "^DIAG-"` and `node --import tsx --test tests/operations/checkout-diagnostic-negative-controls.test.mjs`.** The intentional control that drops diagnostic delivery must make the timeline assertion fail, independently of a passing purchase.
- [ ] **Step 3: Implement only missing instrumentation/health behavior exposed by the cases.** Ensure bootstrap precedes SDK initialization, unexpected checkout exceptions retain only safe own-bundle identifiers/line/column, and deferred persistence survives supported response termination. Verify normal purchase and original-order recovery still work while collector storage is unavailable. Clearly label impossible-to-observe browser termination or nonexecuting JavaScript as missing evidence.
- [ ] **Step 4: Rerun the focused specs and retrieve a real staging successful flow plus a safe pre-order injected browser failure.** Hosted injection may block the external SDK in an explicitly diagnostic scenario; label that scenario as controlled fault on hosted infrastructure, not an unmodified provider success journey. The core real-purchase cases remain unmocked. Verify operational lookup works independently of Vercel's current retention window.
- [ ] **Step 5: Commit missing diagnostic assertions/instrumentation.** Message: `test(checkout): verify diagnosable browser and server failures`.

### Task 14: Publish safe reports and a usable operator workflow

**Files:** Extend `tests/e2e/checkout/reporters/safe-report.ts`; create `scripts/checkout-testing/{report,artifact-policy}.mjs`, `tests/operations/checkout-artifacts.test.mjs`, `docs/operations/checkout-testing.md`, and `docs/operations/checkout-diagnostics.md`; extend `docs/operations/checkout-hardening-runbook.md` with links rather than duplicate instructions.

**Interfaces:** Produce `buildCheckoutReport({run, cases, outcomes, cleanup}): SafeRunReport`, `writeSafeCheckoutArtifacts(report, directory): Promise<ArtifactManifest>`, and `assertCheckoutArtifactPolicy(manifest, {mode, targetKind}): Promise<void>`. `SafeRunReport` contains declared safe metadata, first-attempt results, independent assertion codes, capability boundaries, diagnostic references, and cleanup counts; `ArtifactManifest` is an explicit allowlist, never a glob of `test-results` or private setup files. Every staging target gets the strict hosted artifact policy, including controlled diagnostic faults run on staging infrastructure.

- [ ] **Step 1: Write failing `rejects_auth_state_raw_hosted_trace_har_and_secretbearing_errors`, `retains_first_attempt_failure_and_cleanup_status`, and `failure_artifacts_do_not_prevent_cleanup` tests.** Seed fake tokens/PII into request headers, URLs, errors, logs, traces, and private files; require their absence from the published tree. A hosted raw ZIP/HAR/video or unexpected path causes artifact rejection. Verify crash/cleanup diagnostics retain useful safe counts/references despite artifact writer failure.

  ```js
  await assert.rejects(
    assertCheckoutArtifactPolicy(rawTraceManifest, {
      mode: "application-controlled",
      targetKind: "staging",
    }),
  );
  assert.equal(publishedText.includes(forbiddenCanary), false);
  assert.equal(report.firstAttemptResult, "failed");
  ```

- [ ] **Step 2: Run `node --import tsx --test tests/operations/checkout-artifacts.test.mjs`.** Expect the forbidden artifact/value controls to fail against the unimplemented policy.
- [ ] **Step 3: Implement allowlisted reports.** Controlled runs record traces on the first attempt and retain only failed-case traces that pass the synthetic-secret policy. Hosted default traces/videos/raw console/network bodies/headers/auth state stay off; publish safe request templates/status/timing summaries and screenshots of synthetic app UI, not native account/payment sheets. Hosted failure reporter uses fixed assertion/reason codes and source locations instead of forwarding arbitrary exception messages/stacks. Raw hosted debugging is explicit local/private operator capture, no automatic upload. Set seven-day artifact retention and private repository access.
- [ ] **Step 4: Write and exercise operator commands from the runbooks.** `npm run test:checkout:staging -- --deployment <verified-url> --suite core`, `npm run test:checkout:recover -- --run <uuid>`, `node --import tsx scripts/checkout-e2e.mjs inspect --run <uuid>`, and `... diagnose --reference <CK-reference>` all validate safe inputs. Explain prerequisites, capability blockers, per-run cleanup, retained audit rows, and browser→request→financial-state investigation. Include `list` and extended/browser selection commands without embedding credentials.
- [ ] **Step 5: Run artifact tests and a deliberately failed controlled browser case, inspect its safe report, then commit.** Message: `feat(testing): report checkout evidence without exposing credentials`.

### Task 15: Enforce trusted checkout qualification before production

**Files:** Create `scripts/checkout-testing/{qualification,github-provenance,required-coverage}.mjs`; `tests/operations/{checkout-qualification,checkout-workflows}.test.mjs`; extend `.github/workflows/{ci,staging,production}.yml`, `scripts/checkout-validation-scope.mjs`, `tests/browser/checkout-hardening.mjs`, and `scripts/test-checkout-hardening-db.mjs`; add `.github/workflows/checkout-qualification.yml`.

**Interfaces:** Produce `requiredCheckoutCoverage({changedPaths, impactKnown}): CoverageRequirements`, `createQualificationReceipt(input): QualificationReceipt`, `verifyQualificationReceipt({candidateSha, now, requirements, observedTarget, provenance, receipt}): QualificationDecision`, and `loadTrustedQualification({repository, candidateSha, actionsClient}): Promise<VerifiedQualificationArtifact>`. `QualificationDecision` is `{allowed: true}` or `{allowed: false; reasons: QualificationFailureCode[]}`; it never invokes deploy/migrate itself.

- [ ] **Step 1: Write failing `rejects_wrong_sha_expired_failed_cleanup_missing_core_and_wrong_workflow`, `rejects_untrusted_artifact_and_path_escape`, `requires_native_evidence_for_affected_methods`, and `qualification_precedes_production_migration` tests.** At 24 hours the receipt is expired. Reject unsuccessful required jobs, skipped scenarios, missing diagnostic retrieval, changed fingerprints/suite revision, manual edited JSON, unsafe archives, and a receipt from an untrusted fork/ref. Verify unrelated documentation/catalog changes still require core, while unknown/shared payment impact requires all affected methods.

  ```js
  assert.equal(verifyQualificationReceipt(wrongShaInput).allowed, false);
  assert.equal(verifyQualificationReceipt(failedCleanupInput).allowed, false);
  assert.equal(verifyQualificationReceipt(exactCandidateTrustedInput).allowed, true);
  assert.equal(migrationInvocationsAfterRejectedReceipt, 0);
  ```

- [ ] **Step 2: Run `node --import tsx --test tests/operations/checkout-qualification.test.mjs tests/operations/checkout-workflows.test.mjs`.** Expect missing provenance and dependency edges to fail.
- [ ] **Step 3: Implement receipt/coverage/provenance validation.** The producer is successful protected `.github/workflows/staging.yml`; artifact name is `checkout-qualification-<full-source-SHA>`. Check Actions workflow identity, exact tested SHA, workflow version, successful required jobs, artifact digest, immutable deployment identity, migration/environment fingerprints, scenario/capability results, and safe cleanup. Use read-only `actions: read` where needed. Validate metadata before extracting only the expected JSON member, with strict size/path limits. Determine changed paths from the last verified successful production deployment/source; if baseline/impact is unknown, require all relevant checkout capabilities rather than reducing coverage.
- [ ] **Step 4: Wire workflows without releasing production.** Keep existing PR checks and negative controls; add controlled full-app/browser/registry DB checks to scope/shards and final required validation. Extend protected staging with hosted core, always-run cleanup, safe artifact upload, and a final qualification job that publishes only on all required successes. Keep staging concurrency/leases across these jobs; persist manifests privately enough for a later cleanup job/recovery command to reconnect. The production tag validator reads exact-candidate provenance before its migrate job can run, preserving main ancestry, semantic tags, and environment approvals. The manual `checkout-qualification.yml` supports safe validation-only rehearsal, protected main-ancestry staging candidate dispatch, extended suites, and operator native-device attestation; it never exposes production mutation actions.
- [ ] **Step 5: Exercise controls and commit.** Confirm missing/stale/wrong-SHA/failed-cleanup/untrusted-native receipts fail a safe gate-only run, and a genuine successful staging receipt passes the reader without calling production actions. Do not self-approve protected environments or bypass native requirements to get green. Message: `ci(checkout): gate releases on trusted staging qualification`.

### Task 16: Demonstrate repeatability and record actual qualification

**Files:** Create `docs/operations/checkout-qualification-2026-11-28.md` (update date to actual qualification date at execution); update checklist progress and operational runbooks only with observed results. No product behavior is changed in this final task.

**Interfaces:** Consume all earlier scenario/run/receipt/report contracts. Produce an evidence record linking source SHA, actual successful check runs/deployment, permitted reports, cleanup receipts, and explicit capability limitations. Never mark a planned command as executed.

- [ ] **Step 1: Run the required local qualification once after implementation stabilizes.** Execute formatting on owned changes, relevant lint/type/build checks, `npm run test:jest`, existing checkout database/browser gates, new registry/diagnostic gates in fresh/populated modes, and `npm run test:checkout:controlled`. Reuse passing verification until a new change/failure warrants a rerun; do not repeatedly run the whole suite without cause.
- [ ] **Step 2: Deploy/identify the protected staging candidate through the existing PR/main or approved manual staging path, then run hosted core twice.** Match deployment source/suite/schema/environment fingerprints; both runs must pass their independent outcomes and cleanup. Record actual test counts and provider requests/results. Preserve production project/tag gates; no production release is part of this task.
- [ ] **Step 3: Rehearse controlled setup failure, failed browser assertion, and runner interruption using run-owned fixtures.** Recover by manifest ID; assert sentinel preservation, idempotent repeated cleanup, safe terminal audit retention, no pending hold/job or sensitive payload, and no qualification receipt for failed/unclean runs. Verify delayed Sandbox callbacks cannot recreate unsafe work against prematurely deleted financial records.
- [ ] **Step 4: Run available extended/native qualification and safe release-gate rehearsal.** Record every actual pass/failure/blocked capability and its missing prerequisite. Required unavailable credentials/devices keep corresponding qualification incomplete; continue all independent work and report the exact remaining action. Do not claim a real iPhone/native payment from a WebKit or SDK mock run, or inbox delivery from a recording transport.
- [ ] **Step 5: Perform the chosen execution workflow's whole-branch review, resolve actionable findings with focused regressions, and commit the evidence.** Compare the scenario inventory, approved matrix, and actual receipts. Report implemented versus controlled-pass versus hosted/provider/device-qualified status separately. Completion requires the approved evidence; a committed harness or green mocked suite alone is insufficient. Evidence message: `docs: record checkout test and cleanup qualification`.

## Plan self-review and handoff

- Spec coverage: diagnostic contract/history/ingress/client/server/retention/lookup → Tasks 1–5 and 13; staging identity/ownership/mail/cleanup → Tasks 6–8; actual production-build/hosted runner and all matrix categories → Tasks 9–12; safe evidence/operators → Task 14; exact-candidate CI/native/provenance gates → Task 15; observed repeatability and limits → Task 16.
- The five Review Focus cases have explicit failing tests in their owning tasks. Cross-task type/function names above are the contract; adapt unfinished incident APIs once, retaining compatibility rather than duplicating collectors.
- Migration timestamps and actual qualification date are generated at execution, not guessed here. Existing files still being edited by the incident workstream must be reconciled before a feature commit/worktree starts. Provider/device capabilities and secrets are verified prerequisites, never assumed from older notes.
- All implementation checkboxes are initially unchecked. The design is approved; implementation awaits this plan's review and the user's execution-method choice under the writing-plans workflow.
