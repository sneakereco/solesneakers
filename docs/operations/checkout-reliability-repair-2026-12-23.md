# Checkout reliability repair · December 23, 2026

## What changed for shoppers

A shipping suggestion that the shopper accepts, a confirmed choice to use the entered address, or a valid provider result now travels through reservation into payment. The reservation carries version 3 protection evidence containing a version 1 address decision tied to tenant, shopper, device, email hash, method, cart and full normalized address including apartment. Its lifetime is at most ten minutes, bounded by both the original confirmation and the order's eligibility. The database checks expiry after lock waits before allocating stock. A reused reservation keeps its original hold and decision. Expired, malformed or mismatched decisions require fresh validation. Historical server-confirmed override records and the Apple Pay wallet-address path retain their existing behavior.

The signed confirmation authorizes the exact selected address. The browser supplies the choice label for an accepted suggestion or explicit override. That label alone cannot verify an address or independently establish the shopper’s intent.

If final preparation explicitly reports that shipping verification was unavailable before reservation, the current fresh attempt can return to review. A retry requires a new approval. Resumed attempts and ambiguous responses stay in original-order recovery.

Continue with Afterpay becomes available only after the selected SDK method attaches. If setup times out after 15 seconds, the shopper can retry it. Once review completes, a separate shopper click opens Afterpay.

Before submission, an outstanding wallet approval shows a delay hint at 15 seconds. The shopper can cancel a local wait. At five minutes or after a change of shopper, device, cart, method or approved quote, the old result cannot submit. Browser suspension does not extend this deadline. Once submission may have started, preserve the original attempt and use its order-status recovery. A ten-second route handoff fallback keeps status available even while the Next loading boundary is on screen. The original observer has a 60-second observation window. A timeout alone cannot establish a payment result or authorize a second dispatch.

## Submission cost

One HTTP submission shares its tenant lookup across preparation and permit, while both stages continue to read changing eligibility. Final payment still reads the stored order and claims dispatch. The controlled comparison used four successful requests paired with four independent adverse requests covering changed pause, stock, price and financial review. Successful requests went from two tenant lookups to one and from 28 to 23 virtual milliseconds, with fixed costs of 5 ms per lookup, 7 ms per reservation and 11 ms per provider dispatch. A current address decision also removes one final Shippo call on eligible shipments. These numbers describe deterministic work counts and fixture time. Production p95 and p99 require measured release traffic.

## Release and rollback

1. Apply `20261223182858_checkout_address_decision_evidence.sql` before the application starts writing version 3 evidence through `reserve_checkout_inventory_v3`. An older database rejects the additional field.
2. Apply `20261223193649_checkout_diagnostic_events.sql` next. It creates private diagnostic storage and service-only operations. Verify both migration versions in the target environment with the normal migration reconciliation workflow.
3. Verify one bounded synthetic checkout in the target environment and correlate the inner financial result with the original order. Check preparation, permit, payment and dependency timings. Monitor the daily diagnostic maintenance record separately from checkout recovery health.
4. If the application must roll back, preserve both migrations and all financial records. Older readers may revalidate a version 3 suggestion and reintroduce the final-address refusal. Scope any recovery to the original order and its durable payment state. Rolling back the maintenance caller stops automated diagnostic deletion until a compatible worker resumes.

The staging workflow runs on pushes to `main` and has no manual dispatch. Hosted staging, migrations, provider configuration and live charges are outside this qualification. Before promotion, the release operator must verify the deployed SHA and migration order, representative Square Sandbox outcomes, Shippo responses, hosted timing and retention cadence. Native Apple Pay on an eligible iPhone and checkout inside Instagram require device evidence.

## Qualification evidence

[Checkout diagnostics and operational queries](./checkout-hardening-runbook.md#private-checkout-diagnostics) cover bounded rates, failures and maintenance.

WebKit's two-tab fixture exposed a timing limit. A raw oversized localStorage write from another renderer did not always become visible at Web Lock transfer. The fixture verifies refusal once the acting tab sees that oversized value. Normal cart mutation tests exercise the application writer, revision and quantity checks. Immediate visibility of arbitrary raw writes across renderers remains unverified.

The Task 5 baseline used application revision `8e292a01`. Local Jest passed 2,076 unit tests and 42 integration tests. Migration, runner and validation-scope checks passed 196 tests. Its PostgreSQL schema fingerprint was `a2b96b918f7e3dc8339cd65c41e4aaeb0b53209ca4b24c11d4c756c0e297403b`: fresh acceptance passed 192 tests across 20 lanes and the populated ledger passed 196 across the same 20 lanes. The additional fixture barrier/relay checks passed 14 tests, and every disposable project recorded cleanup. These database results precede the final post-lock address-expiry guard.

After the final review corrections, application and fixtures at `9a0731ac` passed 2,079 unit tests, 42 integration tests, nonincremental TypeScript, formatting, lint and the default Next production build. Chromium and Windows WebKit each passed all 68 observation cases, 77 final-payment cases and both installed Next held-navigation cases. These include same-owner receipt restoration, masked access recovery, fast-route device retirement, explicit pre-reservation shipping refusal and independent external receipt links.

The amended address migration produces schema fingerprint `75fb6821c314ba11c64404e73de10447f19cdcd75728ded0500216f0649c2cad`. Five relevant disposable database suites passed 69/69 fresh and 69/69 populated checks, including actual lock contention across address expiry. Fresh stock and discount-reservation entries ran at clean `d30b46f2`; the other eight clean entries ran at `9a0731ac`. Only client display, route transfer and browser fixtures differ between these two revisions. All eleven executions, including the repeated clean authority entry, verified cleanup. The earlier 40-lane campaign is historical evidence; the complete corrected-candidate campaign remains a remote CI gate.

TypeScript and the default Next 16.3.3 Turbopack production build passed with synthetic CI configuration. The build generated all 89 static pages on local Node 24.22.3. CI pins 24.14.1. Full lint completed with three warnings in unchanged auth, inventory and navigation files.

The installed Next 16.3.3 fixture holds both processing and success Flight navigation. It requires one original-order GET, its original credential and one purchased-cart settlement callback after the fallback. It uses the actual loading/outcome components with a synthetic starting attempt, provider, identity and order API. CI's checkout browser shard 4 includes this fixture. The PR workflow runs Chromium. Local Playwright WebKit coverage uses the Windows engine, distinct from iPhone Safari or the Instagram browser.

On application commit `8e292a01`, full Chromium and Windows WebKit runs passed all 56 purchase-capture, 66 observation and 63 final-payment cases. Chromium also passed all 50 checkout UX scenarios. The broader registry was covered across serial runs. Before the final Afterpay change, WebKit passed the full 94-case identity suite. Chromium passed the earlier 93-case matrix and the changed cases individually. Afterpay readiness and related scenarios passed 24/24 per engine on the final change. The price-freshness, checkout UI, shipping, admin and UX scripts explicitly launch Chromium even when the registry requests WebKit.

The two-tab guest test uses real HTTPS loopback transport with one disposable browser context. Both tabs recover one original order after a truncated first response. It checks the actual response's Secure, HttpOnly, Path=/ and SameSite=Lax attributes. Windows WebKit reported SameSite=None in Playwright's cookie metadata. Cross-site browser enforcement remains unverified. Chromium separately reports Lax in its cookie jar.
