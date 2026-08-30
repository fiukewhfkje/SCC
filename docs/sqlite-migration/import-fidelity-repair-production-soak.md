# Import-fidelity repair production soak baseline

Date: 2026-08-30

## Deployed checkpoint

- Branch: `codex/scc-import-fidelity-repair`
- Deployed code commit: `b208949ba237a0dd0a2c15500946a52bfd951a59`
- Worker version: `183d3e69-6cb9-4135-ba76-7dcbf5fb1ed8`
- Immediate Worker rollback version: `328181ed-1179-4eda-a2af-98d78dab2335`
- Schedule: `*/10 * * * *`
- Apps Script deployment: Version 5, unchanged
- Apps Script deployment ID: `SCHOOL_BRIDGE_DEPLOYMENT_ID_PLACEHOLDER`
- Apps Script source fingerprint: `f66cf2bbdf3a4db2b99d98cda1d2be5121dab5be`
- `main`, Phase 8B, legacy parser compatibility, and cold-recovery configuration were not changed.

## Validation gates

- Frozen weekly selector certification: 2/2 passed.
- Frozen Worker import certification: 11/11 passed without weakening expectations.
- Added production-derived certification regressions: external month-heading calendar topology and bounded canonical duplicate/synthetic repair.
- Final Worker import certification: 13/13 passed.
- Full repository gate: benchmark self-test, focused pure/LMS tests, Apps Script syntax, 138 Node tests, 84 Workers-runtime tests, TypeScript, oxlint/format checks, secret/config hygiene, Wrangler dry-run, and diff checks passed.

## Real-source results

- Physics multi-tab Sheets completed canonical ingestion after legacy logical source-context adoption. The one-time cutover wrote 196 application rows; the final forced replay and natural cycle wrote zero application rows.
- CSA ran after Physics, classified its structured Doc correctly, and completed the one-time 44-row canonical update. Final replay and natural cycle were unchanged.
- Biology's live calendar topology placed each `Month YYYY` heading in a paragraph before its weekday/date table. The generic structural repair created 61 canonical context rows in one bounded pass. Immediate replay and the natural cycle were unchanged.
- Calculus routine discovery selected the published current weekly source, used the authenticated Version 5 SCHOOL bridge, preserved structured cells/anchors, parsed weekday-prefixed rows, and completed the one-time 11-row update. Final replay and natural cycle were unchanged.
- Schoology completed recursive/paginated discovery and the configured section/assignment/event collection path. Final replay and natural cycle were unchanged.
- Blackboard completed against the real ICS source. After alias repair, a forced refresh remained unchanged and did not recreate duplicate work.
- No provider 429, retry loop, duplicate provider call, Canvas activity, or healthy-empty parse was observed.

## Bounded canonical repair

The protected operator plan identified 42 exact two-work Psychology alias groups. Every group contained one stable course-plan target and one legacy collector-created Blackboard alias. The plan covered 126 evidence rows, found no ManualState or reconciliation conflicts, and had zero blockers.

The atomic repair:

- re-linked all evidence to the stable course-plan work IDs;
- preserved all evidence and historical rows;
- archived 42 redundant collector work rows instead of deleting them;
- added resolved audit history for each merge;
- inactivated the one known synthetic certification evidence row;
- archived its isolated synthetic work row; and
- wrote a bounded repair audit checkpoint to system state.

The transaction used 345 actual SQL rows plus two accounting rows under the `PAID_MIGRATION` recovery envelope. No unrelated coursework row was rewritten or deleted.

## Post-repair production state

- Integrity: green.
- Canonical work: 211 total, 168 active.
- Evidence: 434 total, 248 active.
- Duplicate candidates: 0.
- Active synthetic certification evidence: 0.
- Orphan evidence/manual state: 0.
- Invalid course references and unlinked ICS events: 0.
- Unresolved reconciliation and source conflicts: 0.
- Outbox: 0 pending, 0 failed, converged.
- Write-budget breaker: `NORMAL`, state valid.
- HOME Google grant: present, encrypted credential healthy, required scopes valid.
- SCHOOL bridge: configured, authenticated, last-known-good present, no current error.
- `diagnose_system`: `HEALTHY`, no warnings or errors.
- `get_context`: production verification passed with 35 stable teacher-source refs and five Schoology courses.

## Natural-cycle evidence

The natural cycle that began at `2026-08-30T20:10:47Z` completed normally. It ran SCHOOL, Biology, Physics, CSA, Blackboard, and Schoology through the configured Worker scheduler. Every ingest reported:

- zero semantic changes;
- zero canonical application writes;
- three expected SQL telemetry/state rows;
- two accounting rows; and
- breaker state `NORMAL`.

The cycle drained the outbox check and ended `Ok` without a retry loop.

## Adjacent audit

The bounded adjacent audit rechecked explicit incomplete handling, independent dated blocks beside recognized tables, weekly stale-pointer fallback, recursive/paginated discovery, Schoology event horizon, stable identity, duplicate diagnostics, synthetic visibility exclusion, idempotent replay, and one-course failure isolation. The final selector and 13-case Worker certification suites remained green; no additional reproducible fidelity defect was found.

## Soak limitations

- The read-only diagnostic does not persist per-operation log telemetry, so exact natural-cycle write counts remain in Worker logs rather than the diagnostic payload.
- The diagnostic payload does not expose the Apps Script version/fingerprint; those were verified separately and remained unchanged.
- The deployed Worker reports its application version but has no configured build-commit variable; deployment-to-commit linkage is recorded in this baseline and Git history.

These are observability limitations only. No active source, integrity, auth, outbox, breaker, or fidelity blocker remains at this baseline.
