# Task 5 – live effective storefront pricing

Status **DONE_WITH_CONCERNS**. Commit `33660445770c4b78e91363e6fb851f47c5af64fb` on detached local HEAD. Verified 41 intended paths in the index and clean worktree after commit. Base `849e69c8dac92172672703a9b82e930b76e8291f`. The real catalog/browser feature checks passed. Seven cases in the last broad storefront UX run also failed on the base, as detailed below.

## Handoff for Task 6

Public discovery now uses `public.list_effectively_priced_products(p_filters jsonb)`. At one database instant it evaluates ordinary visible candidates with `pricing_private.resolve_prices(owner_id, variant_ids, observed_at)`, picks in-stock variants matching the selected size and effective range, counts products, sorts both price directions on the minimum qualifying net, breaks ties on product ID, and paginates. It returns `{ total, products: [{id, pricing, priceVaries}], batch }`. The public query applies active, live, nonarchived and ordinary-category visibility even for a service client. Existing staff stock-status permissions and specialty discovery remain separate.

- `StorefrontProduct.pricing?: VariantPrice | null` holds the complete same-variant minimum, including the paired regular and net. A visible product with no qualifying available variant can have null pricing when stock rules and the absence of size/range filters permit it. `priceVaries?: boolean` means qualifying variants have different effective prices. `variants[].pricing?: VariantPrice` exists for qualifying variants on the page. Raw `sale_price_cents` continues to represent regular inventory price.
- Ordinary list responses expose `priceBatch` with UTC `evaluatedAt`, decimal bigint string `pricingRevision`, UTC `nextChangeAt | null` and page-qualified `prices`. Its next boundary covers the candidate set before the price range or page limit. Private inventory listing can omit the optional pricing fields. Staff needing prices on otherwise hidden stock will need a separately authorized projection in Task 6.
- `StorefrontProductDescription` is the cached non-price shape. Product detail overlays uncached pricing after Next `connection()` and shares the read request-locally between metadata and page with React `cache()`. Selected product size buttons each read their own variant price. All existing size labels are retained, including the one-size label when the stored label is N/A. An unavailable price leaves retry available and prevents adding that item. A successful add uses the observed net and versionless variant snapshot.
- `ProductPrice({price, from?})` presents regular/net, savings and sale details. `minimumProductPrice` and `readSelectedPriceBatch` are pure reusable projection/completeness functions. `useLivePrices(selection, initial)` preserves the public nonnull overload and accepts null for initial outage. It exposes `ready | refreshing | unavailable`, the observed batch and retry. Strict POST `/api/store/prices` accepts up to 100 distinct product IDs or 200 distinct variant IDs and returns the existing PriceBatch contract. Invalid input returns 400, unavailable or incomplete reads return 503, and all responses use no-store.
- Curated items expose `pricing`, `priceVaries`, net `minPrice`, and a shared `priceClock`. The inner joined product excludes archived, hidden and ineligible rows before ordinary price batches. Stockless and specialty entries are removed before batching. IDs over the public 100-product bound use bounded chunks. Search/products and curated endpoints use no-store.
- Store refreshes its full server query using the current filters and sort, including counts, even if no currently displayed card has the next candidate boundary. Search and homepage repeat their source requests. A full detail product batch is used only for its own selected size. Each view owns its timer and focus/visibility refresh, with bounded timer waits and in-flight ownership. Pending or failed observations have explicit UI states.

The public repository passes its existing `buildSearchTerms` values to SQL so that title and active canonical brand/model membership can cover every eligible product before counts and ordering. Existing relevance weights and singularization continue to apply. Non-price facet and private inventory/export paths keep their existing search and raw inventory semantics.

## Failing regressions before implementation

| Invocation                                                                                                                                          | Observed failure                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/catalog-prices.postgres.test.mjs` | Fresh base fixture, 142 migrations. PostgreSQL 42883, function public.list_effectively_priced_products(unknown) does not exist.                                                              |
| `node node_modules/jest/bin/jest.js --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ResolvePrices/price-display.test.tsx`           | ProductCard rendered the raw $30–$250 range instead of struck-through $250 paired with the qualifying $150.                                                                                  |
| `node --test src/Modules/Pricing/Tests/Features/ResolvePrices/price-freshness.browser.test.mjs`                                                     | Warm production product page metadata stayed at $10 after the sale started, expected $6.                                                                                                     |
| Expanded DB case in the first invocation and focused storefront pagination/taxonomy Jest suites                                                     | The expanded SQL brand query returned 0 of 521 expected and two service assertions still saw a pre-page bounded candidate lookup. The corrected ordinary query performs matching inside SQL. |

## PostgreSQL and query plans

Final `--mode fresh` and `--mode populated` invocations of the DB case both passed 1/1 and verified owned project cleanup. Set `CHECKOUT_HARDENING_SELF_TEST_MODE` to the matching mode. Fixture output gave migration count 143 and schema digest `aa615fdb2724f35fd575761d82b5aa783122fed1d89a8f4fb777da921264ebd7` for both. Fresh project suffix `e1d0b6a428cedc`, populated `3f6de73a822555`.

The two-page fixture selects $250→$150 ahead of $180, and only the $150 item matches $140–$160. A sold-out $1 variant cannot lower the displayed pair. An in-stock $200→$120 size can win across all sizes and cannot win when unmatched. The primary size uses the generated Checkout fixture size label and the two added sizes have distinct UUID labels. Separate fixtures cover active/archive/go-live, specialty, public stock masking under anon/authenticated/service_role and redaction. The expanded search fixture adds 520 synthetic products with their own variants. The regular control plus all 520 products share one active canonical brand. The 521st product is the sole effective-range match and sorts first under price ascending.

The test analyzes products/variants and explains the installed catalog function's nested statement using an equivalent temporary wrapper with the original PL/pgSQL bindings. It uses `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on real local PostgreSQL. Seq Scan, Hash Join, Nested Loop, Function Scan, WindowAgg, Incremental Sort, Limit and Aggregate were present. Times below are the root node's actual total time and represent this synthetic fixture only.

| Mode      | Normal ms / shared hits | Search ms / hits | Range ms / hits | Price descending ms / hits |
| --------- | ----------------------- | ---------------- | --------------- | -------------------------- |
| Fresh     | 17.755 / 1685           | 23.741 / 1658    | 16.381 / 1668   | 19.773 / 1668              |
| Populated | 19.865 / 1687           | 31.455 / 1657    | 18.220 / 1670   | 16.088 / 1670              |

## Production cache and browser evidence

Final `node --test src/Modules/Pricing/Tests/Features/ResolvePrices/price-freshness.browser.test.mjs` passed 1/1, case duration 90.461 s. It builds and starts a temporary app via the repository's installed Next production runtime (`next build --webpack`, `next start`), runs the production store/detail pages and three route handlers, drives Chromium, and reads PostgREST backed by the owned PostgreSQL fixture. On one initial HTTP navigation metadata and page shared one price RPC. Across repeated requests inside the descriptive cache's lifetime the descriptive products read stayed at one while prices changed.

The browser exercised $10→$6 at a scheduled start, $9 on Alternate fixture size, $6 on the original Checkout fixture size, failure at the sale end, disabled add, retry to $10, then $12 after a regular price change and a visibility-change event. New requests after start, end and edit read current amounts while descriptive data remained warm. The search, prices and curated endpoints returned the same $7.20 and no-store. Archived featured rows were absent. An injected price outage on a new product request omitted price metadata, displayed a pricing error and disabled add while retaining the product. A three-year future boundary caused no rapid refresh loop. A mounted size/range/price-sorted listing changed from the $7.50 control to the selected-size $7.20 sale and back to the $7.50 control, excluding a cheaper unmatched size.

The fixture supplies a minimal layout, local font path and ready cart provider. A loopback gateway counts/forwards real PostgREST traffic, supplies the fixture's curated server credentials and injects an intentional 503. DB schedule/regular-price writes are local fixture operations. TypeScript was checked separately from the fixture build. These checks exercise neither the whole application shell nor a hosted CDN, payment, auth, email or shipping provider.

## Other verification and prior browser failures

| Command                                                                                                                                                             | Result                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --silent`                                                                                   | 250/250 suites, 1,945/1,945 tests, 85.328 s.                                                                                     |
| `node node_modules/jest/bin/jest.js --config jest.integration.config.ts --runInBand --silent`                                                                       | 5/5 suites, 42/42 tests.                                                                                                         |
| Focused Jest runs for price display, page-read deadline, pagination and taxonomy                                                                                    | 4 suites, 29/29 tests. The old deadline fixture's raw-price expectation was updated for description-only caching.                |
| `node --test tests/operations/checkout-browser-runner.test.mjs tests/operations/checkout-database-runner.test.mjs tests/operations/ci-parallel-validation.test.mjs` | 73/73. DB modes and browser shard registration verified. CI prepares the pinned PostgREST fixture image before the browser test. |
| `node tests/browser/home-featured-items.mjs`, `node tests/browser/home-clothing.mjs`, `node tests/browser/measurement-trigger-sites.mjs`                            | Passed using the browser fixture and API doubles.                                                                                |
| `node --test --test-name-pattern 'recovers .*saved basket on a deliberate add' src/Modules/Cart/Tests/Features/ManageBasket/basket-state.browser.mjs`               | 8 selected account/guest recovery cases passed.                                                                                  |
| `node node_modules/typescript/bin/tsc --noEmit --incremental false`, scoped ESLint, scoped Prettier, `git diff --check`, `git diff --cached --check`                | Passed.                                                                                                                          |
| Pinned Supabase CLI 2.117 `gen types typescript --db-url <owned-loopback-db> --schema public`                                                                       | Regenerated the public schema type against the migrated fixture. Four new lines describe the catalog RPC.                        |

The older broad `node tests/browser/ux-storefront.mjs` harness was compared against an archive of exact base `849e69c8dac92172672703a9b82e930b76e8291f`. To reproduce, archive `src tests/browser package.json tsconfig.json tailwind.config.ts postcss.config.js` with `git archive` at that exact base. The baseline run expanded those paths into an owned temporary directory under `.superpowers/verification/task5-ux-base-*`, linked the original dependency installation there, and ran the same browser command from the archive. The archive was removed afterwards. The baseline had 16 failing scenario/viewport combinations.

| Baseline viewport   | Failing scenarios                                                                                                                                                                                                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 320                 | canceled native checkout navigation, hard checkout navigation feedback, product can retry unavailable cart after storage, product can retry unavailable cart after session, cart retains last confirmed basket during owner lookup, drawer retains last confirmed basket during owner lookup |
| 320, 768, 1440 each | cart waits for hydration before showing empty, same-turn add is acknowledged once                                                                                                                                                                                                            |
| 1440                | session follows soft navigation after password, session follows soft navigation after otp, session follows soft navigation after challenge, session follows soft navigation after setup                                                                                                      |

The last broad current-tree run still had seven failures, all present at base. They were product recovery after storage, both owner-lookup views and all four auth-handoff cases listed above. The recovery case timed out waiting for an enabled Add control. The owner cases expected the previous owner's basket heading during identity resolution, and the auth cases timed out waiting for their destination headings, including Set up 2FA. The test harness now uses valid ordinary fixture IDs, current-price fixtures, cart-read ownership IDs, validate responses and a guest default session fixture. Owner masking, auth-handoff rules and their production implementations were outside this change. The last default-session fixture adjustment did not receive another broad sweep. Task 8 retains the whole-browser gate triage.

## Changed files

- `.github/workflows/ci.yml`
- `scripts/test-checkout-hardening-db.mjs`
- `src/Modules/Cart/Tests/Features/ManageBasket/basket-state.browser.mjs`
- `src/Modules/Pricing/Source/Features/ResolvePrices/price-summary.ts`
- `src/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices.ts`
- `src/Modules/SpecialtyProducts/Tests/Features/Discovery/discovery.test.ts`
- `src/app/(store)/store/[productId]/page.tsx`
- `src/app/(store)/store/page.tsx`
- `src/app/api/featured-items/route.ts`
- `src/app/api/store/products/route.ts`
- `src/components/home/FeaturedItems.tsx`
- `src/components/search/SearchOverlay.tsx`
- `src/components/store/ProductCard.tsx`
- `src/components/store/ProductDetail.tsx`
- `src/components/store/ProductGrid.tsx`
- `src/lib/validation/storefront.ts`
- `src/repositories/featured-items-repo.ts`
- `src/repositories/product-repo.ts`
- `src/services/storefront-service.ts`
- `src/types/db/database.types.ts`
- `src/types/domain/product.ts`
- `tests/browser/checkout-hardening.mjs`
- `tests/browser/fixtures/checkout-hardening.mjs`
- `tests/browser/home-clothing.mjs`
- `tests/browser/home-featured-items.mjs`
- `tests/browser/measurement-trigger-sites.mjs`
- `tests/browser/ux-storefront.mjs`
- `tests/operations/checkout-browser-runner.test.mjs`
- `tests/operations/checkout-database-runner.test.mjs`
- `tests/unit/initial-route-read-deadlines.test.tsx`
- `tests/unit/product-cache-background.test.ts`
- `tests/unit/store-metadata.test.ts`
- `tests/unit/storefront-pagination.test.ts`
- `tests/unit/storefront-taxonomy-filters.test.ts`
- `src/Modules/Pricing/Source/Features/ResolvePrices/ProductPrice.tsx`
- `src/Modules/Pricing/Source/Features/ResolvePrices/use-live-prices.ts`
- `src/Modules/Pricing/Tests/Features/ResolvePrices/catalog-prices.postgres.test.mjs`
- `src/Modules/Pricing/Tests/Features/ResolvePrices/price-display.test.tsx`
- `src/Modules/Pricing/Tests/Features/ResolvePrices/price-freshness.browser.test.mjs`
- `src/app/api/store/prices/route.ts`
- `supabase/migrations/20261129195657_effective_storefront_prices.sql`

## Paused at user request – Task 5 fix round 1

HEAD `33660445770c4b78e91363e6fb851f47c5af64fb`. Fixes are uncommitted, unstaged and unverified. The earlier green results above apply to that commit only. Fifteen dirty paths: `src/Modules/Pricing/Source/Features/ResolvePrices/resolve-prices.ts`, `src/Modules/Pricing/Source/Features/ResolvePrices/use-live-prices.ts`, `src/Modules/Pricing/Tests/Features/ResolvePrices/catalog-prices.postgres.test.mjs`, `src/Modules/Pricing/Tests/Features/ResolvePrices/price-freshness.browser.test.mjs`, `src/app/(store)/store/[productId]/page.tsx`, `src/app/api/store/prices/route.ts`, `src/components/home/FeaturedItems.tsx`, `src/components/search/SearchOverlay.tsx`, `src/components/store/ProductDetail.tsx`, `src/components/store/ProductGrid.tsx`, `src/types/db/database.types.ts`, `src/types/domain/product.ts`, `supabase/migrations/20261129195657_effective_storefront_prices.sql`, `tests/unit/cart-validate-route.test.ts`, `tests/unit/initial-route-read-deadlines.test.tsx`.

- Base RED: the expanded production Next/Chromium test (`node --test src/Modules/Pricing/Tests/Features/ResolvePrices/price-freshness.browser.test.mjs`) failed all four new scenarios. The warm-detail sellout returned $10 instead of $15, the delayed response re-enabled Add, open search timed out after visibility recovery, and the marked product returned HTTP 200 instead of 503. The matching fresh DB catalog test (`node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/catalog-prices.postgres.test.mjs`) showed anon productIds could still obtain marked-product pricing. Added DB cases exercise both selections and all three granted roles.
- An automatic approval review rejected the proposed new public product-offer function returning exact stock quantities because this could expose sensitive inventory and public authorization for that exposure was not established. The replacement in this worktree publishes only available variant IDs paired with the existing strict PriceBatch. The original storefront detail's allowlist includes numeric stock, but the new offer does not publish quantities.
- Draft work includes the additive visibility/availability SQL in Task 5's migration, generated public DB types from a verified disposable fixture, explicit one-product media type on POST, shared offer parsing, uncached stock eligibility alongside price, client monotonic deadlines with stale-response revalidation, and focus/visibility recovery. ProductDetail's draft validates intended quantity before adding through the existing cart validator when no exact bound was supplied. Its async ownership/feedback path, product/size switching, newly observed price snapshot and repeated-add max-stock behavior still need verification.
- **Next action on resumption:** fix the already-red marked-product case in `src/app/api/cart/validate/route.ts`. Skip marked live lines when collecting public price IDs and when requiring a live price. Preserve accepted prices from independently verified owned holds, shortages and financial/ownership checks. The added Jest test `returns a shortage without requesting public prices for a marked product` returned **503, expected 200** on `node node_modules/jest/bin/jest.js --runInBand --silent --runTestsByPath tests/unit/cart-validate-route.test.ts -t 'returns a shortage without requesting'`. That production guard has not been edited.
- After that guard, run the cart-validate suite, fresh and populated catalog DB cases, the expanded production browser case, and focused TS/ESLint/Prettier and relevant existing suites. Verify actual add quantity/ownership behavior and scheduled outage recovery before committing. The previous seven broad UX base failures remain assigned to Task 8.
- All Task 5 local fixture commands finished. The Docker and local process checks found zero matching live containers/Node processes. There are no owned service/container IDs to transfer. No remediation, verification test or commit ran after the user requested a pause.
