# Production reliability follow-up — November 28, 2026

## Baseline

- Approved design/plan: production-reliability-followup, November 28; implementation on branch codex/product-cache-reliability.
- Verified origin/main and production source: a22bf4dcee0ccd48bf301811a16cdcf2de7c0b18.
- Production project: soles-pro; deployment dpl_5bvqjGFPhokMHDwV9NcaZsB4emg2, ready at 9:08 PM Eastern.
- Audit: 208 framework cache errors, with 86 overlapping application timeout records; successful completed Supabase product HTTP 200 responses had p99 455 ms, excluding unfinished operations.
- Follow-up query at approximately 9:57 PM Eastern: 33 revalidation error records on the current deployment since 9:08:21 PM. The issue has not been established as resolved.
- Locked dependency install completed successfully. The initial Jest invocation preceded completion and failed to load Next; this was an environment failure, not an application regression.

## Automated verification

- Existing cache/deadline baseline: 4 suites, 10 tests passed.
- Earlier session/MFA/diagnostic regressions: 9 suites, 72 tests passed.
- Catalog pagination/taxonomy and bot protection regressions: 5 suites, 20 tests passed.
- Controlled HTTP fixture: 2 tests passed, including held-body cancellation and rejection of unknown routes.
- Chromium checkout recovery: 35 tests passed using actual client components with mocked providers.
- WebKit checkout recovery: 35 tests passed with mocked providers.
- Real Next production build completed successfully with synthetic loopback configuration. The first harness run stopped at its readiness check because robots.txt is not registered; the fixture now accepts a non-5xx readiness response and never follows redirects. After completing the synthetic product_variants bootstrap response, all 9 real-Next scenarios passed: cold/warm sharing, changed-content refresh, disconnect survival, four classified fault/recovery controls, overlapping reads, and cold-failure recovery. Overlap generated 11 and 10 outgoing reads (including recovery polls); no natural timeout was reproduced.

## Cause decision

The production failure's underlying cause remains unresolved. The existing deadline alone cannot distinguish a connection stall, a stalled response body, or an interrupted background execution. Passing injected-fault controls will not be claimed as proof of the natural incident's cause. No behavior repair has been selected without that evidence.

## Hosted verification boundaries

No production settings, database schema, or release have been changed. Automated checkout tests are not real native Instagram or payment capture evidence. Physical-device coverage remains unavailable per the user's answer. Hosted MFA verification requires an operator/test account entering codes directly; no codes or secrets will be stored.

A candidate can be released only after its exact source/CI/staging qualification is recorded. Production promotion and post-release one-hour/twelve-hour observation are separate steps.

## Implemented diagnostic batch

The real-Next reproduction did not reproduce the natural production stall. Following the evidence gate, no transport, cache-policy, concurrency, or authentication behavior repair has been guessed.

Added opt-in PUBLIC_PRODUCT_READ_TRACE=1 observation beside the public reader. The existing singleton, 15-second deadline, retry classification, and response/body consumption remain intact. Correlation uses the read's propagated signal; events contain a generated UUID and fixed stage/abort enums, never URLs, credentials, or payloads. Admission is capped at 100 fills per process per rolling ten minutes and four observations per fill; existing application failures remain unsampled.

Diagnostic contracts: seven expected failing trace assertions and one expected failing allowlist assertion were observed before implementation; all 23 focused tests subsequently passed. The production-compiled trace run passed all nine cache scenarios. Its 122 correlated records included 41 start observations and 41 terminal outcomes, distinguishing before-headers and after-headers timeouts. A permanent output assertion now guards production compilation and the default-off behavior.

The CI contract failed without the new cache gate, then all 47 operational assertions passed with the gate. The ordinary build and all existing validation lanes remain intact.

Full local verification: 246 unit suites / 1,885 tests passed; five integration suites / 42 tests passed; TypeScript passed. Full local lint, formatting and TypeScript checks passed; lint has zero errors and four existing warnings.

## New production lead and its limits

A November 29 03:18:31.380Z product-cache timeout was attributed to GET /refunds; its Vercel request ID included timestamp 1795922311307 (03:18:31.307Z). Other revalidation errors were attributed to /shipping, /privacy, /terms and other non-product paths. This is a lead for background execution or attribution lifetime, not proof that the provider stalled or that execution froze. The trace API returned 404 for that request, so no resolved span evidence was available.

## Remaining gates

The installed local Vercel CLI cannot access the Sneakereco team, and the available local Doppler account does not contain this application's staging deployment secrets. The connected Vercel API can inspect the staging project, but its deployment tool does not expose per-deployment environment overrides. No credentials were copied, minted, or committed. Hosted trace collection and an evidence-backed repair remain pending the user-selected staging workflow after the PR merge.

Hosted MFA, native Instagram, and real payment-provider verification remain distinct from the passing automated coverage. Production is unchanged. This batch is diagnostic infrastructure and regression coverage, not a claim that the recurring production timeouts are fixed.

## Review fixes and deployment qualification

Locked versions: Next.js 16.3.3, @supabase/supabase-js 2.86.1 and @supabase/postgrest-js 2.86.1; local Node 24.14.1 matches CI. The compiled cache callback includes the instrumentation body, changing Next's computed cache identity. Qualify this candidate as a cold-cache start even though the explicit key prefix and 60-second policy remain the same. Quiet logs immediately after deployment are not evidence of a repaired refresh.

The independent review identified false-positive paths in the first harness. Eight guard/gate checks failed before the fix pass. All 56 fixture/guard/CI contract checks then passed. The strengthened real-Next run passed ten scenarios with tracing disabled and the same ten with tracing enabled, including these stricter contracts:

- The exact held upstream fill must finish un-aborted after response completion or an actual client disconnect, and its changed value must be cached without a replacement fetch.
- One product stays held while another becomes visibly fresh; release occurs only after that independence assertion.
- Cold failures require a genuine error boundary/5xx, no not-found digest, bounded upstream cancellation, and successful immediate retry.
- Every admitted trace requires exactly one start and one terminal event; CI explicitly exercises both trace modes.
- Child network violations are recorded independently, redirects are rejected before their destination is contacted, and the parent requires a clean violation log.
- Timeout/interrupt cleanup terminates the owned process tree and bounds pipe shutdown; a controlled descendant-holding-pipe test passes.

The review fix pass changes test infrastructure and fixes lint-only fetch factories, without further application behavior changes. Existing focused tests still pass (23/23). Final local formatting, lint and TypeScript checks passed. Lint has zero errors and four existing warnings.

Deferred review minor: a real-Next specialty eligibility scenario is not in this batch. The product page and live specialty discovery path are unchanged; the new real-Next fixture covers ordinary products. Keep this coverage gap explicit.

The user selected the existing GitHub staging workflow after they merge the candidate PR. Prepare tracing on soles-stg only for that deployment; never enable it on soles-pro. Remove the staging trace switch and deploy its disabled state after the bounded investigation, since changing project settings does not rewrite an already-running deployment's captured environment.
Staging preparation completed: PUBLIC_PRODUCT_READ_TRACE=1 was created only on soles-stg (project prj_1WYPAufHsDO7qrv5FOhSynqeZski; environment-variable ID CIo7s2FuT4zfrdCZ). Vercel names this staging project default target production; soles-pro and its customer domains were not changed. The switch is captured by the next staging workflow deployment after the user merges. Remove this variable and redeploy the disabled state when collection ends.

Candidate: https://github.com/sneakereco/solesneakers/pull/78. The branch now includes origin/main 5499459dd490ed3071cb574a0c05ea7e806b8947 (PR #77 replay placeholders), merged without conflict. Exact final-head CI is recorded on the PR; no customer-production release has occurred.
