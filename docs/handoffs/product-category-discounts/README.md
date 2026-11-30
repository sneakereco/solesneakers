# Product/category discounts: developer handoff

This handoff records the earlier checkpoint at `9726aa0`. Work resumed in [issue #79](https://github.com/sneakereco/solesneakers/issues/79). For manual review of the implementation and outstanding qualification, use the [staging walkthrough](../../operations/product-category-discounts-verification.md).

At handoff, implementation was paused for usage limits. The branch preserved the reviewed commits and unverified Task 5 fixes. All owned test services had been cleaned up.

## Start here

- Approved [design](../../superpowers/specs/2026-11-28-product-category-discounts-design.md) and [implementation plan](../../superpowers/plans/2026-11-28-product-category-discounts.md). The plan's final execution-choice prose is stale: execution was approved, using subagent-driven development. Use this handoff and the ledger for actual progress.
- [Task 5 checkpoint](task-5-report.md#paused-at-user-request--task-5-fix-round-1): read its last section first. Earlier green results apply only to commit `33660445770c4b78e91363e6fb851f47c5af64fb`, not the WIP snapshot.
- [Progress and decisions](progress.md), [inventory interface notes](task-6-interfaces.md), and task reports alongside this file. These copies make the formerly ignored local checkpoint available after cloning. Local Windows paths in old reports are historical provenance; use repository-relative equivalents.

## Actual progress

Tasks 1-4 implemented and passed scoped reviews: canonical sale storage/evaluator, staff commands/preview/scheduling/recovery, immutable accepted checkout snapshots, and cart/checkout savings. Task 5 initial implementation was committed at `33660445`, then review found four Important issues. Its fix round is incomplete, unverified and not re-reviewed. Tasks 6-8 are not implemented: inventory editor, historical receipts/emails, and full-flow qualification/activation/release evidence. No final whole-branch review occurred. Do not restart completed tasks.

## First concrete action

Fix `src/app/api/cart/validate/route.ts` so product-level out-of-stock lines are excluded from public live-price lookups and live-price requirements while preserving existing shortage responses and independently verified owned-hold prices. The new test `returns a shortage without requesting public prices for a marked product` in `tests/unit/cart-validate-route.test.ts` currently returns 503 instead of 200. The production guard has not been edited.

Focused reproduction:

```powershell
node node_modules/jest/bin/jest.js --runInBand --silent --runTestsByPath tests/unit/cart-validate-route.test.ts -t 'returns a shortage without requesting'
```

## Finish Task 5 review findings

1. Delayed network/SSR/prefetch delivery must not restart a stale price's entire remaining sale interval or enable Add after expiry.
2. Read current stock eligibility with current prices, keeping only descriptive data cached. Verify cheap-size sellout/restock with a warm description and metadata/listing/detail agreement.
3. Public price resolution must hide product-level out-of-stock products for both product-ID and variant-ID selections, including privileged callers. Keep sold-out sizes of otherwise visible products distinct.
4. Open search and mounted homepage views must keep focus/visibility recovery after an outage or null clock; schedule timers separately.

Draft fixes include an availability-only product-offer envelope, live eligibility, monotonic client deadlines, and listener recovery. Their add/quantity/owner/product-size-switch behavior still requires verification. Automatic approval rejected a new public RPC exposing exact stock counts because public authorization to expose sensitive inventory was not established; the replacement exposes available variant IDs only. Do not reintroduce that quantity exposure.

Run focused cart validation, fresh/populated catalog PostgreSQL tests, the expanded real production-Next browser regression, types/lint/format, and directly affected existing cases. Commit and obtain scoped review before proceeding. Earlier evidence: 1,945 unit tests, 42 integration tests, 73 runner checks, fresh/populated 521-product catalog fixtures and real production-Next/Chromium passed at `33660445`. Payment providers in local tests were mocked; hosted Square sandbox is not qualified.

## Remaining implementation and delivery

Follow Tasks 6-8 of the approved plan: inventory row/category actions, previews/exclusions/scheduling/mutation recovery; immutable historical savings in app receipts/admin order views/emails; activation RPC initially disabled and full database/browser/build gates. Public pricing deliberately hides unpublished/archived rows even for service callers; inventory needs a narrowly authorized staff projection if required, not weaker public visibility. Preserve exact original UTC schedule fields on unchanged edits.

Carry forward two minor findings: large saved carts merge separate 200-variant batches without boundary/revision consistency checks; background search refreshes emit extra search analytics. Seven broad UX failures were also present on the exact archived base; names and provenance are in the Task 5 report. Triage without silently changing ownership/auth rules or claiming those checks passed.

Preserve rounding/best-single-discount rules, regular `sale_price_cents`, specialty exclusion, verified ownership/MFA, accepted 15-minute reservation pricing, net Square payload/taxes, net accounting and legacy orders. Use only disposable owned databases for mutable tests. Complete final whole-branch review. Keep existing staging PR and production tag/migration/readiness gates; migrate before restricted activation. No real sale should be auto-seeded.

## Suggested skills

For an agent: use Superpowers resuming/subagent-driven-development or executing-plans, systematic-debugging for the failing guard, verification-before-completion and code review. Apply Supabase/Postgres guidance and installed Next documentation. Reuse the existing isolated workspace; do not spend time re-brainstorming or repeat already evidenced broad baseline comparisons.
