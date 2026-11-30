# Task 3 — Atomic discounted checkout snapshots

Base `67a5588209aa28d61f796a177b02d00367561447`. Commit `949de36481e3a3120dc2bbfdc28e16a250f4b32b` — `feat: reserve checkout with immutable discount prices`. Work took place in the managed detached product-category-discounts worktree. All database reads and writes used disposable, identity-verified loopback fixtures.

## Contracts for subsequent tasks

- The quote endpoint returns `merchandise: MerchandiseSummary` and `prices: VariantPrice[]` for preliminary and exact responses. The array follows requested line order. Its entries pass the existing strict variant-price schema and contain no snapshot version, cost, or quantity. Shipping and Square tax use the net subtotal. The adapter validates the catalog selection before the batched current-price lookup so catalog absence retains its stock-conflict path. A failed, incomplete or mismatched price read fails checkout.
- A new reservation carries version 3 at its outer request and version 2 on the existing protection evidence. The private allocator compares the submitted per-line price evidence against the batch from `pricing_private.resolve_prices(uuid,uuid[],timestamptz)`. It inserts that trusted batch's version-1 snapshot in the same transaction as order lines, stock, holds, and recovery work.
- The stored `order_items.pricing_snapshot` is either JSON shaped like `VariantPrice & { version: 1 }` or SQL NULL for legacy order items. Its schema and money checks bind non-null catalog references to the identity, net unit and extended amount. SQL NULL catalog references are allowed after historical `ON DELETE SET NULL`. Snapshot changes through UPDATE are rejected. The migration grants the same API roles as existing safe order columns, leaving row policies and private cost restrictions in force.
- The quote digest includes ordered variant ID, quantity, net unit, regular unit, unit savings, applied sale ID and applied revision. It excludes batch time, next boundary, store-wide revision, and catalog display/cost metadata. No-snapshot order recovery uses the original digest representation.
- Both preliminary and exact quote creation consume the same live projection. Preparation reads stored items when it finds the original order. The qualified retry reply adds an optional versionless `price` to each original line. For an older reply without that field, the qualified-retry reader uses the accepted charged cents as both regular and net and reports zero savings. Malformed price evidence or a product/variant/net mismatch fails validation. This projection never reads live catalog data. Order storage continues to represent missing evidence as NULL.
- The original-order recovery adapter required an associated change in `src/Modules/Checkout/Source/Features/Outcomes/original-order-recovery.ts` because it creates an exact quote for the existing wallet flow. Rechecking the original hold continues to use `read-original-hold.ts` unchanged. App receipt rendering remains later work. A stored private FK may clear after deletion, so the order reader uses the validated stored identity when available.
- Square calculate/create still send one net unit amount per line with the original quantity, automatic taxes enabled and automatic discounts disabled. The shared payload builder rejects an extended line amount inconsistent with unit times quantity.

## Transaction order and legacy coverage

1. Input shape, quantities, money, evidence, ownership and address validations precede the existing idempotency advisory lock. The order and attempt locks follow. Existing accepted orders compare stored identity, terms, totals and hold validity before returning the original result. Accepted/recovered orders avoid the pricing singleton and current catalog.
2. New allocations take the pricing singleton row `FOR SHARE` before product, variant and active hold locks, each in the established deterministic order. Shipping allocations then take ordered shipping-default share locks. The volatile PL/pgSQL allocator samples `clock_timestamp()` and calls the STABLE canonical evaluator in a subsequent SQL statement after those waits. PostgreSQL 17 creates a fresh statement snapshot for that call. The first-ever category insert and a scheduled end during an inventory wait each demonstrate this behavior. [PostgreSQL function volatility](https://www.postgresql.org/docs/17/xfunc-volatility.html)
3. Independent shoppers can hold the guard together. The allocator locks only their requested catalog rows. A stock-only decrement, release, expiry, or claim updates stock and a derived parent stock flag. None of those columns invokes the price guard. The hold still lives for 15 minutes. The existing attempt/expiry/financial ledgers and provider call boundaries are preserved.
4. BEFORE STATEMENT triggers on products and variants guard inserts, deletes, identity or ownership moves, category changes and regular unit-price changes. The state-row update conflicts with shared holders before catalog tuple locking and advances the revision. Rule and exclusion writes use the same trigger. The existing inventory sale command explicitly locks the state first, then changes the rule/exclusions/audit/ledger, and commits one externally visible revision increment per mutation. Its intermediate trigger revisions are transaction-local.
5. Specialty creation formerly obtained a campaign share lock before inserting product and variant rows. The public management wrapper now acquires the exclusive pricing guard first on creation. Existing specialty metadata/stock edits and claims do not change regular price or category. The original routine is private. Refunds, release, and reconciliation stock writes continue to avoid upgrading the guard. FK cascades from catalog deletes execute under the guard already obtained for the parent delete.
6. Both historical Square overloads, the no-billing wrapper, and the analytics facade route through the legacy address transaction. That entry takes its historical key lock and checks the activation state under the shared guard before a new allocation. Existing unguarded orders use their historical reuse checks, and guarded orders remain isolated. The v2 public entry and its analytics variant share the private allocator, allow original accepted v2 reuse and reject new reserves while sales are active. The v2 wrapper validates version 2 even if presented with v3-shaped input. No reservation APIs grant execution to shopper roles.
7. The new RPC is `public.reserve_checkout_inventory_v3(r jsonb)`, callable by the service role. It preserves the existing analytics write on successful new allocation, including optional untrusted tracking context isolation. Analytics uses charged net amounts. The existing reporting model receives no second discount subtraction.

## RED evidence

- `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs` replayed 141 migrations before implementation. All 12 named cases failed, 13 including the parent, 0 skipped. The new RPC was absent (SQLSTATE 42883) and the waiter assertions could not observe the new lock.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath tests/unit/checkout-cart-resolver.test.ts tests/unit/checkout-quote.test.ts tests/unit/checkout-quote-fingerprint.test.ts tests/unit/prepare-checkout.test.ts tests/unit/checkout-reservation-repo.test.ts tests/unit/square-checkout-order-payload.test.ts` failed 7 assertions across 4 suites before implementation. The old resolver accepted missing/cross-product pricing, quotes omitted the breakdown, existing item reads omitted the snapshot and the fingerprint included unrelated metadata. The net-unit Square contract test passed against the unchanged historical representation.
- The owned fresh suite later reproduced that archiving a product between quote and reserve succeeded. The new test reported `Missing expected rejection`. V3 now checks `archived_at` under the product lock.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath tests/unit/square-checkout-order-payload.test.ts -t 'inconsistent with the accepted net units'` failed with `Received function did not throw` for two 51-cent units with a 101-cent line.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath tests/unit/prepare-checkout.test.ts -t 'qualified original retry pricing'` failed both selected cases with missing breakdowns before the original-retry adapter update.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath tests/unit/checkout-reservation-repo.test.ts -t 'stored item pricing'` failed one of two selected cases with `checkout_existing_order_invalid` when a catalog FK had been cleared. The reader now recovers the original IDs from its stored snapshot.

## GREEN evidence

- `node scripts/test-checkout-hardening-db.mjs --mode <mode> --test src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs` passed **18/18 fresh and 18/18 populated**, each with 142 migrations, 0 failures, 0 skipped and verified cleanup. Independent-session price-writer/reader barriers use `pg_blocking_pids`. The suite checks a first category insertion, changed revision at equal net, stop, exclusion, category move, base price edit, and expiry during an inventory wait. It checks simultaneous shared locks, same-variant competition, accepted price immutability, no partial order/hold on rejection, historical entry points, reader grants, archived membership, and paid-line snapshot survival after deletion.
- With `CHECKOUT_LEDGER_MODE` and `CHECKOUT_AUTHORITY_MODE` set to the selected fixture mode, `node scripts/test-checkout-hardening-db.mjs --mode <mode> --test <file>` passed the following in **both** fresh and populated modes: `src/Modules/Checkout/Tests/Features/Preparation/reservation-races.postgres.test.mjs` 17/17, `src/Modules/Checkout/Tests/Features/Recovery/expiry-races.postgres.test.mjs` 12/12, and `src/Modules/Orders/Tests/Features/TrustedMutations/authority.postgres.test.mjs` 17/17.
- An owned `withCheckoutProject("fresh")` replay ran `node --test --test-reporter=tap <file>` sequentially for canonical pricing (20/20), inventory sale commands (14/14), and the shared-network checkout for twenty shoppers (1/1, local PostgreSQL/Redis and mocked provider). None were skipped.
- `node --test tests/operations/checkout-database-runner.test.mjs` passed 13/13. The new suite is on fresh shard 3 and populated shard 4.
- The pinned Supabase CLI 2.117.0 created migration `20261129181358_discounted_checkout_snapshots.sql` using `node node_modules/supabase/dist/supabase.js migration new discounted_checkout_snapshots`. `gen types typescript --db-url <verified-owned-loopback> --schema public` regenerated the 100,239-character database type file from the replay. Its four-line diff adds the snapshot row/insert/update fields and the public v3 RPC.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --silent --runTestsByPath tests/unit/checkout-cart-resolver.test.ts tests/unit/checkout-quote.test.ts tests/unit/checkout-quote-fingerprint.test.ts tests/unit/prepare-checkout.test.ts tests/unit/checkout-reservation-repo.test.ts tests/unit/square-checkout-order-payload.test.ts` passed 6 suites and **110/110** tests. `node node_modules/jest/bin/jest.js --config jest.integration.config.ts --runInBand --silent` passed 5 suites and **42/42** tests.

- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --silent` passed **248/248 suites, 1,919/1,919 tests**, exit 0, in 146.217 seconds. During intermediate development, this same command saw the new Square arithmetic regression before its fix. A later run with `--maxWorkers=2` hit the five-second timeout in the analytics report API runtime suite's client-chunk generation test. That test and every other suite passed in the final serial run.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false` exited 0. On the changed source and test files, `node node_modules/eslint/bin/eslint.js --max-warnings 0 <paths>` exited 0 and `node node_modules/prettier/bin/prettier.cjs --check <paths>` printed `All matched files use Prettier code style!`. Tool scope excludes the repository-ignored generated types and SQL migration. Both DB modes were rerun after the final explicit disabled-state fixture assertion and passed 18/18 with zero skipped tests.
- `git diff --cached --check` before the commit and `git show --format=oneline --check --no-renames HEAD` afterward exited 0. `git status --short --branch` reported only `## HEAD (no branch)`.

## Live writer audit and application files

The catalog routine inventory used the 142-migration database's `pg_proc` bodies and checked direct INSERT, UPDATE and DELETE on `public.products` and `public.product_variants`. The live routines were the private shared allocator, the historical address-based allocator, the private legacy release routine, the private specialty management implementation, `public.accept_specialty_claim`, and `public.update_product_out_of_stock_status`. The last two write only stock or the derived availability flag. Replayed Supabase advisors ran with `db advisors --db-url <verified-owned-loopback-with-sslmode-disable> --type all --level warn --fail-on none --output json`. They returned 103 schema advisories and zero entries for the new checkout allocator, guards, snapshot validator or analytics helper.

The API client and public quote contracts never expose the price-snapshot version. The retired legacy reader originally rejected cleared foreign keys. For discounted items with a validated, matching snapshot it now recovers both original IDs. Legacy rows with no snapshot retain their previous recovery behavior. The paid deletion fixture has no inventory reservation reference. The pre-existing RESTRICT constraint on inventory reservations and the SET NULL order-item FKs remain intact.

Changed files:

- `scripts/test-checkout-hardening-db.mjs`
- `src/Modules/Checkout/Source/Features/Outcomes/original-order-recovery.ts`
- `src/Modules/Checkout/Source/Features/Preparation/prepare-checkout.ts`
- `src/Modules/Checkout/Source/Features/Preparation/reservation-repository.ts`
- `src/Modules/Checkout/Tests/Features/Operations/shared-network-checkout.postgres.test.mjs`
- `src/Modules/Checkout/Tests/Features/Preparation/reservation-races.postgres.test.mjs`
- `src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs`
- `src/lib/checkout/checkout-cart-resolver.ts`
- `src/lib/checkout/checkout-quote-dependencies.ts`
- `src/lib/checkout/checkout-quote-fingerprint.ts`
- `src/lib/checkout/checkout-quote.ts`
- `src/lib/checkout/checkout-request.ts`
- `src/lib/square/checkout-order-payload.ts`
- `src/repositories/checkout-reservation-repo.ts`
- `src/repositories/product-repo.ts`
- `src/types/db/database.types.ts`
- `supabase/migrations/20261129181358_discounted_checkout_snapshots.sql`
- `tests/operations/checkout-database-runner.test.mjs`
- `tests/unit/afterpay-shipping.test.ts`
- `tests/unit/checkout-cart-resolver.test.ts`
- `tests/unit/checkout-order-summary.test.tsx`
- `tests/unit/checkout-pricing-gateway.test.ts`
- `tests/unit/checkout-quote-fingerprint.test.ts`
- `tests/unit/checkout-quote.test.ts`
- `tests/unit/checkout-reservation-repo.test.ts`
- `tests/unit/prepare-checkout.test.ts`
- `tests/unit/square-checkout-order-payload.test.ts`
- `tests/unit/square-checkout-orders.test.ts`
- `tests/unit/square-payment-methods.test.tsx`

## Self-review

- Reviewed the shared version-checked private allocator, order/attempt/hold lock order, the raw writer statement triggers, legacy wrapper chains, service-only RPC ACLs, and authenticated safe-column grants.
- Reviewed validity and amount checks, historical foreign keys, per-line fingerprinting, persisted and versionless projections, Square calculate/create agreement, and original-order recovery against the approved specification.
- Local Postgres provides the concurrency evidence. The Square tests exercise generated provider inputs, local gateways and mocked provider results.

## Review fix round 1

Fix base `949de36481e3a3120dc2bbfdc28e16a250f4b32b`. This round changes the checkout snapshot migration and its owned Postgres suite. The initial transaction-audit item 4 above describes the pre-review implementation.

### Catalog authority and revision publication

The catalog BEFORE STATEMENT trigger conditions run with the effective authority of the statement that touches the table. They use PostgreSQL's `row_security_active` on that relation and the existing `public.is_admin()` predicate. Bypass-RLS roles, table owners where applicable, and catalog DML inside a trusted owner routine acquire the singleton lock before touching any catalog tuple. The current global catalog management policies use that same profile predicate. The tenant-scoped policies additionally restrict the staff profile to the row's tenant. Both use the same staff roles. Existing table/column permissions and RLS still decide which rows can change. No private schema or helper execution privilege was granted. [PostgreSQL system information functions](https://www.postgresql.org/docs/17/functions-info.html) [PostgreSQL trigger conditions](https://www.postgresql.org/docs/17/sql-createtrigger.html)

The privileged trigger body only takes `FOR UPDATE`. Its owner identity does not decide who can acquire the lock. Postgres invokes AFTER ROW triggers for successful inserts/deletes and actual changes to projected pricing columns. They advance the singleton revision while its writer already holds the lock. Matched assignments of identical category/price and zero-row writes leave the revision intact. Sale rule changes compare identity, target, name, percentage, schedule, stop and revision. Exclusions compare both key columns. The inventory sale command retains one externally visible revision increment per accepted mutation. A raw batch touching multiple effective pricing rows can advance the opaque token multiple times. Stock-only decrements/restores remain outside both catalog price trigger column lists.

The owned role test checks table-level UPDATE privilege and active RLS for both products and variants from the anonymous session and from the authenticated session bearing a customer profile's subject. Each role completed category and price self-assignments with exactly zero rows while another connection retained the exclusive pricing guard, under a 500-ms lock timeout. The same staff preview subsequently saved. An independent authenticated staff writer also waited on the singleton before acquiring its variant, and the lock holder could lock that variant NOWAIT and adjust stock without changing the revision.

The v2 expiry scenario marks and finishes expiry through the existing RPCs and inspects the original reservation's released state and restored single unit. It requotes that exact variant under a fresh key after activation, confirms a distinct accepted order/active hold and stock of zero, and reads the stored 20,000-cent regular, 16,000-cent net and 4,000-cent saving plus matching sale evidence.

### RED

`node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs` exited 1 on the fix base before the SQL change. The two authenticated staff no-op writes changed the outstanding revision from `88` to `90`. TAP reported `unchanged staff writes must preserve the preview revision`, 19 tests, 17 passes, two failures including the enclosing suite and zero skipped. The amended same-variant expiry scenario passed against this base, establishing that the coverage fix exercised the existing lifecycle.

### GREEN

Fix commit `a22fcc508b9f4d6346c4c7d313541312b80bc5a3`, `fix: guard effective catalog pricing changes`. The six invocations below each exited 0 with zero failures or skips and printed `Verified owned checkout project cleanup`. All six replayed 142 migrations at schema hash `9fdda364b1eecebd92643545022e8ad9835036b960be8208b4117b82dce85e76`.

| Command                                                                                                                                                                                  | TAP output                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs`                               | `# tests 19`, `# pass 19`, `# fail 0`, `# skipped 0` |
| `node scripts/test-checkout-hardening-db.mjs --mode populated --test src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs`                           | `# tests 19`, `# pass 19`, `# fail 0`, `# skipped 0` |
| `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ManageSales/commands.postgres.test.mjs`                                              | `# tests 14`, `# pass 14`, `# fail 0`, `# skipped 0` |
| `node scripts/test-checkout-hardening-db.mjs --mode populated --test src/Modules/Pricing/Tests/Features/ManageSales/commands.postgres.test.mjs`                                          | `# tests 14`, `# pass 14`, `# fail 0`, `# skipped 0` |
| `$env:CHECKOUT_LEDGER_MODE='fresh'; node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Recovery/expiry-races.postgres.test.mjs`         | `# tests 12`, `# pass 12`, `# fail 0`, `# skipped 0` |
| `$env:CHECKOUT_LEDGER_MODE='populated'; node scripts/test-checkout-hardening-db.mjs --mode populated --test src/Modules/Checkout/Tests/Features/Recovery/expiry-races.postgres.test.mjs` | `# tests 12`, `# pass 12`, `# fail 0`, `# skipped 0` |

`node node_modules/eslint/bin/eslint.js --max-warnings 0 src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs` exited 0. `node node_modules/prettier/bin/prettier.cjs --check src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs` printed `All matched files use Prettier code style!`. `git diff --cached --check` and `git show --format=oneline --check --no-renames HEAD` exited 0. `git status --short --branch` reported `## HEAD (no branch)`.

Self-review covered privilege evaluation before the definer trigger, the zero-row RLS path, unchanged existing rows, first writer lock order and stock-only expiry restoration. This round changed SQL and its owned DB regression suite. All validation ran on local fixtures.
