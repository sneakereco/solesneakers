# RSC product-cache lifecycle repair

The user authorized fixing the reproduced lifecycle defect, adding RSC/prefetch regressions, and verifying the result on staging. The incident and correlated traces are recorded in `docs/operations/2026-12-02-staging-product-cache-timeouts.md`.

## Design

Keep the existing 60-second product-description cache, stale responses, independent 15-second fill deadline, retry rules, sanitization, and live pricing/availability checks. Register a request-scoped `after` callback synchronously when the product cache lookup starts. That callback waits for the lookup to settle, then drains the actual Next request's pending revalidations, including their cache writes, using the inspected Next 16.3.3 revalidation utility. Waiting for the lookup also covers a disconnect before the cache has queued its refresh. No process-wide work queue or cache is introduced.

## Approaches

The selected implementation is a small compatibility bridge for the installed framework. A callback that awaits only the database read is insufficient because it can release the invocation before the framework cache write. A framework upgrade would touch substantially more behavior; no stable patched upgrade has been qualified. The agent selected the bridge under the user's explicit repair instruction.

Pin Next to 16.3.3 because the bridge uses private framework interfaces. Keep those imports together in one module with the incident reference. A future framework upgrade must pass the lifecycle characterization and real compiled RSC tests before removing or adapting the bridge.

## Acceptance

- Existing cache behavior and checkout/pricing boundaries remain intact.
- An actual RSC prefetch can return stale data while its original held refresh remains registered with platform `waitUntil`.
- The retained promise stays pending through both the read and cache-write phases; successful work does not emit deadline errors on later unrelated requests.
- RSC navigation, prefetch, disconnect, cold/warm behavior, and existing fault/recovery controls are covered with the compiled application.
- Staging verification identifies the exact deployed source, correlates start/headers/completion by read ID, leaves the browser idle beyond the deadline, then checks unrelated requests for delayed errors.

Production release remains outside this repair. Staging follows the repository's PR-to-main deployment gate. No changes to auth, inventory, provider configuration, or migrations are needed.
