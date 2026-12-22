# Apple Pay failure recovery and diagnostics

Date: 2026-12-22
Status: Approved by the user in this chat on 2026-12-22

## Intent

Stop Apple Pay from silently disappearing after an initialization failure and retain useful diagnostic evidence for future Instagram browser failures when no physical iPhone is available for reproduction.

## Evidence

Production recorded three applePay/create/failed events in Instagram around 08:13-08:22 EST on December 22. Each was reduced to unknown/unclassified. Nearby shipping validation recovered after address correction. The precise provider cause and customer identity correlation remain unproven.

The deployed SquarePaymentMethods Apple Pay effect marks only TimeoutError DOMExceptions as visible load failures. ExpressCheckoutMethods otherwise hides unavailable Apple Pay. The same create diagnostic phase is used for initialization and cleanup failures. The diagnostic contract and lifecycle sanitizer discard arbitrary SDK names, messages and extra fields.

Local main is older than deployed SHA 04486f84497698d60902fa825367b27a7469715d. Implementation must start from refreshed origin/main or a verified descendant of the deployed source and retain the Afterpay fixes.

## Approaches

1. Generic failure message with existing logging: smaller UI change, but leaves production failures unclassified and does not satisfy diagnosis.
2. Explicit recovery state plus bounded SDK diagnostics: recommended. Addresses both requested outcomes while retaining the existing privacy boundary.
3. Arbitrary SDK messages, stack traces or full browser capture: rejected because provider payloads can contain private checkout data and the existing logging policy forbids their unrestricted emission.

The user approved approach 2 and authorized implementation in this chat.

## Customer behavior

For an active Apple Pay setup failure, keep the express checkout area visible and announce a clear message. Show Retry Apple Pay for potentially recoverable failures. For recognized unsupported methods/browsers, explain availability and retain other usable payment methods without an endless retry.

In Instagram, provide a concise suggestion to open the store directly in Safari; show it as recovery guidance, without claiming Instagram is the proven cause. Reuse any existing browser-switch safety guard so pending or unresolved payment recovery cannot be bypassed. Do not automatically open another browser, transfer checkout credentials or start a new payment.

Example message:

> Apple Pay couldn't load. You can use another payment method.
> If you're shopping inside Instagram, try opening the store in Safari.

Successful retry clears the failure state. Retired generations and cleanup failures must not hide a healthy current Apple Pay method or present a new customer error.

## Diagnostic behavior

Retain an allowlisted documented Square SDK exception name/category and supported codes, rather than reducing all unfamiliar documented SDK errors to unknown. Preserve the same strict validation at the browser emitter, diagnostic endpoint and logging sink.

Record a bounded Apple Pay stage distinguishing payment-request construction, shipping event binding, SDK initialization, cleanup and tokenization as applicable, with a generated attempt/generation identifier for correlation and elapsed time. Keep cleanup outcomes distinguishable from active initialization failures.

Include narrowly bounded browser capability flags, such as secure-context and ApplePaySession API availability, without performing new merchant-validation or payment requests. Retain the existing server-derived Instagram/browser classification. Log actionable failures at warning level, with successes and expected cancellation at an appropriate lower level and bounded event volume.

Do not log raw provider messages, stack traces, user agents, addresses, emails, phone numbers, card data, source tokens, merchant identifiers or payment payloads. Unknown errors remain explicitly unknown when the SDK supplies no safe recognized reason. This change cannot guarantee knowledge beyond the evidence the browser/SDK exposes.

## Scope and safety

Preserve shipping/address validation, totals, trusted-click payment opening, checkout ownership, anti-bot checks, payment recovery and other payment methods. No automatic payment retry or broader checkout refactor. No production deployment or provider configuration changes are included.

## Verification without a physical device

Use the project's existing test harness to reproduce non-timeout SDK rejection before the fix. Verify visible recovery, recoverable retry, recognized unsupported cases, successful retry, lifecycle cleanup/stale-generation handling and unaffected alternative methods.

Test that documented SDK categories, stage and capability flags survive browser-to-endpoint-to-log serialization, and that unbounded/private fields remain rejected or removed. Check telemetry failure does not affect checkout.

Run focused unit/component and diagnostics tests, type/lint checks appropriate to changed files, and relevant available browser regressions. Simulated Instagram/WebKit coverage must be reported separately from native iPhone/Instagram testing. Future deployed diagnostics provide the next live evidence; this proposal makes no claim that the underlying Instagram-specific provider failure has been fixed.

## References

- Square Apple Pay setup and support guidance: https://developer.squareup.com/docs/web-payments/apple-pay
- Documented Web Payments SDK errors: https://developer.squareup.com/reference/sdks/web/payments/errors
