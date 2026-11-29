# Direct commerce analytics cutover

November 28, 2026 (America/New_York)

This is the rollout record for `codex/analytics-direct-commerce-replay`. PR #71's reliability and privacy repair passed all required checks and the owner merged it. This application change is a separate PR; merge and production release remain owner-controlled.

## Application behavior

- Commerce reports query committed Supabase facts through fixed, service-only aggregate operations. PostHog publication, connector state and observer proofs do not gate these reads.
- Seven `sole_behavior_*` Endpoints provide native activity and bounded observed-purchase evidence. Current local consent and purchase facts determine attribution. Failed sources leave affected metrics unknown while independent sections remain available.
- The Vercel analytics delivery cron sends minimal consented purchases with stable retry IDs. It no longer sends financial fact payloads. The old GitHub observer and connector resources remain temporarily for older deployments.
- Consent version 2 discloses analytics and masked checkout replay together. Older grants require explicit acceptance of the new notice. Ignoring or closing an undecided notice starts neither tool. The shield remains available on customer account pages and during preference outages; withdrawal also reaches peer tabs when storage writes fail.
- Replay is implemented behind a default-off flag. It excludes private checkout areas and provider frames, masks text and inputs, projects only safe layout/visibility values, and stops before payment UI, navigation, authentication uncertainty or withdrawal. Its ephemeral recorder identifiers are not linked to accounts or orders.

## Provider and configuration evidence

Both owner projects were paired and checked using existing credentials: staging `609594`, production `771344`, US Cloud. The seven new version-1 native Endpoints and eleven required variables were provisioned and read back in each. All seven queries plus the product purchase projection executed through the existing runtime read key and shared query budget in both environments; the application decoder accepted their results. Existing legacy Endpoints and source connections were retained.

The expired one-day setup credential was rotated with the same projects, scopes and one-day duration after the owner re-authenticated. Its value was stored only in the two manual setup Doppler configs through stdin; it was not committed, logged or synced to Vercel. A newly created, unused staging session definition from the partial first setup was hash-checked, backed up and replaced before provisioning the final definitions. No existing event data or deployed legacy definitions were removed.

Read-only provider checks confirmed IP discard, no fixed automatic native event expiry, replay disabled, and a separate 30-day replay retention setting. The matching `stg`, `stg_ci`, `prd`, `prd_ci`, `stg_analytics_setup` and `prd_analytics_setup` configs now explicitly contain the verified native retention policy and existing launch boundary. `NEXT_PUBLIC_POSTHOG_REPLAY_ENABLED` remains `false` in all six.

## Qualification and rollout

The owned PostgreSQL suite passed direct and mixed arithmetic, latest revisions, pending/failed publication independence, current consent and revocation, exact money, pagination/ranking, worker claims, source concurrency and ACL checks. Query-plan rehearsal used synthetic data only. Four independent reviews covered database, runtime, consent/privacy and replay; their actionable findings were fixed and re-reviewed. Actual installed-SDK Chromium checks covered consent lifecycle, wire and memory-buffer canaries, playback geometry/visibility and navigation/withdrawal aborts. Hosted query execution is recorded above; application and replay playback acceptance on the new staging release is still a deployment step.

1. Merge the application PR and let staging apply its four additive migrations and normal deployment. Confirm direct commerce and recorded activity in its admin page. Do not reactivate either existing dataset or rebuild historical data.
2. For replay, verify the matching PostHog console/network settings and access/sharing controls, then enable the staging project/flag and inspect a consented synthetic checkout recording. Keep production replay off until that staging acceptance succeeds. Enabling recording must not bypass the version-2 choice or blocked checkout boundaries.
3. Release the accepted application to production through the normal owner-controlled tag workflow. The production native query setup is already installed. Qualify replay separately before enabling its production flag.
4. Once both environments and supported rollback targets have moved, retire the legacy observer workflow and its unused tooling. Stop the two legacy financial connectors, then retire their reader credentials and unused remote definitions. Preserve historical migration files, order/customer/fact rows and consent records.
5. Revoke the two observer-scoped Doppler service tokens, remove the GitHub observer environment secrets/environments and observer-only repository variables, then delete `stg_analytics_operator` and `prd_analytics_operator`. Keep the manual setup profiles for occasional native query maintenance, retaining any shared read key still needed there. Remove temporary provisioning values after setup and revoke temporary write access.

The ongoing report system needs the application settings and minimal purchase-delivery cron. It needs no recurring sync-verification job. When changing PostHog's native retention policy, update the explicit retained-history boundary and month policy with that change; extending retention cannot restore history already deleted.

See [current operations](admin-analytics.md) and the [privacy research](../research/2026-11-28-consent-and-checkout-replay.md) for settings, scope and primary sources. Dashboard redesign and the rejected mockups are outside this change.
