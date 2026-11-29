# Production Reliability Follow-up Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop the demonstrated product-cache refresh failure and verify that earlier authentication, catalog, and checkout incidents are covered by the deployed fixes.

**Architecture:** Preserve the current public-product cache and diagnose its actual failing stage before changing behavior. Add bounded private tracing only if needed, then repair the smallest proven transport, background-lifetime, or overlapping-read defect. Treat historical auth/checkout verification independently; a remaining defect in either requires its own evidence-backed repair, not inclusion by assumption.

**Tech Stack:** Locked Next.js 16.3.3 / React 19, TypeScript, Supabase SDK/PostgREST, Jest, Node test runner, Playwright Chromium/WebKit, Vercel and GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-28-production-reliability-followup-design.md`.

## Global Constraints

- Keep the 60-second product cache interval, product-tag invalidation, and 15,000 ms total read deadline.
- Keep at most one retry for a classified network failure within that same deadline; do not retry database or authorization failures.
- Preserve stale-on-refresh-failure behavior; never cache an error as `null`, an empty product, or a false 404.
- Preserve shared metadata/page reads, SSR, public visibility/redaction, and live specialty/giveaway checks.
- Preserve checkout inventory authority, ownership, pickup/shipping, address/total review, provider authentication, cancellation, recovery, and MFA requirements.
- No framework upgrade, schema/RLS change, new cache service, global logging suppression, or production fault injection is presumed.
- Planning does not authorize production promotion. Keep existing `staging.yml` and tag-gated `production.yml` release procedures.
- Use an isolated `codex/` implementation worktree; preserve the shared root checkout, `.tmp/` artifacts, and all existing stashes. Install its own locked dependencies; do not rely on an external dependency junction that breaks Turbopack.
- Read the installed Next.js cache/lifecycle guides before changing those APIs. Use CodeGraph before exploring or editing indexed source.

## Review Focus

- A request finishes or disconnects before its stale refresh: the refresh keeps its own finite budget (Tasks 1 and 3).
- Headers arrive but the body never finishes: cancellation reaches fetch and settlement stays bounded (Tasks 1–3).
- Same-product and different-product reads overlap: traces never mix and one blocked product does not block another (Tasks 1–3).
- A refresh fails after a previously successful fill: stale content remains, then changed content becomes visible after recovery (Tasks 1 and 3).
- A session provider fails during checkout: preserve ownership/recovery and return unavailable, while a genuinely rejected session requires reauthentication (Task 4).

---

## File map and delivery boundaries

| Files                                                                                   | Responsibility                                                                                                      |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `src/app/(store)/store/[productId]/page.tsx`                                            | Existing Next cache boundary, metadata/page sharing, specialty live fallback; change only if the cause points here. |
| `src/lib/storefront/read-public-product.ts`                                             | Existing bounded read/retry; owns application failure logging.                                                      |
| `src/lib/http/request-deadline.ts`                                                      | Existing common deadline; regression target, not a default modification.                                            |
| `src/lib/supabase/public.ts`                                                            | Existing singleton public client; optional transparent fetch observation or proven transport repair.                |
| `src/lib/storefront/public-product-read-diagnostics.ts` (new, conditional)              | Per-read stage correlation and trace admission only.                                                                |
| `src/Modules/Checkout/Source/Features/Operations/lifecycle-event.ts`                    | Allowlist trace fields through the existing sanitizer.                                                              |
| `tests/fixtures/public-product-cache.mjs` (new)                                         | Controlled local HTTP responses for the actual Supabase SDK and app bootstrap reads.                                |
| `tests/integration/public-product-cache.test.mjs` (new)                                 | Assertions against an actual production Next server.                                                                |
| `scripts/test-public-product-cache.mjs` (new)                                           | Build/start/stop the isolated app and HTTP fixture; no deployment credentials.                                      |
| `tests/unit/public-product-read-diagnostics.test.ts` (new, conditional)                 | Trace isolation, budgets, cleanup, and observer transparency.                                                       |
| Existing public-product/deadline/cache, session/MFA, incident/checkout diagnostic tests | Preserve existing contracts; add a regression only where evidence identifies a gap.                                 |
| `.github/workflows/ci.yml`                                                              | Run the real-Next cache regression in the existing checks job.                                                      |
| `docs/operations/2026-11-28-production-reliability-followup.md` (new)                   | Sanitized baseline, cause decision, test results, and deployment qualification.                                     |

Ship reproduction/diagnostics first if hosted evidence is needed; ship the proven cache repair separately. Auth or checkout behavior changes are separate follow-up patches if Task 4 demonstrates a defect. Do not bundle unrelated changes to make the cache work appear complete.

### Task 1: Establish the baseline and exercise actual Next cache refreshes

**Files:** Create the three fixture/runner files and operations report above. Reuse `tests/unit/public-product-read.test.ts`, `tests/unit/request-deadline.test.ts`, `tests/unit/product-cache-background.test.ts`, and `tests/unit/product-detail-cache.test.ts` as existing contract coverage.

**Interfaces:** The new fixture exports `startPublicProductFixture(): Promise<ProductFixture>`. `ProductFixture` supplies `url: string`, `setProduct(id: string, name: string): void`, `setMode(id: string, mode: "ok" | "network_reset" | "stall_headers" | "stall_body" | "http_403"): void`, `reads: Array<{ productId: string; headersSent: boolean; aborted: boolean }>`, and `close(): Promise<void>`. The runner exposes `node scripts/test-public-product-cache.mjs --scenario=all` and exits nonzero on an assertion failure, unexpected external request, timeout, or leaked child process. All targets are loopback with synthetic keys/data.

- [ ] Record the current remote main/production SHA, Next/SDK lockfile versions, deployment time, and audit aggregates in the operations report. Recheck deployment provenance at execution time; `a22bf4d` is the audit snapshot, not a permanent target. Create an isolated worktree from the verified base without switching the root checkout.
- [ ] Run the four existing unit suites: `node node_modules/jest/bin/jest.js --runInBand tests/unit/public-product-read.test.ts tests/unit/request-deadline.test.ts tests/unit/product-cache-background.test.ts tests/unit/product-detail-cache.test.ts`. Expected: PASS. If the baseline fails, diagnose that first; do not attribute an unrelated baseline failure to production.
- [ ] Build the local HTTP fixture with seeded ordinary and specialty products and the read-only app bootstrap responses needed to allow the storefront. Reject unmatched requests instead of falling through to live providers. A controlled `stall_body` response sends successful headers and holds the JSON body until cancellation; record the connection closing.
- [ ] Implement the runner using the locked Next CLI's production `build` and `start`, with fixture-only environment values and allocated loopback ports. Exercise the actual product page/cache/reader; do not mock `next/cache`, copy the reader, or expose fault controls in application routes. Keep fixture controls outside the app. Close servers and child processes in `finally`, including failed builds and interrupted requests.
- [ ] Add test cases named `cold_fill_and_warm_hit`, `refresh_replaces_changed_content`, `stale_failure_retains_then_recovers`, `disconnect_does_not_cancel_background_fill`, `headers_without_body_aborts`, and `same_and_different_product_overlap`. Assert metadata and rendered product agree; a failed cold read is bounded and does not become a cached false 404. Seed separate IDs to share real 60-second expiry waits. Cap overlap at 20 readers. Do not require global single-flight from the current implementation: measure outgoing overlap first.
- [ ] Run `node scripts/test-public-product-cache.mjs --scenario=all`. Healthy behavior should pass; injected failures should produce the specified bounded outcome. Record any unexpected result and the failing assertion. The intentionally stalled response is a diagnostic control, not proof of the naturally occurring production cause. If the natural failure does not reproduce, mark the cause unresolved and continue to Task 2; never manufacture a passing repair by removing fault assertions.
- [ ] Commit only the fixture, tests, runner, and sanitized report: `git commit -m "test: reproduce public product cache refresh lifecycle"` after staging those explicit paths. No product behavior change belongs in this commit.

### Task 2: Add bounded stage tracing only if Task 1 leaves the cause ambiguous

**Files:** Create `src/lib/storefront/public-product-read-diagnostics.ts` and `tests/unit/public-product-read-diagnostics.test.ts`; modify the public reader, public client, lifecycle sanitizer, and `tests/unit/incident-diagnostics.test.ts`. Skip this task if existing evidence already identifies the cause.

**Interfaces:** Export `observePublicProductFetch(fetchImpl: typeof fetch): typeof fetch` and `beginPublicProductReadTrace(signal: AbortSignal, parentSignal?: AbortSignal): PublicProductReadTrace | undefined`. A trace has `fields(): ProductReadTraceFields`, `complete(): void`, and `dispose(): void`. `ProductReadTraceFields` contains a UUID `cacheReadId`, `cacheReadStage: "before_headers" | "after_headers" | "complete"`, and `abortSource: "deadline" | "parent" | "none"`. The reader's existing signature and return type stay unchanged. Its existing failure logger consumes `trace.fields()` before disposal; tracing adds no second application failure record.

- [ ] Write failing tests for: opt-in disabled means no new observations; enabled start/headers/terminal correlation; two simultaneous products have distinct IDs; network retry preserves one fill ID and resets the stage to `before_headers`; parent cancellation versus owned deadline; held body remains `after_headers`; cleanup after every settlement; and unchanged returned response/body identity. Check existing client reuse is preserved.
- [ ] Add sanitizer assertions: only UUID/fixed-enum fields survive; synthetic cookies, keys, query strings, bodies, error stacks, provider messages, and malformed fields are absent. Assert a throwing logger cannot change the product result. Pin admission to 100 fills per process per 600,000 ms and at most four new observations per admitted fill; existing failures still log when the trace quota is exhausted. Use fake time to test quota reset without background timers.
- [ ] Run `node node_modules/jest/bin/jest.js --runInBand tests/unit/public-product-read-diagnostics.test.ts tests/unit/incident-diagnostics.test.ts tests/unit/public-product-read.test.ts`. Expected RED: trace contract/allowlist assertions fail before implementation; existing read semantics remain the baseline.
- [ ] Implement the interfaces above. Register per-read state against the propagated signal, with cleanup; install the observer once around the existing client's fetch. Validate signal propagation through the actual SDK. Return the original response without reading/cloning/wrapping its body. Mark `after_headers` on fetch resolution and `complete` after the reader settles successfully. Preserve the original error on failure. Use `PUBLIC_PRODUCT_READ_TRACE=1`, off by default; do not add it to public client environment.
- [ ] Repeat the focused command, then Task 1's real-Next runner with tracing both enabled and disabled. Expected GREEN: unit assertions pass and trace observation does not change request count, success/failure, cancellation, or cache freshness. Report missing headers separately from headers-without-settlement; neither alone proves a provider defect.
- [ ] Collect a bounded controlled staging trace if local execution cannot explain production. Include source SHA, runtime/deployment, response-end and terminal times, outgoing stage, and abort outcome. An unfinished record may indicate lost execution or incomplete telemetry; it is not conclusive alone. Keep production tracing off unless a later release action explicitly includes a bounded observation window.
- [ ] Commit the explicitly listed trace/test paths and sanitized evidence: `git commit -m "chore: trace bounded public product cache reads"`.

### Task 3: Repair the demonstrated cache defect

**Files:** Modify only the cause-selected subset of `src/lib/storefront/read-public-product.ts`, `src/lib/supabase/public.ts`, and `src/app/(store)/store/[productId]/page.tsx`; update their existing tests and the real-Next regression. Touch `request-deadline.ts` only if its own contract fails. Record the decision in the operations report before changing behavior.

**Interfaces:** Preserve `readPublicProduct(productId: string, parentSignal?: AbortSignal)` and its inferred result type, the page's metadata/rendering contract, 60-second tags/cache policy, and the existing deadline API. No new cache service or public route is introduced.

- [ ] Write the cause decision: attach the actual failing assertion or staging trace, identify the failing stage, explain which alternatives remain excluded/unproven, and name the exact selected files. If no cause is supported, stop behavior changes here and continue evidence collection; Tasks 1–2 must not be called a completed repair.
- [ ] Select exactly the relevant regression branch. **Transport/body:** `stalled_transport_aborts_and_recovers` asserts abort propagation, settlement at the 15,000 ms fake-time boundary, at most two fetch attempts for classified network errors, and no retry of HTTP 403/database errors. **Lifetime:** `stale_fill_survives_response_end` asserts changed content eventually replaces stale content after the triggering response has completed, including disconnect, without an unbounded task. **Overlap:** `pending_reads_share_then_release` asserts one outgoing pending read per same-product key in a process, independent progress for other products, cleanup after success/failure/timeout, a fresh next attempt, and no sharing of reads with an explicit parent signal. Use the existing harness plus focused unit tests; do not infer cross-instance single-flight from a local process test.
- [ ] Run the selected regression against the pre-repair code and record the unexpected FAIL. A test that already passes is insufficient evidence for that repair branch. For a Vercel-only lifecycle failure, retain the hosted before/after experiment and source provenance alongside the local regression.
- [ ] Implement the smallest supported repair. For transport, preserve the existing singleton and retry/deadline unless evidence specifically implicates that behavior. For lifetime, use only documented installed-runtime APIs. For coalescing, keep only pending public promises keyed by product, remove them on all settlements, and bypass coalescing when an explicit parent signal is supplied. Do not cache errors, change stock authority, or silence Next revalidation errors.
- [ ] Run the selected regression, Task 1 runner, and all existing public-product/deadline/cache tests. Expected GREEN: the demonstrated failure is corrected, stale recovery exposes the changed content, cold failures are real and bounded, metadata/page agree, specialty eligibility stays live, and unrelated product reads are unaffected.
- [ ] Review the complete diff for observer effects, removed error propagation, hidden retries, changed cache keys/tags, and broadened scope. If compilation changes Next's computed cache identity, qualify a cold start explicitly rather than claiming the prior warm entry carried over.
- [ ] Commit the cause-selected source, tests, and evidence: `git commit -m "fix: restore bounded public product cache refresh"`. Describe the demonstrated cause in the report and PR.

### Task 4: Verify earlier auth, frontend, checkout, and pagination findings separately

**Files:** Initially no product changes. Run existing `tests/unit/server-session.test.ts`, `auth-session-route.test.ts`, `proxy-session-deadline.test.ts`, `admin-mfa-session.test.ts`, `mfa-auth-routes.test.ts`, `incident-diagnostics.test.ts`, `instrumentation-client.test.ts`, `checkout-diagnostics.test.ts`, and `square-payment-diagnostics.test.ts`; inspect existing catalog service tests through CodeGraph. Record outcomes in the operations report.

**Interfaces:** Existing auth/session status and cookie contracts, sanitized diagnostic schema, catalog pagination response, and checkout state machine remain authoritative. No new auth or payment API is planned without a reproduced gap.

- [ ] Run `node node_modules/jest/bin/jest.js --runInBand tests/unit/server-session.test.ts tests/unit/auth-session-route.test.ts tests/unit/proxy-session-deadline.test.ts tests/unit/admin-mfa-session.test.ts tests/unit/mfa-auth-routes.test.ts tests/unit/incident-diagnostics.test.ts tests/unit/instrumentation-client.test.ts tests/unit/checkout-diagnostics.test.ts tests/unit/square-payment-diagnostics.test.ts`. Verify genuine session rejection requires reauthentication; transient lookup failures stay unavailable/retryable and retain checkout ownership/recovery; missing admin assurance requires MFA. Verify cookie cleanup at the existing writable boundary, with no new cleanup writes from a read-only Server Component. Add coverage for a missing required case; if the existing fix already passes, no behavior repair is needed. A behavior repair requires a reproduced failing assertion first.
- [ ] In staging, test valid MFA challenge → verify → protected admin access → sign-out → reauthentication, plus incorrect, expired, and replayed code rejection using a suitable test account. Have the operator enter the code directly; never persist codes/secrets. If account access is unavailable, mark this hosted check pending without claiming real 2FA verification.
- [ ] Verify current frontend/checkout diagnostics retain safe release, phase, address-review decision, and browser-container context, including a failure before payment submission. Synthetic secret/PII rejection must still pass. Correlate any new logs to the exact deployed SHA. Historical `unknown` events alone do not justify a guessed error classification or payment fix.
- [ ] Run `node tests/browser/checkout-final-payment.mjs` in Chromium and again with PowerShell `$env:CHECKOUT_TEST_BROWSER='webkit'` for WebKit, restoring that variable afterward. Verify provider return/cancel, address review, continuous progress, guest/account ownership, and recovery. Label this controlled/mock coverage. Preserve the pending physical Instagram-device check; the user currently has neither device available.
- [ ] Run the current catalog pagination regression suite identified through CodeGraph. Verify excessive filtered pages clamp through the bounded fallback, empty catalogs render their empty state, ordinary pages do not acquire a new count query, and non-range failures remain errors. Check legitimate browser access alongside existing bot-block behavior; do not treat every 403 or handled 416 as a new bug.
- [ ] If a remaining defect is reproduced, create its focused RED test and a separate repair addendum specifying exact files/behavior, then apply the minimal fix and rerun its own checks plus checkout/MFA invariants. If no defect reproduces, record verification rather than inventing changes. Keep any such repair separate from the cache commit/PR.

### Task 5: Make the regression durable and qualify the exact candidate

**Files:** Modify `.github/workflows/ci.yml` and the new runner as needed for isolated CI execution. Reuse `tests/operations/ci-parallel-validation.test.mjs`; retain existing database/browser scope rules. Update the operations report.

**Interfaces:** The checks job invokes `node scripts/test-public-product-cache.mjs --scenario=all`. The runner uses fake loopback provider configuration, its own controlled build/server lifecycle, and no live credentials. Existing database/browser shards and the final `validate` gate remain intact.

- [ ] Add a focused CI contract assertion that the real-Next regression runs in `checks` and cannot replace the normal production build or checkout gates. Run `node --test tests/operations/ci-parallel-validation.test.mjs`; expected RED before the workflow hook, GREEN after it. Keep the runner bounded and clean up on every exit.
- [ ] Run formatting, lint, TypeScript, all unit/integration tests, the new real-Next runner, and the normal production build in the isolated checkout. Use repository scripts where npm is available; direct CLI equivalents include `node node_modules/typescript/bin/tsc --noEmit` and `node node_modules/next/dist/bin/next build`. Preserve fixture-only build values and report which build was the normal application build.
- [ ] Run relevant database/browser gates and obtain whole-branch review. Verify all required remote CI checks on the exact final PR head, including checks that actually ran versus scope-skipped jobs. Fix the failed job and rerun it if necessary; a green predecessor SHA is not sufficient.
- [ ] In controlled staging, record at least three post-expiry content refreshes, a 10-minute idle period followed by successful reads/refresh, and at most 20 concurrent readers. Confirm the selected failure is gone under the same diagnostic conditions used for its baseline. Do not run a 10k hosted test, charge real payments, or call API acceptance proof of capture.
- [ ] Complete the sanitized report: chosen cause and limits; before/after assertions; local versus CI versus hosted evidence; exact source/deployment IDs; checks still pending; and release/rollback criteria. Commit the explicit workflow/test/report changes: `git commit -m "ci: gate public product cache refresh recovery"`.

### Task 6: Release review and post-release confirmation

**Files:** Operations report only; preserve existing `.github/workflows/staging.yml` and `.github/workflows/production.yml`.

**Interfaces:** Existing main-to-staging and version-tag-to-production deployment workflows. A release authorization is separate from this planning request.

- [ ] Present the candidate PR, exact-head CI result, staging results, and remaining native-device/account verification gaps for release review. Do not merge, tag, deploy, or change production settings merely because this plan exists.
- [ ] After an authorized release, verify the live deployment serves the intended source and workflows/migration/readiness gates succeeded. Recheck cache, auth, checkout, and frontend errors after one hour and twelve hours of real exposure; preserve the exact time windows.
- [ ] Report structured failed fills separately from duplicate framework error lines. Where verified product-page request counts exist, compare failures per 1,000 product-page requests against the audit window as a traffic proxy, not as a per-fill success rate. Compare per-fill rates only with identically collected start/terminal traces on both versions. Do not assign a numerical improvement target without a comparable baseline.
- [ ] Mark resolved only when the demonstrated regression and staging criteria pass and production has actual refresh exposure without recurrence or freshness/auth/checkout regression. If traffic is insufficient, report that limit and keep the incident under observation. Roll back through the established release procedure if the candidate causes increased failures, stale catalog behavior, or auth/checkout regression; do not broad-purge caches or replay migrations as a substitute for diagnosis.

## Plan review record

The design received one read-only builder check: no important unanswered planning questions were identified. Self-review maps every finding to a task, keeps conditional repairs behind evidence, preserves existing function contracts, and assigns the five review-focus conditions to explicit tests. This document is a proposed execution plan; no application code or deployment was changed while preparing it.
