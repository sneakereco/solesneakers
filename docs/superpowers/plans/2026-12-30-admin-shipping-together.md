# Admin Orders Shipping Together Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let admins remove an uncreated label task by linking it to another order, restore it before purchase, and give all included orders shared tracking and one combined customer email per milestone.

**Architecture:** Add a direct companion-to-primary order reference. Extend the protected context/purchase adapter from Plan 1 so group mutation and purchase coordinate through the same database boundary. Reuse the existing fulfillment RPC, Shippo callback, notification outbox and email audit, without introducing an independent shipment system.

**Tech Stack:** Existing Next.js/React/TypeScript, Supabase/PostgreSQL, Shippo, persistent email outbox; Plan 1's Vitest harness, Node/PostgREST fixtures and Playwright admin/browser fixtures.

**Spec:** [Approved design](../specs/2026-12-30-admin-shipping-queue-and-address-recovery-design.md). Prerequisite: all tasks in [Plan 1](2026-12-30-admin-shipping-address-recovery.md), including its shared TypeScript contracts and repository methods.

## Global Constraints

- "Preserve every order, item, payment, tax amount, refund history, and customer shipping charge."
- "Only the primary owns the purchased Shippo transaction, label URL, creation audit fields, and actual postage cost."
- "All links point directly at one primary; chains and cycles are rejected."
- "Restore and reassignment are available only before the primary's label-purchase attempt starts."
- "Freeze the group order list and notification recipient in the persisted purchase event."
- "No automatic email on attach/restore. No automatic promotion to shipped on label creation."
- "No purchased-label voiding/refunds, split shipments, automatic grouping, automatic packaging math, customer shipping-charge changes, order cancellation/deletion, historical grouping, or separate shipping platform."
- Preserve Plan 1's purchase outcomes, validation, worktree/CI/evidence boundaries and release restrictions. This plan extends its execution branch; do not rebuild from the stale design checkout.

## Review Focus

- Similar street addresses with different units, email or recipient must never become eligible by fuzzy matching (Task 1).
- A stale modal restores or attaches while the other tab starts purchasing: exactly one valid operation wins, with no silent membership change (Tasks 1–2).
- Admin fulfillment of a companion, duplicate callbacks, or delivered-then-shipped events must not split the group or regress physical state (Task 3).
- Email retries after profile/group changes must preserve the purchase snapshot and must not mint a guest token for a different recipient (Task 4).
- Refund/cancellation before versus during/after purchase must respect the approved financial/physical separation and show attention without erasing actual purchases (Tasks 1, 3).

## File Structure and Interfaces

Create `src/lib/shipping/admin/group-policy.ts`, `group-commands.ts`, `group-notifications.ts`, `src/components/admin/shipping/ShipTogetherDialog.tsx`, and `ShippingCompanions.tsx`. Extend Plan 1's `contracts.ts`, `admin-shipping-repo.ts`, quote/purchase boundaries and existing admin/order/email consumers. SQL migrations own atomic group changes and physical projections; new TypeScript files each own policy, commands, or message adaptation.

Additional contracts in the shared `contracts.ts`:

```ts
type ShippingCandidate = {
  orderId: string;
  createdAt: string;
  itemCount: number;
  revision: number;
};
type ShippingGroupSummary = {
  primaryOrderId: string;
  orderIds: string[];
  revision: number;
  canRestore: boolean;
  attention: string[];
};
type ShippingMilestone = "label_created" | "shipping_update" | "delivery_confirmation";
type ShippingMailSnapshot = {
  primaryOrderId: string;
  orderIds: string[];
  recipientEmail: string;
  transactionId: string;
  trackingNumber: string;
  carrier: string | null;
  trackingUrl: string | null;
};
```

Keep snapshots server-only. All groups stay within the existing store; normalize only case/whitespace and established safe address formatting. Match the same nonempty customer email, recipient name, street, unit, city, state, postal code and country. Matching does not confer customer access to another order.

### Task 1: Atomic companion linking and restore

**Files:** Create `supabase/migrations/20261230161000_admin_shipping_companion_orders.sql`, `group-policy.ts`, `group-commands.ts`, `tests/shipping/group-policy.test.ts`, `tests/database/admin-shipping-groups.test.mjs`; modify Plan 1's contracts, repository and database fixture; regenerate database types from the owned fixture.

**Interfaces:** Export `listShippingCandidates(input:{actorId:string;orderId:string;query:string;page:number}, repo:AdminShippingRepository): Promise<{orders:ShippingCandidate[];hasMore:boolean}>`, `attachShippingCompanion(input:{actorId:string;orderId:string;primaryOrderId:string;expectedRevision:number}, repo): Promise<ShippingGroupSummary>`, `restoreShippingCompanion(input:{actorId:string;orderId:string;expectedRevision:number}, repo): Promise<ShippingGroupSummary>`. Define `AdminShippingRepository` as the shared adapter contract, with matching `listCandidates`, `attachCompanion`, `restoreCompanion` methods.

- [ ] Write `three_orders_one_queue_task_then_restore`, `different_unit_or_email_is_ineligible`, `no_cycles_or_chains`, `purchase_and_restore_one_winner`, and `refund_before_purchase_blocks_group`. Assertions: after B→A and C→A, `assert.equal(queueCount,1)`; after restoring B, `assert.equal(queueCount,2)`; linking creates zero mail events; an unknown/purchased attempt blocks both restoration and another purchase. Include same normalized email but different authenticated owners and require preservation of store/admin authority rather than buyer inference.
- [ ] Run `npm run test:shipping:unit -- group-policy` and `node scripts/test-checkout-hardening-db.mjs --mode fresh --test tests/database/admin-shipping-groups.test.mjs`; require missing-group behavior failures.
- [ ] Add `orders.ships_with_order_id` self-FK with delete restriction/index and trusted attach/restore RPCs; protect direct writes and preserve legacy unlinked rows. Lock all affected orders plus the prospective source's current companions in stable order, recheck membership/actor/payment/address/attempt state, bump relevant revisions, audit actions, and invalidate quotes. Reject self-links, chains, moving a primary with companions, and attachment with source/target labels or financial ineligibility. Before any purchase attempt, detaching a refunded/canceled companion remains allowed to repair the group, but that financially ineligible order must not appear in the paid label queue; this changes only the shipping link. Candidate search is bounded/paginated and resolves an entered short reference unambiguously; no raw arbitrary UUID link is accepted as evidence of eligibility.
- [ ] Extend `readContext`/`saveAddress`/`saveQuote`/`beginPurchase` from Plan 1 to use the canonical full member list. A group correction explicitly supplies exactly the displayed affected IDs and their current revision, validates once, and atomically updates all effective overrides. Square changes to unoverridden effective destinations, financial changes or membership drift invalidate purchase. Preserve the approved fixed-group rule after purchase starts; only a definite failed attempt reopens mutation.
- [ ] Run the group DB suite in fresh/populated modes and guarded PostgREST, plus Plan 1's persistence suites; require all pass and unchanged order totals/refund records.
- [ ] Commit Task 1 paths with message `feat(shipping): link and restore companion order tasks`.

### Task 2: Admin selection, queue filtering, and restore

**Files:** Create `src/app/api/admin/shipping/companions/route.ts`, `ShipTogetherDialog.tsx`, `ShippingCompanions.tsx`, `tests/shipping/companion-routes.test.ts`, `tests/browser/admin-shipping-together.mjs`; modify `src/app/api/admin/orders/route.ts`, `src/services/orders-service.ts`, `src/repositories/orders-repo.ts`, `src/app/admin/shipping/page.tsx`, `CreateLabelForm.tsx`, `src/app/admin/transactions/[orderId]/page.tsx`, and `src/types/domain/shipping.ts`.

**Interfaces:** Companions GET `{orderId,query,page}` calls `listShippingCandidates`; POST `{orderId,primaryOrderId,expectedRevision}` attaches; DELETE `{orderId,expectedRevision}` restores. Mutations return `ShippingGroupSummary`, and conflicts use 409. Extend the existing admin orders query with `shippingQueue=individual|companions`; apply this filter before pagination/counting. Return companion summaries on shipping orders; public order endpoints do not consume the candidate DTO.

- [ ] Write route and browser cases `select_primary_remove_and_restore`, `ambiguous_short_reference_cannot_submit`, `companion_filter_counts_before_pagination`, and `stale_selection_refreshes_without_success_toast`. Assert B disappears only from individual label tasks, is discoverable with Restore, A lists B/C and all items, and an eight/nine-digit phone correction remains possible. A paid primary with a refunded companion shows attention and cannot purchase until the group is repaired.
- [ ] Run `npm run test:shipping:unit -- companion-routes` and `node tests/browser/admin-shipping-together.mjs`; require feature-specific failures.
- [ ] Implement "Ship with another order", explicit candidate confirmation and the restore section/filter; reuse existing modal focus, asynchronous action and queue freshness guards. For an ineligible refunded/canceled companion before purchase, label the same detach operation "Remove shipping link" and explain that it will not return to the paid queue. Show all packed items/references and manual weight/dimensions reminder on the primary. Block child purchase actions even before primary tracking exists; provide a link to its primary in admin. Invalidate both cached queue views/counts only after confirmed mutations, and preserve unknown-outcome handling on network failure.
- [ ] Rerun both suites, Plan 1's address browser test and `node tests/browser/admin-transaction-detail.mjs`; require all pass and keyboard/modal behavior intact.
- [ ] Commit Task 2 paths with message `feat(admin): add ship-together selection and restore`.

### Task 3: Shared physical fulfillment and customer tracking

**Files:** Create `supabase/migrations/20261230161500_shared_shipping_milestones.sql`, `tests/database/admin-shipping-milestones.test.mjs`; modify Plan 1's label finalization RPC, SQL `record_shippo_tracking_update` and `write_staff_order_fulfillment`, `src/app/api/admin/orders/[orderId]/fulfill/route.ts`, `src/app/api/webhooks/shippo/route.ts`, `src/services/orders-service.ts`, `src/types/domain/checkout.ts`, `src/components/orders/OrderStatusView.tsx`, `src/app/(store)/account/page.tsx`, and the order repository projection if required.

**Interfaces:** Add shared SQL helper `advance_admin_shipping_group(p_primary_order_id uuid,p_status text,p_actor_id uuid default null)`, service/trusted-call only. Existing carrier and trusted fulfillment function signatures remain compatible; resolve a companion to its primary internally and return the caller's requested row where needed. Public `OrderStatusResponse.shippingTogether?: {primaryOrderId:string;orderCount:number}` adds references/count only; each order retains its own existing authorization.

- [ ] Write `one_purchase_all_ready_one_expense`, `manual_fulfill_child_advances_group`, `manual_fulfill_unpurchased_group_is_rejected`, `duplicate_callback_one_milestone`, `delivered_never_regresses`, and `refund_during_purchase_preserves_financial_state`. Assert primary alone owns label URL/created audit/cost, every member has ready/tracking projection, no order is shipped at label creation, later physical state advances for all, and refunded/canceled financial `status`, totals and refund records never change. Test a callback racing finalization: return 503 for unmatched shipping callbacks instead of acknowledging and losing the milestone; replay after finalization must update the complete frozen group. Document this retry behavior without claiming a provider callback is guaranteed to be replayed.
- [ ] Run `node scripts/test-checkout-hardening-db.mjs --mode fresh --test tests/database/admin-shipping-milestones.test.mjs`; require current single-match/primary-only failures.
- [ ] Finalize the primary receipt, member tracking/ready projections and a single primary notification in one transaction; copy no label ownership/cost fields to companions. Route carrier callbacks and the existing manual fulfillment RPC through the same group helper, preserving non-shipping/pickup paths and out-of-order protection. Use the frozen successful attempt membership, not arbitrary orders sharing a tracking string. Linked groups require a finalized label receipt before manual fulfillment; otherwise return 409 rather than bypassing an incomplete/unknown purchase. For legacy unlinked orders keep current fulfillment behavior. Preserve the frozen group after purchase begins and expose its pre-shipment refund/cancellation attention warning.
- [ ] Extend authorized per-order responses/account entries to show shared tracking/status and a ships-with reference; an order token never authorizes sibling retrieval or creates another token. Add assertions to `tests/shipping/companion-routes.test.ts` for guest B denied A's protected receipt despite the link, and normal account ownership preserved. Render primary references as plain text when no independently authorized target link exists.
- [ ] Run the milestones suite in both modes, the trusted-mutations authority database suite, `npm run test:shipping:unit`, existing Jest webhook/order-status coverage, and `node tests/browser/ux-account-auth.mjs`; require zero failures.
- [ ] Commit Task 3 paths with message `feat(shipping): propagate shared package milestones`.

### Task 4: One immutable combined email and a shared audit trail

**Files:** Create `supabase/migrations/20261230162000_shared_shipping_notification_audit.sql`, `group-notifications.ts`, `tests/shipping/group-notifications.test.ts`; modify `src/lib/checkout/checkout-notification-dependencies.ts`, `src/lib/email/orders/label-created.ts`, `in-transit.ts`, `delivered.ts`, `utils.ts`, `src/types/domain/email.ts`, `src/services/order-email-service.ts`, `src/app/api/admin/transactions/[orderId]/route.ts`, and Task 3 milestone tests.

**Interfaces:** Add optional `shippingTogether?: {orderIds:string[];orderLinks:Array<{orderId:string;url:string|null}>}` to `OrderTrackingEmailBase`. `buildShippingGroupMailInput(snapshot:ShippingMailSnapshot, deps:{readOwner(orderId:string):Promise<{userId:string|null;email:string|null}>;createGuestLink(orderId:string):Promise<string>}): Promise<{to:string;orderId:string;shippingTogether:NonNullable<OrderTrackingEmailBase["shippingTogether"]>}>` is server-only. Add protected `admin_shipping_notification_orders(notification_id,order_id)` for immutable membership/audit joins; delivery and notification identity remain on the primary.

- [ ] Write `one_email_lists_three_orders`, `snapshot_survives_profile_change`, `guest_link_requires_matching_recipient`, and `retries_do_not_send_per_member`. Assertions: one outbox event/send per package/milestone, HTML and text include A/B/C, label-ready says "will ship" and first-scan timing, in-transit/delivered use the correct physical milestone, and no guest link is generated when the current guest recipient differs from the captured recipient. No payment/billing details appear; unsafe URLs/order references are escaped by the existing helpers.
- [ ] Run `npm run test:shipping:unit -- group-notifications` and the milestones DB suite; require missing-combined-mail failures.
- [ ] Freeze `ShippingMailSnapshot` and notification membership when the label is finalized; queue later milestones from that same snapshot with `shipping:<transactionId>:<milestone>` deduplication keys. Suppress per-companion label and tracking triggers while preserving ordinary single-order events. Adapt the existing mail drain/templates with one combined body/subject and order-status links individually authorized for the recipient. Reuse lease/handoff, retries and SMTP audit semantics; do not claim inbox delivery from SMTP acceptance.
- [ ] Join the immutable notification membership for transaction-detail audit reads only after the requested order is admin-authorized. One send/audit record appears under every included order, without creating duplicate sends. Add database assertions for repeated/reordered events, a send followed by lost completion, and unchanged sibling payment/refund notifications.
- [ ] Run new email/DB tests and existing Jest `checkout-notification-dependencies.test.ts`, `checkout-notification-worker.test.ts`, and `reseller-order-notification.test.ts`; require all pass, including the legacy single-order templates and guest links.
- [ ] Commit Task 4 paths with message `feat(email): notify customers of orders shipping together`.

### Task 5: Complete-group qualification and operations

**Files:** Modify `tests/browser/admin-shipping-together.mjs`, `tests/database/admin-shipping-groups.test.mjs`, `admin-shipping-milestones.test.mjs`, `scripts/test-checkout-hardening-db.mjs`, `tests/browser/checkout-hardening.mjs`, `.github/workflows/ci.yml` only if Plan 1 hooks need extension, and `docs/operations/admin-shipping.md`.

**Interfaces:** No new product interface. Register group/milestone DB suites in both fresh/populated acceptance runs and the group browser suite in the existing browser shards; retain Plan 1's isolated unit runner/private evidence reporting.

- [ ] Add the end-to-end fixture `three_orders_restore_one_then_ship_remaining_pair`. Assert B/C attach, B restores, A/C receive one mocked purchase and one email per milestone, B remains independently queueable, customers see correct tracking, and all three retain the original shipping charges and financial records. Add quote invalidation after group address correction and correction after Square resync to the same journey.
- [ ] Run `node tests/browser/admin-shipping-together.mjs` and the group/milestone DB suites in fresh/populated modes; require the asserted complete journey, not just successful HTTP responses.
- [ ] Finish operational instructions for selection, restore cutoff, rejected matches, group attention, effective-address corrections, and purchased/unknown recovery; document that post-purchase package changes require manual support and never clear frozen membership automatically. Keep Monday's original incident cause explicitly unconfirmed without its matching Shippo evidence.
- [ ] Run `npm run test:shipping:unit`, `npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:jest`, `npm run test:checkout:db`, `npm run test:checkout:browser`, and the credential-free build in the existing CI fixture environment. Require all gates pass and a clean task-owned fixture cleanup. Distinguish mocked browser tests, real local DB/PostgREST coverage, and any separately authorized staging/provider checks in the completion report.
- [ ] Commit Task 5 paths with message `test(shipping): qualify linked-order fulfillment`. Deliver the implementation branch and validation evidence for review. Remote CI may be verified if a review is requested/authorized; merge, shared migrations, deployment and real label purchases remain separate actions.

## Coverage and Execution Handoff

Self-review completed: admin remove/select/restore is Tasks 1–2; purchase concurrency and address corrections reuse Plan 1 and Task 1; manual/carrier states and customer access are Task 3; immutable combined emails/audit/retries are Task 4; financial preservation, complete journey, CI and operations are Task 5. Eligibility includes recipient/email/unit and no fuzzy matching. No automatic grouping, postage math, purchased-label management or financial mutation is introduced.

Execute on the Plan 1 worktree after its gates pass. Preserve the selected execution method through both plans and the final whole-branch review; do not create competing implementations of the shared repository or RPCs.
