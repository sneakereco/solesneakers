# Admin Shipping Address Recovery Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give admins accurate address validation, reversible pre-purchase corrections, and a recoverable single-order label purchase without changing customer payments.

**Architecture:** Preserve the current Next.js admin and Shippo workflow. Add protected effective-address overrides, rate snapshots, and a durable purchase attempt; keep the original Square/order address intact. This independently testable first delivery supplies the purchase boundary used by [Plan 2](2026-12-30-admin-shipping-together.md).

**Tech Stack:** Existing Next.js 16.3.3, React 19, TypeScript, Zod 4, Shippo SDK, Supabase/PostgreSQL; Vitest for new TypeScript tests, existing Node/PostgREST fixtures and Playwright runners.

**Spec:** [Approved design](../specs/2026-12-30-admin-shipping-queue-and-address-recovery-design.md), especially Address validation and correction, Persistence and label ownership, and Scope boundaries. The complete feature requires both plans.

## Global Constraints

- "Preserve every order, item, payment, tax amount, refund history, and customer shipping charge."
- "Do not describe the reported Monday failure as solved without evidence of its cause."
- "The reseller supplies those values." Keep manual packed weight/dimensions and the current supported domestic shipping policy.
- "Do not hold a database transaction open over that call." Reserve before provider purchase and finalize afterward.
- "A response lost after submission is an unknown outcome, not permission to purchase again."
- "No provider-side changes, live label purchases, production data corrections, migration application, merge, or deployment are included in design approval." Disposable local fixture migrations are part of local verification; shared environment changes remain outside this execution.
- Preserve checkout validation/override behavior, existing guest access, admin authentication, and single-order email behavior. Never enable carrier validation bypass.
- Use an execution worktree from freshly fetched `origin/main`; the planning checkout is older. Main was verified as `74c1ec73fe3cc38c98b92fc7ad5d261255c5e822` during planning. Preserve unrelated untracked documents and do not implement on the design branch.

## Review Focus

- Square resynchronizes while an override or quote exists: effective corrections survive, but genuinely changed unoverridden addresses invalidate rates (Tasks 2–3).
- Provider says SUCCESS without tracking, returns a string rate ID, or the response/persistence is lost: retain purchase evidence and prevent another charge (Task 4).
- A forged rate/quote from another order or an outdated origin must fail before provider purchase (Tasks 3–4).
- A validator timeout or unparseable response must display unavailable, never an invalid-recipient diagnosis (Tasks 1, 5).
- Hosted PostgREST safe-update behavior and retention must preserve unknown/purchased attempts and the successful transaction receipt (Tasks 2, 6).

## File Structure and Contracts

New feature code lives together in `src/lib/shipping/admin/`: `contracts.ts` owns types, `address-policy.ts` normalization/contact rules, `address-validation.ts` provider verdicts, `provider-errors.ts` safe diagnostics, `label-purchase.ts` orchestration, and `maintenance.ts` bounded retention. `src/repositories/admin-shipping-repo.ts` is their sole database adapter. Extend existing rates/labels/origin routes and admin components; do not restructure checkout.

`contracts.ts` defines these exported contracts once; Plan 2 extends their behavior without renaming them:

```ts
type LabelAddress = {
  name: string;
  company?: string | null;
  phone: string;
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};
type Parcel = { weight: number; length: number; width: number; height: number }; // oz, inches
type ShippingIssue = {
  side: "sender" | "recipient" | "package" | "rate" | "carrier" | "provider" | "unknown";
  field?: keyof LabelAddress;
  code: string;
  message: string;
};
type AddressVerdict = {
  status: "valid" | "suggestion" | "invalid" | "unavailable";
  address?: LabelAddress;
  issues: ShippingIssue[];
};
type AdminShippingContext = {
  primaryOrderId: string;
  orderIds: string[];
  revision: number;
  original: LabelAddress;
  recipient: LabelAddress;
  origin: LabelAddress;
  recipientEmail: string;
  attention: string[];
};
type ShippingQuote = {
  id: string;
  context: AdminShippingContext;
  parcel: Parcel;
  shipmentId: string;
  rateIds: string[];
  expiresAt: string;
};
type PurchaseEvidence = {
  transactionId: string | null;
  rateId: string | null;
  providerStatus: string;
  trackingNumber: string | null;
  trackingUrl: string | null;
  labelUrl: string | null;
  carrier: string | null;
  costCents: number | null;
  issues: ShippingIssue[];
};
type AttemptState = "submitting" | "failed" | "unknown" | "purchased" | "succeeded";
type LabelPurchaseResult = {
  attemptId: string;
  state: AttemptState;
  evidence: PurchaseEvidence | null;
};
```

UUID strings are server-validated. `ShippingIssue.code` is a closed application code set defined in `provider-errors.ts`, not arbitrary provider prose. Repository/API DTOs must not expose the internal context or snapshots to public clients. In Plan 1, `orderIds` contains only the primary.

`LabelAddress` represents displayed input as well as validated output; normalization explicitly rejects unsupported country values rather than pretending every stored address is US. Missing stored text is displayed as blank without changing the original row. The supported label policy remains domestic US.

### Task 1: Address verdicts and safe provider errors

**Files:** Create the contracts/policy/validation/error files above, `vitest.shipping.config.ts`, `tests/shipping/setup.ts`, `tests/shipping/address-policy.test.ts`, `tests/shipping/provider-errors.test.ts`; modify `package.json`, `package-lock.json`, and the low-level response schema in `src/lib/shipping/validate-shipping-address.ts` only if necessary to retain structured provider messages.

**Interfaces:** Produce `normalizeLabelAddress(input: unknown, side: "sender" | "recipient"): {address: LabelAddress | null; issues: ShippingIssue[]}`, `validateAdminLabelAddress(address: LabelAddress, side: "sender" | "recipient", deps: {token: string; fetcher: typeof fetch}): Promise<AddressVerdict>`, and `classifyShippoFailure(input: unknown): ShippingIssue[]`. The existing checkout validator's public behavior remains unchanged.

- [ ] Add the isolated Vitest harness with `npm install --save-dev --save-exact vitest` at execution time; configure Node environment, `@/` alias, a harmless `server-only` stub, synthetic test environment, and include only `tests/shipping/**/*.test.ts`. Add `test:shipping:unit = vitest run --config vitest.shipping.config.ts`; keep Jest suites untouched.
- [ ] Write `short_phone_is_contact_error`, `unit_is_never_dropped`, `outage_is_unavailable`, and `unknown_address_source_is_not_recipient` tests. Assertions: `expect(result.issues).toContainEqual(expect.objectContaining({side:"recipient",field:"phone"}))`; `expect(verdict.status).toBe("unavailable")`; `expect(issue.side).toBe("unknown")`. Also cover valid/suggestion, explicit sender rejection, missing name, malformed provider JSON, and raw payloads containing a fixture street/secret never appearing in safe messages.
- [ ] Run `npm run test:shipping:unit -- address-policy provider-errors`; require failure at the missing feature exports, not test setup.
- [ ] Implement the three functions. For US phones accept exactly ten digits or eleven beginning with 1, normalize to a consistent form, reject letters and shorter values; preserve unit information and existing street/city limits. Sender name may fall back to company. Parse structured message codes/field paths; when location is unknown report unknown. Extend the existing v2 response adapter without changing checkout verdict rules.
- [ ] Run the new tests and `npm run test:jest:unit -- --runInBand tests/unit/shipping-address-validation.test.ts`; require zero failures.
- [ ] Commit only Task 1 paths with message `feat(shipping): add explicit admin address verdicts`.

### Task 2: Protected address, quote, and purchase persistence

**Files:** Create `supabase/migrations/20261230160000_admin_shipping_address_and_purchase_state.sql`, `src/repositories/admin-shipping-repo.ts`, `tests/database/fixtures/admin-shipping.mjs`, `tests/database/admin-shipping-addresses.test.mjs`, `tests/database/admin-shipping-purchases.test.mjs`; regenerate `src/types/db/database.types.ts` against the disposable migrated fixture using the existing generation convention.

**Interfaces:** Export class `AdminShippingRepository` from `src/repositories/admin-shipping-repo.ts` with methods `readContext(orderId: string, actorId: string): Promise<AdminShippingContext>`, `readAttempt(orderId:string, actorId:string): Promise<LabelPurchaseResult|null>`, `saveAddress(input: {orderId:string; actorId:string; expectedRevision:number; address:LabelAddress; affectedOrderIds:string[]}): Promise<AdminShippingContext>`, `saveQuote(input: {actorId:string; context:AdminShippingContext; parcel:Parcel; shipmentId:string; rateIds:string[]}): Promise<ShippingQuote>`, `beginPurchase(input: {actorId:string; quoteId:string; rateId:string; expectedRevision:number}): Promise<{attemptId:string; quote:ShippingQuote}>`, `recordEvidence(attemptId:string, state:AttemptState, evidence:PurchaseEvidence): Promise<LabelPurchaseResult>`, and `recordDiagnostic(input:{orderId:string;actorId:string;stage:"validation"|"rates"|"purchase"|"recovery";issues:ShippingIssue[];attemptId?:string;shipmentId?:string;rateId?:string;transactionId?:string}): Promise<void>`. All mutation authority comes from the authenticated actor, never client-supplied role/store claims.

- [ ] Write database cases `override_survives_square_sync`, `two_purchases_have_one_winner`, `foreign_actor_cannot_write`, and `unknown_attempt_never_expires_open`. Assert the original `order_shipping` is unchanged by correction, the effective address is the override, the concurrent begin results contain one success, and unauthorized calls reject with SQLSTATE `42501`. Seed helpers accept the harness-owned fixture, return actor/order IDs, and use fictional data only.
- [ ] Run `node scripts/test-checkout-hardening-db.mjs --mode fresh --test tests/database/admin-shipping-addresses.test.mjs` and the same command for `admin-shipping-purchases.test.mjs`; require missing-schema/function failures before implementation.
- [ ] Add `orders.shipping_revision bigint not null default 0`; create protected `admin_shipping_address_overrides`, `admin_shipping_quotes`, `admin_shipping_label_attempts`, and `admin_shipping_diagnostics`. Override rows record actor/revision/time; quotes snapshot the exact effective sender/recipient, actor, package and rates with a ten-minute expiry; attempts freeze that snapshot, record outcome and provider IDs, and use a unique active-or-successful purchase constraint per primary. Diagnostics also cover validation/rate failures before an attempt exists and contain safe codes/IDs, not full addresses or provider payloads. Implement actor-authorized RPCs `read_admin_shipping_context`, `read_admin_shipping_label_attempt`, `save_admin_shipping_address`, `save_admin_shipping_quote`, `begin_admin_shipping_label_purchase`, `record_admin_shipping_label_evidence`, and `record_admin_shipping_diagnostic` behind the matching adapter methods. Lock order rows in stable ID order, compare current effective context/origin/carriers at begin, reject stale state with a defined conflict, and never keep locks over network calls. Direct client writes to new tables and protected shipping revision/label fields must be denied; preserve existing trusted fulfillment writes.
- [ ] Rerun both database suites in `fresh` and `populated` modes. Add a PostgREST test using the existing owned fixture's guarded configuration, requiring the same successful RPC results and denied unauthorized writes. Do not substitute a raw SQL-only pass for hosted-path coverage.
- [ ] Commit Task 2 paths with message `feat(shipping): persist reviewed addresses and label attempts`.

### Task 3: Correct and validate the address actually used for rates

**Files:** Create `src/app/api/admin/shipping/address/route.ts`, `tests/shipping/address-routes.test.ts`; modify `src/app/api/admin/shipping/rates/route.ts`, `src/app/api/admin/shipping/origin/route.ts`, `src/components/admin/shipping/OriginModal.tsx`, and the adapter from Task 2.

**Interfaces:** `GET /api/admin/shipping/address?orderId=<uuid>` returns an admin DTO with original/effective address, revision and attention flags. `PATCH` accepts `{orderId,expectedRevision,address,affectedOrderIds}` and returns the updated DTO only after provider validation and atomic save; suggestion/invalid is 422, unavailable is 503, stale revision is 409. Rates retain the current parcel request and response shape and add `{quoteId,revision,expiresAt}` to the returned shipment. No endpoint accepts a client assertion that validation succeeded.

- [ ] Write `sender_error_is_not_recipient_error`, `suggestion_requires_explicit_resubmit`, `changed_origin_rejects_old_quote`, and `cross_order_rate_rejected` route tests. Assert validation failure results in zero `shipments.create` calls, suggestion results in zero saves, a valid correction changes only the effective override, and a forged quote fails before purchase. Include unchanged-value Square resync versus genuinely changed unoverridden destination.
- [ ] Run `npm run test:shipping:unit -- address-routes`; require behavioral failures against the current routes.
- [ ] Implement authenticated no-store GET/PATCH, revalidate the submitted correction server-side, and use the saved override as the recipient. Validate effective origin and recipient/contact before creating rates; persist the server's shipment/rate snapshot through `saveQuote`. Validate origin changes with the same outcomes and retain its existing settings authorization. Call `recordDiagnostic` for safe validation/rate failure codes with stage/actor/order IDs, including failures before a quote exists. Provide actionable sender/recipient guidance; never replace a provider outage with an invalid-address message.
- [ ] Run the new route suite plus existing `tests/unit/shipping-rates-api.test.ts`, `shipping-carriers-api.test.ts`, and `square-shipping-address-sync.test.ts` through Jest; require zero failures, preserving the original Square sync contract.
- [ ] Commit Task 3 paths with message `feat(shipping): validate and correct effective label addresses`.

### Task 4: Purchase once and recover uncertain outcomes

**Files:** Create `src/lib/shipping/admin/label-purchase.ts`, `tests/shipping/label-purchase.test.ts`; modify `src/services/shipping-label-service.ts`, `src/app/api/admin/shipping/labels/route.ts`, `src/lib/shipping/label-purchase-policy.ts`, `src/components/admin/shipping/LabelRecovery.tsx`, and Task 2 persistence/tests.

**Interfaces:** Export `purchaseAdminLabel(input: {actorId:string; quoteId:string; rateId:string; expectedRevision:number}, deps: AdminLabelPurchaseDependencies): Promise<LabelPurchaseResult>` from `label-purchase.ts`; export `AdminLabelPurchaseDependencies` there with `repository: Pick<AdminShippingRepository,"beginPurchase"|"recordEvidence"|"recordDiagnostic">` and `provider: Pick<ShippoService,"getRate"|"purchaseLabel"|"getTransaction">`. Extend `ShippoService.purchaseLabel(rateId:string, metadata?:string): Promise<NormalizedTransaction>` and add read-only `getTransaction(transactionId:string): Promise<NormalizedTransaction>`; enhance `NormalizedTransaction` with transaction/rate IDs, provider status and structured safe issue inputs consumed by the orchestrator. The labels POST accepts `{orderId,shipmentId,rateId,quoteId,expectedRevision}`; validate all IDs against the server quote. `GET /api/admin/shipping/labels?orderId=<uuid>` returns the authorized durable attempt/recovery DTO through an actor-scoped repository read. Existing success response fields remain supported.

- [ ] Write `timeout_blocks_second_purchase`, `success_without_tracking_is_purchased`, `provider_success_then_db_failure_stays_blocked`, and `string_rate_retains_carrier_and_cost`. Assertions include `expect(provider.purchaseLabel).toHaveBeenCalledTimes(1)`, `expect(result.state).toBe("purchased")` for confirmed purchase without tracking, and a string rate resolving to USPS/USD 450 cents instead of null/zero. A well-formed explicit no-purchase rejection alone may become failed.
- [ ] Run `npm run test:shipping:unit -- label-purchase` and the purchases database suite; require the intended failures.
- [ ] Reserve with `beginPurchase`, then make one external POST with metadata `adminlabel:<attemptId>` (the durable attempt already identifies its order), retain transaction ID/status/all safe issues, and finalize through the database. Resolve rate provenance/amount from the authoritative returned rate ID, including string-ID responses; preserve unknown cost if unavailable. Treat timeout, WAITING, lost response, or unclassified transport errors as unknown; provider SUCCESS with incomplete label/tracking is purchased. New labels must never fall back to the legacy unguarded purchase route.
- [ ] Add a guarded finalization RPC that saves provider evidence, label and one existing single-order outbox event atomically; suppress duplicate trigger notifications. A persistence outage leaves the pre-existing submitting attempt blocked; provider metadata enables later read-only reconciliation even if the transaction ID could not be saved. Read-only recovery may finalize positive matching evidence, but absence of local data/timeouts never authorizes another POST. Existing browser storage is only an extra guard, not authority; remove its ability to clear a new durable unknown attempt by checkbox.
- [ ] Run new purchase/DB tests and existing Jest `shipping-label-api.test.ts`, `shipping-label-service.test.ts`, `shipping-label-policy.test.ts`, and `shippo-webhook.test.ts`; require zero failures and unchanged single-order notification semantics.
- [ ] Commit Task 4 paths with message `fix(shipping): persist and recover label purchase outcomes`.

### Task 5: Editable admin recovery flow

**Files:** Modify `src/components/admin/shipping/CreateLabelForm.tsx`, `LabelRecovery.tsx`, `src/app/admin/shipping/page.tsx`; create `tests/browser/admin-shipping-addresses.mjs` using the existing esbuild/Playwright admin-fixture pattern.

**Interfaces:** Consume Tasks 3–4 DTOs. The form holds draft fields separately from the saved revision and quote; it never enables purchase with unsaved edits, expired quotes, or unresolved attempts. Existing callers retain `onSuccess`/`onUnconfirmed` behavior.

- [ ] Write browser cases `edit_short_phone_then_buy`, `sender_rejection_targets_origin`, `provider_outage_can_retry_validation`, and `stale_quote_requires_new_rates`. Assert draft edits leave original fields unchanged, accepting a suggestion requires a second explicit validated save, editing any address/package clears selected rates, and purchased/unknown recovery cannot trigger a second purchase.
- [ ] Run `node tests/browser/admin-shipping-addresses.mjs`; require behavioral failures before the UI changes.
- [ ] Implement editable effective details, original-address disclosure, explicit Validate and save, suggestion acceptance, separate completeness/provider verdict indicators, safe issues, and durable recovery. Replace "verified by Square" and format-only "Valid address" claims. Keep checkout screens unchanged.
- [ ] Run the new browser suite and `node tests/browser/shipping-settings-modal.mjs`; require all cases pass with mocked provider responses. Record that this is simulated browser coverage, not production Shippo acceptance.
- [ ] Commit Task 5 paths with message `feat(admin): add shipping address correction and recovery`.

### Task 6: Retention, CI, and independently usable delivery

**Files:** Create `src/lib/shipping/admin/maintenance.ts`, `supabase/migrations/20261230160500_admin_shipping_diagnostic_retention.sql`, `tests/shipping/maintenance.test.ts`, `docs/operations/admin-shipping.md`; modify current upstream `src/Modules/Checkout/Source/Features/Operations/diagnostic-maintenance.ts`, `.github/workflows/ci.yml`, `scripts/test-checkout-hardening-db.mjs`, `tests/browser/checkout-hardening.mjs`, and relevant database tests.

**Interfaces:** `prune_admin_shipping_diagnostics(p_limit integer default 500)` returns deletion counts, is service-only, uses explicit keyed predicates and a UTC daily guard. `pruneAdminShippingDiagnostics(db:AdminSupabaseClient,signal:AbortSignal): Promise<{error:unknown}>` joins the existing bounded diagnostic-maintenance callback without creating a new scheduler or weakening checkout maintenance. Retain unresolved/purchased/succeeded attempts and their provider receipts; remove diagnostic events and terminal failed attempts after 30 days and unreferenced expired quotes after 24 hours, at most 500 records per invocation.

- [ ] Write `retention_preserves_purchase_receipts_and_unknowns`; assert guarded PostgREST maintenance removes expired failed/unused fixtures while retaining all submitting/unknown/purchased/succeeded rows and referenced quotes. Add a unit test requiring the existing checkout maintenance still runs when shipping pruning fails.
- [ ] Run `npm run test:shipping:unit -- maintenance` and both DB suites; require missing-maintenance failures.
- [ ] Implement bounded pruning and its scheduling integration; add a CI Vitest step using the existing private-output wrapper, put new DB suites into both fresh/populated acceptance runs, and register the address browser suite in the existing browser shard list. Extend gate diagnostics only with fixed stage names; keep raw evidence private. Document positive-evidence recovery, address correction, and Monday's unconfirmed cause.
- [ ] Run `npm run test:shipping:unit`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:jest`, `npm run test:checkout:db`, and `npm run test:checkout:browser`. Require successful migration replay in both modes, all existing and new gates passing, and no owned fixture resources left behind. Build with the existing credential-free CI environment, not pulled production secrets.
- [ ] Commit Task 6 paths with message `test(shipping): qualify address recovery and safe retention`. This completes the usable single-order repair; retain the execution branch for Plan 2. No remote migration, deployment, live label purchase, or production repair claim is part of this completion.

## Execution Preparation and Handoff

At execution time use the worktree skill, fetch upstream, create `.worktrees/admin-shipping-address-recovery` on `codex/admin-shipping-address-recovery` from refreshed main, and bring these two plans and the approved design from `codex/admin-shipping-queue-design` by explicit paths. Read current AGENTS.md and installed Next route-handler/data-security guides before code changes; check for `.codegraph/` and use it first when indexed. Run the baseline focused shipping tests once. If upstream changed these integration contracts, reconcile the plan before dependent edits rather than implementing against the old design checkout.

Self-review completed against the approved design: address outcomes, preserved originals/checkout, protected state, ambiguous purchase recovery, provenance, CI, maintenance and evidence limits each have an owning task. Linked-order requirements are assigned to Plan 2. Execution method must be selected before implementation.
