# Checkout reliability repair

Date: 2026-12-23
Status: Approved by the user on 2026-12-23; implement all phases
Base: c5772602fc78bf14e0c659624ab8c9a736e17f5e, verified as current origin/main and the production release during investigation.
Branch: codex/checkout-reliability-2026-12-23

## Intent and agreed order

Make checkout dependable for customers who have already reviewed their details and are trying to pay. The user authorized repairs in this order: address verification and stalled payment behavior first, followed by submission speed and logging. Preserve payment correctness, stock rules, pricing, customer ownership and existing provider flows while addressing the observed failures.

The user has delegated implementation choices. The concrete mechanisms below are the engineer's proposed choices, not previously approved business requirements.

## Evidence and limits

Production investigation found two card checkouts on December 22 that accepted address suggestions and completed preparation and permit issuance, then failed the final payment gate after another Shippo check. Neither dispatched a payment. Five units remained reserved until normal expiry. The exact second Shippo verdict was not recorded.

The source explains a deterministic handoff gap: preparation validates the scoped shipping confirmation and skips another provider check, but persists only shipping_address_override_confirmed. Accepting a suggestion normally sets no override. The final payment handler therefore loses the accepted decision and calls Shippo again. Existing preparation tests cover accepting a suggestion; final-payment tests cover explicit overrides and blocking unconfirmed suggestions. No test connects those two boundaries.

An Afterpay interaction near the reported 4:31 p.m. incident entered tokenization and produced no later event or server submission. The provider/browser root cause remains unproved. Another Instagram Afterpay approval completed successfully after 133 seconds. The current SDK wait has a five-minute timeout and the order outcome observer has a 60-second timeout. Sparse phase transitions make an unfinished tokenization ambiguous in the logs.

Inspected successful final submissions took 7.70-12.03 seconds. Outer submit HTTP 200 can contain inner payment HTTP 409. Runtime logs retain one day and have no configured drain. The prior investigation report and raw evidence remain outside the public repository; this document contains no customer data.

## Goals

- One authoritative, correctly scoped address decision survives preparation through payment.
- Every payment stage reaches a customer-visible result or actionable delayed state within its defined observation bound.
- A late provider response cannot revive a canceled or retired interaction and submit a payment.
- Submitted or financially uncertain attempts always recover the original order and prevent duplicate payment.
- Remove redundant provider work and measure remaining submission cost without weakening correctness checks.
- Retain bounded diagnostic evidence and business outcomes beyond the runtime-log window without making logging a payment dependency.

Non-goals: a checkout rewrite, a new payment provider, a new authentication model, changed stock priority or reservation duration, broad architecture integration, a deployment-region change, automatic payment retries, and changes to unrelated product/catalog work. Do not claim a native Instagram SDK defect is fixed without native evidence.

## Approaches

### A. Carry an authoritative address decision forward — recommended

During final preparation, preserve the server-verified decision for the exact normalized shipping address and checkout. Final payment checks the saved decision's binding and freshness rather than asking Shippo to judge that same address again. Legacy or insufficient evidence falls back to verification. Explicit payment stages govern wait, cancellation and recovery. This fixes the confirmed handoff defect and removes redundant external work.

### B. Keep provider verification at both boundaries

Continue calling Shippo before dispatch and turn a changed verdict into another address-review step. This preserves a fresh provider opinion but adds latency and another inconsistent-result/outage boundary after the customer has already approved the details. Correctly unwinding any claimed stock and restoring review also needs additional lifecycle handling.

A is proposed because the existing preparation contract already promises to accept a scoped customer confirmation. Retaining that decision through the same checkout is the smallest coherent repair. B remains possible if the business requires a second external opinion for every payment; no such requirement was found.

## Stage 1: address decision continuity

### Authoritative decision

Add a small internal address-decision value created only by successful server preparation. Record decision kind (provider_valid, accepted_suggestion, explicit_override), a canonical address binding covering street, apartment, city, state, ZIP and country, checkout bindings, decision time and expiry. Use the established address normalization and standard digest helpers; this is ordinary secure implementation, not a new cryptographic scheme.

Bind to tenant, device/session identity, normalized buyer identity, payment method, cart/checkout identity and the exact persisted delivery address. The surrounding order and payment permit continue to bind the order, amount and owner. No browser-supplied boolean grants verification.

Reuse the existing checkout_protection_evidence JSON passed through the reservation RPC so evidence and address are stored atomically. The current reservation protocol stores this JSON with the order. Add explicit schema parsing and repository projection for the new evidence, plus a database integration check that the real reservation function preserves it. A new table is unnecessary for this decision. If the actual RPC contract requires a migration, document and test that additive change before using it; never backfill a verified decision onto an old order without evidence.

Use a maximum ten-minute decision lifetime, matching existing shipping-confirmation policy, and never extend a received confirmation's remaining lifetime. A decision cannot outlive the order's existing eligibility. Final preparation must validate freshness immediately before reservation. Do not issue or refresh evidence merely by loading or retrying a checkout. New verification is required when the evidence expires or an address, identity, method or relevant checkout binding changes.

For a confirmed suggestion, retain which exact address the existing scoped confirmation authorized. For an explicit override, preserve the existing customer choice and its validated scope. For a provider-valid address, persist the successful final-preparation decision. Apple Pay retains its established shipping-contact policy; this change does not broaden its exemption to other methods.

### Final payment

Load the address and decision from the order. Accept a fresh matching decision without another Shippo call. Preserve all current order eligibility, expiry, owner, billing, stock, price, permit, admission, idempotency and dispatch checks. Missing, malformed, mismatched or expired evidence cannot bypass verification. Preserve historical explicit-override and Apple Pay compatibility deliberately, with tests.

For legacy/newly unsupported evidence, use the current provider verification path and return a bounded classified refusal. A refusal that is definitively not submitted must remain distinct from an uncertain payment. Do not automatically release a hold or create another payment based on a client timeout. The reservation duration and release authority stay unchanged in this repair.

## Stage 1: stalled approval and confirmation

### Customer stages

Represent local payment progress explicitly: reviewing, awaiting_customer_approval, submitting, recovering_original_order and observing_order. UI derives its copy and permitted actions from this state instead of several unrelated loading flags. Existing address, total and wallet-detail review remain customer decisions and do not acquire a short interaction timeout.

Example behavior, using the existing dialog composition:

    Approving with Afterpay
    Complete approval in Afterpay.

    After 15 seconds:
    Still waiting for Afterpay approval.
    You can keep waiting or cancel this approval.
    [Cancel approval]

    Once submission might have started:
    Checking your original payment
    Confirmation is taking longer than expected.
    [Check order status]

The copy must not imply that an SDK token is a charge, that cancellation proves no earlier payment, or that another payment is safe after an uncertain submission. Preserve provider focus and the explicit trusted-click handoff. Do not open a new browser or transfer credentials automatically.

### Wait bounds and ownership

Keep the five-minute provider approval bound to allow real wallet interaction, with delayed feedback after 15 seconds. Use an absolute expiry and re-evaluate on visibility/pageshow so a suspended tab cannot later accept an expired SDK result merely because its timer was throttled. No auto-cancel at the soft delay and no automatic SDK retry.

A local interaction generation owns provider results and callbacks. Canceling before submission retires the generation before aborting the wait, rejects any later result, and retires/recreates the affected method before a new approval starts. Cleanup failures remain separate from active payment failure. Apply equivalent ownership rules to card, Afterpay, Apple Pay and Cash App callbacks without breaking their different handoffs. If SDK retirement cannot finish promptly, provide a reload/recovery action rather than reuse the stuck instance.

Once submission may have left the browser, cancellation or transport timeout moves to original-order recovery; it never authorizes a fresh payment. Preserve the captured financial pair, guest credential and owner scope. Guard against a cancellation racing token receipt or submission dispatch.

Retain existing bounded network waits and the 60-second outcome observation. Bound the shared dialog's route handoff as well: if the expected processing route has not taken ownership within ten seconds, the persistent checkout provider shows an actionable original-order status recovery state. Do not discard an existing order/credential on navigation failure. Route errors and unmounts retire the appropriate local UI owner without clearing financial recovery prematurely.

After delayed state, order checking is an explicit read of the same order. No background re-charge and no false success based on HTTP 200 alone.

### Minimum diagnostics in Stage 1

Emit explicit start, delayed, completed, canceled, timed_out and retired outcomes for the relevant approval/submission stages, subject to an event budget. Preserve existing interaction IDs and add server request/order correlation only where available and authorized. Record a safe address decision/refusal category. The full durable sink follows in Stage 2; these events first use the existing redacted endpoint and sink.

## Stage 2: submission speed

First compare stage and dependency timing under the same fixtures and in staging. The address repair should remove one redundant provider request from a normal shipping submission; assert that boundary in a behavioral regression.

Within one submit request, share immutable tenant/configuration/verified request identity through a request-scoped context instead of independently resolving it for every composed handler. Never cache between shoppers or requests. Do not cache changing stock, prices, financial state, operational pause state, provider capacity or dispatch eligibility.

Parallelize only demonstrably independent reads where tests preserve eligibility and error semantics. Keep the atomic inventory claim and single dispatch winner intact. No asynchronous payment queue or optimistic receipt. Report measured changes per phase and whole submission; use representative sample counts and distinguish runner/network time. No promised latency percentile without sufficient samples.

Add bounded dependency timing for preparation, permit and payment (including database and provider categories) without logging arguments or payloads. Use evidence to choose any further optimization; deployment-region changes require a separate measured decision.

## Stage 2: durable, private logging

Use the existing Supabase backend and diagnostic endpoint, with a new private diagnostic-event store and service-role-only write/read maintenance functions. Do not expose raw events through public or customer APIs. The engineer proposes seven-day retention with automated daily deletion and no new third-party vendor or paid plan change.

Store allowlisted event type, phase, outcome, safe refusal/SDK category, elapsed time, release, environment, server-derived browser container/family and synthetic correlation IDs. Server financial events are authoritative; browser reports remain untrusted observations. Availability probes are distinguishable from actual payment attempts. Never persist raw addresses, names, email, phone, card fields, provider source tokens, guest credentials, permits, raw provider messages, stacks, user agents or request bodies.

Use existing endpoint throttling and capped per-interaction events; also bound field sizes and total writes. Persist diagnostic events after the main response with a short independent deadline. A database/logging failure must not block checkout, change the payment response, create a retry of the payment, or produce unbounded fallback logs. Validate payloads at emitter, endpoint and sink. Give retention maintenance its own bounded service operation and heartbeat; do not make payment depend on cleanup success.

Add an explicit structured payment outcome to submission observability so outer HTTP 200 carrying an inner refusal is counted as payment_not_submitted, declined or uncertain as appropriate. Keep HTTP compatibility initially and monitor both layers. Include safe reasons for address refusals and dependency failures instead of only Error/unclassified.

Create additive local migrations and verify grants, RLS/exposure, cleanup, bounded writes and service-only access. No production schema or logging configuration is changed just by implementing the branch. Avoid exporting production evidence into the public repository.

## Validation and acceptance

Before each behavioral fix, reproduce the failure with a failing regression. Use the project's established Jest and browser harnesses for affected behavior; introduce no new test framework for these repairs.

Address acceptance must exercise review -> final preparation -> real repository serialization -> final payment, covering provider-valid addresses, accepted suggestions, explicit overrides, changed/missing apartments, changed address/owner/device/method, expired and malformed decisions, legacy orders and existing Apple Pay behavior. Include an adversarial changed-verdict fixture: a valid scoped accepted decision survives a later provider suggestion because the second provider call is no longer needed; unconfirmed addresses still fail. Test real reservation JSON storage in the database lane.

Approval tests use never-settling SDK calls, late settlement, suspended/resumed pages, successful long approval, cancellation races, retired generations, method cleanup, owner/cart/quote changes, expired security challenges and all four payment methods. Browser tests verify visible delayed guidance, usable cancel/recovery actions, trusted-click invocation, provider focus, route-handoff delay and ignored late callbacks.

Submission/recovery tests cover lost headers, held bodies, lost response after committed dispatch, duplicate clicks/tabs, account/guest changes and receipt recovery. Assert one provider dispatch and unchanged stock ownership. Run Chromium and WebKit regressions; simulated Instagram headers are not native Instagram evidence.

Performance comparisons use deterministic delay fixtures and staged measurements; no repeated provider verification for a matching saved decision. Logging tests verify safe categories survive every serialization boundary, private fields are rejected, financial refusals count correctly, the durable sink is bounded/nonblocking, and retention/access work in the database lane.

Run focused suites first, then applicable type/lint/format checks and full checkout browser/database gates. Keep source changes, local tests, remote CI, staging/provider results and native-device results distinct. Native iPhone/Instagram verification remains a release limitation until actually performed; the safe recovery behavior must be independently demonstrable without the device.

## Delivery and release

Keep the repair on the isolated branch based on current main, preserving the merged Afterpay trusted-click and Apple Pay diagnostic fixes. Build separate reviewable commits for address continuity, stalled-state recovery, measured submission optimization and durable logging in the authorized order. Do not mix architecture-branch work or unrelated files.

Use staging for schema and complete checkout qualification before proposing a production release. Browser fixture testing does not prove a real Square Sandbox payment. Exercise a real Sandbox payment for relevant methods where available; any merchant/device interaction the agent cannot perform is a documented release gate, not a fabricated pass.

Implementation and draft PR preparation are within the user's repair request. Merging, production migrations, deployment, enabling new production persistence, altering provider settings and incurring a new paid service are not inferred from this request; present concrete verified changes before those actions.

## Builder choices and open limits

The builder may choose internal module names, narrow helpers and precise event enum names while preserving these contracts. Soft delay (15 seconds), provider maximum wait (five minutes), handoff fallback (ten seconds), address-decision maximum (ten minutes) and proposed diagnostic retention (seven days) are explicit engineering proposals for approval.

There is no claim that a single provider bug explains every prior failure. The exact December 22 Shippo verdict and native Afterpay stall remain unavailable. The repair addresses the reproduced cross-boundary defect, makes waiting/recovery bounded and safe, and captures enough future evidence to diagnose remaining environment/provider failures.
