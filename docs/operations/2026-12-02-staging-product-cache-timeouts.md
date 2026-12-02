# Staging product-cache timeout investigation — December 2, 2026

## Finding

Reproduced the production symptom twice on the existing staging deployment through the authorized, signed-in Chrome session. Stale product-cache fills started during React Server Component (RSC) prefetches outlive their responses without the lifecycle registration needed to keep the invocation running. Execution pauses before JavaScript receives the upstream headers. When a subsequent request resumes that environment, the overdue 15-second deadline rejects the old read, and its error is attributed to the new request.

This is a background revalidation lifecycle failure. The observed upstream product queries succeeded quickly. The deadline and error logger expose the failure; increasing the deadline or changing its severity would not repair the lifecycle gap. Next.js also logs the rejected revalidation, producing a second error entry for the same failure.

## Scope and identity

- Vercel project: `soles-stg`, `prj_1WYPAufHsDO7qrv5FOhSynqeZski`.
- Deployment: `dpl_EJwHmbnzALCfKKQwcyq923Urvoon`, `soles-3scnamrif-sneakereco.vercel.app`.
- Source: `3d6852f24f2acc470d1c3451ff094a7fbd58dda3`, matching the inspected production source.
- Installed/locked framework: Next.js `16.3.3`.
- Existing `PUBLIC_PRODUCT_READ_TRACE` instrumentation was active on staging. Production tracing remained disabled.
- Supabase staging project: `byskzklzdgquamwzrljt`.
- No share links were created. No application code, data, environment variables, or deployments were changed during this investigation. Only this report and its sanitized evidence file were added.

## Reproduction

1. Open the existing staging deployment in the signed-in browser.
2. Open the homepage product `/store/00d5fddf-db62-48eb-91e0-75abab94cab0` by full navigation, then reload it. The initial fill completed in 358 ms.
3. Allow the 60-second data-cache lifetime to elapse. A direct full-page navigation refreshed the same product in 311 ms.
4. Open the homepage in a fresh document after expiry and click its clothing product link. Ordinary viewport/link prefetching also requests nearby product RSC payloads.
5. Leave the storefront idle beyond the reader's 15-second deadline. Make another storefront request. Repeat after another cache-expiry interval; use `/refunds` as the unrelated follow-up request.

No injected upstream faults or traffic generator were used. The browser's ordinary prefetch requests were part of the trigger.

## Correlated observations

All times below are UTC on December 2 (subtract five hours for Eastern).

| Observation                        | First reproduced failure                                         | Second reproduced failure                      |
| ---------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------- |
| Cache-read ID                      | `7d963b78-081b-4993-8c32-2d9ff5e1aeac`                           | `43970763-327f-47fa-88b7-d95df72c53d4`         |
| Start                              | 17:33:44.767                                                     | 17:36:31.727                                   |
| Starting request                   | `lfzm9-1796232824697-739a30ed01f2`                               | `kg9wd-1796232991627-99e0de5d7dc2`             |
| Product                            | `2f25c3b5-c907-4f49-a889-7606efe6452b`                           | `95c9e937-1608-4407-88dc-d0461da6a7eb`         |
| Terminal event                     | 17:34:17.995                                                     | 17:37:05.539                                   |
| Elapsed wall time                  | 33,228 ms                                                        | 33,812 ms                                      |
| Final stage / abort source         | `before_headers` / `deadline`                                    | `before_headers` / `deadline`                  |
| Request receiving the error        | `pb97t-1796232857852-8e0a469c7628`, a different product prefetch | `gfml7-1796233024918-995c82b78f69`, `/refunds` |
| Matching Supabase product response | HTTP 200; origin time 288 ms                                     | HTTP 200; origin time 366 ms                   |

The Vercel browser details for the first starting request explicitly show `Prefetch: Yes`, `_rsc`, HTTP 200, function execution of 134 ms, and response completion in 208 ms. It returned the data-cache value and requested the live product offer. Its response therefore ended while the cache refresh was still outstanding. The subsequent request receiving that old error also returned HTTP 200.

The same read ID ties each start to its later failure despite the changed Vercel request ID/path. The 15-second deadline firing only after more than 33 seconds, immediately after a later invocation arrives, distinguishes invocation suspension from an ordinarily running 15-second network timeout. Supabase's successful responses in the matching product/time windows independently support that conclusion.

Successful control reads reached `after_headers` and `complete` in 277–358 ms. Two additional start events had no terminal event in the captured snapshot; they are retained in the evidence but are not counted as observed timeout failures.

## Source path

- `src/app/(store)/store/[productId]/page.tsx:24–53`: the 60-second `unstable_cache` description read invokes `readPublicProduct` with a cache-fill-owned deadline. Price/availability reads remain outside that description cache.
- `src/lib/storefront/read-public-product.ts:15–53`: starts the independent fill, emits its diagnostics, and rethrows failure to the cache framework.
- `src/lib/http/request-deadline.ts:15–17`: schedules the 15-second `TimeoutError` abort.
- `node_modules/next/dist/server/web/spec-extension/unstable-cache.js:183–218`: a stale hit starts a revalidation promise, records it in `workStore.pendingRevalidates`, and returns the stale value for dynamic requests. Its catch logs the rejected refresh again.
- `node_modules/next/dist/server/app-render/app-render.js:1704–1717`: the dynamic RSC request branch returns `generateDynamicFlightRenderResult` directly.
- `node_modules/next/dist/server/app-render/app-render.js:461–508`: that RSC helper returns a `FlightRenderResult` with only the optional caller-provided `options.waitUntil`; this call has no options and does not collect pending cache revalidations.
- `node_modules/next/dist/server/app-render/app-render.js:1784–1799`: the ordinary HTML path instead calls `executeRevalidates(workStore)` and forwards its promise to the platform `waitUntil` or result lifecycle.
- `node_modules/next/dist/server/revalidation-utils.js:140–156`: collects the pending revalidation and cache-write promises for that lifecycle registration.

The missing registration in the inspected RSC path accounts for the hosted prefetch/full-page difference. Local long-running `next start` does not naturally suspend after each response, so an orphaned refresh can still finish there.

Vercel describes the same pause/resume and later-request log attribution mechanism in its [inconsistent logs guide](https://vercel.com/kb/guide/troubleshooting-inconsistent-logs-in-vercel-functions). This documentation supports the mechanism; the staging traces and request details establish this incident's behavior.

## Coverage gap and repair direction

`tests/integration/public-product-cache.test.mjs:90–99` requests ordinary HTML with `fetch` and no RSC headers. Existing deadline, abort, cold/warm, and background-refresh tests therefore do not establish RSC prefetch lifecycle retention on Vercel. The focused unit tests passed in the preceding investigation (15 tests across three suites); that result was not evidence of a hosted repair.

The narrow repair direction is to retain stale-serving behavior while explicitly keeping the complete refresh and cache-write work inside a supported post-response lifecycle. A chosen implementation must be tested with real RSC prefetch/navigation, response completion, an idle interval, and a later unrelated request, in addition to the existing full-page controls. No repair or framework upgrade has been implemented or qualified by this investigation.

## Evidence

- Sanitized correlated records and upstream summaries: [2026-12-02-staging-product-cache-traces.json](evidence/2026-12-02-staging-product-cache-traces.json).
- [First starting prefetch](https://vercel.com/sneakereco/soles-stg/logs?datasource=legacy-logs&selectedLogId=lfzm9-1796232824697-739a30ed01f2).
- [First later request receiving the error](https://vercel.com/sneakereco/soles-stg/logs?datasource=legacy-logs&selectedLogId=pb97t-1796232857852-8e0a469c7628).
- [Second later request, /refunds](https://vercel.com/sneakereco/soles-stg/logs?datasource=legacy-logs&selectedLogId=gfml7-1796233024918-995c82b78f69).

Vercel runtime-log links are subject to account retention. The JSON preserves the selected sanitized fields without browser session data or credentials. Upstream rows are matched by product and narrow timestamps; no upstream request ID is present in the application trace, so an exact cross-provider trace-ID join is unavailable. These findings cover the reproduced product-cache failures, not every unrelated production error.
