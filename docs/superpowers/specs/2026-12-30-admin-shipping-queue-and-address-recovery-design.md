# Admin shipping queue, orders shipped together, and address recovery

Date: 2026-12-30
Status: Approved by the user in conversation on 2026-12-30. Implementation planning authorized; execution method and release authorization are separate.

## Intent and agreed scope

Allow a reseller to remove an order from the label-creation queue before purchasing its label, specify the order it will ship with, and restore it before label purchase. When the remaining order receives its label, tell the customer which separate orders are in that package. Preserve every order, item, payment, tax amount, refund history, and customer shipping charge.

Also repair the confirmed shortcomings in admin address validation, error reporting, and correction. Do not describe the reported Monday failure as solved without evidence of its cause.

The user explicitly selected removing uncreated label tasks with restore, rather than combining or canceling purchased labels. They subsequently required selecting a companion order and explaining the shared package in the label-created email. Technical choices and additional behavior proposed below are the designer's calls, pending approval.

## Evidence and current behavior

- Production Vercel project `soles-pro` serves `www.solesneakersnc.com`. Its deployed commit checked during investigation is `74c1ec73fe3cc38c98b92fc7ad5d261255c5e822`, deployed December 28 at 15:11 UTC. The current local main checkout is older; implementation must start from the current upstream baseline in an isolated checkout and recheck the deployment.
- Customer shipping is collected with order payment. The admin first requests rates and later explicitly purchases a label through Shippo. A queue entry before this purchase is an unfulfilled order, not a purchased label.
- Order `9721dcc9-b332-451c-9797-b5f165be43f3` has a successful label recorded December 28 at 21:19:17 UTC / 4:19:17 p.m. EST. This does not identify the failed attempt or establish that it was a retry.
- Monday's requested Vercel log window is outside the project's one-day retention, and no drain is configured. There is no available Shippo connector or signed-in Shippo browser session. The original failed provider response remains unavailable.
- The deployed label endpoint collapses errors containing both `address` and `invalid` into a generic warning. The form then calls this a recipient-address problem even when the provider has not identified the recipient as the source.
- The admin's green address indicator is based on local formatting. `square_synced_at` establishes synchronization, not postal or carrier validation. The admin form has read-only recipient fields.
- Checkout already calls Shippo address validation. It can also accept an explicitly confirmed entered address after a suggestion. A later Square synchronization rewrites `order_shipping`, so admin label validation must check the exact effective address it will actually submit rather than treating checkout or synchronization as proof of carrier acceptance.
- Two other paid unfulfilled orders have eight- and nine-digit phone values and are blocked by the current admin's phone requirement. They are separate confirmed data/completeness problems, not proof of Monday's cause.
- Production `queue_label_created_notification` creates a notification for one order when its label is saved. `record_shippo_tracking_update` selects only one matching order using `limit 1`. Shared tracking therefore requires an explicit update to this path.
- Label-created, in-transit, and delivery emails already use a persistent notification outbox and email audit trail. Reuse those delivery and recovery mechanisms.

## Approaches

1. **Link removed orders to the order buying the label — selected implementation proposal.** Store a direct `ships_with_order_id` reference, keep the current label purchase workflow, and extend existing status and notification handling. This fits the user's chosen workflow with little new customer-facing behavior.
2. **Create independent shipment and shipment-item entities.** This accommodates split orders, multiple packages, and later label replacement, but adds a separate fulfillment model the user did not request. Defer it.

Hiding rows without a companion link cannot satisfy the new notification requirement. Editing email text alone would leave the other orders' status pages showing unfulfilled; the direct link must also govern shared tracking.

## Admin behavior

The action is **Ship with another order**, with explanatory text that this removes the order's separate label task. It opens a small prompt to search for and select the order whose label will cover the package. The server returns only eligible candidates; typing an order reference must resolve to a visible, unambiguous order before saving.

Example:

```text
Ship order #BBBBBBBB with another order
Order to create the label for: [#AAAAAAAA]
These orders will use one package and tracking number.
[Cancel] [Ship together]
```

After saving, order B leaves Review & Create Label, and A lists B among its companion orders. For three orders, link B and C directly to A. Keep B and C accessible in a Shipping section/filter for orders shipping together and in transaction details. Show their primary order reference and **Restore to label queue** while restoration is allowed. Reuse the existing admin visual style; exact layout is left to the builder.

Restoring B removes its link and returns its task to Review & Create Label. It sends no customer notification because nothing has shipped or received a label yet. Reassignment is restore, then select another primary order.

The primary label form must show all included order references and items, with a reminder to enter the packed box's actual weight and dimensions. The reseller supplies those values. There is no automatic package-size or postage calculation beyond the existing rate request.

## Eligibility and integrity rules

These are proposed defaults for approval:

- Both orders must belong to this store, be paid shipping orders eligible under the existing label policy, and have no purchased label, tracking or fulfillment evidence, active label-purchase attempt, or unresolved purchase outcome.
- Require the same customer email, recipient name, and full effective destination including apartment/unit. Compare normalized whitespace/case and established safe address normalization, without fuzzy matching or dropping unit information. An authenticated order also retains its existing owner checks; an address match alone never grants access.
- Destination changes require a saved, validated admin correction and a fresh eligibility check. Do not silently merge similar addresses or different buyers sharing a building.
- A source cannot link to itself. A primary cannot itself be a companion. A companion cannot own companions. All links point directly at one primary; chains and cycles are rejected.
- Linking, restoration, correction, and starting label purchase use server-side checks and atomic coordination. Stale tabs cannot attach or detach orders while purchase is underway.
- Restore and reassignment are available only before the primary's label-purchase attempt starts. A definite provider failure with no purchase can reopen these actions. A successful or unresolved purchase keeps the group fixed; this feature never cancels or edits a purchased label.
- If an existing refund or cancellation makes an order ineligible before purchase, show the group as needing attention, block label purchase, and allow the still-eligible unlabelled orders to be restored/reassigned. Do not change financial workflows or silently cancel companion orders.
- Once a label attempt starts, the frozen group describes the package the admin requested. A concurrent or later refund/cancellation never erases a real provider purchase, automatically detaches an order, or changes that frozen package. Preserve the existing separation between financial `status` and physical `fulfillment_status`: carrier updates may advance physical shipment state without changing a refunded/canceled financial state. Combined emails describe that fixed package, not a new financial promise. Show an admin attention warning for a refunded/canceled member of a package that has not shipped; changing the actual package after purchase requires the existing manual/support shipping process, outside the self-service restore action. This is the designer's compatibility default, pending approval.
- Recheck all destinations and membership when purchasing. If they changed after rating, require a fresh review and new rates.

## Persistence and label ownership

Use a nullable self-reference on orders, plus an index and administrative audit entries for attach, restore, and corrections. Enforce the group invariants server-side inside the database transaction, including the existing store authorization model. Existing orders begin unlinked; do not infer historical relationships.

Only the primary owns the purchased Shippo transaction, label URL, creation audit fields, and actual postage cost. Companions reference that primary and show the shared tracking; do not record duplicate label purchases or duplicate postage expense. Existing order totals and shipping revenue remain untouched.

Use a small persistent label-attempt record to associate the primary, group membership/version, effective address revision, origin, package, selected shipment/rate, provider transaction ID, and outcome. This supports the existing purchase flow, prevents unsafe concurrent changes, and retains recoverable provider evidence; it is not a general shipment system.

The server reserves the attempt and fixes membership before making the external purchase call. Do not hold a database transaction open over that call. A response lost after submission is an unknown outcome, not permission to purchase again. Preserve the existing support/recovery path and add durable provider identifiers when available.

On confirmed success, persist the primary label, all group tracking/ready-to-ship projections, and one notification event atomically. If persistence fails after provider success, keep the attempt in recovery with its transaction ID; do not allow a second purchase. No customer email is sent from an uncommitted result.

## Shipping statuses and emails

**Proposed notification choice:** one combined customer email per package milestone, addressed to the shared customer email, listing every included order. Avoid three nearly identical emails for three orders in one box. Reuse the existing outbox, audit, retries, and ambiguous-mail-handoff rules.

The label-created email says the orders **will ship together** and that tracking starts after the carrier's first scan. It must not say they have shipped merely because a label exists.

Example body:

```text
Your orders are shipping together

Orders #AAAAAAAA, #BBBBBBBB, and #CCCCCCCC will be packed
together under one shipping label.

Tracking number: ...
Tracking starts after the carrier's first scan.
[Track your package]
```

Include order references and authorized order-status links. Generate a guest access link only for an order whose recipient is the same verified group recipient; never turn knowledge of a primary order reference into access to unrelated orders. Never include billing or payment details in a shipping-together email.

Freeze the group order list and notification recipient in the persisted purchase event. Email rendering/retries must not silently change the set of orders. Give each milestone a stable deduplication key based on the primary and purchased transaction/tracking identity. Preserve audit visibility from every included order, even though delivery occurs once.

When the primary is marked shipped by the existing admin action or a carrier scan, move every linked order to shipped and send one combined in-transit email. When delivered, update all linked orders and send one combined delivery email. Protect against duplicate and out-of-order callbacks; delivered never regresses to shipped. Update the current single-match carrier callback deliberately rather than depending on duplicated tracking values.

Every customer's order-status page and account order entry shows the shared tracking and the appropriate label-ready/shipped/delivered state, with a short ships-with reference. Each order remains its own order and financial record. Existing single-order shipment behavior and notifications continue unchanged.

## Address validation and correction

The confirmed repair scope is the admin label flow. Preserve checkout's existing address review, override rules, pricing, payment authorization, and contact behavior. Do not redesign checkout or attribute every label failure to checkout.

1. **Check the actual label addresses.** Validate sender and recipient completeness and postal deliverability before requesting usable label rates. Apply the current domestic shipping policy and explicit field normalization; validate name/phone as separate contact requirements. Check phone digits according to the supported phone/country contract rather than raw string length. Keep apartment/unit details intact.
2. **Distinguish outcomes.** Show formatting completeness, provider-verified address, suggested correction, provider-rejected address, and temporary verification unavailability as different states. Replace the misleading Square-verified and format-only-valid claims. Temporary provider errors must not label an address invalid.
3. **Permit admin correction.** Allow an admin to edit the label recipient/contact before purchase and review provider suggestions. Preserve the original order/Square address and a protected audit of the correction; use a separate effective shipping override so a later Square sync cannot overwrite the admin's work. Never silently modify a customer's saved profile, original purchase record, or paid total.
4. **Require explicit review.** Save corrections only after the admin reviews them and validation succeeds. Do not automatically accept a changed unit or destination, invent missing contact digits, or bypass carrier validation. Retrying temporary validation failures is safe; retrying an uncertain label purchase is not.
5. **Keep groups consistent.** Each member's effective destination must match before it is attached. For an already-linked group, a shared destination correction requires explicit review listing all affected orders, and is saved atomically for their effective shipping destination. Original purchase addresses remain intact. Recheck after every membership/address change.
6. **Invalidate old rates.** Bind validation and rates to the reviewed effective sender/recipient, group revision, and package. Any correction, changed origin, or changed parcel requires fresh validation/rates before purchase. The server must verify this binding rather than trusting submitted IDs.
7. **Preserve useful provider errors.** Parse the provider's structured message source/code/type and all relevant messages. Distinguish sender, recipient, contact, package, expired rate, carrier, and provider failures. When the source is unknown, say so. Show safe actionable field guidance rather than a blanket recipient-invalid message.
8. **Retain diagnostic evidence.** Record stage, order references, provider shipment/rate/transaction IDs, outcome, and safe error codes in the protected attempt history. Do not put full addresses, phone numbers, credentials, or unsanitized provider payloads in runtime logs. Use protected order/override records for the actual address. Bound diagnostic retention using the existing operational maintenance conventions; the builder should choose and document its duration.

Public provider contract: [Shippo address validation](https://docs.goshippo.com/addresses/address-validation) describes both completeness and validation messages. Reuse the existing v2 validator where it can express the admin states above, extending its adapter as necessary. Provider validation does not guarantee later carrier acceptance; a carrier-specific rejection must still be shown accurately and kept for diagnosis.

Monday's exact cause remains an open evidence item, separate from these confirmed repairs. If access to the matching Shippo transactions becomes available, retrieve the original failed response and correlate it by time/order/provider IDs before identifying a cause. Do not make new live purchases to reproduce it.

## Scope boundaries

No purchased-label voiding/refunds, split shipments, automatic grouping, automatic packaging math, customer shipping-charge changes, order cancellation/deletion, historical grouping, or separate shipping platform. No automatic email on attach/restore. No automatic promotion to shipped on label creation.

No provider-side changes, live label purchases, production data corrections, migration application, merge, or deployment are included in design approval. Implementation and local/staging verification can follow the approved plan; publishing or live operations follow the user's subsequent authorization.

## Validation expectations

- Meaningful database checks for attach/restore eligibility, authorization, no chains/cycles, concurrent attach/restore/purchase exclusion, address revision changes, parent ineligibility, and durable unknown-purchase recovery. Include hosted safe-update compatibility.
- Three paid orders linked to one primary: two tasks disappear; restore returns one; only one provider purchase and postage expense occur; all remaining linked orders get the correct tracking and milestone state.
- Single-order regression coverage; both carrier and existing manual shipped paths; duplicate and stale callbacks; notification retry/audit visibility; one combined HTML/text email per milestone and no duplicate per-order messages.
- Guest and account order-status access remains scoped to the actual buyer. Reject same-address/different-email groups and mismatched unit/recipient.
- Address cases: valid, suggestion, rejected sender, rejected recipient, short phone, missing name, temporary outage, failed response parsing, preserved apartment, correction followed by Square sync, stale rates, and carrier rejection after postal validation.
- Browser coverage of the existing admin queue, companion selection, restore, correction/revalidation, and the included-order/email presentation. Use simulated provider responses for deterministic browser checks and distinguish these from live provider evidence.
- Read the repository's installed Next.js documentation before product code changes. Use existing relevant test harnesses; follow the current project preference for new tests without migrating unrelated suites.

## Left to the builder

Exact column/table/RPC names, the admin prompt's layout within existing components, validation adapter factoring, diagnostic retention duration, and focused test file placement. Keep additions limited to this workflow and reuse the existing admin authorization, request deadlines, mail outbox, and recovery infrastructure.

## Builder check

A fresh read-only builder review raised two planning questions: financial changes while label purchase is in flight, and refunds/cancellations after purchase. The compatibility default in Eligibility and integrity rules now explicitly answers both. Physical shipment history and frozen package membership remain separate from financial status, and this feature does not introduce purchased-label or financial cancellation behavior. These are proposed designer calls for the user to review, not previously approved business rules.

## Approval state

The user approved this full design in conversation on 2026-12-30 and requested its implementation plan. Descriptions of proposed designer calls above record their provenance; those calls are now included in the approved design. Review the implementation plans and select an execution method before product implementation. No merge, deployment, live label purchase, or production data correction is authorized by this approval.
