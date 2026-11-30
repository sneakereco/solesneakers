# Task 1 — canonical sale storage and current-price resolution

Base `c2b716064d189bf694cd051102b65e3ea1f51005`. Implemented on the managed detached product-category-discounts worktree.

## Implementation

The CLI-generated migration adds four private tables. The singleton carries the sales toggle and decimal bigint revision, including for fresh databases awaiting their first store record. The initial revision is 1 and sales are disabled. Logical product targets and exclusions survive product deletion. Store-scoped product and category indexes serve the private evaluator. Revisioned sales retain creation/update attribution and the mutation ledger keys requests by actor and mutation. The ledger stores the request, action, sale ID and response for the subsequent command task.

The evaluator batches variant records and uses bigint intermediates for integer unit rounding. Candidates must be current, eligible and save at least one cent to compete. Winners sort by net amount, product priority, creation instant and UUID. The next refresh is the earliest winner end or future start that can improve the current winner, including attribution-only changes. Disabled reads return regular values and no upcoming change.

The public wrapper fixes the evaluation instant and resolves the existing store owner. It enforces visibility on the product, verifies the variant owner and emits explicit fields. The private tables and evaluator have no client-role access. The coordinator confirmed that the private evaluator may return specialty variants at their stored amount with no sale, while the public ordinary-price RPC omits them. The public adapter rejects over-limit requests and makes one RPC per valid selection to preserve a single snapshot (100 distinct product IDs or 200 distinct variant IDs). Product selections resolve every visible ordinary variant for the products. The adapter checks the returned identity set, duplicate variants and monetary invariants. Merchandise totals use only returned amounts and checked quantity arithmetic.

The command runner now exercises the pricing suite in both modes on shard 1. It propagates the selected mode on direct runs. The coordinator approved updating the runner's existing expected suite list and count in its contract test.

## Changed files

- `supabase/migrations/20261129171819_product_category_sale_rules.sql`
- `src/Modules/Pricing/Source/Features/ResolvePrices/price-contract.ts`
- `src/Modules/Pricing/Source/Features/ResolvePrices/price-summary.ts`
- `src/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices.ts`
- `src/Modules/Pricing/Source/Features/ManageSales/sale-contract.ts`
- `src/Modules/Pricing/Tests/Features/ResolvePrices/price-contract.test.ts`
- `src/Modules/Pricing/Tests/Features/ResolvePrices/pricing.postgres.test.mjs`
- `scripts/test-checkout-hardening-db.mjs`
- `tests/operations/checkout-database-runner.test.mjs`
- `src/types/db/database.types.ts`

## RED

- `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/pricing.postgres.test.mjs` exited 1 on a 139-migration fresh clone. Nineteen named subtests initially failed. Missing pricing storage generated SQLSTATE 42P01 and the missing public RPC generated 42883. The owned fixture verified cleanup.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ResolvePrices/price-contract.test.ts` exited 1 because the new `price-contract` module did not exist.
- Registering pricing also exposed the pre-existing runner test's hardcoded count of 30. The verified combined shards now contain 32 distinct entries including the two safety controls.

## GREEN and review

- `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/pricing.postgres.test.mjs` passed 20/20, including 19 named subtests. The final run includes deterministic assertions for each tie-break and a weaker future rule.
- `node scripts/test-checkout-hardening-db.mjs --mode populated --test src/Modules/Pricing/Tests/Features/ResolvePrices/pricing.postgres.test.mjs` passed 20/20. Both modes replayed 140 migrations on isolated databases and confirmed cleanup.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ResolvePrices/price-contract.test.ts` passed 15/15, including a bounded multi-variant read issuing exactly one RPC, bad selection identities, query failure/abort, monetary invariants, and checked totals.
- `node --test tests/operations/checkout-database-runner.test.mjs` passed 13/13, including deliberate fault registration and four-shard parity.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false` exited 0.
- `node node_modules/eslint/bin/eslint.js src/Modules/Pricing scripts/test-checkout-hardening-db.mjs tests/operations/checkout-database-runner.test.mjs` exited 0.
- `node node_modules/jest/bin/jest.js --config jest.integration.config.ts --runInBand` passed 5 suites, 42 tests.
- `git diff --cached --check` exited 0. The staged path list contains only the ten files above.

## Schema generation and query plan

Migration command: `npx --offline supabase migration new product_category_sale_rules`. The pinned CLI was found through the full Windows roaming npm shim. The CLI help confirmed the generation arguments. A fresh `withCheckoutProject` supplied a lease whose database URL passed `validateMutationTarget`. From inside that lease, the installed CLI ran `gen types typescript --db-url <owned-loopback-url> --schema public`. Captured stdout contained `resolve_current_prices` and 99,228 characters. The checked-in file is that complete generated output. It also refreshes metadata of existing analytics relationships and RPC signatures.

On the same fixture, the plan inspection inserted 4,000 unrelated rules and a matching product sale, analyzed the sale table, then ran `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)` on the actual SQL body obtained from the private evaluator's catalog entry. The plan used `product_variants_pkey` plus bitmap scans of both `sale_rules_product_idx` and `sale_rules_category_idx`. It planned the exclusion lookup via `sale_rule_exclusions_pkey`. This observed 1.979 ms planning and 0.465 ms execution for the single-variant sample.

The generated types and plan inspection used only a disposable loopback fixture. The application, staging and production databases were not targeted.

## Final result

Commit `5ad6a4dd73aa4b1fc5abadedf400bb634837c908`. Post-commit tracked status was clean.

`node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand` passed 246 suites and 1,889 tests in 80.073 seconds with approved filesystem access. The sandboxed run previously passed 1,888 tests and failed one existing Windows junction fixture. A focused rerun reproduced EPERM on that fixture's temporary node_modules junction. The escalated complete rerun passed without any recovery-code changes.

For downstream command implementation, `pricing_private.sale_rules` uses nullable `product_id` or `category` with exactly one populated, `owner_id`, creation/update actor IDs and timestamps, and `starts_at`, `ends_at`, `stopped_at`, `revision`, `name`, and `percentage`. `sale_mutations` action values are `create`, `update`, and `stop`; its primary key is `(actor_id, mutation_id)`. The singleton uses `sales_enabled` and `revision`.

Outstanding Task 1 concerns: none.

## Review fix 1 — Unicode sale-name length

Base `5ad6a4dd73aa4b1fc5abadedf400bb634837c908` · Fix `2398ba87aeadb0a5c813eb605324656c69d09eee`.

Verified the migration uses PostgreSQL `char_length(name)`. Previously both Zod schemas used UTF-16 code-unit length. Both now share a sale-name schema that counts Unicode code points and accepts 1 through 100 characters. Staff input is trimmed before validation, and applied-sale projection parsing preserves the stored name.

- RED: `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ResolvePrices/price-contract.test.ts` exited 1. Two cases failed and 16 tests passed. Both draft and applied-sale projection parsing rejected 51 and 100 sneaker emoji. Both rejected 101 as expected.
- GREEN: the same command exited 0, with 18/18 tests passing; both parsers accepted 51 and 100 emoji and rejected 101.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false` exited 0.
- `node node_modules/eslint/bin/eslint.js src/Modules/Pricing/Source/Features/ResolvePrices/price-contract.ts src/Modules/Pricing/Source/Features/ManageSales/sale-contract.ts src/Modules/Pricing/Tests/Features/ResolvePrices/price-contract.test.ts` exited 0.
- `git diff --cached --check` exited 0. The commit contains the two parser files and their focused regression test.
