# Final-system regression hardening

## Coverage review

The final campaign reviewed production code, the complete Node and Worker suites, the opt-in import
certification suite, Apps Script pure/LMS suites, migration and certification notes, integrity
contracts, and deployment-gate tests. The matrix below records the protected final architecture.

| Area | Principal permanent coverage | Result |
| --- | --- | --- |
| Google Docs/Sheets fidelity | source-structure, undated-document, HOME/SCHOOL provider, source-rotation, import certification | rows, headers, sparse cells, calendars, prose/table coexistence, ordering, parity, and malformed-sibling isolation covered |
| Source current/history | source-structure Worker, undated-document Worker, collector ingestion, SQLite migration | adoption, no-op replay, bounded change/removal, deterministic structure, malformed current/history, and historical authority covered |
| WorkItem/Evidence/reconciliation | collector ingestion, course-plan import, LMS, import certification | stable identity, aliases, independent obligations, due conflicts, disappearance/reappearance, and idempotency covered |
| ManualTask | ManualTask contract and Worker suites | create/update/clear/status lifecycle, retries, intentional duplicates, resolution, context coexistence, isolation, and malformed integrity covered |
| `get_context` | phase4 boundary/shadow, semantic contract, Worker reliability, ManualTask and certification suites | empty/scoped/bounded/history/source-document/provider/fault-isolation behavior and zero synchronous provider reads covered |
| Time boundaries | Worker reliability, importer, ManualTask, collector scheduling, budget suites | midnight/month/year/leap, New York windows, due edges, natural slots, and UTC budget rollover covered |
| Collectors/LKG | HOME, SCHOOL, Schoology, Blackboard, Canvas, collector result/ingestion, certification | eligible/skipped/changed/unchanged/failure/retry/rotation/partial/stale-slot behavior and LKG preservation covered |
| Idempotency/write amplification | collector ingestion, phase6 writes, ManualTask, course-plan, certification | zero semantic writes on replay and bounded real transitions covered |
| Migrations | SQLite, backfill fixture, ManualTask migration suites | forward-only representative upgrades, repeat safety, data/history preservation, current no-op, and final integrity covered |
| Auth/deployment | signing, SCHOOL auth unit/Worker tests, pretraffic gate tests | missing/mismatch/correct auth, secret safety, exact-version identity, zero-traffic attachment, binding preservation, and promotion blocking covered |
| Outbox | phase6 writes, final-authority Node tests, alarms | enqueue/replay/success/failure/retry/ack and SQLite authority through downstream failure covered |
| Integrity/diagnostics | SQLite, diagnostics unit/Worker, ManualTask, source-document suites | duplicates, orphans, malformed structures/tasks, reconciliation, outbox, scheduler/breaker, and healthy false-positive controls covered |
| Failure injection | provider, reliability, auth, collector, outbox, certification suites | provider/parser/pagination/auth/outbox/replay/rotation failures and sibling/LKG isolation covered |

## Gaps strengthened and bugs found

Two reproducible violations were found during the campaign.

1. Collector ingestion used the provider observation timestamp as the write-budget clock. A delayed
   prior-period result processed after UTC rollover falsely classified current budget state as
   future-dated and blocked ingestion. The budget boundary now uses processing time; provider
   `observed_at` still controls source ordering. A named prior-period regression and the affected
   source/LKG suites protect the fix. Budget threshold tests now derive periods from their fixed
   run clock so they remain valid across calendar changes.
2. The SCHOOL Apps Script still sent a best-effort request to the retired
   `/internal/sqlite-mirror` route. The dead call, URL, function, and test hook were removed. The
   Phase 8B static regression requires both Apps Script projects to remain free of that dependency.

A fixed-seed, dependency-free generated-case test now exercises 64 sparse table structures with
empty/whitespace cells, optional repeated headers, incidental key order, round-trip validation, and
stable serialization. Seed `0x5cc11e` makes failures exactly reproducible.

## Investigated non-bugs and retained names

- `/phase4/context` and `/phase4/integrity` are historical names for the final canonical SQLite
  boundaries; removing them would remove production reads and integrity rather than migration code.
- `google_mirror_outbox` is the surviving, explicitly required one-way downstream manual
  compatibility obligation. It is not a Google read/write authority fallback.
- Snapshot translation and repository backfill/mirror functions remain unexposed for deterministic
  migration fixtures and bounded recovery verification. Production dispatch and notification paths
  are absent.
- Apps Script HOME/SCHOOL collectors still read their permitted teacher Google sources; Phase 8
  retires Google operational storage, not those source reads.

The campaign stopped after the matrix review, the two reproducible bugs were fixed and protected,
the fixed-seed gap was added, and all focused neighboring suites passed. No claim of mathematical
bug-freedom is made.

