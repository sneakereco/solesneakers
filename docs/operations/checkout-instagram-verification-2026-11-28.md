# Checkout address and Instagram follow-up

The observed 422 review responses identified shipping-address review, not a proven card decline, inventory defect, or Instagram failure. This repair makes that step actionable and adds evidence for future reports.

Rejected addresses now explain what needs correction. An unchanged destination cannot be rechecked from the correction form; canceling and retrying reopens the last authoritative rejection locally for the same payment method, quote, contact and destination. Corrected addresses still go through server review. Both signed suggestion choices, exact totals, ownership, security checks and final stock claims remain in the existing flow.

Browser observations now distinguish an explicit Instagram marker from an unidentified container. A missing marker cannot exclude an embedded browser. Logs contain fixed classifications and address decisions, never full user agents, addresses or payment credentials. A terminal event retains a reserved slot within the existing 12-event limit.

Instagram guidance copies only the origin's `/store` URL. Clipboard denial or an absent clipboard API offers a selectable link. Instructions tell the shopper to paste that link into Safari or Chrome and explain that their cart may need to be added again. Guidance is hidden during active payment and original-order recovery. Explicit SDK-wide unsupported-browser errors stop indefinite loading across payment selections; method-specific errors affect only that method.

Automated coverage uses real checkout components and CSS in Chromium and WebKit, with synthetic iOS/Android Instagram user agents and mocked Square and application transports. It covers rejected/corrected/suggested addresses, cancel/retry, blocked approval, clipboard denial, supported methods beside an unsupported method, and reload during an uncertain submission. It does **not** exercise the native Instagram application, real wallet presentation, a provider app return, or a live/Sandbox payment transaction.

The user has no iPhone or Android phone available for a native Instagram test. That verification remains pending. When a device is available, compare the same controlled staging/Sandbox checkout inside Instagram and Safari/Chrome, especially the payment-app return and original-order recovery after interruption. This branch does not release production.
