# Checkout address and Instagram recovery

Approved scope: implement the follow-up repairs requested after the November 28 log assessment. The 422 responses establish address review, not a proven payment, stock, or Instagram failure. Production release remains separate.

## Behavior and constraints

- Explain rejected shipping addresses, require a correction before another identical check, retain both signed suggestion choices, and preserve cancellation, exact totals, ownership, stock and payment recovery rules.
- Classify Instagram separately from browser engine in safe diagnostics. Record only fixed address result/action enums, never addresses, full user agents, tokens or provider bodies.
- Offer Instagram shoppers instructions and a clean store-link copy action before payment. Explain that another browser may need a new cart. Never transfer session/recovery credentials or encourage changing browsers during an active or uncertain payment.
- Do not disable a working payment method based on user-agent detection. Treat detection as advisory, not authentication or a browser support guarantee.
- Exercise real checkout components in Chromium and WebKit with simulated Instagram user agents. Providers remain mocked. Physical Instagram testing is pending because the user has neither phone available; no claim of actual app/provider coverage.

## Task 1: Address review and diagnostic evidence

Write regressions for rejected/unchanged/corrected addresses, both suggestion choices and cancellation. Add fixed address result/action fields to the existing diagnostic schema, sanitizer and reporter. Add authoritative server validation-result evidence. Verify the actual server signer still accepts a confirmation from review and refuses changed scopes. Watch new tests fail before implementing.

Expected: focused Jest and checkout browser tests pass; rejected or canceled reviews submit no financial request, corrections and signed choices proceed with the exact reviewed address/total.

## Task 2: Instagram guidance and simulated browser checks

Add an advisory container classifier and a small checkout notice with explicit Safari/Chrome instructions and a copyable store URL. Hide it while paying or recovering an original order. Test iOS/Android Instagram signatures, ordinary browsers, denied clipboard, sensitive URL stripping, provider failures and uncertain-payment recovery. Never simulate native app success.

Handle Square's explicit `BrowserNotSupportedError` with fixed browser-switch guidance and a safe diagnostic code, rather than repeatedly suggesting a retry. This is based on the SDK error, not a user-agent support assumption. Reference: https://developer.squareup.com/docs/web-payments/exception-handling

Expected: Chromium and WebKit tests pass; no forced navigation or credential transfer, no change to provider gesture/ownership guards.

## Task 3: Qualification and review

Run affected tests, the checkout browser gate, type checking, lint and production build. Obtain one fresh whole-branch review as required by the inline execution skill, fix important findings and rerun affected gates. Document automated versus physical/provider coverage and the separate production release boundary.

Expected: reviewable branch with verification evidence and explicit remaining real-device gate.

## Review focus

Check clipboard failure and missing APIs, native dialog/Apple Pay gesture continuity, lost provider return and persistent recovery, shipping signature scope, unchanged invalid-address requests, strict diagnostic privacy and bounded event counts. User-agent simulation does not establish Instagram native app support.
