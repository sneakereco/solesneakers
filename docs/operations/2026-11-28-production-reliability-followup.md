# Production reliability follow-up — November 28, 2026

## Baseline

- Approved design/plan: production-reliability-followup, November 28; implementation on branch codex/product-cache-reliability.
- Verified origin/main and production source: a22bf4dcee0ccd48bf301811a16cdcf2de7c0b18.
- Production project: soles-pro; deployment dpl_5bvqjGFPhokMHDwV9NcaZsB4emg2, ready at 9:08 PM Eastern.
- Audit: 208 framework cache errors, with 86 overlapping application timeout records; successful completed Supabase product HTTP 200 responses had p99 455 ms, excluding unfinished operations.
- Follow-up query at approximately 9:57 PM Eastern: 33 revalidation error records on the current deployment since 9:08:21 PM. The issue has not been established as resolved.
- Locked dependency install completed successfully. The initial Jest invocation preceded completion and failed to load Next; this was an environment failure, not an application regression.

## Automated verification in progress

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
