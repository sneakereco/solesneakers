# Vercel observability review — November 28, 2026

Status: assessment complete. No application code, database records, infrastructure settings, dependencies, or deployments changed. Two public read-only GETs reproduced the catalog issue after the observation window.

## Scope and evidence

- Window: **November 28, 2026, 1:00 AM–1:00 PM Eastern** (`2026-11-28T06:00:00Z`–`2026-11-28T18:00:00Z`), the most recent complete 12 hours when the review began.
- Production: `sneakereco/soles-pro`, project `prj_ROOpjgDuPj2405JzeR1yG4iRtFMf`, serving `www.solesneakersnc.com`.
- Deployment: [production deployment](https://vercel.com/sneakereco/soles-pro/GmTZgxR1fdHcKsDTZxHDbabCkc3M), commit `dba8d4c622529a15ab7106bdcc1dcef8678a0851`. Local HEAD matches. The latest production deployment predates this window.
- The local `.vercel/project.json` links to **soles-stg**; production was selected explicitly. Staging returned no runtime log groups for this window, which does not establish that staging had no issues.
- Sources: Vercel runtime logs and observability metrics; narrow production Supabase edge-log queries for the catalog failure; an aggregate query of recorded payment-attempt outcomes; current source and local Next.js compiler documentation.
- [Machine-readable metrics and query IDs](./vercel-observability-2026-11-28-evidence.json). Query summary rows supply totals; truncated time-series arrays were not summed.

## Overall measurements

| Signal                                                             |                                Result |
| ------------------------------------------------------------------ | ------------------------------------: |
| Edge requests, including assets, APIs, bots and prefetches         |                                29,386 |
| Function invocations                                               |                                10,906 |
| Runtime error records                                              |                                   140 |
| Runtime warning records                                            |                                     3 |
| Edge or function HTTP 5xx responses in returned status summaries   |                                     0 |
| Catalog function invocations                                       |                                 1,424 |
| Catalog error records                                              | 51, about 3.6% of catalog invocations |
| Product-page function invocations                                  |                                 4,037 |
| Outgoing fast data transfer                                        |   831,711,479 bytes, 0.832 GB decimal |
| Image optimizer outgoing bytes                                     |     731,934,610 bytes, 88.0% of total |
| Cold function starts                                               |        66, about 0.61% of invocations |
| Each scheduled checkout-expiration, notification and analytics job |                       144 invocations |

These are request/log counts, not unique shoppers, lost sales or payment-success rates. A successful HTTP response can contain a catalog failure or a nested payment rejection.

## 1. P1 — Invalid catalog page numbers break product browsing

**Confirmed root cause and live reproduction.**

Vercel recorded 51 frontend `application_error` records on `/store`. Outgoing API metrics independently show **51 HTTP 416 responses from `/rest/v1/products`**, with the same hourly distribution: 37 in the final hour and 14 earlier. Production Supabase edge logs show:

| Requested collection/page | Offset, limit | HTTP 416 occurrences |
| ------------------------- | ------------- | -------------------: |
| All products, page 20     | 456, 24       |                   14 |
| Accessories, page 3       | 48, 24        |                   12 |
| Accessories, page 4       | 72, 24        |                   13 |
| Accessories, page 5       | 96, 24        |                   12 |

Read-only live checks after the window:

- `/store`: HTTP 200, normal catalog output.
- `/store?category=accessories&page=3`: HTTP 200, server output contains `loadFailed: true`.

Source trace:

1. `src/repositories/product-repo.ts:408` computes the requested offset.
2. `src/repositories/product-repo.ts:555` requests that range; at line 578 it throws the PostgREST error.
3. `src/app/(store)/store/page.tsx:91` intends to clamp an excessive page to the last page, but this code runs only after the first product query succeeds.
4. The error instead reaches the catch at line 210, which returns `StoreNavigation loadFailed`.
5. `src/components/store/StoreNavigation.tsx:78` shows “Could not load products” or retains previous results with an error.

PostgREST documents HTTP 416/PGRST103 as an invalid pagination range: [PostgREST error reference](https://docs.postgrest.org/en/stable/references/errors.html).

**Fix candidate:** handle the out-of-range result before the general catalog-failure path and apply the existing last-page behavior. Verify valid pages, an excessive page, filtered collections that shrink, and an empty collection. Do not turn genuine upstream outages into empty results. Investigate the source of repeated obsolete page links separately; logs do not identify whether these requests came from ordinary browsing, prefetching, bots, or another client.

## 2. P1 — Production logging hides the information needed to diagnose incidents

**Confirmed configuration and source defects.**

There are two separate losses:

- Catalog code emits `catalog_read` and `catalog_metadata_taxonomy`, but neither is in the event allowlist in `src/Modules/Checkout/Source/Features/Operations/lifecycle-event.ts:5`. The fallback at line 254 replaces the event with `application_error`.
- The PostgREST error is a plain object. `error-diagnostics.ts:84` recognizes a restricted set of error names and codes, but not PGRST103, so this incident becomes `unknown/unclassified`.

In addition, `next.config.ts` enables `compiler.removeConsole` in production, excluding only `error` and `warn`. The shared logger in `src/lib/utils/log.ts:25` sends informational events through `console.info`, so the compiler removes them. The installed Next.js guide at `node_modules/next/dist/docs/03-architecture/nextjs-compiler.md:148` confirms that this transform removes application `console.*` calls.

Vercel returned no `checkout_request` records even though 97 checkout endpoint invocations were recorded in metrics. `request-metrics.ts:4` and `src/lib/square/payments.ts:129` emit checkout request/gateway observations at info level.

**Fix candidate:** preserve the intended sanitized operational events, add the missing bounded catalog events and classifications, and verify that a production build emits them. Preserve the existing restrictions against arbitrary provider messages, stacks, tokens, and customer data. HTTP status monitoring should also distinguish catalog load failures and nested payment outcomes.

## 3. P2 — Product-cache refreshes repeatedly lose upstream connections

**Confirmed transport failures; underlying connection-lifecycle cause remains unresolved.**

All **87** records name the `storefront,public-product-v2` cache:

| Transport cause in complete error trace      | Records |
| -------------------------------------------- | ------: |
| UND_ERR_SOCKET — other side closed           |      53 |
| ECONNRESET before TLS connection established |      24 |
| ETIMEDOUT while writing                      |      10 |

Trace: `src/app/(store)/store/[productId]/page.tsx:21` → `StorefrontService.getProductById` → `ProductRepository.getById` → public Supabase HTTP client.

The product cache revalidates every 60 seconds. Logs attached to privacy, shipping or other routes can include background work and do not prove that those page implementations query that product. A cache-refresh error also does not establish that the shopper lost an already cached page.

The deadline wrapper checks the abort signal after the SDK call; the repository query does not receive it. That is a source-level investigation lead, not proof that the 87 transport failures were caused by this code. Catalog request maxima were under two seconds in the window, so these records are not evidence of the catalog's 15-second deadline firing.

**Next investigation:** correlate failed refresh timing, connection reuse, function/request lifecycle, and Supabase edge coverage. Distinguish a remote close from locally abandoned background work before choosing retry or cancellation behavior. No database-capacity, missing-index, or provider-outage cause was established.

## 4. P2 — Checkout latency deserves a focused trace

| Endpoint              | Invocations | Mean function duration |     p95 |
| --------------------- | ----------: | ---------------------: | ------: |
| /api/checkout/submit  |           4 |                 8.80 s | 13.45 s |
| /api/checkout/pay     |           1 |                 8.94 s |  8.94 s |
| /api/checkout/review  |          11 |                 1.87 s |  2.79 s |
| /api/checkout/quote   |          72 |                 1.29 s |  2.02 s |
| /api/checkout/prepare |           8 |                 1.12 s |  1.35 s |

The submission handler composes verification, preparation, permit issuance and payment serially. Its outer response can be HTTP 200 while `paymentResult.status` contains an unsuccessful outcome. Consequently, zero outer HTTP 5xx responses does not establish that every payment succeeded.

Vercel shows four calls to Square `/v2/payments`: two HTTP 200 and two HTTP 400. An aggregate database check of attempts created during the window currently records:

- Two succeeded, reason `verified_square_payment`.
- Two declined, reason `verified_square_decline`.
- One canceled before dispatch, reason `expiry_not_dispatched`.

This supports classifying the two provider rejections as recorded declines, not an established Square configuration outage. It is not a provider reconciliation or an audit of every historical outstanding order.

Square payment-call p95 was 1.50 seconds for HTTP 200 and 1.04 seconds for HTTP 400. Those samples do not explain the entire submission latency. Percentiles from different request populations must not be subtracted as if they were a single trace.

**Next investigation:** recover production phase timing and locate the waits across preparation, protections, reservation, payment and post-payment work. Preserve inventory/payment ordering and idempotency. With four submissions, p95 is a small-sample signal, not a stable performance benchmark.

Other slow paths: shipping-label creation p95 6.17 s; admin analytics summary 4.01 s; Square webhook handling 3.76 s. Outgoing shipment creation p95 was 1.76 s and label/transaction calls 2.35 s. No application exception in those routes was found in this window.

## 5. P2 — Public browsing performs substantial repeated origin work

**Measured overhead with identifiable implementation choices; safe optimization scope needs design.**

- All 4,037 product-page and 1,424 catalog edge requests were CDN MISSes and invoked functions.
- `src/app/(store)/layout.tsx:7` explicitly uses `dynamic = "force-dynamic"`. Product data still has its own cache; a CDN MISS does not mean every database read missed the data cache.
- Vercel measured 4,688 outgoing tenant reads, 1,905 auth-user reads, 1,198 brand reads and 8,137 Redis `/pipeline` calls.
- Middleware ran 12,328 times, with average duration 133 ms and p95 399 ms.
- `get-store-access-settings.ts` already coalesces public presentation reads using a two-second, instance-local snapshot. This is not a complete absence of caching.
- Every catalog load starts product listing, filter building and brand lookup. `StorefrontService.listFilters:70` starts further reads; `ProductRepository.listFilterData:1244` and `listAvailableSizes:1292` fetch rows in 1,000-row batches and construct facets in JavaScript.

**Optimization candidate:** measure and reduce repeated public settings, taxonomy and facet reads while retaining fresh checkout/claim access checks, scheduled unlocking, stock filtering, and per-user behavior. Removing the dynamic layout or caching authenticated pages indiscriminately is not an approved solution. Attribute Redis calls to protections and application caching before declaring them waste.

CPU throttling was present in some route samples, but cold starts were only 0.61%. Fast static-information page durations and low traffic on the highest-throttle admin routes do not justify a blanket resource increase from this evidence.

## 6. P3 — Delivery bytes remain image-heavy, with smaller bundle/font opportunities

Image optimization is **already deployed**, superseding the historical unoptimized-image finding in the November 27 report:

- 14,708 image endpoint requests: 10,265 HIT, 2,841 STALE, 1,602 MISS.
- 4,447 transformation events.
- Average image size-change metric: **-88.9%**, evidence that transformations reduce output size.
- Image delivery: 0.732 GB out of total Vercel outgoing transfer of 0.832 GB.
- Transformation p95: 473 ms.

The current configuration uses responsive WebP output and a four-hour minimum optimizer cache TTL. Vercel metrics do not measure all direct Supabase image traffic or reconcile either provider's invoice.

Smaller opportunities: two JavaScript chunks delivered 14.95 MB and 11.51 MB in aggregate; the Barlow Condensed TTF delivered 4.50 MB across 86 requests, about 52 KB per request. These are leads for a route bundle/font review, not proof of unused JavaScript or oversized images. Traffic and cache-hit delivery still consume bytes.

## Expected or lower-priority records

- Two refresh-token error records belong to one `/auth/login` request. The code already treats `refresh_token_not_found` as a rejected session. No persistent login failure was reproduced.
- Two admin warnings say the admin cookie was missing.
- One bot-mitigation warning reports HTTP 403.
- Checkout review returned HTTP 422 twice; without the rejected inputs this is validation, not an established application defect.
- Three crons each ran 144 times, matching their configured five-minute schedules; no cron exception was found. Invocation counts do not prove backlog clearance, inbox delivery, or analytics freshness.
- Five outgoing Vercel suspense-cache HTTP 404s were observed; no associated application failure was established.
- No staging runtime records were returned. Staging was not load-tested or functionally qualified.

## Suggested order for the next discussion

1. Repair and verify out-of-range catalog pagination.
2. Restore safe event classification and production operational logs.
3. Investigate the product-cache connection failures with the restored diagnostics.
4. Trace and reduce checkout waits without weakening payment correctness.
5. Design bounded public-read/facet caching improvements, then reassess delivery bytes.

This is a finding and prioritization report, not an approved implementation design. No fixes were made.

Implementation follow-up: the subsequent approved incident repairs and their verification are recorded in [production-incident-fix-results-2026-11-28.md](production-incident-fix-results-2026-11-28.md). The findings above describe the original observation window.

## Limits

Vercel's Speed Insights LCP query returned HTTP 402; browser Core Web Vitals and real-user interaction performance remain unmeasured. The CLI was not installed, and no dependencies or paid features were enabled. Function duration and middleware metrics are server-side measurements.

Metric result rankings have explicit limits. Returned summary rows support the stated totals and listed routes; truncated time-series data was not treated as complete. No load test, provider billing reconciliation, email delivery test, or real payment was initiated. Read-only reproduction requests occurred after 1 PM Eastern and are outside the reported counts.
