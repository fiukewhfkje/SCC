# SCC Lite SQLite migration baseline — Phase 0 and Phase 1

## Scope and provenance

This baseline freezes the known-good Google-backed production behavior at Git commit `0d36078` on branch `codex/scc-sqlite-migration`. It draws production measurements from `GET_CONTEXT_PERFORMANCE_2026-08-27.md`, `WRITE_PERFORMANCE_2026-08-27.md`, and the production verification recorded in `PRODUCTION_MIGRATION.md`. The representative fixtures under `migration-fixtures/` are sanitized contract fixtures: they contain no credentials, tokens, private teacher URLs, student-sensitive raw payloads, or Blackboard ICS bearer URL.

Phase 1 only registers an unused `SCC_SQLITE` binding and the separate `SccDurableObject` class. The existing Apps Script, Google Sheets, HOME/SCHOOL bridge, Worker MCP handlers, Schoology reads, and Blackboard ICS collector remain unchanged and authoritative. There is no backfill, dual-write, shadow read, SQLite-serving path, or cutover in this phase.

## Current production architecture

Teacher Docs/Sheets, Schoology, and Blackboard ICS feed the existing collectors and parsers. HOME owns discovery and `HomeSourceCache`; SCHOOL owns collection into `SchoolSourceCache` through the bridge. The Worker reads Schoology and Apps Script concurrently. Apps Script reconstructs legacy context from `Courses`, both source caches, `ManualDone`, and health metadata, and reconstructs college context from `LmsCourses`, `CourseSources`, `WorkItems`, `WorkEvidence`, `ManualState`, `Reconciliation`, and `_System`.

Google remains the operational source of truth. Schoology is read-only. The private Blackboard ICS URL remains a Worker secret; only parsed, bounded, redacted structured events cross into Apps Script.

## Canonical production snapshot

The final known-good integrity snapshot is:

| Measure                   | Value |
| ------------------------- | ----: |
| Canonical WorkItems       |    63 |
| Active WorkItems          |    63 |
| WorkEvidence rows         |   248 |
| Active WorkEvidence rows  |   121 |
| ManualState rows          |     0 |
| Unresolved reconciliation |     0 |
| Active source conflicts   |     0 |
| Resolved source conflicts |     2 |
| Unlinked ICS events       |     0 |
| Stale ICS sources         |     0 |
| Blackboard ICS health     |  `OK` |

`check_integrity` was clean. The normal nearby Psychology response contained three Blackboard-authoritative items due `2026-09-07T03:59:00.000Z`, each selected as `NEAREST_UPCOMING` because the requested ordinary window was empty. The historically conflicted Psychology item `MM #3` retained both course-plan evidence `evidence:fc0c82b0` and Blackboard evidence `evidence:fa69a5a0`; the conflict remained resolved and auditable.

## Baseline response size and latency

The optimized production `get_context` distribution used nine measured calls over the same Aug 20–Sep 3 window, with no discarded warm-up:

| Stage                  |   Median |      p75 |      p95 |      Min |      Max |
| ---------------------- | -------: | -------: | -------: | -------: | -------: |
| Client end-to-end      |   6.11 s |   7.07 s |   8.00 s |   4.07 s |   8.00 s |
| Worker total           |   6.05 s |   7.01 s |   7.94 s |   4.01 s |   7.94 s |
| Apps Script round trip |   6.05 s |   7.01 s |   7.94 s |   4.01 s |   7.94 s |
| Apps Script backend    |   3.89 s |   5.39 s |   6.43 s |   2.51 s |   6.43 s |
| High-school context    |   1.42 s |   1.69 s |   1.86 s |   0.93 s |   1.86 s |
| College context        |   2.10 s |   2.96 s |   3.32 s |   1.29 s |   3.32 s |
| Schoology              |   0.46 s |   0.50 s |   0.58 s |   0.45 s |   0.58 s |
| Payload                | 38,879 B | 38,881 B | 38,882 B | 38,878 B | 38,882 B |

An explicit full-term context was 113,582 bytes. The ordinary response is intentionally compact: non-conflicting work includes only authoritative evidence, while conflicts retain their full evidence set.

A fresh Phase 0 confirmation sample at `2026-08-28T03:08:40Z` (still Aug 27 in `America/New_York`) made five successful calls with zero failures or partial responses. Client end-to-end was 6.03 s median, 6.95 s p75, 7.41 s p95, 5.52 s minimum, and 7.41 s maximum. Worker total was 5.91/6.84/7.30 s median/p75/p95; Apps Script backend was 4.01/4.18/4.97 s; Schoology was 366/422/439 ms. Median response size was 39,300 bytes (39,298–39,300 bytes). The small payload difference from the earlier nine-call sample is normal live context variation.

Write measurements were `mark_done` 2.29 s median (`n=3`), `unmark_done` 2.78 s (`n=3`), and idempotent `set_manual_note` 3.36 s (`n=3`). Each is one Worker-to-Apps-Script call and returns confirmed stored state without a verification reread. A fresh normal, non-forced `refresh_blackboard_ics` returned `SKIPPED_TTL`, `changed: false`, with `worker_total: 4279 ms`, confirming the source was healthy without rewriting it. Existing records do not include a comparable isolated production duration for `set_work_status`, `check_integrity`, or a forced Blackboard/SCHOOL refresh; their response structures and safety semantics are frozen in `phase0-operations.json` without inventing timing values.

## Frozen behavioral invariants

- Stable `work_id`, `evidence_id`, source IDs, course IDs, source item IDs, and `SCCSRC1` source references are logical TEXT identities. Physical Sheet rows and SQLite `rowid` are never canonical identities.
- `WorkItems` are canonical planning records; `WorkEvidence` is separate provenance. One item may have multiple evidence claims, and evidence may be temporarily unlinked when current behavior supports that.
- Source disappearance marks evidence inactive and opens/updates reconciliation. It never deletes the canonical work item or protected manual state.
- Precedence is `ManualState`, active Blackboard ICS, course-plan PDF, optional Blackboard REST, then canonical WorkItem fallback.
- Open and historically resolved reconciliation remain auditable. Ordinary responses compact evidence only when there is no conflict requiring full provenance.
- `ManualState` is protected user authority. It is independent of source refresh and of legacy `ManualDone`.
- Legacy `ManualDone`, including explicit false values and optional metadata, remains separately representable. It is not silently migrated into `ManualState`.
- `ManualNote` is opaque user context associated with stable `source_ref`. HOME/SCHOOL refresh preserves it for the same owner/section/date identity. Backend code does not interpret its semantics.
- Teacher source dates are anchor dates, not implied due dates. ChatGPT remains responsible for semantic interpretation, splitting multi-action prose, and cautious deduplication.
- Blackboard ICS is authoritative over course-plan PDF for ordinary due planning, but conflicting PDF evidence is retained.
- Schoology remains GET-only, and a missing or unhealthy source means incomplete evidence rather than proof of no work.
- Failed refresh preserves last-known-good context and exposes machine-readable source health. SCHOOL refresh remains hourly and AP Calculus BC remains SCHOOL-owned.

## Phase 1 SQLite schema

The dedicated `SccDurableObject` creates the following tables:

| SQLite table             | Current Google concept                                    | Purpose                                                                                                                   |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `courses`                | `Courses` + `LmsCourses`                                  | Canonical course identity, metadata, timezone, and active state.                                                          |
| `sources`                | `SourceTargets` + `CourseSources`                         | Course/source relationship, source type, HOME/SCHOOL/COLLEGE ownership, refresh/import metadata, and active state.        |
| `source_context`         | `HomeSourceCache` + `SchoolSourceCache` automated columns | Dated raw teacher context with stable `source_ref`, owner, section/date uniqueness, provenance, and LKG timestamps.       |
| `work_items`             | `WorkItems`                                               | Canonical schoolwork with exact logical `work_id`; never uses `rowid` as identity.                                        |
| `work_evidence`          | `WorkEvidence`                                            | Source observations, including nullable `work_id` for supported unlinked evidence and unique source/source-item identity. |
| `manual_state`           | `ManualState`                                             | Protected college user authority and supported overrides.                                                                 |
| `manual_notes`           | `ManualNote` columns in source caches                     | Opaque manual source context keyed separately by stable `source_ref`; automated evidence stays untouched.                 |
| `reconciliation`         | `Reconciliation`                                          | Open/resolved issues with preserved source/work relationships and resolution timestamps.                                  |
| `source_health`          | reserved cache health rows + `_System` ICS health         | Attempts, successes, errors, TTL, warnings, and explicit last-known-good representation.                                  |
| `system_state`           | `_System` + `LmsDataModel` version metadata               | Deterministic schema/system metadata.                                                                                     |
| `legacy_manual_done`     | `ManualDone`                                              | Exact compatibility surface kept separate from `manual_state`.                                                            |
| `_sql_schema_migrations` | new internal metadata                                     | Ordered application history for idempotent SQLite migrations.                                                             |

Foreign keys preserve concept relationships while permitting the current nullable associations (`sources.course_id`, unlinked `work_evidence.work_id`, and issue/context links). Primary keys and source/source-item uniqueness reject duplicate logical identities. Query indexes added in schema version 2 support date-window context, course/due work retrieval, evidence-by-work, reconciliation status, and health-by-source.

## Durable Object and migration strategy

`SccDurableObject` is separate from `SccAuthState` and is registered through `SCC_SQLITE` in the existing `scc-lite-mcp` Wrangler configuration. The Worker-level Cloudflare migration tag is `v2-scc-sqlite-foundation` with `new_sqlite_classes: ["SccDurableObject"]`.

On object construction, `blockConcurrencyWhile` applies only local schema initialization before requests can arrive. Application migrations are ordered, synchronous SQL transactions. Version 1 creates the explicit SCC concepts; version 2 adds read indexes. Applied versions are recorded in `_sql_schema_migrations` because Durable Object SQLite does not support `PRAGMA user_version`. Reapplying the current target is a no-op. Repository helpers use bound values, typed records, explicit logical IDs, and synchronous transactional storage semantics without a generic ORM or raw-SQL transport.

The class currently returns `404` from `fetch` and has no MCP route, ingestion caller, read caller, or write caller. This deliberately makes the foundation inert until a separately approved Phase 2.

## Fixture and test inventory

- `migration-fixtures/phase0-get-context.json` captures the response shape and seven requested representative behavior cases.
- `migration-fixtures/phase0-operations.json` captures mutation, refresh, integrity, and SCHOOL collector contracts.
- `mcp-worker/tests/scc-sqlite.worker.test.ts` runs against Cloudflare's local Workers runtime and an actual SQLite-backed Durable Object.

The SQLite suite verifies empty initialization, idempotency, v1→v2 upgrade, exact stable-ID round trips, duplicate rejection, WorkItem/evidence relationships, unlinked evidence, non-destructive source disappearance, ManualState isolation, ManualNotes/source-ref isolation, open/resolved reconciliation, SourceHealth/LKG, timestamps/timezones, and explicit legacy ManualDone compatibility.
