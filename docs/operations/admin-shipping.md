# Admin shipping

Validate and save effective recipient corrections in the label editor. The original order address remains available and later Square synchronization cannot overwrite an effective correction. Review suggestions explicitly, then validate and save again. Sender errors are corrected in shipping origin settings. A verification outage means unavailable; it is not a finding that a customer's address is invalid.

Rates expire after ten minutes and are bound to the saved address, origin, package and order revision. Request fresh rates after changes.

The label editor reviews the effective origin, recipient, included orders and carrier configuration together. Another tab changing any of them requires a reload and a new review before rates or a group correction can proceed. Carrier settings used for filtering remain bound through quote persistence and reservation; a disabled carrier cannot be purchased from a newly saved stale quote.

A label purchase reserves a durable attempt before contacting Shippo. Submitting, unknown and purchased attempts block another purchase. Use Check order label to recover a saved transaction. If the response was lost before its transaction ID was saved, find the Shippo transaction with metadata `adminlabel:<attempt UUID>`, enter that transaction ID and check again. Recovery reads provider evidence and never issues another purchase. Missing tracking or an empty order record is not proof of no purchase. Only a matching explicit provider rejection may reopen the task.

Successful finalization saves the receipt, label and notification work atomically. SMTP acceptance is not inbox delivery. Label creation means ready to ship; it does not mean the carrier has received the parcel.

Partial recovery responses retain previously confirmed carrier, postage, tracking and URLs for the same transaction. Use **Check order label** on the primary transaction detail even if its financial status became refunded or canceled; reconciliation remains available independently of the paid shipping queue and never submits a new purchase. Authenticated email links require a verified session and retain the existing per-order owner check; guest links still require their individual token.

Daily maintenance removes at most 500 old diagnostic, definite failed-attempt and unused expired-quote records. Unresolved and successful purchase receipts and referenced quotes remain protected.

The reported Monday December 28 incident at approximately 4:19 PM Eastern remains unconfirmed without its matching failed Shippo response. These changes address verified workflow weaknesses; local mocked browser coverage and disposable database tests do not establish that incident's cause.

Shared environment migrations, deployment and live postage purchases require separate authorization. Apply migrations in timestamp order before deploying code that consumes their RPCs.

Carrier callbacks that cannot yet match a finalized label return HTTP 503 with Retry-After. A callback may arrive during finalization; it must be replayed after the receipt is saved. This response requests retry but does not guarantee Shippo will replay it. Check provider history and reconcile missing milestones when necessary. Delivered packages never move backward to shipped. A manual shipped action on a companion advances the complete frozen package and retains all financial statuses.

Tracking identifies the frozen package before carrier evidence is checked. A missing saved carrier can still advance its unique package; conflicting carrier evidence requests reconciliation instead of falling through to single-order fulfillment. Callback resolution and finalization share the store lock, so a package cannot enter legacy routing midway through finalization.

## Shipping orders together

From an individual order, choose **Ship with another order**, select the eligible primary order, and confirm. Eligibility requires the same nonempty normalized customer email, recipient name and entire destination, including apartment/unit. This action removes only the separate label task. It does not cancel an order or alter any charge, item, tax or refund record.

Use **Shipping with another order** in the shipping queue to find companions. Before purchase starts, choose **Restore to label queue** to make a paid order independent again. For a refunded or canceled companion, **Remove shipping link** repairs the group without returning that order to the paid queue. A primary with companions cannot itself be attached elsewhere; restore its companions first. Chains and cycles are refused.

The primary editor lists all included orders and packed items. Enter the actual packed weight and dimensions manually. A group address correction explicitly applies to every displayed member, while retaining each original order address. Membership, effective-address, origin, carrier or revision changes require fresh rates.

Once a purchase attempt starts, the package is frozen unless Shippo explicitly confirms a definite no-purchase rejection. Purchased and unknown attempts cannot be restored, reassigned or cleared by a checkbox. Post-purchase package changes require manual support; this feature does not void labels, split packages or automatically clear frozen membership. Refunds and cancellations after purchase retain physical history and show a review warning before dispatch.

One customer email is queued for the package at label-created, shipped and delivered milestones. Label-created says the orders **will ship together**; it does not claim carrier possession. The captured recipient and order membership remain stable across retries and profile changes. Guest links are issued only after a matching current recipient is checked atomically. Shared audit entries appear under every included order. An explicit admin resend uses the same package snapshot and audit identity.

Expected application conflicts use SQLSTATE `PT409`, following [PostgREST custom HTTP errors](https://docs.postgrest.org/en/stable/references/errors.html#raise-errors-with-http-status-codes). Do not raise serialization failure `40001` for a deterministic business conflict: [Supabase documents repeated transaction retries](https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b). The guarded journey exercises a stale quote over HTTP with a bounded request.

## Staging handoff

This feature adds five migrations, in order: `20261230160000`, `20261230160500`, `20261230161000`, `20261230161500`, and `20261230162000`. They add protected address/quote/purchase diagnostics, retention, companion links, shared physical milestones, and immutable notification audit membership. Apply them through the existing staging release workflow before deploying the corresponding application code. They have not been applied to a shared environment by this implementation task.

Qualification separates mocked browser UI, a real disposable PostgreSQL/PostgREST journey using real application commands and mail auditing with Shippo/SMTP test doubles, and separately authorized staging/provider acceptance. No local result proves live Shippo acceptance or customer inbox delivery. Keep staging provider credentials in test mode for acceptance checks that purchase labels.
