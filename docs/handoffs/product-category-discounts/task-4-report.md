# Task 4 cart pricing and visible checkout savings

Base `a22fcc508b9f4d6346c4c7d313541312b80bc5a3`. Implementation commit `cc809e81853511931f4e81dd0545ba519d276b57`.

## Contracts for subsequent tasks

- `CartItem.pricing` is an optional versionless `VariantPrice`. Older saved carts still decode. Current active cart rows receive a canonical price snapshot whose product, variant and unit amount match the outer row. `priceCents` remains the net unit amount.
- Cart validation remains contract version 2 with the legacy projection. Unavailable catalog rows retain existing availability and removal handling. Public requests are split into selections of at most 200 active matching variants. A failed, missing or mismatched current price causes a 503 and preserves the client's observed cart.
- An active hold contributes stored pricing only after account ownership or guest-token verification and existing financial availability checks. The reader binds order item identity, quantity, charged unit and line cents to accepted storage. The optional version-1 snapshot contributes original sale facts. Legacy null snapshots produce an undiscounted breakdown from charged cents. Mismatched or incomplete evidence fails the cart check.
- Reconciliation compares nested pricing values and preserves the observed object on identical validations. Cart storage then reuses the saved bytes and revision, including unit lineage. `previousPriceCents` remains the earlier net observation used for customer review. The `merchandise` cart aggregate uses current accepted cart facts and the existing review exclusions.
- Checkout accepts the ordered versionless price rows and merchandise summary on both quote shapes. It validates line identities and the quantity-extended regular, saving and net amounts against the quote totals. Preliminary tax remains null. Payment readiness still requires a current exact quote, with existing qualified original retry evidence as its other authorized source. The basket key includes meaningful pricing values and sale attribution.

## RED

- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath src/Modules/Pricing/Tests/Features/ResolvePrices/discount-cart.test.ts tests/unit/cart-validate-route.test.ts tests/unit/checkout-order-summary.test.tsx tests/unit/checkout-client.test.tsx src/Modules/Cart/Tests/Features/ValidateBasket/validation-contract.test.ts` failed 21 assertions across all five suites and passed 23 existing or control assertions. Missing behaviors included pricing disappearing from validation and saved rows, live failure falling back to base price, active holds losing original savings, absent checkout savings rows, and malformed exact quotes resolving successfully.

## GREEN

- The same five targeted Jest suites with `--silent` passed 45/45. The suite includes same IDs and quantities with changed cents or equal-net sale revision, malformed response pricing, the sale-stop review flow and owned-price isolation.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --silent` passed 249 suites and 1,941 tests. `node node_modules/jest/bin/jest.js --config jest.integration.config.ts --runInBand --silent` passed 5 suites and 42 tests.
- `node --test --test-concurrency=1 --test-reporter=tap src/Modules/Cart/Tests/Features/ManageBasket/basket-state.browser.mjs src/Modules/Cart/Tests/Features/ValidateBasket/availability.browser.mjs tests/browser/checkout-final-payment.mjs tests/browser/checkout-hardening-fixture.test.mjs` passed 167/167 with zero skipped. Coverage includes browser cart identity, availability, unit capture interactions, exact quote readiness, and wallet/payment recovery.
- `node --test --test-name-pattern 'repricing the same items' tests/browser/checkout-final-payment.mjs` passed 1/1. After sale stop and customer acceptance, the previous $20 exact quote remained non-payable until the new exact response showed $25 for the same variants and quantities.
- `node --test --test-name-pattern 'cart drawer shows selected-size' src/Modules/Cart/Tests/Features/ValidateBasket/availability.browser.mjs` passed 1/1. The drawer showed $400 regular, $80 savings and a $320 net subtotal. The focused checkout summary assertion adds $15 shipping and $22.40 tax and expects $357.40.
- Chromium shipping validation and measurement trigger mains passed in the broader browser run. Every UX checkout case except `cashChange` passed on that run. That fixture originally returned stale totals for quantity two. After its correction, `node tests/browser/ux-checkout.mjs cashChange` passed.
- The first parallel measurement run failed the recovery scenario’s fixed 180 ms identity-read assertion on `/store`. The isolated `node tests/browser/measurement-sdk-boundary.mjs` run passed all 11 lifecycle scenarios and the installed SDK boundary. The timing-sensitive test code remains unchanged.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false`, ESLint with `--max-warnings 0`, Prettier `--check` for the touched source and test paths, and staged `git diff --check` exited 0.

## Self-review

- Checked route eligibility before canonical pricing, owner verification before accepted item lookup, equal-net sale attribution changes, selected-size display, legacy saved carts and legacy order items, exact quote authority, and stale quote exclusion. Existing identity, unit capture, address review, wallet and financial flows retain their existing entry points.
- Browser checks used real local Chromium with fixture request routes, local account state, and mocked Square SDK and provider responses. The Jest route suite mocked Supabase responses, including the existing RPC and stored order read. Task 3 holds the separate real PostgreSQL reservation evidence. Task 4 exercised no hosted accounts or provider transactions.
- The existing large `CheckoutClient.tsx` retains the existing checkout flow and contains the stricter quote boundary and a value-based basket key. The directly associated local quote fixtures now provide valid Task 3 price rows and totals.

## Task-owned paths

- `src/Modules/Cart/Source/Contracts/Basket.ts`
- `src/Modules/Cart/Source/Features/ManageBasket/CartProvider.tsx`
- `src/Modules/Cart/Source/Features/ManageBasket/cart-storage.ts`
- `src/Modules/Cart/Source/Features/ManageBasket/decode-saved-basket.ts`
- `src/Modules/Cart/Source/Features/ValidateBasket/own-hold.ts`
- `src/Modules/Cart/Source/Features/ValidateBasket/reconcile-validation.ts`
- `src/Modules/Cart/Source/Features/ValidateBasket/validation-contract.ts`
- `src/Modules/Cart/Tests/Features/ManageBasket/basket-state.browser.mjs`
- `src/Modules/Cart/Tests/Features/ValidateBasket/availability.browser.mjs`
- `src/Modules/Cart/Tests/Features/ValidateBasket/validation-contract.test.ts`
- `src/Modules/Pricing/Tests/Features/ResolvePrices/discount-cart.test.ts`
- `src/app/api/cart/validate/route.ts`
- `src/components/cart/CartDrawer.tsx`
- `src/components/checkout/CheckoutClient.tsx`
- `src/components/checkout/CheckoutOrderSummary.tsx`
- `tests/browser/checkout-browser-fixture.mjs`
- `tests/browser/checkout-final-payment.mjs`
- `tests/browser/fixtures/checkout-quote-pricing.mjs`
- `tests/browser/measurement-lifecycle.mjs`
- `tests/browser/measurement-sdk-boundary.mjs`
- `tests/browser/measurement-trigger-sites.mjs`
- `tests/browser/shipping-validation.mjs`
- `tests/browser/ux-checkout.mjs`
- `tests/unit/cart-validate-route.test.ts`
- `tests/unit/checkout-client.test.tsx`
- `tests/unit/checkout-order-summary.test.tsx`


## Review fixes

Fix base `cc809e81853511931f4e81dd0545ba519d276b57`. Fix commit `9b8bada1c7e684fd09ab4df219d19e8880ead86b`.

- A fresh quote now has to agree with the observed cart's net cents for each ordered product and variant. This check applies to preliminary, exact and wallet-address quotes. A mismatch clears payable readiness, fences older in-flight quotes, and triggers existing cart validation once for that quote and owner observation. The existing cart price review records the changed cents. Once the shopper accepts them, payment waits for a matching exact quote. Review and preparation also check ordinary wallet quote context against the current observed cart. Qualified original orders continue to use their stored price evidence.
- The full `/cart` summary uses the same merchandise aggregate as the drawer. A shared line presentation shows quantity-extended regular cents, effective cents, and savings from the selected variant on the full cart, drawer, and checkout. Legacy unpriced rows retain their observed net display. Per-line savings use canonical pricing and extend once by quantity, including the two different sales in the full-cart fixture.

### Review fix RED

- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --runTestsByPath tests/unit/checkout-client.test.tsx tests/unit/checkout-order-summary.test.tsx` failed 3 and passed 12. The higher exact quote and the two offsetting per-variant changes resolved successfully. The ready summary omitted `Save $80.00`.
- `node --test --test-name-pattern 'exact quote arriving before cart repricing' tests/browser/checkout-final-payment.mjs` failed 1/1 because the existing `Accept updated price` control was absent after the higher exact quote arrived before any revalidation.
- `node --test --test-name-pattern 'cart drawer shows|full cart shows' src/Modules/Cart/Tests/Features/ValidateBasket/availability.browser.mjs` failed 2/2. The drawer lacked the line saving and the full cart lacked the crossed-out regular amount.

### Review fix GREEN

- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --silent --runTestsByPath tests/unit/checkout-client.test.tsx tests/unit/checkout-order-summary.test.tsx tests/unit/cart-drawer.test.tsx tests/unit/cart-checkout.test.tsx` passed 17/17 in four suites. The full-cart component fixture now supplies the cart aggregate and uses Next's actual image component. Its isolated rerun after the fixture adjustment passed 1/1.
- `node --test --test-name-pattern 'repricing the same items|exact quote arriving before cart repricing' tests/browser/checkout-final-payment.mjs` passed 2/2. The reverse-order case confirms that the higher quote prompts revalidation, shows the previous and current unit amounts, and leaves payment unavailable through acceptance and until a newly requested exact quote arrives for the same items.
- `node --test --test-name-pattern 'price review survives|cart drawer shows|full cart shows' src/Modules/Cart/Tests/Features/ValidateBasket/availability.browser.mjs` passed 3/3. The full cart showed $400 to $320 and $150 to $135 on its two lines, with savings of $80 and $15, and totals of $550 regular, −$95 savings and $455 net.
- `node tests/browser/ux-checkout.mjs lastUnitApplePay lastUnitCashApp lastUnitAfterpay cashChange` passed all four selected cases. `node tests/browser/shipping-validation.mjs` passed the address and express-payment regressions.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false`, ESLint with `--max-warnings 0`, Prettier `--check` on the ten fix paths, and staged `git diff --check` exited 0.

Browser evidence used local Chromium, fixture price HTTP responses, and mocked Square SDK/provider calls.

### Fix-owned paths

- `src/components/checkout/CheckoutClient.tsx`
- `src/components/checkout/CheckoutOrderSummary.tsx`
- `src/components/cart/BasketLinePrice.tsx`
- `src/components/cart/CartDrawer.tsx`
- `src/app/(store)/cart/page.tsx`
- `tests/unit/checkout-client.test.tsx`
- `tests/unit/checkout-order-summary.test.tsx`
- `tests/browser/checkout-final-payment.mjs`
- `src/Modules/Cart/Tests/Features/ValidateBasket/availability.browser.mjs`
- `tests/unit/cart-checkout.test.tsx`


## Second review fix

Fix base `9b8bada1c7e684fd09ab4df219d19e8880ead86b`. Fix commit `849e69c8dac92172672703a9b82e930b76e8291f`.

Checkout uses the committed quote observation for address, fulfillment, basket, and owner changes. An async wallet mismatch can update quote state only when both its captured observation and request sequence are current. The check precedes changes to the request sequence, loading state, and validation. A current mismatch still revalidates once per observation and exposes the existing retry control if a fresh quote still disagrees. Qualified original-order recovery retains its separate accepted quote path.

### Second review fix RED

- `node --test --test-name-pattern 'delayed wallet price mismatches' tests/browser/checkout-final-payment.mjs` failed 1/1 on the fix base. After both old wallet callbacks were started and the newer ZIP quote made `Pay $23.00 now` available, the old responses removed that control and Playwright timed out waiting for it to become enabled again.

### Second review fix GREEN

- `node --test --test-name-pattern 'delayed wallet price mismatches|repricing the same items|exact quote arriving before cart repricing' tests/browser/checkout-final-payment.mjs` passed 3/3 in Chromium. The delayed-wallet case holds two Apple Pay shipping callbacks, loads a newer address quote, then releases both mismatches. The newer $23 quote stays payable without another cart validation or an indefinite loading indicator. It then confirms that a wallet mismatch from the current observation starts cart validation and shows `Accept updated price`. The two existing sale-stop quote orderings also passed.
- `node node_modules/jest/bin/jest.js --config jest.config.ts --runInBand --silent --runTestsByPath tests/unit/checkout-client.test.tsx tests/unit/checkout-order-summary.test.tsx` passed 15/15 in two suites.
- `node tests/browser/ux-checkout.mjs lastUnitApplePay lastUnitCashApp lastUnitAfterpay cashChange` passed all four selected browser cases. `node tests/browser/shipping-validation.mjs` passed address and wallet continuation checks.
- `node node_modules/typescript/bin/tsc --noEmit --incremental false`, ESLint with `--max-warnings 0`, Prettier `--check` on the two changed paths, and staged `git diff --check` exited 0.

Browser verification used local Chromium with delayed fixture HTTP responses and mocked Square SDK and provider calls.

### Second fix paths

- `src/components/checkout/CheckoutClient.tsx`
- `tests/browser/checkout-final-payment.mjs`
