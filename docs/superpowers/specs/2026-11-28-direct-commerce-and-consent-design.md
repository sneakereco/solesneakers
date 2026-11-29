# Direct commerce reporting and consented checkout replay

## Approved direction

The owner approved reading commerce analytics directly from Supabase, retaining PostHog for consented behavior and minimal purchase events, and removing the custom GitHub sync-verification job. The existing analytics layout remains; the rejected dashboard mockups are deferred. The owner also chose one optional consent choice covering clearly disclosed analytics and masked checkout replay. Names, contact details, addresses and payment details are personal information and must not enter replay payloads.

## Reporting

Read latest committed `analytics_fact_versions` and current consented order context, independently of PostHog publication. Preserve existing monetary definitions, unknown-versus-zero handling, activation, America/New_York calendar ranges, comparisons, filters, rankings, CSV bounds, admin/MFA authorization and private responses. Fixed service-role-only PostgreSQL operations aggregate financial, buyer, product, stock and operational records; no arbitrary-SQL RPC is permitted.

PostHog queries must read native behavioral events, not the mirrored financial tables. They supply traffic aggregates and bounded evidence for observed `purchase_confirmed` events. Match purchase event UUID/session/time against the authoritative order and currently active receipt locally. Financial order totals appear when committed; behavioral purchase conversion includes a purchase once PostHog observes its event. Label that measured scope explicitly. Merge source/product aggregates before ranking and pagination. Missing or truncated provider evidence cannot become a verified zero. Pure commerce must work with PostHog unavailable or disabled. Keep request/query limits at 20/15 seconds.

Use indexed, bounded database operations and the existing caching layer. Remove synthetic native-marker availability as a prerequisite for measured traffic. Keep activation, real retention limits and consent rules. Do not claim that a successful query proves every browser event was delivered.

## Consent and replay

Add an accessible close control. Closing without choosing grants no consent. Provide a persistent, keyboard/touch-accessible privacy icon with an accessible name and visible tooltip; retain a privacy-policy link and easy decline/revocation. Keep accept and decline similarly prominent.

Introduce disclosure version 2 for the new recording purpose. Existing version-1 grants do not authorize replay; require an affirmative acceptance of the updated notice. Legacy writers must continue issuing version-1 grants. Preserve grant identity where possible on explicit upgrade so later withdrawal still revokes the associated session/order context. Unknown, ignored, closed or declined consent starts neither analytics nor replay.

Replay is checkout-only, non-admin and opt-in. Watch recordings only in PostHog. Use bundled recording code, no external vendor script loading. Mask all inputs and text, block contact/address/order/payment sections and all embedded payment frames, and suppress network payloads, headers, console capture and unsafe URLs. Stop immediately on withdrawal, leaving checkout or losing authorization. Test actual serialized recording payloads with synthetic personal-data canaries. Do not claim pseudonymous analytics is anonymous or promise a retention period not configured in the owner project. Keep live recording disabled until its provider settings and privacy boundary have been verified.

## Rollout and retirement

The application cutover must coexist with the old production release. Keep legacy observer tooling isolated during staging cutover, because the production observer selects its deployed release from current main. Prepare a separate retirement change removing the workflow, old verification tooling and unused query code after both deployments have moved and legacy rollback dependencies retire. Do not disable the live job or delete operator credentials while old production depends on them.

Preserve historical facts, orders and migration history. Stop new full financial publications to PostHog while preserving bounded, deduplicated, consent-checked purchase delivery/retries. Retain manual setup only for behavioral query maintenance. Operator Doppler configs/GitHub tokens/environments become removable after the workflow has retired; no secret values belong in logs or source.

## Decisions delegated to implementation

Keep the current report envelope and row decoders. Use fixed SQL operations and bounded typed behavior evidence. Use one disclosed consent choice, not separate replay consent. Record compatibility and source-failure rulings in the task ledger. Merge and production release remain owner-controlled. Hosted configuration cleanup follows deployment; no destructive provider or database cleanup is part of local implementation.
