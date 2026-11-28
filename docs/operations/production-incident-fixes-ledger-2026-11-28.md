# Production incident repair ledger

Base: dba8d4c622529a15ab7106bdcc1dcef8678a0851. Branch: codex/production-incident-fixes.

The user approved implementing the documented repairs and the 2FA correction. Execute inline without repeating design/execution permission questions. Existing audit artifacts remain separate from unrelated earlier image/email reports.

- Baseline from the assessment: 15 tests passed across catalog taxonomy, lifecycle logging and store-lock layout.
- Ruling: use the current checkout on the dedicated branch, as permitted by the approved repair design; preserve all pre-existing untracked files. Branch creation required sandbox escalation and succeeded.
- Ruling: checkout and network symptoms need regression evidence; diagnostic/handling improvements must not be described as a verified provider or real-Safari fix.
- Task 1 started: admin MFA regression tests.

- Task 1: complete. RED reproduced missing-cookie sign-out and 401/503 mapped to 500; GREEN guard preserves login, denies access and routes through MFA. Focused auth/guard suites: 28 passed; real Supabase SSR fixture: 4 passed. Commit 681ca247. Subsequent API refinement avoids an unnecessary factor lookup; updated analytics proxy assertions preserve denial and no-sign-out.
- Task 2: complete. RED covered range rejection, empty/price-sorted excessive pages and shrinking collection. GREEN catalog suites: 11 passed. Commit 1922a127.
- Task 3: complete. RED showed dropped catalog classifications and no info emission after the real production compiler. GREEN compiler/privacy suites passed. Commit 987c6cbc.
- Task 4: complete. RED showed duplicate canonical searches, no transport retry and missing SDK cancellation. GREEN catalog/cache/deadline suites: 37 passed; additional stale-background lifetime test passed. Commit b883328a. Ruling: the public read owns a finite fill budget independent of its request waiter, retains one transport retry, and preserves provider errors; underlying remote socket cause is still unproven.
- Task 5: complete. Existing 18 checkout scenarios passed in Chromium and WebKit. RED new provider-failure browser case showed no central diagnostic; GREEN 19 scenarios passed in each engine, including visible failure/no financial submission. Strict schema/privacy/body-limit/quota/failure-isolation and server phase tests passed (19 focused tests). Ruling: do not alter provider/modal/stock behavior without a reproduced defect; add bounded evidence instead. Browser brand classification is intentional and is not a rendering-engine label.
- Review: one fresh reviewer examined committed and working-tree code; no Critical or Important defects. Minor browser brand versus engine caveat documented.
- Ruling: preserve concurrent documentation commit 6f38a146 and ongoing edits to its separate checkout-testing design; they are not this repair's implementation and must not be staged accidentally.
- Ruling: preserve all unrelated pre-existing image/email/.tmp artifacts. Local diagnostic/build output is not deployment or real-provider qualification.
- Final verification in progress: integration 42 passed; Next production build and standalone typecheck passed. Initial full unit run: 247 suites / 1937 tests passed, two stale analytics-fixture expectations corrected, one sandbox junction failure passed when rerun outside sandbox. Final full suite rerun started.
- Ruling: plain `eslint .` traverses pre-existing generated .cache/.playwright/test-results files and reports unrelated errors. Verify repository source/tests/scripts/config separately; leave generated artifacts untouched.
- Task 6: complete. Final full unit suite: 249 suites / 1,940 tests passed (210.657s), no skipped tests. Integration: 5 suites / 42 passed. Browser: Chromium 19/19 and WebKit 19/19. Production compiler test passed again. Final Next build and standalone typecheck exit 0. Source/tests/scripts/config lint exit 0, four existing warnings, zero errors. Source/test diff whitespace check passed.
- Task 5 and final MFA API refinement recorded in commit 8676a943. All implementation changes are committed and reviewed.
- Ruling: retain the dedicated local branch as the reviewable delivery. No merge, push, production release or payment was requested/performed. Hosted qualification and the separate broader staging/browser testing program remain outstanding work, not a claim of this repair.
