# 2FA incident and checkout stock-change assessment — November 28, 2026

Status: read-only diagnosis, with a local synthetic reproduction. No application changes, session changes, MFA changes, inventory writes, or payments were performed.

## 2FA: failures are recorded, before code verification

Production Vercel project: soles-pro, prj_ROOpjgDuPj2405JzeR1yG4iRtFMf. Deployment dpl_GmTZgxR1fdHcKsDTZxHDbabCkc3M, release dba8d4c622529a15ab7106bdcc1dcef8678a0851.

Vercel shows five POST /api/auth/2fa/challenge/verify HTTP 500 responses:

- 4:51:08.684 PM Eastern
- 4:51:13.838 PM
- 4:51:38.475 PM
- 4:52:05.433 PM
- 4:52:06.502 PM

The error records are generic Error/unclassified. Vercel request-status query ID: 1834653894.

Supabase production edge logs show no MFA challenge or verification calls corresponding to these five failures. The earlier MFA challenge and verification at 4:41:08 PM both returned HTTP 200. These records do not support an incorrect-code diagnosis or establish a Supabase MFA service outage.

## Session sequence

The following Vercel and Supabase events align:

| Eastern time          | Event                                                         |
| --------------------- | ------------------------------------------------------------- |
| 4:50:42.802 PM        | GET /admin/analytics logs admin_guard_missing_admin_cookie    |
| 4:50:42.818 PM        | Supabase POST /auth/v1/logout returns 204                     |
| 4:50:43.137 PM        | Refresh-token request returns 400, refresh_token_not_found    |
| 4:50:53.694 PM        | New token request returns 200                                 |
| 4:50:56.272 PM        | GET /admin again logs admin_guard_missing_admin_cookie        |
| 4:50:56.281 PM        | Supabase logout returns 204                                   |
| 4:50:56.317 PM onward | User lookups return 403; auth logs identify session_not_found |
| 4:51:08–4:51:38 PM    | Three 2FA submissions return 500 without an MFA call          |
| 4:51:55.042 PM        | Another token request returns 200                             |
| 4:51:57.304 PM        | GET /admin logs admin_guard_missing_admin_cookie              |
| 4:51:57.311 PM        | Supabase logout returns 204                                   |
| 4:51:57.331 PM onward | User lookups again return 403/session_not_found               |
| 4:52:05–4:52:06 PM    | Two more 2FA submissions return 500 without an MFA call       |

This is a strong timing and code-path correlation. The investigation did not collect customer identities or browser session credentials, and it does not establish whether the /admin requests were manual navigation, another tab, or prefetching.

## Confirmed implementation behavior

- src/proxy/auth.ts:171 detects a missing admin_session cookie. At line 188 it calls signOutAndClearAdminCookie, whose line 61 calls supabase.auth.signOut().
- The normal admin login flow intentionally has not issued admin_session while MFA is pending: src/app/api/auth/login/route.ts returns requiresTwoFAChallenge without setting that cookie.
- src/services/admin-auth-service.ts:20 calls auth.getUser before any MFA operation. Any returned auth error is wrapped as Error('AUTH_ERROR') at line 27.
- src/app/api/auth/2fa/challenge/verify/route.ts:28 calls that service first. Its catch at line 82 maps AUTH_ERROR to HTTP 500; only UNAUTHORIZED and FORBIDDEN receive 401/403.
- Ordinary verification-code rejection follows a different path: verifyChallenge returns an error and the route returns 400 at lines 60–64.
- The five observed requests did not reach that code-checking path.

A local read-only synthetic diagnostic imported the real AdminAuthService and supplied a missing-session response. It returned:

`{"serviceMessage":"AUTH_ERROR","serviceCode":"AUTH_ERROR","currentRouteStatus":500,"challengeCalls":0}`

This verifies the application's misleading error mapping. It does not submit a real 2FA code, disable MFA, or bypass admin authorization.

## Diagnosis and bounded correction

The evidence points to application-driven session invalidation while an admin is awaiting MFA, followed by misleading generic 500 responses. A correct current code cannot succeed once the underlying login session has been removed; the code is never sent for verification in that path.

The bounded correction is to preserve a valid base login session when only the additional admin cookie is missing, keep protected admin content denied, and route the user through the appropriate MFA flow. Missing/rejected sessions should produce an explicit reauthentication response rather than an internal-server error. Preserve distinct handling for invalid/tampered admin credentials and transient upstream failures; do not remove MFA or weaken admin checks.

No corrective implementation or production qualification has been performed. The relevant auth files were not changed in stock-finalization commit 6c414c02.

Implementation follow-up: the pending-MFA session defect and error mapping have since been repaired locally and regression-tested; see [production-incident-fix-results-2026-11-28.md](production-incident-fix-results-2026-11-28.md). Production qualification still requires deployment.

## Could checkout be related to the stock changes?

**A regression in that release remains possible. The final atomic inventory reservation is not the observed failing stage.**

Commit 6c414c02, included in deployed PR #70, changed 49 files. Alongside moving inventory claim to final payment submission, it changed CheckoutClient, SquarePaymentMethods, CheckoutPaymentDialog, the checkout session guard, browser protection registration, and added /api/checkout/review and /api/checkout/submit. Describing this release as only a database stock change would omit relevant client changes.

The implemented order is:

1. Validate the basket, checkout identity, details, and quote.
2. Card/Afterpay run a nonreserving review before provider tokenization. Apple Pay begins its provider flow directly from the click.
3. After obtaining a payment source, submit the final server request.
4. The server claims inventory atomically, then issues the payment permit and dispatches payment.

src/Modules/Checkout/Source/Features/Preparation/prepare-checkout.ts:531 returns the review result before the reservation at line 592. The previous stock requirement deliberately keeps browsing, address review, and SDK approval nonreserving.

For the reported 4:40–4:50 PM window, Vercel showed cart validation and quotes but no review, submit, prepare, permit, or pay requests. Supabase edge logs also returned no reserve_checkout or checkout_payment_attempts requests, and the database had no new orders or payment attempts.

Therefore the evidence does not show a failing stock claim or an inventory race at final submission. It also does not rule out an earlier regression in the changed browser/session/validation paths.

An important qualification: /api/cart/validate returns HTTP 200 even when its JSON contains removed items or reduced quantities (src/app/api/cart/validate/route.ts:102–144). Its 200 status alone cannot establish that a customer's basket passed stock validation. Those response bodies and browser exceptions were not recorded for the two customers, so that possibility remains unresolved.

The admin session issue affects the account whose session is signed out; the evidence does not establish that it caused the two separate customer reports.

## Next evidence needed

Prioritize the reproducible admin-session defect and safe error classification. For checkout, compare the changed pre-submission flow under Safari with an in-stock basket, stock that changes during checkout, same-owner session rechecks, and provider cancellation. Collect bounded browser phases and outcomes without card data, payment tokens, addresses, arbitrary provider errors, or credentials. Do not reverse the stock-allocation business rule based only on the current symptoms.
