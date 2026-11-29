# Product and category discounts

Date: 2026-11-28
Status: approved by the user on 2026-11-28. The implementation plan is [product/category discounts](../plans/2026-11-28-product-category-discounts.md); execution method and plan review are still pending.

Builder check: a fresh reviewer reported no important unanswered questions for planning. The user's document approval includes the coordinator calls below.

## Intent and scope

Staff need to put individual products or a whole category on sale from admin inventory. Shoppers must see the discount while browsing, selecting a size, and checking out, and receive the same accepted merchandise price when paying. Preserve regular prices so stopping a sale does not require restoring inventory prices.

This is a project spanning pricing, inventory administration, storefront discovery, cart validation, reservation validation, payment inputs, and order presentation. It uses the existing Next.js, Supabase/Postgres, and Square stack. No new provider or pricing service is needed.

### Decisions accepted in the conversation

- Use reusable automatic sale rules, rather than overwriting prices across a category.
- Begin with percentage discounts, applied to an individual product or an ordinary product category. A product rule applies to all its sizes, using each variant's own regular price.
- Category rules follow current category membership, including newly added products, and support excluding individual products.
- Apply the single eligible discount giving each item its lowest price. Discounts do not stack.
- Allow immediate or scheduled starts, an optional end, and manual stopping.
- Carry regular price, effective price, and savings through store listings, product pages, cart, and checkout.
- Recheck current pricing before reserving checkout, then honor the accepted price through that checkout's existing validity window. Retain discount details on the order for receipts.

### Coordinator calls for this design

These fill in implementation details; they were not separately selected by the user. Approval of this document accepts them too.

- Whole-number percentages from 1 through 99; calculate a final unit price in integer cents with the rounding rule below.
- Scheduling uses explicitly labelled America/New_York time, stored as UTC instants. Start is inclusive; end is exclusive.
- Use a database pricing evaluator as the canonical calculation for public reads and atomic reservation validation. Clients format returned amounts; they do not decide eligibility or pricing.
- Keep the existing inventory price column as the regular price during this change; do not rename it or rewrite its values.
- Keep sending Square the discounted net unit price, with automatic Square discounts disabled. App-owned order/receipt views show savings from stored snapshots.
- Keep administration on the inventory page, using a shared discount editor and a sale-management section, rather than adding an unrelated admin area.
- Retain stopped/ended sale history and change attribution. Do not hard-delete sale records used by orders.

## Approaches

| Approach considered                                                                | Benefits                                                                                         | Tradeoffs                                                                                                              | Outcome              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | -------------------- |
| Store regular and sale prices on each variant; bulk-set sale prices for a category | Direct per-size control and a smaller initial pricing model                                      | A category sale becomes a snapshot; future members, stopping, scheduling, and overlapping edits need extra bookkeeping | Not selected         |
| Store reusable product/category percentage sale rules and resolve current prices   | Keeps regular prices; naturally handles category membership, scheduling, exclusions, and overlap | Every price-consuming path, including database reservation checks, must use the same calculation                       | Selected by the user |

The selected approach fits a store with differently priced sizes and repeatable category sales. Research and the official Shopify, WooCommerce, and Square sources are in [the research note](../../research/2026-11-28-product-category-discounts.md). Platform behavior is evidence, not a requirement to reproduce each platform's design.

## Goals, non-goals, and failure conditions

Deliver staff-controlled automatic sales with clear scope, reversible activation, consistent visible prices, and trustworthy order records. The ordinary categories are sneakers, clothing, accessories, and electronics. Specialty giveaways remain in their existing free claim flow and are never eligible for these rules.

This version does not add discount codes, dollar-off discounts, fixed final prices, per-size targeting, buy-one-get-one offers, quantity thresholds, customer segments, shipping discounts, POS synchronization, or a discount analytics dashboard. It does not redesign checkout, change stock reservations, change payment recovery rules, or change deployment gates.

Failures include replacing the regular price when applying a sale, stacking discounts unintentionally, advertising a lower price than checkout accepts without a visible review, charging a discount twice, charging against stale browser data, leaking unit costs or private staff data, silently repricing an existing accepted checkout, or altering historical orders when a sale changes.

## Pricing rules

### Eligibility and lifecycle

A sale has a bounded staff-facing name, one scope (a product ID or one ordinary category), a percentage, a start instant, an optional end instant, a revision, and creation/change attribution. Category sales additionally have a set of excluded product IDs. A product exclusion affects that category rule only; a separate product rule can still apply.

Creation with “start now” uses database time. A scheduled start must be a valid future instant. An end, when supplied, must follow the start. The effective states are scheduled, active, ended, and stopped. Scheduled/active rules may be edited with optimistic revision checking. Stopping is terminal for that sale; staff create a new sale to run it again. An ended/stopped rule remains readable in history. Name/rate/scope/schedule/exclusion changes are revisioned and attributed.

A category sale covers current members across inventory pages, not the currently displayed page or additional search/condition filters. A new or recategorized product participates when its current category matches and it is not excluded. Moving it out removes that category rule. An excluded product that leaves and later returns is still excluded. An archived, unpublished, or out-of-stock product does not become purchasable because of a sale; normal visibility and stock rules still govern. Restocking a qualifying product restores its current sale price while the rule remains active.

### Amounts, overlap, and rounding

For each positive regular unit amount `b` in cents and eligible percentage `p`, calculate the net unit amount as `max(1, floor((b * (100 - p) + 50) / 100))`, using checked integer/numeric arithmetic. Savings are `b - net`. Round the unit amount once and multiply by quantity; never independently round the extended discounted line a second time. For example, $1.01 at 50% becomes $0.51 per unit; two units cost $1.02 before tax/shipping. Existing zero-price ordinary variants do not acquire a discount, and this change does not introduce an all-free checkout.

Evaluate every eligible rule against the regular amount, never against another discounted amount. Lowest net amount wins. If rounded amounts tie, prefer a product rule over a category rule, then the older sale's creation instant, then stable ID order. A rule that saves zero cents is reported as no applied discount: no crossed-out price or sale badge. This keeps tiny-price rounding from advertising nonexistent savings.

The result for each variant contains its ID, regular unit cents, net unit cents, savings per unit, and nullable applied-sale snapshot (ID, revision, name, percentage). A batch result also contains the database evaluation instant, the relevant pricing revision, and the next scheduled change affecting its variants. The public result excludes actor identity, unit costs, future private sale definitions, and exclusion lists.

### Regular-price edits

The existing `product_variants.sale_price_cents` remains the stored regular amount for compatibility. Change its staff label from “Sale Price” to “Regular price.” A separate typed pricing projection provides explicit regular/effective/savings fields. Do not overload that stored column with computed sale amounts or keep two independently editable regular-price sources.

Editing a regular price while a sale is active changes subsequent live calculations and previews. It cannot rewrite a previously accepted order. The editor shows that an active sale also affects the resulting selling price. Existing products and orders are not retrospectively described as discounted during migration.

## Staff experience

Use the existing inventory layout, visual style, mutation feedback, and responsive dialog patterns. A product row offers “Discount”; opening it fixes the scope to that product and shows all its sizes' regular/effective prices. A page-level “Discount category” action explicitly chooses a category; selecting a category filter may prefill it, but search text, condition, pagination, and archive filters do not silently narrow a whole-category sale.

The shared editor collects name, percentage, start now or a scheduled date/time, optional end, and product exclusions for a category. Label the scheduling timezone. Preview against the latest catalog and existing rules: affected product/variant counts, representative before/after amounts, exclusions, and products where a better sale already wins. Counts distinguish category membership from currently purchasable inventory and from variants actually receiving a saving. Staff can inspect affected products through paginated results rather than loading a category unboundedly. Preview is advisory; saving validates again and returns the current rule/revision, with a visible refresh message if the preview became outdated.

An inventory sale-management section lists active/scheduled sales first and exposes edit, inspect exclusions, and stop. Ended/stopped history remains accessible. Rows show the current effective price and identify whether the winning sale comes from the product or category; they do not imply stopping a product sale will also stop its category sale. Stopping/removing an exclusion immediately recalculates which remaining rule wins.

All writes use the existing inventory admin authorization and MFA requirements on the server and appropriate database authorization. Changing a rule is idempotent for a submitted mutation identity and checks the expected revision, so double clicks or uncertain network responses do not create duplicate sales or overwrite another staff member's edit. On an unknown outcome, read the submitted mutation's result before retrying. Errors preserve the draft and offer a retry. Dialogs support keyboard operation, visible focus, labelled inputs/errors, focus return, and mobile layouts.

## Customer experience

Store cards show a sale indicator, the regular amount crossed out, and the effective amount where there is a saving. Product pages show the selected size's exact regular/effective price and savings, updating when size changes. An undiscounted item keeps the current simple price presentation.

Listings derive prices from variants eligible under the current stock/size filters. For varying prices, show “From” using the lowest effective price and pair it with that same variant's regular amount; never cross out one size's high price beside another size's low price. When every size is unavailable, retain the existing unavailable product behavior and do not offer purchase. Existing price sorting and range filters operate on effective amounts before pagination; applying discounts only after retrieving a page is incorrect. A range matches when an otherwise eligible variant's effective amount lies within it. Sort by the minimum qualifying effective variant amount, with a stable product-ID tie breaker.

Use the same price projection wherever this product appears, including featured/home cards and search results, so a shopper does not see an old ordinary price in a secondary discovery path. Product price metadata follows the same current amount. Do not introduce a separate sale-only storefront page.

Cart and checkout display each line's regular/effective amounts and savings. Their order summary shows merchandise at regular prices, a negative savings total, shipping, tax, and the final total; the displayed subtraction occurs exactly once. Internally the existing merchandise subtotal may remain net, with an additional gross/savings projection for presentation. No label may describe a net subtotal as the pre-discount subtotal.

Adding to cart does not lock a price. Cart validation uses current pricing and existing price-review behavior. A changed price must be reconciled before payment, using the current acceptance/review flow rather than silently increasing the amount. Preserve existing account/guest ownership, stock conflict, delivery/address review, and payment recovery behavior.

## Ownership and trusted calculation

Place new pricing behavior in the existing vertical-slice convention: `src/Modules/Pricing/Source/Features/ManageSales` and `ResolvePrices`, with corresponding module tests. Routes, inventory UI, storefront, cart, and checkout call a small module interface for managing sales or reading a batch price projection. Eligibility, winner selection, rounding, schedule evaluation, and snapshot construction belong inside that module and its database implementation. Existing route/repository files act as adapters. Do not scatter independent percentage calculations among components or copy rule selection into each checkout path.

The canonical database evaluator reads current regular prices, product category, sale/exclusion state, and one database evaluation instant. Public callers can resolve only normally visible products at the current instant. Staff preview may request a chosen future instant through a separate authorized path. Listing/filter/sort queries use the same evaluator before limits/counts; cart and checkout use batched variant reads. Use indexes matching scope/product/category/exclusion lookup and inspect representative plans rather than running a query per card or loading the whole catalog in the browser.

Persist sale definitions/exclusions, revisioned staff mutations, and immutable applied-sale snapshots. SQL object/column names and exact normalization are left to the builder; their responsibilities and the result contract above are fixed. Use the current store context without introducing new tenancy behavior. New exposed tables require RLS and explicit least-privilege grants; public read projections reveal only customer-visible pricing. Invoker-security functions/views are preferred; any privileged function must be narrowly callable and preserve existing staff/store checks. See [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) and [database functions](https://supabase.com/docs/guides/database/functions).

## Reservation and order contract

Current code reads raw inventory prices in `checkout-cart-resolver.ts` and `getVariantsForCart`. More importantly, `20261127044000_checkout_reservations.sql` compares submitted prices directly with the regular inventory column. Both must move to the trusted current pricing projection; changing the UI or TypeScript quote alone would be rejected by the database.

1. Build a fresh current price projection for the requested variants. Include regular/net/savings and applied sale/revision in quote fingerprinting, along with existing quantities, fulfillment, address, and totals.
2. Calculate Square taxes/totals using the intended net-price order body before reservation. Do not hold database locks across a provider request.
3. In the reservation transaction, resolve the current price snapshot again and atomically validate the submitted snapshot and totals inputs against it while reserving stock. Use a single observed database instant after any locking wait. A sale must be active at that instant; crossing an end after that validation instant does not invalidate the accepted snapshot.
4. Concurrent sale creation/edit/stop, exclusions, regular-price changes, and category changes must either precede the validated snapshot or wait until it is captured. This includes the first newly inserted category rule when no matching rule previously existed. Locking existing sale rows alone does not cover that race. Choose a short shared pricing guard/version strategy or an equivalent database-proven transaction strategy; all participating mutations/import paths must observe it. Document a consistent lock order with existing order, product, variant, and reservation locks and test it. Preserve parallel reservations for unrelated shoppers; do not serialize all checkout requests behind an exclusive global mutex.
5. Any material snapshot mismatch returns the existing changed-preparation/review path and obtains a new quote before payment. The browser cannot supply a lower price, arbitrary rate, future instant, or fabricated rule ID as authority.
6. Persist the accepted pricing snapshot in the same transaction as the order/reservation. Net line amounts remain the financial source for charge, returns, and accounting. Regular amount, savings, and applied-sale terms describe why that amount was charged.
7. An accepted checkout retains those values through its existing validity and recovery semantics, including the current 15-minute reservation window. Stopping/ending a sale cannot reprice it. If that checkout actually expires and a new one is required, calculate current prices and obtain the normal renewed review. Preserve existing recovery/reconciliation for uncertain payments; expiry alone must never trigger a second charge.

Snapshot fields are additive and backward compatible. Old orders without a discount snapshot display their stored charged prices without invented savings. Store copies of the applied name/percentage/revision/amounts so later rule edits or product deletion cannot change receipts. App-owned receipt pages, order views, and order emails render those snapshots; analytics and refunds retain the actual net merchandise amount and do not subtract savings a second time. A separate discount reporting feature is outside this project.

## Square representation

Continue the current payload approach: net unit cents become `basePriceMoney`, `autoApplyDiscounts` stays false, and existing automatic tax calculation remains enabled. Never additionally attach a Square discount to an already discounted net price. Calculate and create with the same accepted net amounts and validate Square's returned totals through existing checks. Shipping calculation and its current tax treatment remain unchanged.

This is a coordinator choice to preserve an already-established provider contract and avoid a second rounding authority. Square-generated receipts/reports will continue to describe the net selling price; native Square discount objects and their separate gross/discount breakdown are not added in this version. The application's own requested checkout and order/receipt displays use its immutable savings snapshot. Square supports explicit line discounts, but adopting them later requires a distinct tested representation change: see [Square adjustments](https://developer.squareup.com/docs/orders-api/price-adjustments) and [discounts](https://developer.squareup.com/docs/orders-api/discounts).

## Freshness, timing, and failure handling

Keep the existing cached non-price catalog details. Overlay current pricing through a batched request-time read outside long-lived data/page/CDN caches; return price-bearing API responses with appropriate non-stale cache semantics. Do not put an expiring effective amount inside the existing product cache and assume its 60-second revalidation will end the sale exactly on time. Price-dependent ordering/filtering/counts must also be evaluated live, not taken from a stale pre-sale page result. Product metadata and rendered page share the request-local pricing result.

New requests and checkout interactions use current database time. Mounted shopping views refresh pricing at their returned next-change instant and when the tab becomes visible again. An open view need not receive an immediate broadcast of a manual staff edit; its next refresh/cart validation/checkout quote must reconcile it. Network delays or background-tab throttling cannot authorize an expired offer. If the scheduled refresh fails, mark the displayed price as needing a refresh and prevent purchase with that stale quote; use the existing retry/review flow.

After staff writes, invalidate relevant product/list price-dependent data and refresh inventory. The installed Next.js guide states `revalidateTag(..., "max")` may serve stale content while refreshing; it alone does not satisfy price correctness. Use documented immediate expiry where a cached price-dependent result still exists, or keep that result out of shared caches. This is a targeted pricing change, not a general cache incident repair. Planning must re-read the installed Next.js guides for the final affected APIs.

If trusted pricing cannot be read, report price/checkout availability failure and retry. Do not turn a failed lookup into “no discount,” a zero price, or an empty catalog. An already accepted order continues to use its stored snapshot when permitted by existing recovery rules. Bound reads and mutations with existing deadlines, log safe IDs/revisions/outcomes, and never log private costs, credentials, customer addresses, or payment details.

## Compatibility and delivery

Use additive migrations and generated database types, with no changes to historical migration files or destructive price rewrites. Rehearse old orders and checkout/reservation compatibility, not just empty-database creation. Before enabling rule creation, all browsing, cart, quote, reservation, payment-input, and receipt paths must support the contract; do not activate a sale with only some consumers updated. An explicit server-controlled activation switch may guard new rule creation/application during rollout if needed; its exact configuration is a builder call and must default to the compatible existing behavior until the migration/application are ready. No sale records are seeded in production by deployment.

This document authorizes no deployment or hosted database mutation. Keep the existing staging PR and production tag/migration/readiness gates. Implementation work must stay isolated from the unrelated untracked production-reliability documents and `.tmp` evidence already present in this checkout.

## Verification and acceptance

Tests must exercise the module interface and actual database evaluator/reservation transaction, rather than independently reimplementing expected behavior in mocks.

- Price examples: no sale; product/category percentage; distinct prices across sizes; one-cent rounding; minimum paid amount; zero-cent savings; quantity multiplication; missing/stopped/ended/future rules; start-inclusive/end-exclusive timing; best discount and tie attribution; category exclusions and movement; new members/restocking; zero and specialty products.
- Staff: product and category editors, category scope independent of page/search/condition, exclusions, preview counts, scheduled/active edit, stop, retained history, invalid ranges/timezones/DST, duplicate mutation recovery, concurrent edits, auth/MFA rejection, and ordinary public access unable to mutate or read private fields. Reject nonexistent or ambiguous local scheduling times with a clear message instead of silently choosing a different instant.
- Discovery: cards and selected size prices, filtered variants, search/featured results, metadata, effective price filters/order across multiple pages, and sale start/end in an already mounted tab. Price read failures remain distinguishable from no active sale.
- Cart/checkout: refreshed old carts, visible review of changed amounts, regular-minus-savings arithmetic, normal shipping/pickup and guest/account flows, quote mismatch before reservation, preserved accepted price after stop/expiry, expired checkout requiring a new quote, and historical receipt/return compatibility.
- Database races: sale insert/edit/stop, exclusion edit, regular-price edit, or category move during quote/reservation; a boundary crossed while waiting on locks; same-variant contention and unrelated concurrent reservations. Each result must be one internally consistent old/new snapshot with no oversell, silent stale charge, or duplicate order. Verify lock behavior in Postgres, not just fake repositories.
- Provider: exact net unit and quantity payloads, integer-cent totals, calculate/create consistency, sandbox shipping and pickup tax agreement, normal and recovered payments, and no double discount. Separate local mocked evidence, local Postgres evidence, CI, and real Square sandbox/staging evidence. Existing compatible payment-method coverage remains required; a new hosted production purchase is not implied.
- Run the repository's required format/lint/types/tests/build and applicable database/browser gates for the final change. Browser verification covers desktop/mobile widths, keyboard use, and price timing; no broad load-test campaign is implied by this feature.

Completion means staff can create/edit/stop these sales from inventory and all listed price-consuming paths honor them, with proven transaction/provider consistency and preserved checkout rules. A passing UI screenshot or unit suite alone does not establish that outcome.

## Left to the builder

Choose exact internal filenames/types/SQL object names, normalization, indexes, the transaction guard primitive, implementation sequencing, and layout details within the existing design language. Confirm these choices against current code and installed documentation while writing the implementation plan. Do not change product scope, winner policy, rounding, price-lock behavior, provider representation, or release gates without updating this design.

The user chose to keep the design in text, so no mockups are required. This written design, after its builder check, is the approval artifact.
