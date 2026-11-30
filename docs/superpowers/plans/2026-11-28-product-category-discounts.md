# Product and Category Discounts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let staff manage automatic product/category percentage sales from inventory and carry the same accepted discount through discovery, cart, checkout, payment inputs, and app receipts.

**Architecture:** A Pricing module owns sale management and a canonical database price evaluator. Request-time price projections sit alongside cached non-price catalog data, and a shared/exclusive transaction guard makes reservation snapshots consistent with concurrent pricing edits. Square continues receiving the accepted net unit amounts.

**Tech Stack:** Existing Next.js 16.3.x / React 19, TypeScript, Supabase/Postgres, Zod, Square SDK, Jest, Node test runner, Playwright; no new production dependency.

**Spec:** [Approved product/category discounts design](../specs/2026-11-28-product-category-discounts-design.md). Read it in full before this plan; the user's document approval was received on November 28, 2026.

## Global Constraints

- Whole-number percentages from 1 through 99; no dollar-off, coupons, stacking, per-size targeting, or new shipping promotions.
- Scheduling uses explicitly labelled America/New_York time, stored as UTC instants. Start is inclusive; end is exclusive.
- For each positive regular unit amount `b` in cents and eligible percentage `p`, calculate the net unit amount as `max(1, floor((b * (100 - p) + 50) / 100))`, using checked integer/numeric arithmetic.
- Round the unit amount once and multiply by quantity; never independently round the extended discounted line a second time.
- Lowest net amount wins. If rounded amounts tie, prefer a product rule over a category rule, then the older sale's creation instant, then stable ID order.
- A rule that saves zero cents is reported as no applied discount: no crossed-out price or sale badge.
- The existing `product_variants.sale_price_cents` remains the stored regular amount for compatibility.
- The ordinary categories are sneakers, clothing, accessories, and electronics. Specialty giveaways remain in their existing free claim flow and are never eligible for these rules.
- A product exclusion affects that category rule only; a separate product rule can still apply.
- Stopping is terminal for that sale; staff create a new sale to run it again.
- Adding to cart does not lock a price. Preserve current price-review, account/guest ownership, stock, fulfillment, address, payment idempotency, recovery, and receipt-authority rules.
- An accepted checkout retains those values through its existing validity and recovery semantics, including the current 15-minute reservation window.
- Continue the current payload approach: net unit cents become `basePriceMoney`, `autoApplyDiscounts` stays false, and existing automatic tax calculation remains enabled.
- Old orders without a discount snapshot display their stored charged prices without invented savings.
- New exposed tables require RLS and explicit least-privilege grants; public results exclude actors, costs, future private sale definitions, and exclusion lists.
- Use additive migrations and generated database types, with no changes to historical migration files or destructive price rewrites.
- Keep the existing staging PR and production tag/migration/readiness gates. No hosted mutation, push, merge, release, or deployment is authorized by writing this plan.
- Preserve `.tmp/` and the unrelated untracked production-reliability plan/spec already in this checkout. Stage task-owned paths explicitly.

## Review Focus

1. A shared cached product remains warm across sale start/end or a base-price change: new responses must still show current prices. Pinned by Task 5's production-Next freshness test.
2. A nominal percentage changes but cents remain equal, or a one-cent item cannot produce a saving: attribution/fingerprints must be deterministic and must not advertise false savings. Pinned by Tasks 1 and 3.
3. A previously accepted checkout resumes after the sale stops while cart validation still sees live catalog prices: preserve accepted order values and ownership. Pinned by Tasks 3 and 4.
4. A discount name contains markup, an Eastern timestamp is ambiguous/nonexistent, or staff retries a committed request after a lost response: escape display values, reject ambiguous scheduling, recover the exact mutation. Pinned by Tasks 2, 6, and 7.
5. A category rule is inserted while a reservation is waiting, or a price writer already holds a product lock: the result must be one consistent snapshot without deadlock or oversell. Pinned by Task 3's independent-connection tests and writer audit.

## File structure and interfaces

New feature files live together; existing routes/repositories remain thin adapters. The paths in each task are the owned edit surface. These contracts are shared across tasks; do not rename a property at a consumer without updating its owner and tests.

| Owner             | Files and responsibility                                                                                                                                                                                                                                       |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Price resolution  | `src/Modules/Pricing/Source/Features/ResolvePrices/price-contract.ts` (Zod/types), `resolve-prices.ts` (database adapter), `price-summary.ts` (aggregate returned amounts), `ProductPrice.tsx` (presentation), `use-live-prices.ts` (batch refresh and timing) |
| Sale management   | `src/Modules/Pricing/Source/Features/ManageSales/sale-contract.ts`, `manage-sales.ts`, `schedule.ts`, `sale-client.ts`, `SaleEditor.tsx`, `SalesPanel.tsx`                                                                                                     |
| Database          | CLI-generated new migrations named `product_category_sale_rules`, `inventory_sale_commands`, `discounted_checkout_snapshots`, `effective_storefront_prices`, and `inventory_sales_activation`; never invent a timestamp or edit an old migration               |
| HTTP              | New `src/app/api/store/prices/route.ts` and `src/app/api/admin/inventory/sales/{route.ts,[saleId]/route.ts,preview/route.ts,mutations/[mutationId]/route.ts}`                                                                                                  |
| Public adapters   | Existing product/storefront repositories, product detail/list/search/featured readers, and renderers in Task 5                                                                                                                                                 |
| Purchase adapters | Existing Cart validation/storage and Checkout quote/reservation code in Tasks 3 and 4                                                                                                                                                                          |
| History adapters  | Existing order status, app receipt, order details, and order-email readers/renderers in Task 7                                                                                                                                                                 |
| Verification      | Feature tests under `src/Modules/Pricing/Tests/Features/`; extend the existing owned local database/browser gates, not a parallel test platform                                                                                                                |

Define in `price-contract.ts`:

```ts
type AppliedSale = { id: string; revision: number; name: string; percentage: number };
type VariantPrice = {
  productId: string;
  variantId: string;
  regularUnitCents: number;
  unitPriceCents: number;
  savingsUnitCents: number;
  appliedSale: AppliedSale | null;
};
type PriceBatch = {
  evaluatedAt: string;
  pricingRevision: string;
  nextChangeAt: string | null;
  prices: VariantPrice[];
};
type PriceSelection = { productIds: string[] } | { variantIds: string[] };
type MerchandiseSummary = {
  regularSubtotalCents: number;
  savingsCents: number;
  subtotalCents: number;
};
```

Use a decimal string for the database-wide bigint `pricingRevision`; never coerce it through a JavaScript number. Per-sale revisions remain checked safe integers. Current-price results have exactly one row per requested eligible variant, no costs; callers reject missing/mismatched rows instead of silently treating them as undiscounted. `appliedSale` is null and regular equals net when there is no cent saving. Stored order snapshots additionally have a schema `version: 1`.

Define in `sale-contract.ts`: `SaleScope = { kind: "product"; productId: string } | { kind: "category"; category: "sneakers" | "clothing" | "accessories" | "electronics" }`; `SaleDraft = { name: string; scope: SaleScope; percentage: number; startsAt: string | null; endsAt: string | null; excludedProductIds: string[] }` (`null` start means database now). Names are trimmed nonempty strings of at most 100 characters. Product rules require an empty exclusions array. Dates crossing HTTP are UTC ISO strings, never browser-local strings. `SaleRecord` adds `id`, `revision`, persisted `startsAt`, `createdAt`, `stoppedAt`, and derived `status`. Staff attribution is only in the authenticated history projection.

Also define `SalePreview = { pricingRevision: string; membershipProductCount: number; purchasableProductCount: number; discountedVariantCount: number; excludedProductCount: number; betterSaleVariantCount: number; page: number; limit: number; total: number; products: { productId: string; name: string; excluded: boolean; before: VariantPrice[]; after: VariantPrice[] }[] }`. `before` is current pricing; `after` includes the draft. `total` counts preview products before pagination. Counts are defined at the requested evaluation instant and explicitly separated in the UI.

Implement `resolvePrices(db, selection: PriceSelection, signal?: AbortSignal): Promise<PriceBatch>` and `summarizeMerchandise(lines: readonly { quantity: number; price: VariantPrice }[]): MerchandiseSummary`. The latter sums authoritative returned amounts with checked integer arithmetic and validates `regular = savings + net`; it does not calculate percentages.

## Execution setup

- [ ] At execution time, use `superpowers:using-git-worktrees` to create or select an isolated branch/worktree containing the approved design and this plan. Recheck status and do not carry unrelated `.tmp` files or reliability documents into task commits.
- [ ] Read applicable `AGENTS.md` and the installed Next.js guides `01-app/01-getting-started/08-caching.md`, `01-app/03-api-reference/04-functions/{connection,revalidateTag,unstable_cache}.md` beneath `node_modules/next/dist/docs/` before product code. Follow the current Supabase and Postgres skills for migrations, privileges, and locking.
- [ ] Discover the installed Supabase CLI with `npx supabase --help` and `npx supabase migration new --help`. Use the existing test-owned loopback database harness for all mutable rehearsals. Do not substitute a developer/staging/production database URL.

## Task 1: Canonical sale storage and current-price resolution

**Files:**

- Create via CLI: `supabase/migrations/<generated>_product_category_sale_rules.sql`.
- Create: `src/Modules/Pricing/Source/Features/ResolvePrices/{price-contract,resolve-prices,price-summary}.ts`.
- Create: `src/Modules/Pricing/Source/Features/ManageSales/sale-contract.ts`.
- Create tests: `src/Modules/Pricing/Tests/Features/ResolvePrices/{pricing.postgres.test.mjs,price-contract.test.ts}`.
- Modify: `src/types/db/database.types.ts`, `scripts/test-checkout-hardening-db.mjs`.

**Interfaces:**

- Consumes the existing single-store owner and visibility policies and `withCheckoutDatabase()` / `seedCatalog()` fixture.
- Produces the contracts above, `resolvePrices`, `summarizeMerchandise`, and a private canonical evaluator `pricing_private.resolve_prices(owner uuid, variant_ids uuid[], observed_at timestamptz) RETURNS jsonb`.
- Produces `public.resolve_current_prices(p_selection jsonb) RETURNS jsonb`, a narrowly privileged current-time, visible-products-only projection callable by `anon`, `authenticated`, and `service_role`. Its private helper accepts the time; public callers cannot supply one or a store ID.

- [ ] **Step 1: Add failing real-Postgres price tests and contract tests.** Use independent fixtures with fixed instants passed only to the private evaluator through the fixture's admin connection. Include these assertions as named cases:

```js
assert.equal(price(20000, 20).unitPriceCents, 16000);
assert.equal(price(25000, 20).unitPriceCents, 20000);
assert.equal(price(101, 50).unitPriceCents, 51);
assert.equal(price(1, 99).appliedSale, null);
assert.equal(bestOf(product30, category20).appliedSale.id, product30.id);
assert.equal(at(start).appliedSale.id, sale.id);
assert.equal(at(end).appliedSale, null);
```

`price`, `bestOf`, and `at` are test fixture adapters that call the actual database evaluator; do not implement pricing math in test helpers. Also assert both tie priorities, zero ordinary/specialty exclusion, newly joined/excluded/moved products, stopped rules, and public denial of private columns/future-time injection. Contract tests reject negative/unsafe amounts and inconsistent savings; summary of two 51-cent units is 102 cents.

- [ ] **Step 2: Run the new tests before implementation.** `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ResolvePrices/pricing.postgres.test.mjs` and `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ResolvePrices/price-contract.test.ts`. Expect assertions to fail because the new pricing objects/module do not exist, rather than an unrelated fixture error.
- [ ] **Step 3: Create the migration using `npx supabase migration new product_category_sale_rules`.** Add private `sale_rules`, `sale_rule_exclusions`, `sale_mutations`, and `pricing_state` tables. Use current store ownership, validated scope/rate/time constraints, stable IDs, per-sale revisions, `(sale_id, product_id)` exclusion uniqueness, and `(actor_id, mutation_id)` idempotency uniqueness. Preserve sale records when a target product is deleted: retain logical target IDs and validate existing eligible targets when commands execute, rather than adding an inventory-delete-blocking foreign key. `pricing_state` starts with sales disabled and a revision. No production sale seed. Add indexed scope/exclusion lookup, a private database evaluator implementing exact spec rules, and the safe public wrapper. Privileged wrappers must use fixed empty search paths, explicit owner/visibility checks, and explicit execute grants; no broad schema/table access. The single-store owner helper is `public._single_store_compat_owner()`, callable internally by privileged SQL, not by clients.
- [ ] **Step 4: Implement the TypeScript contracts and adapters.** `resolvePrices` calls the public projection once per bounded batch, checks identity/amounts, and propagates failure. Public HTTP and direct public RPC limits will be 100 distinct product IDs or 200 distinct variant IDs per request, never both; internal catalog SQL resolves its page in one query. Do not treat disabled sales as a failed query: successful disabled-state reads return current regular prices. Keep rule selection and rounding entirely in SQL.
- [ ] **Step 5: Rehearse migrations and rerun the tests in fresh and populated modes.** Regenerate public database types against the owned fixture using the installed CLI's verified `gen types typescript --db-url <owned-loopback-fixture-url> --schema public` form and capture stdout to `src/types/db/database.types.ts`. Do not use the repo's default `--local` type-generation script unless its workdir is explicitly the owned fixture; otherwise it can select the developer's ordinary local stack. Never generate from a hosted project or print fixture credentials. Add the real-Postgres suite to the existing acceptance runner's four-shard entry list in both modes, preserving deliberate fault checks. Inspect representative price query plans and assert no per-variant HTTP query loop.
- [ ] **Step 6: Commit only this task's migration, module/contracts, tests, runner registration, and generated types.** Message: `feat: add canonical product sale pricing`.

## Task 2: Authorized sale commands, preview, recovery, and Eastern schedules

**Files:**

- Create: `src/Modules/Pricing/Source/Features/ManageSales/{manage-sales,schedule}.ts`.
- Create: `src/app/api/admin/inventory/sales/route.ts`, `src/app/api/admin/inventory/sales/[saleId]/route.ts`, `src/app/api/admin/inventory/sales/preview/route.ts`, `src/app/api/admin/inventory/sales/mutations/[mutationId]/route.ts`.
- Create tests: `src/Modules/Pricing/Tests/Features/ManageSales/{commands.postgres.test.mjs,sale-routes.test.ts,schedule.test.ts}`.
- Create via CLI: `supabase/migrations/<generated>_inventory_sale_commands.sql`; modify generated database types and database runner registration.

**Interfaces:**

- Consumes `SaleDraft`, `SaleRecord`, and canonical price resolution from Task 1.
- Produces `listSales(db, { status, page, limit }): Promise<{ sales: SaleRecord[]; total: number }>`, `previewSale(db, draft, { page, limit }): Promise<SalePreview>`, `saveSale(db, { mutationId, actorId, saleId?: string, expectedRevision?: number, expectedPricingRevision: string, draft }): Promise<SaleRecord>`, `stopSale(db, { mutationId, actorId, saleId, expectedRevision }): Promise<SaleRecord>`, and `readSaleMutation(db, { mutationId, actorId }): Promise<SaleRecord | null>`.
- `SalePreview` returns pricing revision, membership/purchasable/saving variant counts, excluded/better-sale counts, and a paginated before/after product projection; no claim that preview locks prices.
- Produces `parseEasternSchedule(local: string): { ok: true; iso: string } | { ok: false; reason: "invalid" | "nonexistent" | "ambiguous" }`.

- [ ] **Step 1: Write failing command, HTTP, and scheduling tests.** Assert double submission returns the original result, changed payload reuse conflicts, stale revisions preserve the first editor's update, stopped sales cannot restart, invalid product/specialty scopes fail, unauthenticated/non-admin/MFA-deficient requests cannot mutate, and a preview/save pricing revision mismatch returns 409 requiring refreshed preview. Assert category counts ignore inventory search/page/condition filters. Scheduling cases include `2026-03-08T02:30` -> nonexistent, `2026-11-01T01:30` -> ambiguous, and `2026-11-28T12:00` -> `2026-11-28T17:00:00.000Z`. Names containing `<script>` are stored as text, never executable markup.
- [ ] **Step 2: Run the new failing tests.** Use `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Pricing/Tests/Features/ManageSales/commands.postgres.test.mjs` and the Jest command from Task 1 with the two new `.test.ts` paths. Expect missing command/route behavior failures.
- [ ] **Step 3: Add the command migration and implement `manage-sales.ts`.** Private SQL applies each write, mutation result, revision increment, and audit attribution atomically. Preview overlays the proposed rule without persisting it and uses the canonical winner calculation. Recover the mutation result before performing revision checks on a replay; compare the canonical original payload hash so the same mutation cannot change meaning. Bound pages to 100 and enforce strict payload schemas.
- [ ] **Step 4: Implement routes and scheduling conversion.** Every admin route calls `requireAdminApi()` and uses its verified actor ID with a service-role client for narrowly granted SQL commands; no actor/store trust from JSON. GET lists/history; POST creates; PATCH updates or stops using an explicit discriminated action; POST preview is read-only; GET mutation recovery is actor-scoped. Use no-store responses and existing deadline/error/request-ID patterns. Convert Eastern wall times with installed `@date-fns/tz`/Intl facilities, round-trip candidate instants, and reject zero/multiple matches; do not add a date dependency or let the host timezone decide.
- [ ] **Step 5: Run the tests to green, including both database fixture modes.** Inspect privileges through anon/authenticated/service-role connections, not only HTTP mocks. Register the database suite with acceptance shards and regenerate types for the new public RPCs.
- [ ] **Step 6: Commit task-owned paths.** Message: `feat: add inventory sale management commands`.

## Task 3: Atomic discounted checkout snapshots and backward compatibility

**Files:**

- Create via CLI: `supabase/migrations/<generated>_discounted_checkout_snapshots.sql`.
- Modify: `src/Modules/Checkout/Source/Features/Preparation/{reservation-repository,prepare-checkout,read-original-hold}.ts`, `src/repositories/{checkout-reservation-repo,product-repo}.ts`, `src/lib/checkout/{checkout-cart-resolver,checkout-quote-fingerprint,checkout-request,checkout-quote,checkout-quote-dependencies,prepare-checkout-dependencies}.ts`.
- Modify: `src/lib/square/checkout-order-payload.ts` only as needed for accepted-price contract checks; its pricing mode stays unchanged.
- Create tests: `src/Modules/Pricing/Tests/Features/ResolvePrices/discount-reservations.postgres.test.mjs`.
- Extend tests: `tests/unit/{checkout-cart-resolver,checkout-quote,checkout-quote-fingerprint,prepare-checkout,checkout-reservation-repo,square-checkout-order-payload}.test.ts` and existing checkout reservation/expiry suites.
- Modify: generated database types and database acceptance registration.

**Interfaces:**

- Consumes `VariantPrice`, `PriceBatch`, `MerchandiseSummary`, and the evaluator from Task 1.
- Extend `CheckoutReservationItem` with `pricing: (VariantPrice & { version: 1 }) | null`; old orders parse as null without consulting current catalog prices. `unitPriceCents` and `lineTotalCents` remain net financial amounts.
- Extend resolved checkout cart/quote responses with `merchandise: MerchandiseSummary` and authoritative line pricing. Both preliminary and exact responses include the same merchandise breakdown; `CheckoutTotals.subtotalCents` stays net.
- Produces `public.reserve_checkout_inventory_v3(r jsonb) RETURNS jsonb` with existing allocation/error outcomes and version 3 request payloads. The new request's pricing fields are evidence to compare, never authority to choose a price. Existing v2 requests/orders retain compatible recovery.

- [ ] **Step 1: Add failing real-transaction tests.** Seed 20%-off $200 merchandise, assert accepted net $160 with a stored $40 saving, and assert subsequent rule stop/base edit cannot rewrite it. Quote before a category rule is inserted, block reservation with an independent connection, insert the rule, unblock, and require changed-preparation rather than a stale charge. Cover sale update/stop, exclusion/category/base-price changes, end crossed while waiting, equal-net/different-sale revision, forged IDs/rates, and rollback leaving no partial snapshot/hold. Assert two unrelated reservations can simultaneously hold the shared pricing guard, and same-variant competition preserves current allocation. Reuse accepted v2 orders with no snapshots and expire/requote them correctly.
- [ ] **Step 2: Add failing adapter/provider tests, then run all targeted tests.** Assert the fingerprint changes with regular/net/savings/applied-sale revision but not arbitrary batch timing or an unrelated sale's global revision; otherwise unrelated edits would invalidate every cart. Assert `(unitPriceCents: 51, quantity: 2)` sends Square unit 51 and net subtotal 102, no `discounts`/`appliedDiscounts`, and `autoApplyDiscounts: false`. Run the new DB suite with the owned runner and listed Jest files; expect new snapshot/discount assertions to fail.
- [ ] **Step 3: Add snapshot storage and the transaction guard.** Store nullable immutable `pricing_snapshot` JSONB on `order_items`, with schema/amount constraints and existing net fields checked for agreement. Add explicit safe-column read grants for authorized order readers while preserving existing row policies and cost restrictions. Add a private transaction advisory key from the current owner and a dedicated pricing namespace. Reservations take its shared form before product locks; price/category/rule/exclusion writes take its exclusive form before any product/variant locks. Keep the existing idempotency/order/attempt/product/variant/hold ordering. BEFORE STATEMENT triggers cover INSERT/DELETE and UPDATE OF regular-price/category columns so raw staff/import writes cannot bypass the guard; stock-only decrements/restores must not take or upgrade it. Increment pricing revision under the write guard. Audit existing SQL writers that pre-lock rows and acquire the guard at their entry before those row locks. A row trigger after tuple locking is insufficient.
- [ ] **Step 4: Implement v3 reservation using the existing guarded allocation as its basis.** Evaluate current prices once after waits, compare the per-line pricing snapshot/quantities and existing totals inputs, persist snapshots with allocation, and reuse accepted snapshots on recovery. Protect existing v2 entry points: allow existing accepted-order reuse, but reject new v2 preparations while sales activation is enabled so an old app cannot charge full prices during a sale. Maintain its disabled-state behavior. No provider call runs inside this transaction. Keep the original 15-minute hold and payment ledger semantics. Register/rerun the old reservation, expiry, and trusted-order-mutation suites in both modes.
- [ ] **Step 5: Integrate the new price projection into checkout.** `resolveCheckoutCart` resolves catalog and canonical prices in batches, verifies matching product/variant IDs, and fills net amounts plus snapshots; dependency factories inject the Pricing module adapter. Quote and prepare fingerprint the same per-line evidence, and calculate Square taxes using that net body. Update strict parsers and `findByIdempotencyKey` item projections so an existing order carries its stored snapshot. Distinguish missing trusted pricing from catalog absence. Do not re-resolve a reserved order against an expired promotion.
- [ ] **Step 6: Run targeted tests to green in fresh/populated fixtures and inspect lock waits.** Require explicit successful race assertions; process exit without tests, skipped scenarios, or a mocked repository does not pass this task. Regenerate types, register the suite, and commit task-owned paths with message `feat: reserve checkout with immutable discount prices`.

## Task 4: Cart contracts and checkout savings presentation

**Files:**

- Modify: `src/Modules/Cart/Source/Contracts/Basket.ts`, `src/Modules/Cart/Source/Features/ValidateBasket/{validation-contract,reconcile-validation,own-hold}.ts`, `src/Modules/Cart/Source/Features/ManageBasket/{CartProvider.tsx,cart-storage.ts}`, `src/app/api/cart/validate/route.ts`.
- Modify: `src/components/{cart/CartDrawer.tsx,checkout/CheckoutOrderSummary.tsx,checkout/CheckoutClient.tsx}`.
- Create/extend tests: `src/Modules/Pricing/Tests/Features/ResolvePrices/discount-cart.test.ts`, `tests/unit/{cart-validate-route.test.ts,checkout-order-summary.test.tsx,checkout-client.test.tsx}`, and `src/Modules/Cart/Tests/Features/ValidateBasket/validation-contract.test.ts`.

**Interfaces:**

- Consumes Task 3's quoted merchandise/line pricing. Extend cart facts with optional `pricing: VariantPrice` for saved-cart backward compatibility; server validation always refreshes authoritative live facts. `priceCents` remains the net amount.
- Authorized own-hold facts gain the stored line snapshot as well as quantity/recovery, and remain scoped to that order. Neither public callers nor another shopper can retrieve them.

- [ ] **Step 1: Add failing cart and summary tests.** Old persisted carts decode without pricing and acquire it on validation. Stopping a sale changes a normal cart from 16000 to 20000 and sets existing `previousPriceCents`/review state. An authorized reserved order remains at its stored 16000 after the same stop; another owner cannot obtain those facts. Regular subtotal 40000 minus savings 8000 gives net 32000; shipping 1500 and tax 2240 produce total 35740 with only one savings subtraction. Unknown/malformed/missing pricing must not make checkout payable.
- [ ] **Step 2: Run targeted Jest tests and confirm those new assertions fail.** Use `--runInBand --runTestsByPath` for the five paths listed above; preserve the existing cart-identity/availability tests.
- [ ] **Step 3: Carry pricing through validation/reconciliation/storage.** Ensure `sameFacts`, strict response parsing, and saved-row equality include snapshots deterministically, without advancing revisions on every timestamp refresh. Owned active holds use their stored snapshot; ordinary baskets use live prices. Do not use `previousPriceCents` as the regular compare-at amount: it describes an earlier observation and may itself be a sale price.
- [ ] **Step 4: Render cart/checkout savings from accepted facts.** Keep the existing checkout layout and accessibility behavior. Use regular/savings/net rows with precise labels, per-line selected-size prices, and existing pending/error states. An exact quote, rather than local aggregation of stale basket facts, controls payment readiness; preliminary quotes retain unknown tax. Reuse existing review and loader/payment recovery controls.
- [ ] **Step 5: Rerun targeted Jest and existing cart/browser regression cases; commit task-owned paths.** Message: `feat: show and reconcile cart discount savings`.

## Task 5: Live effective catalog queries, discovery prices, and timing

**Files:**

- Create via CLI: `supabase/migrations/<generated>_effective_storefront_prices.sql`.
- Create: `src/Modules/Pricing/Source/Features/ResolvePrices/{ProductPrice.tsx,use-live-prices.ts}` and `src/app/api/store/prices/route.ts`.
- Modify: `src/repositories/product-repo.ts`, `src/services/storefront-service.ts`, `src/types/domain/product.ts`, `src/lib/validation/storefront.ts`.
- Modify: `src/components/store/{ProductCard.tsx,ProductDetail.tsx,ProductGrid.tsx}`, `src/components/search/SearchOverlay.tsx`, `src/components/home/FeaturedItems.tsx`.
- Modify: `src/app/(store)/store/{page.tsx,[productId]/page.tsx}`, `src/app/api/store/products/route.ts`, `src/app/api/featured-items/route.ts`. Search already reads `/api/store/products`; home clothing uses that endpoint, and curated featured items use `/api/featured-items`. Preserve that endpoint's visibility/redaction rules while replacing its cached raw `minPrice` projection with current pricing and no-stale price headers.
- Create tests: `src/Modules/Pricing/Tests/Features/ResolvePrices/{catalog-prices.postgres.test.mjs,price-display.test.tsx,price-freshness.browser.test.mjs}`; modify generated types and test-gate registrations.

**Interfaces:**

- Consumes `resolvePrices`/`PriceBatch` and per-variant prices. `StorefrontProduct` gains a distinct nullable/available pricing projection; the raw database column continues meaning regular price.
- Produces `ProductPrice({ price: VariantPrice; from?: boolean }): ReactNode` and `useLivePrices(selection: PriceSelection, initial: PriceBatch): { state: "ready" | "refreshing" | "unavailable"; batch: PriceBatch; retry(): void }`.
- Public POST `/api/store/prices` validates exactly one bounded selection, returns current public `PriceBatch`, no-store, and propagates price unavailability rather than no-sale fallback.

- [ ] **Step 1: Write failing query/display/timing tests.** Across more than one product page, a regular $250 item at 40% off must sort before an undiscounted $180 item and match a $140-$160 price filter. Sold-out/unmatched sizes do not lower a qualifying listing's “From” price. Pair the regular and effective amounts of the same winning minimum variant. Search/featured/product metadata use the same amount. Warm cached product details before sale start; after start/end/base-price edit, issue new requests and require current prices even while descriptive details stay cached. A mounted page refetches at its next change and on visibility; failed refresh prevents a stale-price purchase.
- [ ] **Step 2: Run new DB/Jest/browser cases to demonstrate failure.** Use the owned DB runner for `catalog-prices.postgres.test.mjs`, Jest for `price-display.test.tsx`, and `node --test src/Modules/Pricing/Tests/Features/ResolvePrices/price-freshness.browser.test.mjs`. Build the browser regression on the real installed Next runtime and owned fixture; do not mock Next's cache to claim boundary correctness.
- [ ] **Step 3: Implement the canonical effective catalog query before pagination.** Add a public safe `list_effectively_priced_products(p_filters jsonb) RETURNS jsonb` projection using the canonical evaluator and one database instant. Preserve current search, brand/model, category, size, condition, live/stock/archive rules, counts, pagination recovery, and response redaction. Apply range filters and price ordering in SQL before counts/limits; stable tie is product ID. Both price directions use the spec's minimum qualifying effective variant price. Keep inventory/export/reconciliation reads as regular inventory data unless explicitly projecting a separate effective amount. Inspect actual plans for normal, search, filtered, and price-sorted queries.
- [ ] **Step 4: Add live pricing to SSR/API and presentation.** Reuse cached product details only for non-price data. Overlay uncached current pricing outside `getCachedProduct` and any page/CDN stale cache; share it request-locally between metadata and page. Replace raw-price display consumers with `ProductPrice`/current projections, and preserve availability plus error states. New request failures must not display a fabricated full price or wrong 404. Ensure StorefrontService's explicit public key allowlist retains the new safe projection while still stripping costs.
- [ ] **Step 5: Implement batch refresh and the public price route.** Coalesce one batch per view/selection rather than one query/timer per card; schedule from the returned database time-to-boundary, not the browser's assumed timezone. Use abort/generation ownership so an old request cannot overwrite a newly selected product or size. Refresh on visible tab activation. While boundary refresh is pending/failed, show an updating/retry state and require fresh validation before add/payment; manual staff edits need no live broadcast. After staff mutations, use documented immediate expiry only for remaining cached price-dependent results; `revalidateTag(..., "max")` alone is insufficient.
- [ ] **Step 6: Run tests to green, register suites, regenerate types, and commit task-owned paths.** Message: `feat: show current sale prices across storefront discovery`.

## Task 6: Inventory discount editor, preview, and management

**Files:**

- Create: `src/Modules/Pricing/Source/Features/ManageSales/{sale-client.ts,SaleEditor.tsx,SalesPanel.tsx}`.
- Modify: `src/app/admin/inventory/{page.tsx,actions.ts,client.tsx}`, `src/components/inventory/ProductForm.tsx`.
- Create tests: `src/Modules/Pricing/Tests/Features/ManageSales/{sale-editor.test.tsx,inventory-sales.browser.test.mjs}`.
- Extend tests: `tests/unit/product-form-cost.test.tsx` for the regular-price label and unchanged inventory write semantics.

**Interfaces:**

- Consumes Task 2's routes/contracts, `parseEasternSchedule`, and Task 5's price presentation.
- Produces `SaleEditor({ scope: SaleScope; sale?: SaleRecord; invoker: HTMLElement | null; onClose(): void; onSaved(sale: SaleRecord): void }): ReactNode` and `SalesPanel({ onChanged(): void }): ReactNode`.
- Define `ClientSaleCommand` as a discriminated union: save carries `kind: "save"`, `mutationId`, optional `saleId`/`expectedRevision`, `expectedPricingRevision`, and `draft`; stop carries `kind: "stop"`, `mutationId`, `saleId`, and `expectedRevision`. Client functions `submitSale(command: ClientSaleCommand, signal?: AbortSignal): Promise<SaleRecord>` and `recoverSaleMutation(mutationId: string, signal?: AbortSignal): Promise<SaleRecord | null>` share strict response validation, existing bounded request handling, and one persisted mutation identity across uncertain retries. Actor identity is added only by the verified server route.

- [ ] **Step 1: Add failing editor/browser cases.** Product action fixes that product's scope and shows every size; category action requires explicit category and ignores current search/condition/page restrictions. Show membership/purchasable/actual-saving counts separately, better-existing-sale explanations, exclusions, and current revisions. A lost save response followed by retry recovers the existing sale. Verify keyboard focus/return, labelled timezone/errors, 390px mobile layout, active/scheduled edit/stop/history, and an overlap where stopping a product sale reveals the remaining category sale. Markup in sale names renders as text.
- [ ] **Step 2: Run the new Jest/browser cases to confirm missing UI behavior fails.** `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ManageSales/sale-editor.test.tsx` and `node --test src/Modules/Pricing/Tests/Features/ManageSales/inventory-sales.browser.test.mjs`.
- [ ] **Step 3: Implement the shared editor and client mutation owner.** Reuse `ModalPortal`, `ActionButton`, `useAsyncAction`, and existing admin feedback. Preview explicitly before save, refresh on 409, preserve drafts on errors, and recover unknown outcomes through the mutation endpoint. Category exclusions are paginated product search/selection within that category; not an unbounded select. Hide/disable specialty and archived product actions without weakening server checks.
- [ ] **Step 4: Wire inventory actions and sales management.** Add “Discount” to ordinary product rows and “Discount category” at page level; prefill a selected ordinary category but still show the explicit scope. Place active/scheduled first, expose ended/stopped history and exclusions, display whether the current winning rule is product/category, and refresh inventory after writes. Change the existing product form's “Sale Price ($)” label to “Regular price ($)” and show its current derived price while editing a product with an active sale; saving still writes the regular column only. Do not add a new route/sidebar category.
- [ ] **Step 5: Run tests to green and the existing inventory/product-form tests, then commit task-owned paths.** Message: `feat: manage product and category sales from inventory`.

## Task 7: Historical order, receipt, and email savings

**Files:**

- Create: `src/Modules/Pricing/Source/Features/ResolvePrices/order-pricing.ts` and tests `src/Modules/Pricing/Tests/Features/ResolvePrices/order-pricing.test.ts`.
- Modify: `src/repositories/orders-repo.ts`, `src/services/{orders-service,order-email-service}.ts`, `src/types/domain/{checkout,email}.ts`.
- Modify: `src/Modules/Checkout/Source/Features/Outcomes/CheckoutOutcome.tsx`, `src/components/orders/OrderStatusView.tsx`, `src/components/admin/orders/OrderItemDetailsModal.tsx`, `src/app/admin/transactions/[orderId]/page.tsx`.
- Modify: `src/lib/email/orders/{confirmation,reseller-order-placed}.ts` and `utils.ts` only where the existing shared item renderer needs the new projection.
- Extend tests: `tests/unit/{orders-repo,order-email-audit,orders-status-purchase-snapshot}.test.ts`; `tests/browser/ux-receipt-authority.mjs`.

**Interfaces:**

- Consumes immutable Task 3 line snapshots; never resolves current sale rules for history.
- Produces `readOrderPricing(lines: readonly { quantity: number; unitPriceCents: number; pricing: unknown }[]): { merchandise: MerchandiseSummary; lines: VariantPrice[] } | null`. Null means legacy/no complete trustworthy discount breakdown: show original charged net values without invented savings. A corrupt present snapshot is a real data error and is not silently treated as legacy.
- Add an optional authorized `pricing` breakdown to `OrderStatusResponse` and email item/input types; keep purchased-item identity and financial-evidence contracts unchanged.

- [ ] **Step 1: Write failing history tests.** An accepted $200 -> $160 line still shows $40 saved after its sale is renamed/stopped or product deleted; legacy orders show only stored charged prices. Mixed legacy/snapshot lines do not produce a false gross-order total. Assert receipt confirmation still requires existing payment evidence, another shopper cannot read pricing, and total/refund/analytics inputs remain net. Sale names containing `<b>` are escaped in HTML and intact text in plain-text emails.
- [ ] **Step 2: Run the new module test and listed existing Jest suites; confirm new assertions fail.** Include a browser receipt regression proving savings do not change confirmation status or basket consumption.
- [ ] **Step 3: Add safe snapshot reads and rendering.** Extend `safeLineFields` and authorized order reads with snapshot fields; carry them through order status, admin detail, customer app receipts, and confirmation/reseller emails. Aggregate checked integer cents before adapting to the existing email dollar format. Display regular-minus-savings exactly once, with per-line breakdown where available. Do not load raw unit costs into customer responses or use live variant prices as historical regular prices.
- [ ] **Step 4: Verify legacy/mixed/corrupt paths, confirmation evidence, escaping, and net accounting.** Leave Square-generated receipts in the existing net-price representation. Keep refund algorithms and analytics monetary sources unchanged, adding compatibility assertions rather than redesigning them.
- [ ] **Step 5: Commit task-owned paths.** Message: `feat: retain sale savings on order receipts and emails`.

## Task 8: Complete-flow qualification, activation, and delivery evidence

**Files:**

- Create: `src/Modules/Pricing/Tests/Features/ResolvePrices/discount-flow.browser.test.mjs`.
- Create: `docs/operations/product-category-discounts-verification.md`.
- Modify: `scripts/test-checkout-hardening-db.mjs`, `tests/browser/checkout-hardening.mjs`, fixture adapters under `tests/browser/fixtures/` only as required, and `tests/operations/checkout-validation-scope.test.mjs` if adding assertions that new Pricing paths retain full gating.
- Final new migration if needed: CLI-generated `inventory_sales_activation.sql` for the restricted activation function, not an automatically enabled production state.

**Interfaces:**

- Consumes all previous task interfaces and existing owned database/browser fixture allocation.
- Produces a service-role-only `public.set_inventory_sales_enabled(p_enabled boolean, p_expected_revision bigint) RETURNS jsonb`, taking the exclusive pricing guard, incrementing revision, and refusing stale config writes. This is a deployment/operator operation, not a customer API. Initial state remains disabled.
- Produces a verification record separating mocked, real local Postgres, actual Next/browser, CI, and hosted Square sandbox/staging evidence.

- [ ] **Step 1: Write and run the failing complete-flow test.** Through the actual admin UI create a category sale with an exclusion, confirm store/search/product/cart/checkout agree, prepare an order, stop the sale, confirm the reserved order's accepted prices survive, then expire it and require a new quote/review. Repeat product override and scheduled-boundary cases at desktop/mobile sizes. Own all rows/services through the existing fixture; provider stubs are explicitly labelled as such. Include denied staff mutations and lost-response recovery.
- [ ] **Step 2: Integrate browser/database gates and the activation control.** Register all new real-DB suites in fresh/populated mode and feature browser suites in the existing four-shard checks; keep the deliberate broken-stock/basket controls. Assert new Pricing module paths still request full database+Chromium checks through `scripts/checkout-validation-scope.mjs`; its existing default already does so, so do not weaken scope to make CI faster. Enable sales only within owned test setup for these tests.
- [ ] **Step 3: Run final automated verification.** Commands and pass conditions:

| Command                                        | Required result                                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `npm run format:check`                         | All tracked task files conform; do not rewrite unrelated `.tmp` artifacts                  |
| `npm run lint`                                 | No new errors; explain any pre-existing diagnostics separately                             |
| `npm run typecheck`                            | Exit 0                                                                                     |
| `npm run test:jest:unit -- --runInBand`        | Existing and new unit suites pass                                                          |
| `npm run test:jest:integration -- --runInBand` | Integration suites pass                                                                    |
| `npm run test:checkout:db`                     | Real owned fresh/populated acceptance suites and fault controls pass                       |
| `npm run test:checkout:browser`                | Existing and new browser checks pass                                                       |
| `npm run build`                                | Locked Next.js production build succeeds with the project's configured Doppler environment |
| `git diff --check`                             | No whitespace errors                                                                       |

Run each command as its own observed command; do not hide exit codes behind a shell pipeline. Use the repository's documented diagnostic-directory ignores if unrelated local artifacts affect whole-tree lint/format. Run the real-Next pricing cache regression against a production build as well as UI fixtures. Once these pass, repeat only when a change or unresolved failure justifies it.

- [ ] **Step 4: Qualify provider integration without conflating evidence.** In an explicitly authorized staging/Square sandbox environment, verify one shipping and one pickup purchase using discounted multi-quantity lines, exact calculate/create net/tax/total agreement, a supported wallet/provider return, and accepted-order recovery after sale stop. Record order/source/deployment identifiers and safe amounts only. Without suitable authorization/credentials, leave those rows explicitly pending; local mocks cannot close them, and no production purchase is implied.
- [ ] **Step 5: Complete the release checklist.** Migrate before app activation; verify both old orders and no-sale behavior, deploy through existing gates only when separately authorized, confirm all consumers are present, and then enable sales with the restricted operation. Do not seed a real sale automatically. Disabling sales affects new quotes and preserves accepted snapshots; an old-app rollback requires sales disabled and known snapshot-compatible reads. Write exact recovery and rollout evidence in the operation note.
- [ ] **Step 6: Commit only final gate/fixture/evidence files.** Message: `test: qualify product and category discount flows`. Obtain the selected execution method's required reviews. Report local tests, CI, staging, provider checks, and remaining gates separately; a created PR is not proof of deployment.

## Plan self-review

- Spec coverage: accepted rules and rounding -> Tasks 1-2; concurrency and payment snapshots -> Task 3; cart/checkout -> Task 4; discovery/filter/sort/freshness -> Task 5; staff UI -> Task 6; historical reads/receipts/emails -> Task 7; compatibility, gates, sandbox evidence -> Task 8.
- Step scan: migrations are created by named CLI commands; each code-producing task has exact owned files, interface contracts, failing assertions, observed verification, and a scoped commit.
- Type consistency: `unitPriceCents` always means net, `regularUnitCents` means original, and `savingsUnitCents` is their difference. `subtotalCents` remains net; only `regularSubtotalCents` is gross. Global bigint revisions remain strings across HTTP/TypeScript.
- Review Focus: all five listed cases are attached to an owning task's failing tests. No independent reviewer is dispatched for writing this plan; this is the skill's required self-review.
- Proportion: the plan specifies contracts, transaction strategy, task boundaries, and acceptance assertions; function bodies and broad unrelated refactors are left out. No product code was written while planning.

## Execution choice

No execution method has yet been selected. Recommend **subagent-driven** execution: the price evaluator, reservation transaction, public projections, and receipts have dependent contracts, and an independent review at each completed task is useful before another consumer relies on it. Native execution remains available with a whole-branch review at the end. The user reviews this plan and chooses before implementation begins.
