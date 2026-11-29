# Production reliability follow-up

Date: 2026-11-28
Status: approved by the user on November 28; implementation in progress. Production promotion remains separate.

## Evidence and priority

The November 28 audit examined 12 hours of production logs. It found 208 Next.js product-cache revalidation error records, including 87 in the final two hours. Another 86 structured product timeout records overlap framework errors; these are not 86 additional affected customers. The latest observed product timeout was 8:48 PM Eastern. Product reads already have a 15-second deadline and one classified network retry.

Production `a22bf4dcee0ccd48bf301811a16cdcf2de7c0b18` became ready at 9:08 PM Eastern. It includes PR #74's checkout recovery and diagnostics changes, but no repair to the product-cache path. Its short initial error-free window does not establish resolution. No framework upgrade is known to fix this incident.

Completed Supabase product HTTP 200 responses had p99 455 ms and maximum 793 ms. Incomplete requests are absent from those metrics. A stalled connection, body read, execution lifecycle, or amplified refresh work remains possible; slow SQL is not established.

| Finding                                            | Planned disposition                                                                                                                              |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Repeated product-cache timeouts                    | Reproduce, identify the failing stage, and repair the demonstrated cause first.                                                                  |
| Five earlier 2FA HTTP 500s                         | Verify the deployed fix and full authentication flow; repair only a reproduced remaining defect.                                                 |
| Six earlier invalid-refresh-token logs             | Verify rejection versus provider-unavailable behavior and writable-boundary cleanup.                                                             |
| 71 older unclassified frontend errors              | Verify current diagnostic coverage and identify recurring release-specific failures before changing behavior.                                    |
| Review 422s / reported Instagram checkout failures | Keep PR #74's review/recovery behavior; run checkout regression tests and inspect current decision events. A 422 alone is not a payment failure. |
| Product pagination 416s                            | Verify the existing bounded fallback; do not remove genuine repository errors or add unconditional count queries.                                |
| Ten immediate post-deployment bot 403 warnings     | Check legitimate browser access and blocking classification; do not weaken bot protection on the assumption they are customers.                  |

Primary evidence is `.tmp/cache-log-audit-2026-11-28.md` and its adjacent sanitized JSON. Commit only aggregate findings and source/deployment identifiers to the remediation report, not raw provider exports. Earlier scope is documented in `docs/superpowers/specs/2026-11-28-catalog-observability-repair-design.md`.

## Recommended approach and alternatives

Repair the existing public-product cache using a reproducible failure and bounded diagnostics. Keep historical auth and frontend verification independent so a cache change does not reopen already repaired behavior.

A framework upgrade is an alternative only if an upstream change and a failing regression identify the same defect. Replacing the caching system would add persistence, invalidation, and operational work without an established need. Neither is the default approach.

## Cache behavior to preserve

- Keep the 60-second product cache interval, product-tag invalidation, and 15,000 ms total read deadline.
- Keep at most one retry for a classified network failure within that same deadline; do not retry database or authorization failures.
- A failed stale refresh retains the last successful product. A cold-cache failure remains a real, bounded failure; never cache an error as `null`, an empty product, or a false 404.
- Preserve shared metadata/page reads, SSR product information, public visibility and field-redaction rules, and live specialty/giveaway eligibility reads.
- A background fill owns its own finite deadline after the requesting page has received stale data. An explicit foreground parent cancellation must still abort its read.
- Do not cache customer sessions, carts, payment state, or authoritative checkout inventory checks. Preserve pickup/shipping, contact/billing validation, address/total review, provider authentication, cancellation, and recovery rules.
- Do not extend global timeouts, suppress framework errors, globally disable caching, or change schema/RLS to hide the incident.

## Reproduction and evidence gate

Exercise the locked Next.js production build and actual public-product reader/Supabase SDK against a controlled HTTP fixture. Do not mock `unstable_cache` or replace the reader with a fake. Existing unit tests remain useful for deadline behavior but do not prove serverless background execution.

Cover a cold fill, a warm hit, a successful stale refresh with changed content, stale refresh failure followed by recovery, requester disconnect, headers without a completed body, and simultaneous requests for the same and different products. Use at most 20 concurrent local or staging readers. Keep the real 60-second interval; share expiry waits across independent seeded products. Fixture failures are injected locally, never into production customers' requests.

Capture whether a stalled read reaches response headers, whether cancellation reaches fetch, and whether a background task completes after the triggering response ends. Local process survival does not prove Vercel lifecycle behavior; repeat the relevant non-fault scenario in controlled staging, including idle and resumed traffic.

Before a behavior change, save a short cause decision containing the failing test or trace, competing explanations excluded, exact files to change, and the regression assertion. Choose only the supported branch:

1. Transport/body handling: fix the narrow public-product fetch/abort path demonstrated by the fixture, retaining the deadline and retry limits.
2. Background execution lifetime: use documented APIs supported by the installed Next.js/Vercel runtime; do not patch framework internals or attach refresh lifetime to a completed request.
3. Duplicate in-flight work: add per-process coalescing only if measured overlap contributes to the failure. Share only a pending public read for the same product; clean up on success, failure, and timeout. Never share parent-cancellable foreground reads or cache failures.

If no cause is reproduced, the deliverable is diagnostic evidence, not a claimed repair. Collect a bounded staging trace and refine the repair decision before implementation. Do not choose a branch just because it is easy to implement.

## Diagnostics contract

Add private cache-read stage correlation only when the reproduction cannot distinguish the failing stage. Keep this code beside the public reader and use the existing sanitized logger.

- Generate a new UUID `cacheReadId` per fill; do not reuse financial attempt identifiers.
- Allow `cacheReadStage` only as `before_headers`, `after_headers`, or `complete`; allow `abortSource` only as `deadline`, `parent`, or `none`.
- Emit a start and terminal observation, plus at most one headers observation per fetch attempt. Keep the existing failure event; do not emit an extra duplicate application failure for the trace.
- Use `PUBLIC_PRODUCT_READ_TRACE=1` as a server-only opt-in, off by default. Admit at most 100 traced fills per process per 10 minutes, with at most four trace observations per admitted fill. This is a per-process ceiling, not a global quota. Existing error logging is never sampled away.
- Correlate using the actual propagated `AbortSignal`, with per-read state and cleanup. No module-global current-request variable. Preserve the singleton client's lifetime while observing it.
- The stage describes the latest fetch attempt: reset it to `before_headers` before a retry so an earlier response cannot make a later connection stall look like a body stall.
- Observe fetch resolution without cloning, eagerly consuming, or replacing its response/body. Record completion at reader settlement. A new SDK instance alone does not prove a new connection.
- Allow only the fixed fields above, existing bounded durations/classifications, and validated release/correlation identifiers. Never emit credentials, cookies, raw URLs, bodies, stacks, arbitrary provider messages, personal details, or payment details.
- Logger or trace failures must not change catalog behavior. Compare trace-enabled and trace-disabled runs to detect observer effects.

## Separate verification of earlier incidents

Run existing session/MFA and diagnostic tests before changing those paths. A genuine invalid/revoked session requires reauthentication; a provider outage must remain unavailable/retryable, preserving checkout ownership and recovery. Cookie cleanup belongs in a writable middleware/route boundary, not a Server Component. Missing admin assurance must lead through MFA, never bypass it.

In staging, verify challenge creation, valid verification, protected admin access with the required assurance, sign-out and reauthentication. Verify incorrect, expired, and replayed codes are rejected. An operator enters codes directly; no secret or live TOTP is added to logs or repository artifacts. If a suitable account is unavailable, record that exact verification gap separately from automated results.

For checkout, run Chromium and WebKit regression coverage for address review, provider return/cancel, loader continuity, account/guest ownership, and recovery. Current mocks and simulated Instagram user agents do not prove native Instagram or real payment-provider behavior. Physical iPhone/Android testing remains pending because neither device is available; it is a separate checkout qualification gate, not a prerequisite for an unrelated cache repair.

If these checks reproduce a remaining auth or checkout defect, record a focused failing test and plan that repair independently before changing that subsystem. Do not invent a diagnosis from historical unclassified logs. Preserve `unknown` for genuinely unclassified errors while retaining safe phase/release context.

## Acceptance and release boundaries

- Controlled non-fault cache scenarios must complete with no timeout; fault scenarios must fail within the existing budget, retain stale data where present, and recover to changed content afterward.
- Every chosen behavior repair must have a failing regression before the repair and a passing result afterward. Passing diagnostics alone is not a fix.
- The exact PR head must pass existing formatting, lint, types, unit/integration, production build, and applicable database/browser CI gates, plus the new real-Next cache regression.
- Staging must show at least three successful post-expiry content refreshes, a 10-minute idle interval followed by recovery, and a bounded 20-reader overlap test. Keep sandbox/provider evidence separate from API acceptance or mocked tests.
- Production promotion remains a separately authorized action through the existing tag and migration/readiness gates. Do not alter production during planning.
- After an authorized release, inspect the exact deployment at one hour and twelve hours. Separate framework duplicate lines from structured failed fills. Compare failure rate per product-page request against the audit window as a traffic proxy, clearly labelled; this is not a per-fill rate. A per-fill comparison requires start/terminal observations collected with the same trace policy on both versions.
- A quiet or low-traffic window cannot establish resolution. Require evidence of real refresh activity and no regression in page freshness, checkout failures, or auth availability; otherwise report insufficient exposure.
- On increased failures, freshness regression, or checkout/auth regression, use the existing release rollback procedure. Do not purge the whole cache or rerun migrations as an assumed repair.

## Delivery order

First: real-Next reproduction and, only if needed, safe diagnostics. Second: one evidence-backed cache repair. Third: independent historical-incident verification and any separately demonstrated repairs. Finally: exact-head CI, staging qualification, and an evidence report ready for release review. No new cache service, dependency upgrade, schema change, or broad refactor is presumed.
