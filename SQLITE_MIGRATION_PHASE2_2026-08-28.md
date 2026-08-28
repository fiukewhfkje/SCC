# SCC Lite SQLite migration — Phase 2 backfill and parity

## Scope and production authority

Phase 2 added a signed, read-only Google snapshot export and an authenticated internal Worker route for deterministic backfill, detailed parity validation, status inspection, and direct SQLite-path benchmarking. The migration route is not an MCP tool. Its transient `SCC_SQLITE_MIGRATION_SECRET` was deleted after the run, and the public route now returns `404` until an operator deliberately provisions a new credential.

Google Sheets and Apps Script remain authoritative. Production `get_context`, `mark_done`, `unmark_done`, `set_work_status`, `set_manual_note`, Blackboard refresh, SCHOOL refresh, and all HOME/SCHOOL bridge behavior retain their pre-Phase-2 paths. There is no dual-write, shadow read, SQLite read cutover, SQLite write cutover, or SQLite authority.

## Snapshot and consistency

The final authoritative snapshot was captured at `2026-08-28T11:46:59Z` and rerun unchanged at `2026-08-28T11:47:42Z`. The source hash was identical on both runs:

`735d37e0505c5034b0b39a9daca6970029d146d2ab75cef00cb416a9d6941709`

Apps Script takes two complete reads under the HOME script lock and rejects the snapshot unless their hashes match. This detects concurrent writes from the separately deployed SCHOOL bridge. After the SQLite transaction commits, the Worker takes another double-read snapshot and refuses to claim parity unless its hash still matches. The final runs passed `DOUBLE_READ_MATCH_AND_POST_BACKFILL_HASH_MATCH` on the first attempt.

Backfill replaces all translated tables in one synchronous SQLite transaction. A failed replacement rolls back and records `FAILED_ROLLED_BACK` without discarding the previous completed snapshot. Missing legacy timestamps use a fixed epoch sentinel rather than a run timestamp. Native logical IDs are preserved exactly; Google concepts without native IDs use deterministic IDs derived from their stable section/owner or `source_ref` identity.

## Final live counts

| Concept | Google snapshot | SQLite |
| --- | ---: | ---: |
| Courses | 6 | 6 |
| SourceTargets | 5 | represented among 8 total sources |
| CourseSources | 3 | represented among 8 total sources |
| SourceContext | 429 | 429 |
| WorkItems | 63 | 63 |
| Active WorkItems | 63 | 63 |
| WorkEvidence | 248 | 248 |
| Active WorkEvidence | 121 | 121 |
| ManualState | 0 | 0 |
| ManualNotes | 1 | 1 |
| Legacy ManualDone | 16 | 16 |
| Reconciliation | 183 | 183 |
| Open reconciliation | 0 | 0 |
| Resolved reconciliation | 183 | 183 |
| SourceHealth | 6 | 6 |

The 183 resolved reconciliation rows are the actual live history: 181 resolved historical unlinked-ICS records plus the two resolved due-date conflicts. Phase 2 preserves this history rather than reducing it to the two conflicts called out in the earlier baseline.

Detailed row comparison returned no mismatches. Every WorkItem ID matched, every WorkEvidence ID and WorkItem/source relationship matched, active/inactive evidence matched, ManualState and ManualNotes matched, legacy ManualDone (including explicit false) matched, reconciliation matched, and source-health/LKG/TTL state matched. AP Calculus BC remained SCHOOL-owned. The blank AP Statistics source target is represented without invented ownership as an inactive `SYSTEM`/`UNCONFIGURED` source plus its `NO_SOURCE` health row.

## Historical conflict verification

- `work:a02ebb6c:269797aa-22a7-4a7d-b81b-4e01a341d490` — **MM #3 Exam 1 Reflection** retained canonical due `2026-10-26T03:59:00.000Z`, Blackboard evidence `evidence:fa69a5a0`, PDF evidence `evidence:fc0c82b0`, and resolved issue `issue:4285db03`.
- `work:1df3dc68:7db4b892-d2d4-41ed-be95-aaa9581a2afb` — **MM #5 Exam 2 Reflection** retained canonical due `2026-12-02T04:59:00.000Z`, Blackboard evidence `evidence:54b827b4`, PDF evidence `evidence:7d79e75c`, and resolved issue `issue:fbf77f60`.

Both records passed the explicit canonical-title/due, dual-source evidence, and resolved-audit checks.

## Idempotency

The final unchanged-source rerun completed successfully with the same source hash and the same 6/8/429/63/248/0/1/16/183/6 table counts. It created no duplicate rows or IDs and returned no parity mismatches. Focused Durable Object tests additionally verify that translated data timestamps remain unchanged across reruns and that a uniqueness failure rolls back to the previous completed snapshot.

## Direct SQLite-path benchmark

The final benchmark ran remotely against the deployed `SccDurableObject`, using the frozen Phase 0 representative window (`2026-08-20` through `2026-09-03`), nearest-three-upcoming fallback, compact authoritative evidence for non-conflicting work, and ten queries per sample. It measures Worker-to-Durable-Object storage/context operations only; it excludes client MCP handling, Schoology, Apps Script, and the full production network path.

| Measure | n | Median | p75 | p95 | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Worker → Durable Object operation | 31 | 7 ms | 9 ms | 16 ms | 5 ms | 168 ms |

- Constructed payload: 47,073 bytes.
- Queries per operation: 10.
- The production Workers runtime freezes the synchronous event clock, so raw SQLite query and context-construction stage samples reported `0 ms`. Those values mean **below/unavailable under the production clock**, not literal zero-cost execution. The async Worker→Durable Object operation distribution above is the remotely measurable result.
- Frozen Google-backed full production `get_context` baseline: about 6.03 seconds median. This is not an end-to-end speedup claim because the SQLite measurement excludes Schoology, MCP handling, client networking, and all cutover behavior.

## Validation and deployments

- `./verify.sh`: passed.
- Apps Script focused pure tests: passed.
- Apps Script LMS/storage tests: passed.
- Worker Node tests: 64 passed.
- SQLite Durable Object Vitest tests: 10 passed.
- TypeScript check: passed.
- oxlint: passed.
- Wrangler dry-run: passed.
- Apps Script existing deployment updated in place to version 22 under deployment ID `LEGACY_DEPLOYMENT_ID_PLACEHOLDER`.
- Worker code deployed as version `87f114dd-1bf5-47f0-ab02-fec0194f9d64`; the final active version after deleting the transient migration secret is `1c5ac5b6-96be-4517-8378-4249ae3e29ca`.
- After secret deletion, `/internal/sqlite-phase2` returned `404`.

Final production `check_integrity` returned `ok: true`: 63 canonical/active WorkItems, 248 evidence rows/121 active, zero ManualState, zero unresolved reconciliation, zero active source conflicts, two resolved source conflicts, zero stale ICS sources, and Blackboard ICS status `OK`. A non-forced Blackboard refresh returned `SKIPPED_TTL`, `changed: false`. Production `get_context` continued through Google and showed fresh HOME health, fresh SCHOOL health, and AP Calculus BC owned by SCHOOL.
