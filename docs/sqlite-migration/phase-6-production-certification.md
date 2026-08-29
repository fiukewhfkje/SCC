# Phase 6 production certification

Certified on 2026-08-29 (America/New_York) from branch `codex/scc-sqlite-migration`.

## Outcome

Phase 6 passed. Production manual mutations are SQLite-authoritative and transactionally create a
durable Google mirror obligation. Foreground responses no longer wait for Google. The temporary
migration/debug scheduler remains `*/10 * * * *`; SCHOOL still runs before Blackboard, the SCHOOL
relay remains authenticated, and Worker placement remains pinned to `gcp:us-east4`.

Final production state:

- HOME Apps Script deployment: existing deployment ID, version 27
- initial activated Worker version: `f4af5778-b2f4-414d-873e-2722c70ed97f`
- final Worker version after the bounded Google-read convergence check:
  `0a5be2c6-7d93-4b45-9776-52898ea5efaa`
- implementation checkpoint: `ea46871`
- authority configuration checkpoint: `03f7680`
- read mode: `SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK`
- write mode: `SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX`
- scheduled refresh: `*/10 * * * *`

## Exact production mutation and restoration

The dedicated `benchmark:scc-lite-targeted-write` row began with this exact state:

- `done=false`
- `marked_at=2026-08-29T04:05:17.000Z`
- note `Safe disposable benchmark record.`
- course `SCC Lite Benchmark`
- title `Disposable targeted-write benchmark`
- 16 ManualDone rows and 0 ManualState rows

Mutation `phase6_prod_cert_20260829_mark_001` used `expected_version=0`. It committed
`done=true` as generation 1/entity version 1 in 93 ms of Worker time. The response reported one
application-row write, five metadata records, six estimated logical records, no receipt cleanup,
one alarm row, and one durable pending Google obligation. An immediate SQLite-primary read returned
the new value while all counts remained unchanged.

An exact retry of that mutation ID returned the stored generation/version with `replay=true`, zero
application or metadata writes, zero alarm rows, and `REPLAY_NO_NEW_OBLIGATION`. A distinct semantic
no-op, `phase6_prod_cert_20260829_noop_001` with `expected_version=1`, performed zero application
writes, stored only its receipt, did not increment generation/version, did not create an outbox
entry, and did not set an alarm.

Restoration mutation `phase6_prod_cert_20260829_restore_001` used `expected_version=1` and the
benchmark-only `restore_marked_at` seam. It committed generation 2/entity version 2 with one
application row, four metadata records, five estimated logical records, no receipt cleanup, and one
alarm row. The immediate SQLite read exactly matched every baseline field, including the original
`marked_at`, and retained 16 ManualDone and 0 ManualState rows. A deliberate stale-version request
using version 1 was rejected with `STALE_VERSION` and made no change.

## Durable Google convergence

The fast durable drain completed both obligations. Replaying the exact restoration receipt after
the drain reported:

- authority generation 2 and Google generation 2;
- zero pending outbox entries and no oldest pending timestamp;
- no Google mirror error;
- zero writes, zero alarm rows, and `REPLAY_NO_NEW_OBLIGATION`.

To verify the downstream row rather than relying only on queue acknowledgement, Worker version
`61a44504-b855-446f-be75-2eaa6b4c096e` temporarily selected the existing `GOOGLE_PRIMARY` read
path while retaining SQLite write authority and the same scheduler. That read returned the exact
restored benchmark row, 16 ManualDone rows, 0 ManualState rows, `integrity.ok=true`, and no upstream
errors. The checked-in SQLite-primary configuration was immediately redeployed as final version
`0a5be2c6-7d93-4b45-9776-52898ea5efaa`; its next read again used SQLite and returned the same exact
state. No alternate write path, synthetic scheduler, backfill, or broad production mutation was
used.

## Integrity and preservation

The final production model reports:

- `integrity.ok=true`;
- 63 canonical/active work items, 248 evidence rows, and 121 active evidence rows;
- 0 ManualState rows and 16 legacy ManualDone rows;
- 0 unresolved reconciliation rows, duplicate candidates, invalid course references, orphaned
  state/evidence, unlinked ICS events, or unresolved source conflicts;
- 2 resolved source conflicts and no stale Blackboard ICS source.

The two intentional due-conflict resolutions remain intact: MM #3 Exam 1 Reflection retains the
Blackboard due date `2026-10-26T03:59:00.000Z`, and MM #5 Exam 2 Reflection retains
`2026-12-02T04:59:00.000Z`, each with both Blackboard and course-plan evidence still active. The
Phase 6 benchmark did not touch either work item, ManualState, source evidence, or any unrelated
manual record.

## Recovery and bounded-write evidence

Workers-runtime tests prove transaction rollback after an injected post-canonical-write failure,
outbox backpressure rollback, current-state delivery of delayed work, generation-checked
acknowledgement, failed-delivery retention, exponential retry, alarm recovery, and Apps Script
stale/equal-generation rejection before Sheet access. Production certification intentionally did
not inject a downstream failure; the real outbox/alarm path drained to generation parity and the
Google-primary read proved convergence.

The production changed mutations wrote exactly one application row each. Replay wrote none, the
semantic no-op wrote no application state, and all metadata/alarm counts stayed within the bounds
established by the local tests. No refresh or certification step broadly rewrote persistent
application state.

## Validation

The implementation checkpoint passed `./verify.sh` with 95 Node tests, 36 Workers-runtime tests,
Apps Script pure/LMS/syntax checks, TypeScript, oxlint, secret hygiene, and Wrangler dry-run. The
production gate additionally passed SQLite read-after-write, exact receipt replay, semantic no-op,
optimistic stale-version rejection, exact restoration, durable outbox convergence, Google readback,
final SQLite readback, integrity, and manual-domain preservation.

Phase 7 and later work are intentionally not included in this checkpoint.
