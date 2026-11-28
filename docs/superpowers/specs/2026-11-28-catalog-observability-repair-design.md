# Catalog pagination and operational logging repair

Date: 2026-11-28
Status: approved by the user's November 28 instruction to fix 2FA and the earlier assessment findings.
Scope: first repair batch from the approved Vercel audit order. Cache transport failures, checkout timing, repeated public reads, and delivery-size opportunities remain subsequent workstreams.

## Intent

Restore browsing when a saved or filtered catalog URL requests a page beyond the available products, and make existing sanitized operational events observable in production. The November 28 audit reproduced Accessories page 3 returning HTTP 200 with a catalog load failure; it also found catalog event names being discarded and info-level checkout observations removed during compilation.

## Approaches

The recommended approach is a bounded repair within the existing storefront service and logger. It preserves the catalog's existing intended last-page behavior and the current safe logging vocabulary.

Alternatives considered:

- Return an empty result or 404 for excessive pages. This changes the current intended behavior and does not restore the existing page-clamping contract.
- Count every listing before requesting a page, and enable all console.info calls globally. The first adds a round trip to successful browsing; the second also exposes existing raw upload/compression diagnostics. Neither is necessary for the observed defects.

The user's instruction selects the recommended bounded repair. The implementation details below are the agent's technical decisions within that scope.

## Pagination behavior and boundaries

- Recover in StorefrontService.listProducts so server rendering and public product-list APIs behave consistently; retain the repository's explicit database error behavior for admin/inventory consumers.
- Resolve canonical search filters once. Keep category, size, brand, condition, price, publication, stock, and tenant restrictions unchanged across recovery reads.
- A valid request follows the existing query path without a new preliminary count.
- On the specific PostgREST PGRST103 range error for a requested page greater than one, read the first page to obtain the current filtered total, then read the last available page when necessary.
- Apply the same last-page normalization when a successful query returns an excessive page with no rows.
- An empty collection renders its normal empty state on page 1.
- Cap recovery work. If the collection shrinks again during the final clamped read and that read produces the same range error, return the already successful first page rather than recurse indefinitely.
- Unrelated transport, authorization, query, and database failures continue through the existing failure UI. A failing first-page read is not converted into an empty catalog.
- Preserve sorting, response shape, public cost-field redaction, and the current 15-second read budget.

## Logging behavior and boundaries

- Keep catalog_read and catalog_metadata_taxonomy as explicit allowlisted events, with a safe /store route and bounded phase where appropriate.
- Map PGRST103 to a fixed public diagnostic classification. Keep arbitrary provider messages, details, stack traces, request bodies, tokens, and personal data out of emitted records.
- Preserve the shared logger's sanitized info sink in production compilation. Do not globally re-enable every raw console.info call: the upload and compression paths currently contain such calls.
- Keep the best-effort sink behavior, existing severity levels, request correlation, and the rule that logging failure cannot change a handler's result.
- No new logging dependency or hosted service is required.

## Verification

- Add failing regression coverage before implementation for the reproduced out-of-range behavior.
- Cover valid-page query count, filtered recovery, last-page selection, empty collections, successful-but-empty excessive pages, repeated shrinkage, and propagation of non-range errors.
- Retain coverage for canonical search and public cost redaction.
- Cover catalog event identity and PGRST103 classification together with synthetic secret/PII rejection.
- Exercise the installed Next.js production compiler against the actual logger and effective console-removal settings; assert that a sanitized info event is emitted while raw console.info diagnostics remain removed.
- Run focused Jest suites, relevant lint/type checks, and the production build. Perform a local browser/HTTP check of the production build with controlled data when the available fixture harness supports it.
- Hosted confirmation follows deployment: repeat the failing catalog URL and verify named catalog and checkout events in Vercel. Local tests do not establish production resolution.

## Constraints and remaining work

No schema change, dependency installation, cache-policy expansion, payment-ordering change, live payment, or provider configuration change is part of this batch. The implementation can run in the current checkout on a dedicated codex/ branch, preserving the existing untracked audit artifacts.

After this batch, continue the audit order: trace product-cache transport failures, measure checkout phases, then design measured reductions in repeated public reads. The audit does not yet support a specific connection-lifecycle or payment-latency fix; those changes require confirming their causes first.

Source evidence: docs/operations/vercel-observability-review-2026-11-28.md.

## Approved incident extension: admin MFA and checkout diagnosis

The subsequent 2FA investigation identified application-driven sign-out when a valid staff login lacks the additional admin cookie. Preserve that base session, deny protected admin content, and redirect staff through MFA; keep rejection of tampered or mismatched credentials. Classify missing sessions as reauthentication and temporary auth failures as unavailable. Never bypass MFA.

The user also approved work on the checkout incidents and the remaining assessment findings. Reproduce pre-submission failures in a controlled browser, retain stock allocation at final submission, and add bounded operational phase diagnostics where the root cause is not yet recorded. Reduce confirmed duplicate public reads without extending stock/settings staleness. Bound public product network recovery and cancellation, preserving genuine errors. These changes require regression evidence; provider outages, successful real-device payment, hosted latency improvement, and invoices cannot be established from local tests.
