# Direct Commerce and Consent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Root coordinates integration and review.

**Goal:** Remove the financial copy/checker dependency, preserve useful reports, and add accurately disclosed, opt-in, protected checkout replay.

**Architecture:** Fixed Supabase financial RPCs plus PostHog-only behavior projections, composed before ranking and pagination. One versioned consent grants analytics and optional checkout recording; legacy releases remain supported until the staged retirement.

**Tech Stack:** Next.js 16, TypeScript, Supabase/PostgreSQL, PostHog JS 1.433.3, Jest and Playwright.

**Spec:** `docs/superpowers/specs/2026-11-28-direct-commerce-and-consent-design.md`

## Global Constraints

- Keep original commerce facts, calculations, filters, calendar boundaries and unknown/zero distinctions; preserve admin/MFA/private/CSV authorization.
- No arbitrary SQL API, new public data grants, customer-data deletion, unreviewed provider mutations or secrets in output.
- PostHog behavior queries cannot require mirrored financial tables or synthetic availability markers.
- Keep 20-second report and 15-second query limits; use independent transport budgets.
- Existing consent is not permission for newly introduced recording. Same explicit version-2 consent covers both purposes.
- Unknown/closed/declined choice means no optional collection. Block/mask private content before replay transport.
- Owner controls merges and releases. Keep production compatibility until the retirement phase; preserve historical migrations.

## Review Focus

1. A committed order with pending/failed PostHog publication must appear in direct commerce immediately.
2. Revocation and duplicate/late purchase events must not inflate or retain unauthorized conversion evidence.
3. Separately ranked data must never be merged into a falsely complete ranked table/CSV.
4. An old consent cookie, a closed prompt, route exit, or remote replay config must not enable unsafe recording.
5. Staging cutover must not remove old production's observer dependencies or credentials prematurely.

### Task 1: Fixed commerce SQL and adapter

**Files:** New `Reporting/commerce-query.ts`, direct-query SQL migration/helpers, generated database types; focused PostgreSQL tests.

- [ ] Pin a closed operation registry using existing report-operation identifiers and scalar variables. Define service-role-only `analytics_commerce_query(p_dataset_id text,p_operation text,p_variables jsonb,p_limit integer,p_offset integer,p_behavior jsonb)` returning `{columns,results,hasMore}`. Missing behavior input is distinct from observed-empty input.
- [ ] Write failing real-PostgreSQL tests for pending-publication orders, revision winners, refund decomposition, both calendar bases, explicit unknowns and denied roles.
- [ ] Port fixed financial/buyer/stock/operations aggregates over latest authoritative facts and active context; use bound values and a trusted literal operation registry. No user SQL or identifiers.
- [ ] Run financial fixture parity and ACL checks, then review the task.

### Task 2: Behavior projections and mixed composition

**Files:** New behavior-only query definitions/decoders; mixed RPC helpers; acquisition/product/funnel mapping tests.

- [ ] Define a bounded versioned evidence envelope for traffic counts, dimension/product aggregates and observed purchase timing. Share the explicit schema with Task 1/3 before implementation.
- [ ] Write failing tests proving no financial warehouse references and testing delayed/duplicate/revoked purchase matches, source-only groups and ranking across page boundaries.
- [ ] Query only native PostHog behavior/purchase events. Match observed purchases to authoritative UUID/session/time/current receipt locally. Compose axes before ranking/pagination and preserve unknown-source semantics.
- [ ] Provision only the new behavior definitions, preserving legacy remote versions for old releases. Verify syntax/fixtures and mapper parity.

### Task 3: Runtime, coverage and publication cutover

**Files:** Report runtime/service/cache/coverage, configuration and delivery modules with their tests.

- [ ] Add failing integration tests: commerce works with PostHog disabled/rate-limited; source failure leaves unrelated valid sections visible; no synthetic proof is needed for traffic; cache cannot reuse legacy/unauthorized evidence.
- [ ] Route pure commerce directly and mixed operations through bounded behavior evidence plus local SQL; keep provider quotas independent from database calls and fresh per-operation cancellation.
- [ ] Replace source-copy proof timestamps with successful-source-read metadata. Retain activation, privacy and true retention boundaries.
- [ ] Stop full financial event publication while preserving purchase-only retries and ledger/outbox compatibility. Verify no commerce side effects are gated on PostHog.

### Task 4: Versioned consent and accessible choices

**Files:** VisitorMeasurement consent/banner/provider/server modules, preferences route, consent migration and focused tests.

- [ ] Write failing tests for ignored/closed/declined/legacy consent producing zero optional requests, explicit version-2 upgrade, reopening and withdrawal across tabs.
- [ ] Add current policy version and explicit upgrade of the existing receipt; legacy insert defaults stay version 1. Validate versioned acceptance server-side.
- [ ] Add close-without-consent and privacy icon controls, balanced accept/decline, truthful replay disclosure and policy link. Verify keyboard/touch and browser behavior.

### Task 5: Protected checkout recording

**Files:** New replay boundary module, checkout blocking attributes, bundled SDK imports and browser wire tests.

- [ ] Use the pinned SDK's bundled recorder and explicit route/consent lifecycle. Keep a separate public enable flag off until provider settings are verified.
- [ ] Write serialized-wire canary tests for pre-consent, private text/attributes/inputs/URLs, contact/address/payment sections, frames, withdrawal, route exit and hostile remote network settings.
- [ ] Implement default masking/blocking, no payload/header/console capture, and strict snapshot acceptance. Integrate without a PostHog admin embed.

### Task 6: Policy accuracy and cleanup preparation

**Files:** Privacy/legal pages, research/operations docs, retirement branch/change and deployment checks.

- [ ] Reconcile every analytics/replay/retention/withdrawal assertion with code and actual provider settings; document jurisdiction scope and unresolved business facts plainly.
- [ ] Prepare complete observer/tooling/credential retirement after both environments move. Keep live configs untouched before then; list exact removable configs and surviving setup needs.
- [ ] Run scoped tests, meaningful database/browser checks, lint/typecheck/build as appropriate, independent whole-branch review and fix findings.
- [ ] Update the existing PR to describe its final scope and evidence in the organization format. Do not merge or release.
