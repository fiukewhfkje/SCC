# Phase 6 SQLite-first manual writes: implementation checkpoint

## Scope and authority boundary

This checkpoint implements Phase 6 only. `mark_done`, `unmark_done`, `set_manual_note`,
`set_work_status`, and `resolve_blackboard_due_conflict` can be switched together from
Google-first to `SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX`. `import_course_plan`, collector ingestion,
reads, SCHOOL relay behavior, and Blackboard refresh behavior retain their prior authority.

The switch is fail-closed: an absent or unknown `SCC_WRITE_AUTHORITY_MODE` remains
`GOOGLE_PRIMARY`. The implementation checkpoint deliberately does not set the production flag.

## Transaction and idempotency model

Schema migration 3 adds:

- `mutation_receipts`, keyed by a stable caller-supplied or Worker-generated mutation ID;
- `manual_entity_versions`, with per-entity optimistic versions and the latest global authority
  generation;
- `google_mirror_outbox`, containing the downstream obligation in the same SQLite transaction.

The Durable Object validates again inside its serialized repository operation. A
`transactionSync()` callback checks the durable receipt, validates the target and optional
expected version, applies only the canonical application rows that changed, increments the
entity version and global generation, and inserts the receipt and outbox record before commit.
An injected failure after the application write proves that all application, receipt, version,
generation, and outbox changes roll back together.

Exact retries replay the stored result with zero new writes. Reuse of the same mutation ID for a
different operation, input, or actor fails with `IDEMPOTENCY_CONFLICT`. A semantic no-op stores
one receipt (needed to make that request safely replayable), but creates no application write,
version, generation, or outbox entry. The first valid Phase 6 request also persists the authority
activation marker so a no-op cannot leave later source mirrors able to replace manual domains.

The queue has a 1,000-entry backpressure boundary. A change that would exceed it fails inside the
transaction and therefore cannot commit canonical state without a downstream obligation.

## Delivery, retry, and stale protection

The foreground response is the committed SQLite result. A Worker `waitUntil()` drain is only the
fast path. The durable obligation is repaired by the Durable Object alarm and by the existing
ten-minute scheduled handler after SCHOOL and Blackboard complete.

Each queued entry is resolved to the latest canonical state for its entity at delivery time. An
older queue entry therefore carries the newest committed generation instead of replaying an old
delta. Google keeps the last applied generation per entity under the existing script lock and
rejects an equal or older generation before any Sheet access. Acknowledgement validates both the
queued entity and the current canonical generation before deleting only entries through the
delivered generation. Failures retain the entry with sanitized error state and bounded exponential
backoff from 30 seconds to one hour.

Cloudflare documents `transactionSync()` rollback-on-throw and synchronous SQLite transaction
semantics in the [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).
Its [alarm documentation](https://developers.cloudflare.com/durable-objects/api/alarms/) specifies
at-least-once execution and recommends explicitly rescheduling after caught downstream failures;
the implementation follows that pattern. The existing ten-minute cron is an additional repair
path if a Worker ends after commit but before setting the immediate alarm.

## Domain compatibility

- Legacy `ManualDone` stays separate from `ManualState` and never alters Schoology submission
  facts.
- ManualNote uses the existing whitespace normalization and exact-line deduplication, with the
  existing 1,000-character combined Google limit.
- ManualState preserves the existing status/override/note behavior.
- Due-conflict resolution requires the exact active Blackboard and PDF evidence, changes only the
  WorkItem and matching Reconciliation row, and writes the same
  `[SCC_DUE_RESOLUTION:<fingerprint>]` marker used by existing collector reconciliation.
- Phase 3 source mirrors overlay the SQLite-authoritative manual tables and protected conflict
  decisions, so source refresh cannot regress newer user state.
- Full backfill is blocked after Phase 6 authority is first exercised.

The dedicated `benchmark:scc-lite-targeted-write` record alone accepts `restore_marked_at` during
`unmark_done`; this bounded certification seam permits exact restoration of its pre-test audit
timestamp. Ordinary records reject the field.

## Write accounting

Mutation responses report exact logical application-row writes, bounded metadata-record write
estimates. A common first changed mutation is one application row plus five metadata records;
later changed mutations avoid rewriting the activation marker and use one application row plus
four metadata records. A semantic no-op uses zero application rows and one receipt. Duplicate
replay uses zero rows. The response separately reports one alarm row for a newly changed request
and zero for a no-op or replay.

These are logical records, not Cloudflare billing counters. Cloudflare counts index maintenance as
additional rows, deletes as writes, and each `setAlarm()` as one row written, as documented in
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
Production certification must therefore retain the exact application-row values while also
recording observed platform telemetry and the one alarm write for a changed mutation.

## Local certification

`./verify.sh` passed at this checkpoint:

- Apps Script benchmark self-test, focused pure tests, LMS storage tests, and syntax checks;
- 95 Node tests;
- 36 Workers-runtime/Vitest tests;
- TypeScript, oxlint, secret hygiene review, and Wrangler dry-run.

Phase 6 runtime tests cover atomic mutation/outbox commit, injected rollback, exact replay and key
conflict, semantic no-op, optimistic versions, monotonic version/generation, current-state delayed
delivery, acknowledgement validation, failed delivery and backoff, Durable Object alarm recovery,
Google apply/ack sequencing, Apps Script stale rejection before Sheet access, exact benchmark
restoration, ManualNote and ManualState separation, conflict evidence/marker preservation, source
refresh isolation, unrelated-domain preservation, and bounded logical row writes. Existing planning
tests continue to cover divergent rollback convergence and long-outage state-machine behavior.

## Activation and rollback gate

Activation requires an in-place HOME Apps Script deployment first, then a Worker deployment with
the implementation still Google-write-primary, a Phase 5 SQLite-read smoke, and finally the
explicit Worker flag change. Rollback after any SQLite-authoritative write is convergence-gated:
pause writes if needed, drain or repair every outbox entry, verify Google state/hash and zero
pending entries, then change authority. A flag flip while Google is behind is prohibited.

The temporary `*/10 * * * *` cadence, SCHOOL-first ordering, authenticated internal relay, and
`gcp:us-east4` placement remain unchanged.
