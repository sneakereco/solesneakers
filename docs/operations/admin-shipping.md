# Admin shipping

Validate and save effective recipient corrections in the label editor. The original order address remains available and later Square synchronization cannot overwrite an effective correction. Review suggestions explicitly, then validate and save again. Sender errors are corrected in shipping origin settings. A verification outage means unavailable; it is not a finding that a customer's address is invalid.

Rates expire after ten minutes and are bound to the saved address, origin, package and order revision. Request fresh rates after changes.

A label purchase reserves a durable attempt before contacting Shippo. Submitting, unknown and purchased attempts block another purchase. Use Check order label to recover a saved transaction. If the response was lost before its transaction ID was saved, find the Shippo transaction with metadata `adminlabel:<attempt UUID>`, enter that transaction ID and check again. Recovery reads provider evidence and never issues another purchase. Missing tracking or an empty order record is not proof of no purchase. Only a matching explicit provider rejection may reopen the task.

Successful finalization saves the receipt, label and notification work atomically. SMTP acceptance is not inbox delivery. Label creation means ready to ship; it does not mean the carrier has received the parcel.

Daily maintenance removes at most 500 old diagnostic, definite failed-attempt and unused expired-quote records. Unresolved and successful purchase receipts and referenced quotes remain protected.

The reported Monday December 28 incident at approximately 4:19 PM Eastern remains unconfirmed without its matching failed Shippo response. These changes address verified workflow weaknesses; local mocked browser coverage and disposable database tests do not establish that incident's cause.

Shared environment migrations, deployment and live postage purchases require separate authorization. Apply migrations in timestamp order before deploying code that consumes their RPCs.

Carrier callbacks that cannot yet match a finalized label return HTTP 503 with Retry-After. A callback may arrive during finalization; it must be replayed after the receipt is saved. This response requests retry but does not guarantee Shippo will replay it. Check provider history and reconcile missing milestones when necessary. Delivered packages never move backward to shipped. A manual shipped action on a companion advances the complete frozen package and retains all financial statuses.
