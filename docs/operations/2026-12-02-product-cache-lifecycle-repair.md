# Product cache lifecycle repair

The [incident investigation](2026-12-02-staging-product-cache-timeouts.md) reproduced an RSC cache refresh that outlived its response without platform lifecycle retention. Its overdue deadline then appeared in an unrelated request's logs.

## Repair

`retainProductCacheWork` registers `after` when the actual cache lookup starts. It waits for that lookup to settle, then drains the originating request store's pending revalidations and cache writes. Waiting for the lookup covers a client disconnect before the framework queues the refresh. Next.js is pinned to 16.3.3 because the bridge uses its private request-store and revalidation interfaces.

The 60-second description cache, independent 15-second read deadline, retry rules, and live price/availability reads are preserved. No migration or provider configuration change is included. The existing featured-items handler's request argument is made required to satisfy Next's generated route checks; Next already supplies that argument.

## Local verification

| Check                                          | Result                                                                          |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| Full unit suite                                | 253 suites, 1,974 tests passed                                                  |
| Jest integration suite                         | 5 suites, 42 tests passed                                                       |
| Fixture/network/process guard tests            | 9 passed                                                                        |
| Compiled Next cache scenarios                  | 13 passed with tracing off, 13 with tracing on                                  |
| Generated route types and standalone typecheck | Passed                                                                          |
| Repository formatting                          | Passed using repository and Git ignore files                                    |
| Lint                                           | No errors; 3 existing warnings, with ignored local scratch directories excluded |

The compiled RSC test was also run with the bridge invocation temporarily removed. It failed after a real `text/x-component` response with: `RSC refresh was orphaned at response close: no platform waitUntil retained it`. The bridge was restored before the passing runs and commits.

New coverage holds the original upstream refresh across RSC navigation, prefetch, and disconnect. It asserts a pending platform lifetime at response close, releases the read, waits for the lifetime to settle, and verifies changed cached content without a replacement read. Unit coverage separately holds the cache-write phase and tests request isolation and an early disconnect during lookup.

Local Windows Turbopack failed to launch a worker before application compilation. The runner's optional `--webpack` mode produced the local compiled evidence. CI and staging retain their existing default Turbopack builds; those remote results must be verified separately.

## Hosted verification

Pending the reviewed PR-to-main staging gate. No production release is part of this repair.
