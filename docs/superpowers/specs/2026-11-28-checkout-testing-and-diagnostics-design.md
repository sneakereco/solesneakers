# Checkout testing and diagnostics

Date: 2026-11-28  
Status: draft for user approval; approach 2 selected  
Size: a project spanning browser tests, staging fixtures, checkout diagnostics, and release verification.

## Intent and agreed direction

Customers report checkout failures that available server logs cannot explain. The user wants repeatable browser automation that catches checkout defects before production and enough centrally collected evidence to investigate failures that still reach customers. Identifying the payment method from the recent reports is not a prerequisite.

The user selected **layered coverage**: controlled browser failure scenarios plus real customer journeys through the deployed staging application and Square Sandbox. Safe cleanup and useful diagnostics are part of the outcome, rather than optional follow-up work.

This document proposes implementation defaults explicitly below. Selecting the approach did not approve this written design or a production deployment.

## Current evidence and constraints

- `package.json` already includes Playwright, Jest, checkout browser gates, and isolated database acceptance checks. Preserve their coverage and negative controls.
- `tests/browser/checkout-browser-fixture.mjs`, `checkout-final-payment.mjs`, and `ux-checkout.mjs` exercise real client components with substituted APIs, sessions, and/or Square behavior. These remain valuable deterministic regression tests; they do not qualify the deployed service/provider path.
- `tests/browser/checkout-ui.mjs --live-square` can exercise real Sandbox iframe behavior, but is not a complete hosted purchase journey.
- `.github/workflows/staging.yml` deploys main, checks runtime configuration, and checks readiness. It does not currently complete a customer purchase. Production releases use tags and a separate protected environment.
- The November 28 incident note records a white screen and return to checkout without a corresponding identifiable payment submission. The payment method, device, and root cause remain unproven.
- Browser `reportUnavailable` currently uses the shared logger; console emission alone is not browser-to-server delivery. Restoring server informational logs alone cannot close this gap.
- The concurrent incident-repair work already covers sanitized production logging and proposes checkout phase diagnostics. Reuse completed work and extend its contract and verification; do not introduce duplicate collectors or logging vocabulary. Source is changing in this shared checkout, so implementation must reconcile its starting commit before editing.
- Current Next.js testing guidance recommends exercising a production build. New feature code follows `src/Modules/Checkout/Source/Features/...` and corresponding module tests, with thin framework routes. Existing legacy components need instrumentation, not wholesale relocation.

## Goals, exclusions, and failure conditions

Goals:

1. Run a documented command or trusted CI job against an identified staging deployment and obtain an understandable result with evidence.
2. Exercise actual customer clicks from product discovery through cart, checkout, payment outcome, and receipt. APIs may prepare fixtures and inspect outcomes, but may not replace the purchase journey in a hosted end-to-end case.
3. Verify financial and persisted business invariants independently of rendered success messages.
4. Reproduce timing, network, provider, identity, and inventory failures deterministically, with regression tests for confirmed defects.
5. Diagnose failures before order creation as well as submission, processing, and receipt failures, using a support reference and correlated operational events.
6. Leave staging safe for another run, including after partial setup, failed assertions, process termination, or cleanup retry.
7. Require trustworthy staging evidence for the release candidate before production migration/deployment starts.

Non-goals: a checkout redesign, changing pricing/tax/shipping/pickup or guest/account rules, replacing Square/Supabase/Vercel, a broad architecture migration, load/capacity qualification, a support dashboard, marketing/session-replay analytics, or live-money testing. This work does not prove the previously discussed 10,000-shopper capacity target.

Unacceptable outcomes include a success screen with no confirmed payment, duplicate charges on retry, clearing an unrelated basket, a green report that silently skipped required coverage, credentials in artifacts, broad staging resets, diagnostics that interrupt payment, or claims that WebKit emulation proves native iPhone wallet behavior.

## Approaches

| Approach                                                                                        | Benefits and tradeoffs                                                                                                                                               | Decision                          |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Hosted staging suite only                                                                       | Exercises deployment and real Sandbox integration, but intermittent network, ambiguous outcomes, and native-provider edge cases are difficult to reproduce reliably. | Considered; not selected.         |
| Layered controlled tests plus hosted staging journeys, sharing outcome and diagnostic contracts | Keeps precise failure reproduction while checking the actual deployed stack. Requires fixture ownership, explicit evidence labels, and two execution modes.          | Selected by the user: approach 2. |

## Test architecture

### Controlled regression coverage

Keep existing component harnesses and isolated PostgreSQL/PostgREST tests. Add targeted missing cases rather than rewriting all existing tests. Add a Playwright Test configuration for full-application journeys against an isolated production build with synthetic accounts/catalog data. Use browser network interception or isolated provider adapters for faults; do not ship public fault-injection routes or weaken production security.

Distinguish `component-controlled`, `application-controlled`, `database`, and `hosted-sandbox` results. A simulated provider approval must never be reported as a real Sandbox approval. A controlled full-application case must retain real application routing, handlers, and persistence for the boundary it claims to cover; identify substituted boundaries in its metadata.

Every regression specifies an expected customer-visible state, persisted outcome, and diagnostic trail. Wait for observable conditions with deadlines rather than arbitrary sleeps. Preserve first-attempt failures. Start hosted payment tests with no automatic test retries; an explicit rerun creates a new test-case identity and never replays an uncertain payment blindly. Controlled tests may retry for diagnosis, but flaky results remain visible and fail required qualification until resolved.

### Hosted staging journeys

Use the repository's Playwright dependency and the real deployed application, staging authentication/database, supported bot-test configuration, and Square Web Payments SDK/Sandbox endpoints. Card entry happens through the actual provider iframe. Do not mock app purchase APIs, provider scripts, or successful order responses in this mode.

Each run records the immutable deployment ID/URL, source SHA, test-suite SHA, environment fingerprint, database migration fingerprint, browser versions, selected scenarios, start/end time, and fixture manifest ID. Test the deployment URL returned by the staging job, with supported scoped deployment protection access. Verify any stable-domain/native-wallet requirement separately and assert that it resolves to the same deployment. Do not silently substitute a different deployment or disable protections.

Setup refuses mutation unless independent checks agree on the staging Vercel project, staging Supabase project/database marker, and Square Sandbox application/location. A URL variable or `NODE_ENV` alone is insufficient. Reject production fingerprints and ambiguous targets before creating data. Privileged fixture credentials stay in the runner; the browser receives only ordinary test-customer sessions and application responses.

Hosted runs begin with one mutating worker and a shared staging execution lock. Contention tests deliberately coordinate two isolated shoppers inside that run. Parallel reads and controlled-suite sharding remain possible. Fixture ownership must make correctness independent of the lock.

## Required coverage and business assertions

Each scenario has a stable ID and explicit coverage mode. Maintain a machine-readable inventory linked to the report; avoid claiming every possible Cartesian combination is tested.

| Area                      | Required scenarios                                                                                                                                        | Independent outcomes                                                                                                                                      |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Core purchases            | Guest/account × shipping/pickup, card success; mixed items, quantity >1, small eligible order and eligible higher-value wallet order                      | Authoritative cents totals, correct contact/fulfillment snapshots, one paid order/payment, purchased inventory only, correct receipt and cart consumption |
| Entry and navigation      | Product → cart → checkout; direct checkout with saved basket; empty basket; refresh/back; two tabs                                                        | Correct basket owner/revision, no stale totals or unintended reservation, no duplicate order                                                              |
| Identity                  | Guest to account, logout, account A to B, same-account session revalidation, session expiry during review/approval/processing                             | No contact/cart/token leakage; original financial attempt recovered under existing authorization rules                                                    |
| Contact and pricing       | Missing/invalid contact; pickup billing; address suggestion accept/edit/reject; ZIP/state normalization; fulfillment/address/quantity change; stale quote | Review remains explicit; server prices/tax/shipping win; no payment on invalid or stale preparation                                                       |
| Provider startup          | SDK/script failure, blocked iframe, create/attach/tokenize failure, startup timeout, unsupported wallet, verification expiry/failure                      | Usable error/retry state; accurately classified step; no false order/payment success                                                                      |
| Approval and cancellation | Supported methods' success/cancel/decline/error; popup blocked; late callback; native-provider focus handoff                                              | Overlay and fields recover; cancellation is distinct from failure; no reservation merely for opening checkout or beginning approval                       |
| Submission uncertainty    | Slow/no headers, lost response after provider accepts, malformed response, 4xx/5xx, interrupted navigation, browser close/reopen                          | Status recovery checks original attempt; unknown remains unknown; no second charge; cart consumed only on verified success                                |
| Repeat actions            | Double click, Enter plus click, repeated callbacks, resubmit/refresh/replay                                                                               | Idempotency and owner/quote checks enforced at commit; at most one accepted payment for the original attempt                                              |
| Inventory                 | Last-unit race, stock/price change during review/approval, declined last-unit retry, expiry and release                                                   | No oversell, no early allocation, winner/loser feedback matches persisted state, holds released exactly once                                              |
| Receipts and recovery     | Pending beyond first polling window, denied/expired guest access, status API outage, paid/canceled/failed receipt, cross-tab basket edits                 | Truthful status, bounded recoverable UI, authorized reads, unrelated cart changes preserved                                                               |
| Async completion          | Real Sandbox webhook where configured; controlled duplicate/delayed/out-of-order webhook; reconciliation after missing webhook                            | Paid state and inventory applied once; consistent direct response/webhook/reconciler outcomes                                                             |
| Notifications             | Shipping confirmation and pickup instructions, retry, duplicate worker/webhook, delayed delivery                                                          | Correct run-owned outbox jobs and sent-audit deduplication; provider acceptance distinguished from inbox delivery                                         |
| Visibility and security   | Frontend failure before order creation, server phase failure, rejected/unknown telemetry, collector outage, analytics consent rejected/withdrawn          | Safe centrally retrievable timeline; no secret/PII leakage; checkout unaffected by diagnostic failure; marketing consent preserved                        |

Core hosted card journeys run across Chromium, Firefox, and WebKit. Include desktop and narrow touch viewport coverage, with mobile Chromium and mobile WebKit in the extended matrix. Controlled provider lifecycle and failure cases cover every currently enabled method (card, Afterpay, Cash App Pay, Apple Pay, Google Pay) using current wire contracts, not inferred provider tender names.

Hosted provider success/decline/cancel cases use the provider's documented Sandbox interaction where feasible. Native wallet/device/biometric and account-approval requirements are a separate qualification track. Record capability, exact missing prerequisite, and `passed`, `failed`, `blocked`, or `not run`; capability detection must not turn required coverage into a passing skip. A card-only hosted run qualifies card coverage only. Do not apply Square Checkout API limitations to this app's Web Payments SDK integration.

Real-device qualification is required for wallet-specific release claims and relevant payment UI changes. Provide a reproducible device checklist and evidence template without claiming that this machine can automate unavailable native approval. No new paid device platform is required by this design.

The hosted core includes all four card identity/fulfillment combinations, one real decline with recovery, duplicate-click protection, refresh/status recovery, one two-shopper last-unit case, notification processing, diagnostics retrieval, and cleanup verification. Extended cases supplement this core; all coverage above must have an implemented controlled/database/hosted case or an explicit native-device qualification entry before the project is considered complete.

## Fixture ownership, cleanup, and repeatability

Create new synthetic products/variants and dedicated test accounts for each run or independently owned reusable pool. Do not borrow ordinary staging shoppers, existing catalog stock, real customer records, or production data copies. Test names/addresses and a controlled mail recipient namespace are synthetic. Never buy shipping labels.

The notification default is a **server-side staging recording transport**, not a personal inbox or a new email provider. The existing mailer uses SES SMTP and no reusable staging sink was established during design. For server-proven run-owned orders only, route every notification kind, including fixed reseller notifications, through a restricted staging delivery ledger. Keep ordinary templates, job claiming, delivery handoff, outbox transitions, and deduplication active. The transport records acceptance durably and returns an explicitly synthetic transport/message reference; this verifies worker/sink acceptance, never SES or inbox delivery. Run-owned mail fails closed if sink routing is absent. Production and unowned orders cannot select this transport from request input.

The restricted sink lets the runner assert intended synthetic recipients, content, and one delivery per notification without actual external sends. Message bodies can contain guest order-access links: keep them server-only, out of logs/artifacts, and delete sink payloads during cleanup. Controlled tests separately exercise SMTP refusals/timeouts with a local test transport. Real SES/inbox qualification is optional and separately labeled; it is not a prerequisite for the automated core or permission to reuse an older approved personal inbox. Hosted reports explicitly identify this substituted notification-transport boundary.

Use a server-owned registry/manifest with a UUID run ID, target fingerprints, case IDs, lease/heartbeat, exact owned record IDs, provider order/payment IDs, expiry, and lifecycle `preparing → active → collecting → cleaning → clean` or `cleanup_required`. Record ownership as resources are created, and reconcile create-response loss through durable ownership markers. For application-created records, link the order to a run-owned buyer and exclusively run-owned variants; record the discovered order before cleanup. A name/email prefix alone is not deletion authorization.

Local copies and remote registry entries exclude credentials; browser auth state and signing/access secrets are temporary private files, separate from published manifests. If a registry table is necessary, it is staging-only operational infrastructure and cannot grant ordinary users fixture privileges. Keep lease writes and resource creation recoverable across runner crashes; do not rely exclusively on in-memory teardown.

Teardown is an idempotent operation usable by the test runner and an explicit recovery command:

1. Stop new browser submissions, collect assertions and permitted evidence, and inspect provider/app status for run-owned attempts.
2. Do not delete or force-expire financially uncertain attempts. Reconcile them using the existing application recovery path, or quarantine their fixtures and return `cleanup_required` with a safe recovery report.
3. Settle terminal run-owned orders/holds using the established business cleanup transitions. Cancel eligible uncompleted Sandbox resources where supported; preserve provider-side financial history and record IDs. Completed Sandbox payments do not require a real refund or fabricated deletion.
4. Prevent pending run-owned notification jobs from dispatching after cleanup; retain the already collected deduplication evidence and remove sensitive sink payloads. Remove eligible dependent synthetic rows in a checked transaction and exact ownership order, then synthetic users/products when references permit. Preserve settled order/attempt and webhook-deduplication history needed to handle late Sandbox callbacks; archive its synthetic products and prevent further fulfillment. It is safe to retain isolated terminal financial history rather than deleting records that a delayed webhook can still address. The recovery/pruning command removes further rows only after the documented provider retry window and verified terminal state. Retain the minimal run receipt rather than restoring a database snapshot or truncating tables.
5. Verify no active owned holds, pending jobs, unresolved financial work, or removable fixture rows remain; assert unrelated sentinel data was untouched. Record actual cleanup counts and outcome. Repeating cleanup must be safe and successful.

A failed/interrupted run is recoverable by manifest ID. On the next run, preflight can reclaim expired leases and clean proven-owned terminal fixtures; an active run is never reclaimed. Quarantined data cannot be reused by new tests. A clean fresh run can use separate fixtures, but a release qualification with cleanup failure is not green. `Clean` means no active holds, dispatchable jobs, unresolved financial work, sensitive sink payloads, or reusable visible test stock; explicitly retained terminal audit rows are listed rather than falsely reported deleted. No scheduled janitor is required initially; recovery is run explicitly and at safe preflight boundaries.

Prove repeatability with two consecutive successful hosted runs plus deliberately failed setup, failed browser assertion, and interrupted-run recovery exercises. Test ownership mismatch and production-target refusal without mutating those targets.

## Checkout diagnostics

### Correlation and collection

Create a random checkout-flow UUID at checkout bootstrap, before review/order creation. Retain it only in the checkout tab's short-lived session storage, expiring after 24 hours; rotate after a terminal journey, account switch, or unrelated new basket. An in-flight financial recovery keeps its original association. It is not a guest authorization token, payment idempotency key, analytics visitor ID, or persistent cross-visit customer identifier.

Propagate the validated UUID as optional diagnostic metadata/header on checkout requests, outside financial payload hashes, signatures, permits, or retry identity. Server request IDs, order IDs, and payment-attempt IDs are attached only from trusted handler state. Retain the authoritative flow-to-order association server-side for asynchronous webhook/reconciliation/notification events. A client-supplied UUID is an untrusted correlation hint, never authorization or proof of payment.

Provide a same-origin checkout diagnostic ingress as a thin route over the module's Operations feature, reusing equivalent incident-repair code if present. It accepts only versioned allowlisted events; browser submissions cannot assert trusted server financial outcomes or attach arbitrary order ownership. Emit sanitized structured records to Vercel through the existing logger, and retain a minimal, access-restricted operational journal in the existing Supabase project for **14 days**. This retention default avoids relying on an unverified Vercel account retention window and needs no new paid logging vendor. Prune expired journal rows with the existing operational maintenance pattern, bounded independently of purchase execution.

The journal has RLS enabled, no anon/authenticated read/write permissions, and server-role access only. Query it through an authenticated operator command/runbook using existing protected credentials; no public lookup or support dashboard is added. The same operational schema can exist in staging/production, but fixture mutation facilities remain staging-only.

Operational checkout diagnostics are separate from consent-gated visitor measurement: no PostHog autocapture, session replay, advertising identity, or change to existing analytics consent gates. Restrict collection to the active checkout/recovery flow and necessary reliability/support metadata, consistent with the current policy's operational/performance disclosures. Verify accepted, rejected, and withdrawn analytics consent; operational records must not carry analytics identity or cause measurement capture.

### Event contract and guarantees

Capture checkout mount and SDK/verification readiness, pay interaction, local validation outcome, review, address/quote decision, provider approval/tokenization start/result/cancel, submit dispatch/result/timeout, processing/status recovery, terminal receipt, and relevant React/runtime/unhandled-promise failures. Each operation has a start and an end/outcome event; an incomplete operation is distinguishable from an explicit cancel or rejection. Provider UI can remain open legitimately, so missing completion is not automatically a timeout or payment failure.

Allowed fields are schema version, flow UUID, per-tab sequence/event UUID, server receipt timestamp, client elapsed time, fixed event/step/phase/reason enums, outcome, payment method, fulfillment, guest/account category, browser family/major and coarse viewport class, release/build/environment, route template, duration, and trusted server correlation IDs/status. Use fixed diagnostic codes plus restricted own-bundle frame identifiers/line/column when available to investigate unexpected browser exceptions. Never forward arbitrary error messages or full raw stacks.

Exclude names, email, addresses, phone, user/account IDs, card details, source/payment/guest/access/Turnstile tokens, cookies, session credentials, raw user agents, request/response bodies, query strings, and full URLs. Provider payment/order references live in trusted financial records/run evidence; they are not blindly copied from browser payloads. Test the sanitizer with synthetic forbidden values at every sink.

Bound the endpoint to same-origin requests, a maximum 8 KiB body and 16 events per batch, bounded event/field sizes, a short delivery deadline, and dedicated abuse protection. Initial client limit: 64 events per flow, flushing in small batches at important transitions and best-effort page exit. Permit at most one bounded retry with stable event IDs; deduplicate ingestion. Per-flow and per-source rate controls must tolerate shared networks and fail independently of payment admission. They cannot make the public collector an unlimited log/database writer.

Collecting diagnostics must never block provider activation, customer submission, or recovery. In particular, do not insert an awaited network call before native wallet activation. Server persistence is best effort through the supported Next.js request lifecycle; diagnostic failures cannot roll back or alter committed financial work. Collector/retention failures produce their own safe operational health signal without recursive logging. Central receipt timestamps and sequence IDs distinguish clock skew, reordering, and duplication.

Show a short non-secret support reference with checkout failure or prolonged processing feedback. It maps to the flow UUID without exposing an authorization token, and helps locate early failures with no order ID. Preserve existing recovery actions and truthful status language.

Browser crashes, blocked scripts/collectors, abrupt device shutdown, and lost connectivity can prevent delivery. Missing events remain missing evidence; the report/runbook must never infer an unobserved payment result. Checkout bootstrap plus a scoped browser error boundary improves early capture without promising to observe a tab that never executes application JavaScript.

### Observable diagnostic acceptance

Deliberately cause a pre-order SDK failure, local validation rejection, provider cancellation, simulated network loss, server rejection, processing outage, and receipt failure. For each, retrieve the central timeline by support reference/flow ID and show the last successful step, next failing/incomplete boundary, reason classification, duration, and release. A successful trace links trusted server order/attempt state through async completion. Also prove checkout succeeds while the collector/storage is unavailable, and that fabricated client financial outcomes cannot become trusted evidence.

## Reports, artifacts, and investigation workflow

Each report presents scenario/mode/browser, first-attempt result, expected/actual outcome, deployment identity, safe correlation references, missing capability, and cleanup status. Attach screenshots, video where useful, and traces for controlled cases. Record traces from the first attempt, retaining failed-case evidence instead of relying on a retry to recreate the bug.

Hosted browser traces and auth state can contain live session, guest, payment, and deployment-protection credentials even when purchases use synthetic data. Do not publish raw hosted trace/HAR/video bundles as ordinary Actions artifacts. Default hosted artifacts are an allowlisted event/network summary without bodies/headers, screenshots of synthetic app UI, assertion results, and cleanup receipts. Keep any explicitly enabled raw hosted trace local/private for operator investigation, remove it after use, and never upload it automatically. Do not claim reliable trace redaction without a verified implementation. Controlled traces use only synthetic nonprivileged tokens and undergo an artifact-secret negative test before publication. Artifact defaults: private repository access and seven-day retention.

Provide operator commands for listing scenarios, running controlled/core/extended suites, inspecting a run, querying a diagnostic flow, and recovering/cleaning a run. Runbooks explain how to go from customer support reference/time to browser step, server request/order/attempt, authoritative financial state, and provider evidence. Preserve the distinction between simulated approval, Sandbox acceptance, outbox processing, mail-provider acceptance, and inbox delivery.

## CI and release qualification

- Existing credential-free PR checks continue. Controlled checkout/application tests run on relevant changes under the current checkout scope/sharding rules. Add meaningful negative controls for diagnostic delivery, outcome verification, and cleanup; green tests must fail when those guarantees are deliberately broken.
- After a trusted staging deployment, run the hosted core with protected staging credentials. The broader hosted browser/provider matrix is also available by explicit dispatch; native-device qualification entries remain separate. Use pinned compatible browser runners/dependencies and retain existing reviewed action pins.
- Produce a qualification receipt only when required tests, diagnostic retrieval, and cleanup pass. It includes exact source SHA, suite revision, deployment/migration/environment fingerprints, coverage/capability manifest, and timestamps. Receipts expire after **24 hours** by default. A changed fingerprint or required scenario invalidates the receipt; rerun instead of editing it.
- Before production migration/deployment, the tag workflow validates a receipt from a successful trusted staging workflow for that exact source SHA and required coverage. Retrieve provenance from the trusted workflow/run/artifact, not an arbitrary JSON file supplied by a caller. Preserve main ancestry, semantic tag validation, protected environments, and existing approval gates. Never treat a different latest staging SHA as equivalent.
- Provider/device coverage is explicit in release evidence. The core gate cannot claim all native wallets are qualified. Payment UI/provider changes require current relevant device qualification; missing required coverage blocks the corresponding release rather than becoming a silent skip. The builder must implement this policy as explicit path-to-scenario/capability requirements with a conservative checkout fallback.
- Staging qualifies source plus staging configuration, not an identical production build or production provider credentials. Preserve production configuration/readiness verification and label those limits in the receipt.
- This project adds gating code and staging test execution; it does not itself authorize publishing a production tag, production deployment/migration, real charge, real refund, shipping-label purchase, or new paid service. Broad scheduled test runs and new paid device infrastructure are deferred.

The trusted producer is the existing `.github/workflows/staging.yml`, extended with hosted-core, cleanup, and qualification jobs under the staging environment. Its final successful qualification job publishes `checkout-qualification-<full-source-SHA>`. The production validator uses the current repository's Actions API with read-only Actions permission to verify workflow identity, successful run and required job conclusions, tested SHA, artifact identity/digest, receipt version/freshness, and fingerprints. The artifact's contents alone are insufficient provenance. A safe validation-only workflow/command exercises this reader against real staging receipts and negative fixtures without calling production migration or deployment.

Every release candidate needs the core receipt; missing staging credentials, real Sandbox card integration, central diagnostic access, safe mail routing, or verified cleanup blocks every candidate. Extra native/provider prerequisites block candidates whose changes require that capability, not an unrelated catalog/documentation patch. Method-specific provider changes require that method; shared checkout/cart/identity/pricing/focus or dependency changes that can affect payment require all affected enabled methods. Unknown checkout impact defaults to all methods. Record manual native-device evidence through a protected staging qualification job for the candidate and declared capability, with operator/checklist evidence and a trusted workflow artifact; a manually edited local receipt cannot satisfy the gate. If a required capability is unavailable, report the blocker and keep the candidate unqualified. Changing that policy is a user decision, not an automatic override.

## Completion evidence

The implementation is complete only after:

1. The scenario inventory accounts for the required matrix and labels every substitute, native capability, and remaining limitation.
2. Meaningful new tests demonstrate their failures before the corresponding diagnostic/fixture behavior or confirmed defect is fixed; existing checkout/database gates remain intact.
3. The controlled suites and appropriate lint/type/build/migration checks pass, including production compilation of the diagnostic sink and prevention of public diagnostic reads.
4. Hosted staging core passes twice consecutively on the identified candidate; failure/interrupt recovery and scoped cleanup are demonstrated with preserved unrelated sentinel records.
5. Central staging records explain the injected pre-order and later failures; checkout still works during diagnostic outages; forbidden-data/artifact tests pass.
6. A deliberate required-test/cleanup failure prevents qualification, a missing/stale/wrong-SHA receipt is rejected before production migration, and the exact-candidate gate accepts a valid receipt in a safe workflow rehearsal.
7. The report states actual hosted provider/device and notification evidence and unresolved prerequisites. Any unavailable capability remains explicitly unqualified; do not present configuration scaffolding as a completed hosted test.

No test suite guarantees every future production failure is caught. Acceptance requires credible prevention coverage and an operational path to investigate failures beyond that coverage.

## Agent-proposed defaults and builder decisions

These defaults are proposals for the user's review, not statements the user independently specified: Playwright Test for new full-app/hosted tests; reuse legacy harnesses; core versus extended coverage; one hosted mutating worker; per-run synthetic fixtures; a staging recording transport for test notifications; an access-restricted 14-day operational journal and 24-hour per-tab correlation lifetime; seven-day sanitized artifacts; 24-hour release receipt freshness; operational diagnostics independent of marketing analytics; no new paid logging/device service; explicit native-device qualification rather than simulated proof.

The builder may choose exact helper/file names, table/index details, transaction ordering consistent with current foreign keys, event batching implementation, conservative per-source rate limits, runner timeouts, and test sharding. Reconcile ongoing incident fixes before implementing. Keep feature logic/tests colocated, routes thin, diagnostics outside financial identity, and cleanup strictly ownership-scoped. A missing hosted credential/device is a concrete qualification prerequisite to report, not a reason to disable security or invent evidence.

Fresh builder review completed. Its three questions concerned the mail sink, unavailable release prerequisites, and trusted receipt provenance; the explicit defaults above resolve them without needing a new product decision. The user should review these defaults with the rest of the design.

## References

Repository evidence: `docs/operations/checkout-incidents-2026-11-28-1640.md`, `docs/operations/checkout-validation.md`, `docs/operations/vercel-observability-review-2026-11-28.md`, `docs/superpowers/specs/2026-11-28-catalog-observability-repair-design.md`, `.github/workflows/ci.yml`, `.github/workflows/staging.yml`, `.github/workflows/production.yml`, `src/Modules/Checkout/Source/Features/Operations/`, `src/Modules/Analytics/Source/Features/VisitorMeasurement/client.ts`, and the installed `node_modules/next/dist/docs/01-app/02-guides/testing/playwright.md`.

Primary external references checked while designing: [Playwright fixtures](https://playwright.dev/docs/test-fixtures), [setup/teardown](https://playwright.dev/docs/test-global-setup-teardown), [network control](https://playwright.dev/docs/network), [authentication-state sensitivity](https://playwright.dev/docs/auth), [Square Sandbox](https://developer.squareup.com/docs/devtools/sandbox/overview), [Sandbox payment test values](https://developer.squareup.com/docs/devtools/sandbox/payments), [Web Payments SDK reference](https://developer.squareup.com/reference/sdks/web/payments), and [Vercel runtime logs](https://vercel.com/docs/logs/runtime). Recheck provider/browser capabilities and relevant Supabase guidance during implementation rather than treating these links as proof of this deployment's configuration.
