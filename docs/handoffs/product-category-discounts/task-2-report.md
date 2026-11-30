# Task 2 — inventory sale management commands

Base `2398ba87aeadb0a5c813eb605324656c69d09eee`. Commit `88b558bb6ab1c04a081c677ea1af9c800eff28c0`. The managed worktree had a clean tracked status after the commit.

## Implementation and handoff

The CLI-generated migration `20261129174043_inventory_sale_commands.sql` adds four public RPCs with explicit `service_role` execution. Staff HTTP requests must pass `requireAdminApi()`, present the signed staff cookie for the same actor, and carry verified Supabase AAL2 claims for that actor. Routes use a request deadline, propagate its signal to the database, and return private no-store JSON with the request ID header. Scope and actor identity are enforced by the server. Unavailable responses are logged through the existing sanitized logger.

- `GET /api/admin/inventory/sales?status=all&page=1&limit=25` returns `{ sales, total }`. Available filters are `all`, `scheduled`, `active`, `ended`, and `stopped`. Active and scheduled records sort before history. Listed records include `createdBy`, `updatedBy`, and `updatedAt`.
- `POST /api/admin/inventory/sales` takes `{ mutationId, expectedPricingRevision, draft }` and returns the sale with HTTP 201.
- `PATCH /api/admin/inventory/sales/[saleId]` takes an explicit action. Update takes `{ action: "update", mutationId, expectedRevision, expectedPricingRevision, draft }`. Stop takes `{ action: "stop", mutationId, expectedRevision }`. Both return the committed sale.
- `POST /api/admin/inventory/sales/preview` takes `{ draft, page?, limit?, saleId?, expectedRevision? }`. For edits, send both the sale ID and expected revision. The engine replaces the old rule for the draft overlay, retaining its ID and original creation priority. Both projections use the returned `evaluatedAt`, the later of database now or the proposed start. Category counts cover all current members. Purchasability reflects product visibility and variant stock at the evaluation time. Positive-savings draft winners and variants with an existing winner are counted separately. The database serializes only the requested page's price detail. The preview has no write effects and the response is advisory.
- `GET /api/admin/inventory/sales/mutations/[mutationId]` returns the verified actor's original committed result, or HTTP 404 for an unknown mutation. Retry with the original mutation ID and unchanged payload. A stale preview returns HTTP 409 with `pricing_revision_changed`. Stale edits, inactive sales, and changed payload replays have distinct conflict codes.
- `parseEasternSchedule` handles Eastern wall times independently of the host timezone. Values in DST gaps and overlaps are rejected. The stored sale parser preserves up to six fractional UTC digits. For an active edit, preserve the original exact `startsAt` unless intentionally changing the schedule. A null start uses database time. An explicitly new start must be in the future.

The private mutation function locks the singleton pricing state row with `FOR UPDATE` before reading the rule revision and clock. The lock, ledger check, rule/exclusion update, revision bump, audit attribution, and immutable result are part of the same transaction. Canonicalization standardizes UTC instants and exclusion sets before hashing. Existing category exclusions survive a product leaving the category. Newly added exclusions must be current members. Future checkout work can retain the three-argument `pricing_private.resolve_prices` entry point and coordinate via the singleton row before catalog/order row locks. Preview and current reads share one calculation for eligibility, rounding, and winner selection.

## Changed files

- `supabase/migrations/20261129174043_inventory_sale_commands.sql`
- `src/types/db/database.types.ts`
- `src/Modules/Pricing/Source/Features/ManageSales/{manage-sales,sale-contract,sale-http,schedule}.ts`
- `src/app/api/admin/inventory/sales/{route.ts,[saleId]/route.ts,preview/route.ts,mutations/[mutationId]/route.ts}`
- `src/Modules/Pricing/Tests/Features/ManageSales/{commands.postgres.test.mjs,sale-routes.test.ts,schedule.test.ts}`
- `scripts/test-checkout-hardening-db.mjs`
- `tests/operations/checkout-database-runner.test.mjs`

## RED

- `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ManageSales/commands.postgres.test.mjs` exited 1 before implementation. The 140-migration fixture reported missing command RPCs with SQLSTATE 42883. All 10 named subtests failed. The harness verified cleanup.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ManageSales/sale-routes.test.ts src/Modules/Pricing/Tests/Features/ManageSales/schedule.test.ts` exited 1 on two missing route/schedule modules.
- Running the schedule suite with `-t microseconds` separately reproduced the previous `Sale must end after it starts` error on the valid sub-millisecond interval. The calendar-boundary regression with `--testNamePattern 9999` reproduced a generated UTC year outside the sale schema's range.

## GREEN

- The direct fresh command passed 11/11 initially. The final fresh database run used the same harness's validated `withCheckoutProject("fresh")` attachment and ran `node --test --test-reporter=tap` against `pricing.postgres.test.mjs` and `commands.postgres.test.mjs` in sequence. It replayed 141 migrations and passed 20/20 canonical price tests and 12/12 command tests.
- `node scripts/test-checkout-hardening-db.mjs --mode populated --test src/Modules/Pricing/Tests/Features/ManageSales/commands.postgres.test.mjs` passed 12/12 on a 141-migration fixture with cleanup verified.
- The two focused Jest files passed 18/18, including a repeat with `TZ=Pacific/Auckland`. The final `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --silent` passed 248 suites and 1,910 tests. Integration Jest passed 5 suites and 42 tests.
- `node --test tests/operations/checkout-database-runner.test.mjs` passed 13/13. The new suite is on shard 2 for both fixture modes, with original runtime and fault checks retained.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false`, ESLint and Prettier for the task-owned source/test paths, and `git diff --cached --check` passed.
- The pinned Supabase CLI generated the complete 100,043-character type file using `gen types typescript --db-url <verified-owned-loopback-url> --schema public`. The type diff adds only the four command RPCs. The SQL migration filename came from `npx --offline supabase migration new inventory_sale_commands`.

## Self-review and concerns

Reviewed the staged path list, privilege boundaries, immutable replay order, database lock ordering, input/response schemas, and evaluator reuse. Real Postgres tests include separate anon, authenticated, and service-role connections and two independent caller races. The eight route tests cover non-admin/MFA rejection, input spoofing, stale preview responses, and exact mutation recovery. CLI advisors exited 0 after setting `sslmode=disable` on the validated disposable loopback connection to match its transport. The structured output listed 103 warnings or errors across the replayed schema, with zero referencing pricing or inventory sale objects.

Catalog and checkout writers gain their pricing guard and revision invalidation in Task 3. Task 6 owns rendering staff-entered names as text and client-side mutation recovery. Approval of this task concerns the local implementation and evidence above.

## Review fix 1 — preview winner and availability counts

Base `88b558bb6ab1c04a081c677ea1af9c800eff28c0`. Fix `67a5588209aa28d61f796a177b02d00367561447`.

The preview counts the canonical winning sale on each nonexcluded, draft-eligible variant. When the draft rounds to zero savings, an existing winner still contributes to `betterSaleVariantCount`. A product flagged `is_out_of_stock` remains in the membership and price projection. It does not contribute to `purchasableProductCount` when its variants have positive stock.

- RED. `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ManageSales/commands.postgres.test.mjs` exited 1 after replaying 141 migrations. The existing winner count returned 0 instead of 1, and the flagged stocked product count returned 1 instead of 0. The 11 original named subtests passed. The two new subtests and their parent were reported as 3 failures. Cleanup was verified.
- GREEN. The same fresh command exited 0 with 14/14 passing. The exclusion assertion also verified the unrelated existing winner is still projected for an excluded variant while the preview winner count excludes it.
- `node scripts/test-checkout-hardening-db.mjs --mode populated --test src/Modules/Pricing/Tests/Features/ManageSales/commands.postgres.test.mjs` exited 0 with 14/14 passing.
- `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/pricing.postgres.test.mjs` exited 0 with 20/20 passing. Each green fixture replayed 141 migrations and verified cleanup.
- ESLint and Prettier on `commands.postgres.test.mjs` and `git diff --cached --check` exited 0. The commit contains only the sale SQL and two command regressions.
