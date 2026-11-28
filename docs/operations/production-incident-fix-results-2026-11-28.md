# Production incident repair results

Date: November 28, 2026 (America/New_York). Branch: `codex/production-incident-fixes`. Base: `dba8d4c622529a15ab7106bdcc1dcef8678a0851`.

These are application repairs and local verification results. No production deployment, live payment, provider configuration change, or schema migration was performed.

## Implemented

- **Admin MFA:** A verified staff login without the additional admin cookie remains signed in while protected pages redirect to MFA challenge/setup. Protected APIs return 403 MFA-required without a factor lookup or sign-out. Invalid or mismatched admin tokens remain rejected. All four MFA routes distinguish rejected/expired sessions (401 with a sign-in message) from temporary identity-provider failures (503). The regression tests reproduced the original sign-out and misleading 500 behavior before the repair.
- **Catalog pagination:** Recover PGRST103 and successful excessive pages through a fresh first-page read and, if needed, one last-page read. Recovery stops after three reads even if inventory shrinks again. Normal requests retain one product read; filters, counts, stock/publication rules and public cost redaction remain in place. Non-range failures propagate.
- **Operational logs:** The shared sanitized info sink survives the production console-removal compiler setting. Raw console.info remains removed. Catalog events and range/auth/transport failures retain fixed classifications, without arbitrary messages or private metadata. A test loads the real production config, compiles the actual bundled logger with Next's compiler, and executes it to verify this boundary.
- **Product cache:** Each cache fill, including stale background refreshes, owns a 15-second deadline. Cancellation reaches the Supabase product query. A public transport failure gets at most one retry inside the same budget; database/auth errors and cancellation do not trigger retry. This addresses the application lifetime/recovery gap; it does not establish why the provider closed the connections in production.
- **Duplicate public reads:** The service coalesces identical canonical taxonomy searches shared by concurrent product/facet reads. The memo belongs to one service/request, and failed lookups can be retried. Stock and access-settings cache lifetimes were not extended.
- **Checkout evidence:** Browser identity/review/tokenization/submission failures, cancellation, and SDK initialization failures can reach `/api/checkout/diagnostics`. Input uses a strict fixed schema, 2 KB streaming body cap, a separate rate-limit bucket and sanitized output. Reporting never awaits or changes payment results. Server verification/prepare/permit/payment phases record duration and status, including nested payment failures that an outer submit 200 would conceal. Browser `completed` means that phase returned; it is not proof that a charge settled.

## Checkout and stock conclusion

The final-payment controlled suite passes under both Chromium and WebKit, including stock conflict, changed quotes, owner rechecks, durable recovery, cancellation, timeout and late callbacks. A new provider-failure scenario verifies that the customer sees an error, the failed tokenization is reported centrally, and no financial submission occurs.

The customer's exact white-screen failure was not reproduced. WebKit with mocked APIs and Square is not a physical iPhone/Safari or real Square transaction. For the reported 4:40-4:50 PM window, no final inventory claim or payment submission was observed. The release also changed browser/session paths, so an earlier regression remains possible. Preserve final atomic stock allocation before charging; collect the new diagnostics after deployment to identify the failing stage.

## Validation

- Focused auth, catalog, real-SDK transport/cancellation, cache-background, privacy and phase tests passed after their relevant failures were observed.
- Integration: 5 suites / 42 tests passed.
- Controlled final-payment browser suite: 19 / 19 Chromium and 19 / 19 WebKit passed. APIs and Square were substituted; no customer charge was made.
- Actual production compiler logging test passed.
- Full unit suite: 249 suites / 1,940 tests passed. The Windows junction cleanup fixture required running outside the filesystem sandbox; no test was skipped.
- Final production build and standalone typecheck passed. Source/tests/scripts/config lint: zero errors, four existing warnings. Unrelated generated local artifacts make plain `eslint .` fail; those files were preserved.
- Fresh whole-change review found no Critical or Important issues. Browser-family labels identify brand, not engine: iOS Chrome/Firefox appear under their respective brand rather than Safari.

## Remaining hosted evidence

After an authorized deployment, confirm MFA completion with the staff account, repeat an excessive filtered catalog page, and verify named log events in the production Vercel project (`soles-pro`, not the locally linked staging project). Monitor cache failures and checkout phase timings before claiming an upstream connection or payment-latency improvement.

Image optimization was already deployed. Image traffic, font/bundle size, dynamic-page cache misses, aggregate tenant/auth/brand reads, and the four-sample checkout latency estimate were investigation leads, not established defects all fixed by this branch. No provider cost reduction or real-user performance gain is claimed. The separate broader checkout testing/staging design remains separate work.
