# Checkout operations

Jacob Rushinski is the release operator and on-call responder for checkout alerts. Record the release SHA, UTC window, environment, alert codes, and the supportable local order reference in the restricted incident record. Keep request, attempt and order UUIDs in restricted correlation fields. Use route templates, event, operation, outcome and HTTP status for metric labels. Keep authorization headers, credentials, addresses, provider bodies and customer identifiers out of incident attachments.

## Read the checkout health signal

The existing authenticated cron reader can GET `/api/cron/checkout-health` with the server's cron bearer credential in the Authorization header. Read via the approved protected operations client. Each read takes a current PostgreSQL snapshot and returns `Cache-Control: no-store`. Public `/api/healthz` remains the process liveness probe. Existing `/api/readyz` checks application dependencies. Checkout recovery readiness comes from the protected endpoint.

- HTTP 200 means the snapshot passed the configured local alert checks. HTTP 401 means authorization failed. HTTP 503 with `health_unavailable` means the reader could not verify the snapshot. Check the protected probe credentials, migration version and DB connection. Do not infer an empty queue from that response.
- `workerLastSeenAt` is the earlier of the two successful end-of-sweep heartbeats. A missing worker makes the aggregate null. Compare the individual clocks to `observedAt`. Startup, a health poll and order-scoped prompt mail delivery do not refresh either scheduled worker.
- `manual_review` means a recovery job, notification or financial review marker requires investigation. Review count is obligations, so one order can have several. Use `correlation.alertOrderIds[alert]` for the specific triggering condition. The protected response retains `correlation.reviewOrderId` for review lookups. Unknown and pending payments, expired holds, overdue local recovery jobs, unsent mail and expired local leases each use the corresponding durable order foreign key. An older unbound queue job cannot implicate a younger local order below the alert threshold. An event-only job can have no verified order link. Investigate that receipt within restricted operations. Preserve unknown money, stock, immutable attempts and ambiguous mail handoffs. Reconcile independent payment facts and sent audit before choosing an authorized resolution.
- The initial local thresholds are more than ten minutes for the older heartbeat, unknown dispatch and oldest unsent mail, more than fifteen minutes for pending payments and more than five minutes for due recovery work, expired active holds and unprocessed Square webhooks. Any review obligation, expired lease or current database lock waiter raises an alert. Database connections at or above 80% of PostgreSQL `max_connections` raise an alert. These thresholds require calibration against the qualified workload.
- Use `queueDepth` for pending plus review recovery rows and `notificationDepth` for unsent mail including review. Oldest due counts already-due pending work, including an owned job in progress. Unknown age includes started dispatches and unknown attempts. Pending age uses the payment attempt's dispatch or creation time. Active lease gauges count unexpired Square, Shippo and SMTP slots. Expired leases include stale recovery, mail and dependency claims. Review mail safely through its outbox row and the independent sent audit. An authenticated refusal and ambiguous SMTP handoff have different retry rules.
- Connection pressure is the current PostgreSQL cluster backend count against the cluster connection limit. Lock waits count ungranted locks held up in this database at observation time. Managed pooler limits, platform quotas, historical lock durations, and worker capacity/fairness need deployment-side measurement.
- Inspect `pauseNewCheckouts` and `pausePaymentDispatch` independently. Missing/invalid versioned admission configuration reports `foreground_admission_unconfigured` and returns HTTP 503. New expensive work is gated while the existing database recovery paths retain four slots per dependency. With a valid configuration, compare its canonical JSON SHA-256, version, IP/global budgets and shared Square/Shippo caps to the run manifest. SMTP retains four slots. On a cap reduction, drain older writers and verify the deployed revisions. Avoid releasing holds or retrying ambiguous payments as an alert response.

## Request and worker measurements

The application emits structured JSON on stdout/stderr. Operational instrumentation sends no customer analytics. Optional browser measurement is disabled in this candidate. The prior startup gate checked deployment configuration and hostname only. An explicit current shopper-consent integration and its positive delivery/revocation tests remain dependencies for optional analytics. For a bounded UTC window from one release across all measured instances, aggregate `checkout_request` by route and HTTP status. Use nearest-rank p95 and p99 of `latency_ms`. Each row times the route handler through its returned response. Client/perimeter time and failures intercepted before the handler require separate perimeter and client measurements.

`checkout_admission` counts decisions by phase, operation, outcome and bounded denial reason. Preflight and locked dispatch-authority results have distinct series. A pause, quota refusal or observed follower creates zero new SDK calls. Address validation and coarse protection are distinct operations. The later distinct-key check retains the same request's single coarse charge. Group proxy denials and fail-open outcomes separately. Compare expected overload with unexpected 403/429 and 5xx results in the workload manifest. Count `checkout_gateway_call` at the Square CreatePayment invocation. Group temporarily by safe local order UUID to derive the per-order distribution, then discard the UUID from exported metrics. Persisted dispatch-start and actual SDK-call counts have different crash boundaries. The provider must independently qualify receipt and charging behavior. Keep lifecycle attempt state and observed follower decisions outside retry counters.

For approved, bounded **sanitized** NDJSON input, run the reducer locally from the repo root with the pinned Node 24 runtime. It reports exact route percentiles, status and admission counts, lease outcomes, attempted calls, distinct observed orders and maximum calls per order. Hold a single release/window in the input. It does not fetch logs.

```powershell
Get-Content -LiteralPath .\checkout-window.ndjson | node --require tsx/cjs -e "const fs=require('node:fs'); const {summarizeCheckoutEvents}=require('./src/Modules/Checkout/Source/Features/Operations/request-metrics.ts'); const lines=fs.readFileSync(0,'utf8').trim().split(/\r?\n/).filter(Boolean); console.log(JSON.stringify(summarizeCheckoutEvents(lines.map(s=>JSON.parse(s))),null,2));"
```

## Local alert drill and release evidence

Run `node scripts/test-checkout-hardening-db.mjs --mode fresh --test src/Modules/Checkout/Tests/Features/Operations/checkout-health.postgres.test.mjs` against its owned disposable PostgreSQL fixture. The drill records the two real heartbeat writes, places one synthetic order-bound recovery job in review, reads the aggregate as service role, and observes `manual_review` with that local order UUID. The configuration and queue are isolated from hosted workers and no message is sent. The service-role finish test records a synthetic sent audit, verifies the later review proposal finishes as sent, and confirms the old lease cannot finish again or resend.

Before promotion Jacob must verify the actual scheduler entitlement and cadence for each worker, deployment/runtime versions, shared cap behavior, latency/error budgets and pooler/platform signals. Current source schedules both workers every five minutes. The proposed one-minute cadence requires separate entitlement and measurement. The target alert channel, delivery configuration, delivery/acknowledgment test and actual on-call receipt remain open qualification gates. A local 503/drill supplies local detection evidence only. Inspect historical exposure/retention only through separately authorized protected access.

## Private checkout diagnostics

For a restricted UTC window and release, correlate runtime `checkout_browser`, `checkout_address_validation`, `checkout_phase`, `checkout_dependency` and `checkout_request` events using approved local identifiers. Browser `observed`, `delayed`, `timed_out` and `retired` states describe the SDK interaction. Read durable `kind = 'submission'` events for the inner outcome and status. An outer HTTP 200 can contain a 409 `not_submitted`. An unknown or pending result requires the original order's financial record. Diagnostics are best effort and cannot establish a missing charge.

Private SQL reads require the application's service role or an authorized database operator. Bind the release SHA and UTC window as parameters. This aggregate omits customer and request identifiers.

```sql
select payload->>'phase' as phase, payload->>'outcome' as outcome,
       payload->>'status' as status, payload->>'addressResult' as address_result,
       count(*) as events
from checkout_diagnostics.events
where lane = 'submission'
  and payload->>'release' = $1 and created_at >= $2 and created_at < $3
group by 1, 2, 3, 4
order by 1, 2, 3, 4;
```

The diagnostic endpoint allows a 2,048-byte body and a one-second body read. The existing proxy diagnostics budget is 30/minute. Each instance admits up to 24 persistence-eligible events per trusted IP per minute. Setup starts and requests without a valid trusted IP or interaction ID share a separate runtime-only bucket of 24 per minute. Both buckets count toward the instance limit of 240 events per minute. These counters reset on a minute change or instance restart. A browser emitter permits 12 events per interaction. SQL separately caps retained browser events for that interaction at 12 across instances. Budget drops may return HTTP 204.

| Private lane                  | Accepted writes per DB minute | Maximum retained rows | In-flight RPCs per instance |
| ----------------------------- | ----------------------------: | --------------------: | --------------------------: |
| Browser                       |                           240 |                80,000 |                           8 |
| Timing (phase and dependency) |                           600 |               120,000 |                          24 |
| Submission outcome            |                           120 |                40,000 |                          12 |

After-response writes have a one-second deadline and no retry. A maintenance RPC has a two-second deadline and one in-flight slot per instance. The fixed warnings are `checkout_diagnostic_write_failed` and `checkout_diagnostic_maintenance_failed`, limited to one per lane per process per minute. SQL saturation drops further writes in the affected lane. The independent submission lane retains its own capacity.

The existing five-minute expiration cron schedules one maintenance batch after recovery. Read the private heartbeat with service SQL.

```sql
select last_seen_at, completed_day, last_deleted
from checkout_diagnostics.maintenance
where singleton;
```

A batch deletes up to 1,000 diagnostic rows older than 168 hours, oldest first. The UTC daily guard closes only after the backlog drains. Seven days is the retention target. Rows may survive until the next daily sweep, longer during a backlog or outage. When a separately authorized operator needs one maintenance batch, the bounded service call below returns `backlog`, `complete` or `skipped`. Recovery, stock and financial tables have independent lifetimes.

```sql
select public.maintain_checkout_diagnostic_events();
```
