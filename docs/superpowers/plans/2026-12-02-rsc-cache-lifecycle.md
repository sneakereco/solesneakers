# RSC Cache Lifecycle Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Retain product-cache refreshes and writes after RSC responses, with regression and staging evidence.

**Architecture:** A request-scoped compatibility bridge registers Next's pending revalidations with `after`. A synthetic platform request context exposes lifecycle promises to real compiled RSC tests.

**Tech Stack:** Next.js 16.3.3, TypeScript, Jest, Node test runner, Vercel staging.

**Spec:** `docs/superpowers/specs/2026-12-02-rsc-cache-lifecycle-design.md`

## Global Constraints

- Preserve the 60-second description cache, 15-second fill deadline, retry policy, and live pricing/stock checks.
- Pin Next.js to 16.3.3 while private compatibility imports remain.
- Staging follows the repository's PR-to-main deployment gate; no production release.
- Use existing staging tracing and signed-in browser; create no share links.

## Review Focus

- Late revalidations created while React streams must be collected at response close, not snapshotted before rendering.
- A held cache write must keep the lifecycle pending after the database read finishes.
- Cold failures and cancellation must retain their existing bounded behavior.
- Two simultaneous requests must retain their own stores without shared queues.
- The real RSC test must fail when the bridge is removed; a continuously running process alone is insufficient evidence.

### Task 1: Retain request-scoped product-cache work

**Files:** Create `src/lib/storefront/retain-product-cache-work.ts` and its unit test; modify the product page and Next dependency pin.

**Interfaces:** Produce `retainProductCacheWork(lookup: Promise<unknown>): void`; consume Next's real request store, `after`, and `executeRevalidates`.

- [ ] Write and run failing tests for late registration, read/write settlement, and request isolation.
- [ ] Implement the bridge, call it before the cached read, and pin Next.
- [ ] Run focused tests, unit suite, typecheck, lint, and formatting. Expected: pass.
- [ ] Commit the focused fix and evidence documents.

### Task 2: Exercise compiled RSC lifecycle behavior

**Files:** Extend the cache runner/fixtures and integration scenarios; add a synthetic platform lifecycle recorder.

**Interfaces:** The recorder exposes response-finished/pending/settled observations for each request. Scenarios consume those observations and existing held provider reads.

- [ ] Add navigation and prefetch requests with real RSC headers and assert `text/x-component` responses.
- [ ] Hold a stale refresh across response completion; prove platform lifecycle retention until the original work settles, with no replacement read.
- [ ] Cover disconnect and later unrelated requests; run existing fault/recovery and trace modes.
- [ ] Remove the bridge temporarily and observe the lifecycle regression fail, then restore it and run all required local checks. Expected: red without bridge, green with bridge.
- [ ] Commit the regression coverage.

### Task 3: Review, deploy through the staging gate, and verify

**Files:** Update the operations report with exact source, CI, deployment, and hosted trace evidence.

- [ ] Obtain a fresh whole-branch review and address important findings with regression coverage.
- [ ] Push the isolated branch, prepare the repository-format PR, and verify complete remote checks.
- [ ] Follow the PR-to-main staging deployment gate within the user's authorization; if an external approval is required, present the reviewed result as the final approval step.
- [ ] Reproduce cold/warm and expired RSC prefetch reads on the exact staging deployment, idle beyond 15 seconds, request an unrelated page, and correlate completion/error evidence.
- [ ] Record hosted limitations honestly; no production tag or release.
