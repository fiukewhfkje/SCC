# SCC Durable Object write-budget circuit breaker

## Active and future profiles

`WRITE_BUDGET_PROFILE` is mandatory and strictly accepts exactly one of these values:

| Profile | Period | Warning | Degraded | Hard stop |
| --- | --- | ---: | ---: | ---: |
| `PAID_MIGRATION` | UTC calendar month | 5,000,000 | 10,000,000 | 20,000,000 |
| `FREE` | UTC day, reset at 00:00 UTC | 50,000 | 65,000 | 80,000 |

Production is currently configured as `WRITE_BUDGET_PROFILE=PAID_MIGRATION`. The profile is never
inferred from the Cloudflare plan or the date. An absent, misspelled, or unknown value prevents the
Durable Object from initializing, so mutations fail closed.

After downgrading to Workers Free, change the one Wrangler variable to
`WRITE_BUDGET_PROFILE=FREE`, run the normal complete validation, and deploy. No code or schema
change is required. A deliberate profile change starts the new profile's current accounting period
at one row, accounting for the state transition itself.

## Accounting boundary

`WriteBudgetGuard` owns the only storage object passed to repositories, collector ingestion, and
course-plan commits. Reads are allowed without a scope. SQL containing a mutation is rejected with
`UNSCOPED_SQLITE_MUTATION_REJECTED` unless the guard has established a budget scope. This makes a
new SQL mutation fail by default when its author has not categorized and estimated it.

For each logical operation the guard:

1. validates the persisted singleton budget row and rolls an old period forward deterministically;
2. rejects background work in `DEGRADED` and all normal work in `HARD_STOP`;
3. rejects an operation whose conservative reservation would reach the hard limit;
4. persists one preflight reservation for the estimate plus two counter writes;
5. sums each SQL cursor's actual Cloudflare `rowsWritten`, including index amplification;
6. persists one reconciliation adjustment so usage becomes actual SQL rows plus the two accounting
   rows.

This is two counter-row writes per logical mutation, never one counter write per SQL statement.
Semantic application no-ops report zero canonical application rows. Collector freshness and health
may still use the small, explicit metadata write set, and those real billed rows remain counted.

Hidden SQLite KV writes and alarms in `SccAuthState` reserve a conservative known-row amount through
the authoritative SCC SQLite object before mutating. Every `setAlarm()` in `SccDurableObject` is
likewise reserved and counted as one known billed row.

Initial migration/bootstrap cursor costs are accumulated and seeded into the first budget period.
Missing, unreadable, malformed, future-period, or internally inconsistent state produces
`WRITE_BUDGET_STATE_INVALID`; it is never interpreted as zero.

### Undercount/overshoot window

Reservations prevent a predicted operation from reaching either profile's hard limit. Reconciliation
normally makes the persistent total exact at the end of the synchronous SQL operation. The remaining
worst case is one in-flight SQL statement whose actual `rowsWritten` unexpectedly exceeds its
conservative estimate, plus an external hidden-KV/alarm write if Cloudflare bills more rows than its
known-row reservation. SCC mutation code uses bounded, mostly row-at-a-time statements, and a single
operation estimate is capped at one quarter of the active hard limit (20,000 rows for `FREE`, 250,000
for `PAID_MIGRATION`). A crash after reservation but before reconciliation overcounts rather than
undercounts. These bounds leave 20,000 rows of deliberate daily headroom in `FREE` and 30,000,000 rows
of monthly headroom below the Paid included allowance.

## States

- `NORMAL`: operations proceed.
- `WARNING`: operations proceed and emit high-visibility `WRITE_BUDGET_WARNING` telemetry.
- `DEGRADED`: foreground essential writes remain available; collectors, scheduled refresh mutation,
  routine mirrors, maintenance, auth cleanup, and outbox retries are suppressed.
- `HARD_STOP`: normal automated and foreground SCC writes return `WRITE_BUDGET_EXHAUSTED`. Reads and
  budget inspection remain available. Alarms return without rescheduling.

Important mutation logs include profile, period, operation category, provider/source where relevant,
semantic changes, canonical application writes, actual SQL `rowsWritten`, usage before/after, and
breaker state. Telemetry is emitted to logs and is not persisted per operation.

## Out-of-band alerts

`WriteBudgetGuard` observes breaker state without writing alert state to SCC SQLite or KV. It
publishes a structured alert for `NORMAL` to `WARNING`, `NORMAL`/`WARNING` to `DEGRADED`, any observed
state to `HARD_STOP`, and `WRITE_BUDGET_STATE_INVALID`. Each event includes the active profile,
breaker state, period, accounted usage, applicable threshold, operation category, provider/source
when known, timestamp, and error/reason.

The default `ConsoleWriteBudgetAlertTransport` emits one structured `WRITE_BUDGET_ALERT` record.
This is deliberately not a deployed paging integration or a dependency on ChatGPT Scheduled Tasks.
Cloudflare's log export/Tail Worker facilities can consume the record independently, and a future
Reminder PWA/Web Push adapter can implement the narrow `WriteBudgetAlertTransport.publish(event)`
interface. An asynchronous adapter must register its delivery promise with its runtime lifecycle
before `publish` returns.

Deduplication has two layers and adds no database writes: the Durable Object instance tracks the last
observed mode so repeated checks do not republish, and each event has a stable idempotency key derived
from profile, period, target state, and the persisted transition fingerprint. A future external
transport must use `event_id` as its idempotency key across Durable Object restarts. Recovery to
`NORMAL` resets transition tracking, so a later genuine warning emits a new event. Delivery is marked
before the transport is invoked; a throwing or recursively re-entering transport cannot weaken the
breaker, corrupt accounting, or create a notification retry loop. Transport failure falls back to a
structured `WRITE_BUDGET_ALERT_TRANSPORT_FAILED` error containing the original event.

## Operator recovery

`/internal/write-budget` is the only public Worker recovery surface. It is absent unless the dedicated
`SCC_WRITE_BUDGET_RECOVERY_SECRET` secret exists and requires its exact bearer value. `GET` returns
status. `POST` may only replace the current profile/period usage counter and requires a nontrivial
reason plus actor. The action stores timestamp, reason, and actor in the singleton row and emits
`WRITE_BUDGET_OPERATOR_RECOVERY`.

There is no breaker-disable flag and normal automation cannot call the repair primitive. Operators
must first understand and fix the root cause, then repair the counter to the defensible measured value.
Recovery/migration tools can run only after the counter is back below the applicable threshold.

Cloudflare references used for the accounting model:

- [SQLite-backed Durable Object storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/)
  (`SqlStorageCursor.rowsWritten` and index-row accounting)
- [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
  (SQLite rows written, hidden KV rows, deletes, and `setAlarm()` billing)

## Canonical ingestion ownership

The one routine path is provider → collector/read bridge → normalization → collector canonical
ingestion → SQLite. The old HOME post-refresh snapshot submission was removed, and
`/internal/sqlite-mirror` now returns `410 LEGACY_ROUTINE_MIRROR_DISABLED`. Whole-snapshot backfill and
repair remain available only through the existing authenticated Phase 2 operator route.

Operational freshness lives in `source_health` and `collector_state`. Equality-sensitive
`source_context`, `work_items`, `work_evidence`, and `sources` comparators exclude freshness fields;
an identical semantic fingerprint with a later observation time performs zero canonical application
row changes, no generation bump, and no outbox creation.
