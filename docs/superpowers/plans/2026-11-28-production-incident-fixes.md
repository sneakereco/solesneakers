# Production Incident Fixes Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox tracking.

**Goal:** Repair admin MFA, catalog pagination, and operational visibility; reproduce and address checkout/cache failures without weakening inventory or payment safety.

**Architecture:** Keep repairs in the existing auth guard, storefront service, checkout module and sanitized logger. Work sequentially on codex/production-incident-fixes and retain the audit evidence. Use targeted recovery, not global caching or payment-flow rewrites.

**Tech Stack:** Existing Next.js 16.3, React 19, Supabase JS, Jest and Playwright; no new packages or database migrations.

**Spec:** docs/superpowers/specs/2026-11-28-catalog-observability-repair-design.md; docs/operations/2fa-checkout-stock-assessment-2026-11-28.md.

## Global Constraints

- Preserve MFA, role checks, stock filtering, exact totals, stock claim before charge, idempotency and recovery.
- Log bounded classifications only; exclude credentials, card data, arbitrary provider messages and customer details.
- Keep non-range errors visible and recovery finite; add no preliminary count to ordinary catalog requests.
- Distinguish local verification from staging, production and real-provider evidence.

## Review Focus

- An admin prefetch while MFA is pending must not revoke the user's login.
- Invalid admin tokens and non-admin users must remain denied.
- A filtered collection shrinking twice must not cause unbounded catalog retries.
- A payment cancellation or background cache refresh must not hide errors or dispatch late payments.
- Production compiler settings must retain sanitized observations while suppressing raw upload diagnostics.

### Task 1: Preserve pending MFA sessions and classify auth failures

Files: src/proxy/auth.ts; src/services/admin-auth-service.ts; affected src/app/api/auth/2fa routes; tests/unit/admin-guard-deadline.test.ts; tests/integration/supabase-auth-warning.test.ts; new focused MFA route tests.

- [x] RED: test missing admin cookie preserves base session and denies page/API; test rejected auth is 401 and unavailable auth is 503; retain invalid-token/mismatch denial.
- [x] GREEN: redirect missing-cookie admin pages to MFA; return MFA-required API denial without sign-out; use explicit auth status/classifications in service/routes.
- [x] Verify focused suites and legitimate MFA cookie issuance; commit this repair.

### Task 2: Recover out-of-range storefront pagination

Files: src/services/storefront-service.ts; tests/unit/storefront-taxonomy-filters.test.ts; new tests/unit/storefront-pagination.test.ts.

- [x] RED: cover PGRST103, valid page, empty collection, shrinking collection, successful excessive page, preserved filters/cost redaction and unrelated failures.
- [x] GREEN: recover through a first-page read and at most one last-page read; resolve canonical search once and preserve the existing public response contract.
- [x] Verify targeted catalog suites; commit this repair.

### Task 3: Restore sanitized production observations

Files: src/lib/utils/log.ts; checkout Operations lifecycle-event/error-diagnostics/request-metrics; focused unit and production-compiler tests.

- [x] RED: catalog events and range/auth/network classifications survive sanitization; compiled real logger emits info without enabling raw console.info.
- [x] GREEN: preserve only the shared sanitized sink; allowlist bounded catalog and checkout phase fields/events.
- [x] Verify privacy tests and actual Next.js compiler behavior; commit this repair.

### Task 4: Diagnose and bound product-cache failures and duplicate public reads

Files: product-page cache loader, public product-read seam, storefront service, request-deadline and focused unit tests as source tracing requires.

- [x] RED: simulate transient connection failure, request timeout, stale background refresh and cancellation; demonstrate duplicate canonical-search requests.
- [x] GREEN: bound only safe public read recovery, pass cancellation to actual SDK work and keep background refresh independent of a completed request deadline; coalesce identical request-local search reads.
- [x] Verify failure propagation, cache/stock semantics, existing product metadata and deadline tests; record any provider cause that remains unproven.

### Task 5: Reproduce Safari checkout and retain useful phase evidence

Files: CheckoutPaymentDialog, SquarePaymentMethods, checkout Operations and controlled browser fixtures as reproduction requires.

- [x] Run current real-component browser fixtures; exercise modal/provider transitions, cancellation, session refresh, stock changes and final submission under Chromium and available WebKit.
- [x] Add a failing regression for any reproduced failure before changing behavior. Preserve direct-click Apple Pay tokenization, native provider focus, and stock claim at final submission.
- [x] Add bounded diagnostics for checkout phases/outcomes; ensure browser failures reach operational logging without changing payment outcomes or sending private inputs.
- [x] Verify checkout unit/browser suites and describe the limits of mocked provider evidence.

### Task 6: Final verification and review

- [x] Run complete Jest unit/integration suites, lint/typecheck, relevant controlled browsers, and production build.
- [x] Get one fresh whole-branch review, resolve meaningful findings, and update the audit with fixed versus unverified items.
- [x] Commit reviewable changes; present validation and release status. Hosted confirmation remains a separate deployment step.
