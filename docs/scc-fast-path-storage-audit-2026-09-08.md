# SCC fast-path and storage audit — 2026-09-08

Starting HEAD: `b81f21066eba363eb6699d33e69e5e3110c3ec0f`, branch `main`. Existing in-progress changes were preserved. No migration, data deletion, index deletion, relay change or production benchmark mutation was performed.

## Measurement scope

Read-only live capture: 2026-09-08T04:12:12.674Z. Window 2026-09-01 through 2026-09-15. Production was version `084e70fb-c9dc-4004-9248-87961ae3ac29`; the previously qualified b81 candidate had zero traffic. The baseline is the actual production response, not the earlier 230 KB candidate estimate. Raw student/provider payloads remain private under /tmp and are not committed.

Offline exact same-payload projection: **264,186 → 43,399 bytes** (220,787 bytes removed). Approximate tokens use bytes/4 only: **66,047 → 10,850**; no tokenizer claim. Local median JSON serialization: 0.1695 → 0.0265 ms; these are local measurements, not Worker serialization.

| Baseline section | JSON bytes |
| --- | ---: |
| planning_evidence | 116,861 |
| target | 80 |
| course_coverage | 1,748 |
| manual_tasks | 2 |
| todos | 625 |
| source_health_summary | 34 |
| schoology | 33,324 |
| source_context | 77,765 |
| source_document_context | 2,002 |
| source_health | 1,617 |
| manual_done | 3,563 |
| college | 22,193 |
| upstream_errors | 2 |
| timing_ms | 249 |
| historical_source_context | 2 |
| historical_source_health | 3,288 |
| system_health | 9 |
| coverage_state | 10 |
| history_access | 204 |

Section sizes exclude parent key/punctuation overhead and therefore do not sum exactly to the envelope. Reconciliation is nested in college and retained only in detailed output. Baseline envelope/metadata overhead is the residual after domain serialization. The largest duplication was 116,861 bytes of planning cards alongside 77,765 teacher, 33,324 Schoology and 22,193 college bytes. Teacher fragment title/evidence_text/source_task.title repeated the same strings. No persisted evidence was removed.

| Fast planning section | JSON bytes |
| --- | ---: |
| manual_school_tasks | 2 |
| general_todos | 529 |
| schoology_assignments | 5,080 |
| schoology_events | 7,552 |
| teacher_rows | 22,627 |
| teacher_document_context | 925 |
| college_work | 2,844 |
| completed_college_work | 1,264 |

The 10–30 KB target is not yet met on this capture. Teacher rows alone require 22,627 bytes in this safe projection: raw text, useful multi-column cells with header associations, opaque mutation references and exact completion effects. Events (7,552 bytes), assignments (5,080), college state (4,108) and course policy add material information. Multi-column cells sometimes contain text absent from the flattened parent, so deleting structure is unsafe. More aggressive text slicing/reference encodings would make the model reconstruct prose and mutation titles. This pass keeps readable raw facts and records the remaining payload limitation rather than claiming the target was achieved.

## Backend inventory

Known application table value bytes total **1,424,531**. This is SUM(length(CAST(column AS BLOB))) over every column, not physical pages or index size. Cloudflare denies page_count/freelist_count and does not expose dbstat through this SQL interface. page_size=4096; foreign_key_check returned no rows. `_cf_METADATA` is provider-protected and unavailable. No attempt was made to bypass it. The new diagnostic database_bytes uses the documented sql.databaseSize accessor; null means unavailable on an older Durable Object version. Per-table/index physical sizes remain unavailable.

| Table | Rows | Value bytes | Active rows where defined | Producer | Consumer | Purpose / retention |
| --- | ---: | ---: | ---: | --- | --- | --- |
| _sql_schema_migrations | 13 | 687 | n/a | SccRepository migration runner | schemaInfo / startup | Migration compatibility; permanent applied-version ledger |
| collector_state | 6 | 276198 | n/a | CollectorIngestor.saveState | phase4-shadow / diagnostics / scheduler | One replaceable cache per source; LKG result retained on failure, not an append-only attempt log |
| courses | 6 | 1296 | 6 | backfill / mirror / course-plan import | planning / integrity / collectors | Canonical configuration; keep inactive identities referenced by history |
| google_mirror_outbox | 0 | 0 | n/a | commitCanonicalMutation | drainMirrorOutbox / diagnostics | Pending delivery and retries; acknowledged entries removed; mutation backpressure at 1,000 |
| inbox_entries | 13 | 3141 | n/a | mutateInboxCapture / mutateInboxImport / resolveInbox | getInboxEntries / integrity | Active raw capture, then 7-day processed retention; at most 25 expired rows per daily mutation-triggered cleanup |
| legacy_manual_done | 48 | 9657 | n/a | applyLegacyManualDone / canonical mark and unmark | planning exact completion / integrity / mirror | Live authoritative provider/source completion overlay despite legacy name; no safe deletion |
| manual_entity_versions | 76 | 11557 | n/a | commitCanonicalMutation | optimistic mutation checks / context task join | Concurrency and stable entity versions; durable even after soft deletion |
| manual_notes | 4 | 1036 | n/a | applyManualNote / set_manual_note | planning source_ref join / mirror | User-authored evidence; keep until explicit update |
| manual_state | 6 | 2026 | n/a | set_work_status / applyManualState | college planning / integrity / mirror | User completion and overrides, durable |
| manual_tasks | 12 | 2469 | n/a | manual task mutations | planning / integrity | Authoritative SCHOOL and GENERAL lifecycle; DONE/DELETED stored but not actionable |
| mutation_receipts | 110 | 96661 | n/a | commitCanonicalMutation | mutationReplay / mirror | 30-day idempotency; at most 25 expired rows removed per new mutation; pending outbox protects receipts |
| reconciliation | 225 | 90073 | n/a | ingestion / course-plan import / conflict resolution | planning integrity / diagnostics / history | Open and resolved conflict provenance; indefinite intentional retention |
| source_context | 434 | 202034 | 142 | teacher collector ingestion / mirror | planning / note validation / integrity | Current and inactive source rows; disappearance does not erase durable evidence |
| source_context_history | 518 | 313921 | n/a | collector archive / history migration | past-window reads / read-only SQL / integrity | Immutable revision snapshots; intentional indefinite history |
| source_context_history_certifications | 292 | 64032 | n/a | migration certification | history integrity / migration qualification | Evidence-specific migration audit, permanent; never blanket certified |
| source_document_context | 3 | 1438 | 3 | teacher ingestion / mirror | planning / diagnostics integrity | Current undated document context; 3 active records |
| source_document_context_history | 0 | 0 | n/a | document archival on change | history SQL / integrity | Empty table still required for future revisions; permanent evidence |
| source_health | 12 | 5240 | n/a | collectors / mirror | coverage / diagnostics / LKG | Active and retired evidence; retired failures do not independently degrade current health |
| sources | 10 | 4955 | 8 | backfill / imports / discovery / rotation | collectors / planning / integrity | Configuration and stable historical source references |
| system_state | 65 | 5575 | n/a | migration / mirror / scheduler / operational mutations | authority / scheduling / diagnostics | Bounded named checkpoints, hashes and generations; no attempt-per-row log |
| work_evidence | 506 | 248179 | 297 | collectors / course-plan imports / reconciliation | college derivation / integrity / historical explanation | Active and superseded provenance; preserve indefinitely |
| work_items | 258 | 84281 | n/a | import / ingestion / reconciliation | college planning / mutation targets / integrity | Canonical work plus superseded state; no fuzzy-title deletion |
| write_budget_state | 1 | 75 | n/a | WriteBudgetGuard | scheduler / mutation budget / diagnostics | Single daily budget row; updates replace counters |

Producer/consumer references are in mcp-worker/src/scc-sqlite.ts, phase4-shadow.ts, diagnostics.ts, collectors/ingestion.ts, course-plan-import.ts and write-budget.ts. Inventory includes every application table, including currently empty structures. Git history: source history was introduced by `1d184ab` for retention/read-only queries; receipts by `ea46871` for SQLite-first manual writes. Foundation indexes predate this pass. Their compatibility and recovery roles remain live. No structure was retired.

## Timestamps, states and indexes

Timestamps below are aggregate minima/maxima only; they are not evidence of safe expiry. Index row count matches owning table membership subject to partial predicates; separate physical/index row counts are unavailable. Unique/primary key indexes enforce identities in addition to query acceleration.

### _sql_schema_migrations
- applied_at_oldest: `2026-08-28T03:35:34.341Z`
- applied_at_newest: `2026-09-05T14:28:05.645Z`
- Index `sqlite_autoindex__sql_schema_migrations_1`: unique=1, origin=u, partial=0; physical bytes unavailable.

### collector_state
- last_observed_at_oldest: `2026-09-08T04:10:12.552Z`
- last_observed_at_newest: `2026-09-08T04:10:25.147Z`
- last_complete_at_oldest: `2026-09-08T04:10:12.552Z`
- last_complete_at_newest: `2026-09-08T04:10:25.147Z`
- updated_at_oldest: `2026-09-08T04:10:12.552Z`
- updated_at_newest: `2026-09-08T04:10:25.147Z`
- Index `collector_state_due`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_collector_state_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### courses
- created_at_oldest: `1970-01-01T00:00:00.000Z`
- created_at_newest: `2026-08-27T17:15:00.000Z`
- updated_at_oldest: `1970-01-01T00:00:00.000Z`
- updated_at_newest: `2026-08-27T19:01:55.000Z`
- Index `sqlite_autoindex_courses_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### google_mirror_outbox
- States: []
- Index `google_mirror_outbox_due`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_google_mirror_outbox_1`: unique=1, origin=u, partial=0; physical bytes unavailable.

### inbox_entries
- created_at_oldest: `2026-09-02T17:05:13.829Z`
- created_at_newest: `2026-09-06T01:30:15.187Z`
- processed_at_oldest: `2026-09-02T17:06:10.459Z`
- processed_at_newest: `2026-09-06T01:32:08.801Z`
- captured_at_oldest: `2026-09-05T21:23:40.150Z`
- captured_at_newest: `2026-09-06T01:30:14.108Z`
- States: [{"status": "APPLIED", "count": 7}, {"status": "DISMISSED", "count": 6}]
- Index `inbox_entries_resolved_cleanup`: unique=0, origin=c, partial=1; physical bytes unavailable.
- Index `inbox_entries_status_created`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_inbox_entries_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### legacy_manual_done
- marked_at_oldest: `2026-08-21T20:05:00.000Z`
- marked_at_newest: `2026-09-08T02:07:48.660Z`
- updated_at_oldest: `2026-08-21T20:05:00.000Z`
- updated_at_newest: `2026-09-08T02:07:48.660Z`
- Index `sqlite_autoindex_legacy_manual_done_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### manual_entity_versions
- updated_at_oldest: `2026-08-29T19:24:44.740Z`
- updated_at_newest: `2026-09-08T02:07:48.660Z`
- Index `sqlite_autoindex_manual_entity_versions_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### manual_notes
- created_at_oldest: `2026-08-29T04:32:04.000Z`
- created_at_newest: `2026-09-01T21:34:38.802Z`
- updated_at_oldest: `2026-08-29T04:32:04.000Z`
- updated_at_newest: `2026-09-03T05:06:55.556Z`
- Index `sqlite_autoindex_manual_notes_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### manual_state
- status_set_at_oldest: `2026-09-06T23:31:32.565Z`
- status_set_at_newest: `2026-09-06T23:32:03.368Z`
- updated_at_oldest: `2026-09-06T23:31:32.565Z`
- updated_at_newest: `2026-09-06T23:32:03.368Z`
- States: [{"status": "DONE", "count": 6}]
- Index `sqlite_autoindex_manual_state_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### manual_tasks
- due_at_oldest: `2026-09-02T03:59:00.000Z`
- due_at_newest: `2026-09-08T03:59:00.000Z`
- created_at_oldest: `2026-08-30T23:56:56.218Z`
- created_at_newest: `2026-09-06T16:18:10.391Z`
- updated_at_oldest: `2026-08-30T23:57:31.995Z`
- updated_at_newest: `2026-09-08T00:08:49.763Z`
- States: [{"status": "ACTIVE", "count": 1}, {"status": "DELETED", "count": 5}, {"status": "DONE", "count": 6}]
- Index `manual_tasks_section_status_due`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `manual_tasks_status_due`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_manual_tasks_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### mutation_receipts
- committed_at_oldest: `2026-08-29T05:04:47.929Z`
- committed_at_newest: `2026-09-08T02:07:48.660Z`
- Index `mutation_receipts_committed`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_mutation_receipts_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### reconciliation
- created_at_oldest: `2026-08-27T20:54:21.000Z`
- created_at_newest: `2026-08-30T20:05:44.936Z`
- updated_at_oldest: `2026-08-27T21:42:00.000Z`
- updated_at_newest: `2026-08-30T20:05:44.936Z`
- resolved_at_oldest: `2026-08-27T21:42:00.000Z`
- resolved_at_newest: `2026-08-30T20:05:44.936Z`
- States: [{"status": "RESOLVED", "count": 225}]
- Index `reconciliation_status_work`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_reconciliation_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### source_context
- context_date_oldest: `2026-08-17`
- context_date_newest: `2027-05-28`
- observed_at_oldest: `2026-08-29T04:32:04.000Z`
- observed_at_newest: `2026-09-06T14:20:17.560Z`
- last_success_at_oldest: `2026-08-29T04:32:04.000Z`
- last_success_at_newest: `2026-09-06T14:20:17.560Z`
- created_at_oldest: `2026-08-29T04:32:04.000Z`
- created_at_newest: `2026-08-30T18:53:34.180Z`
- updated_at_oldest: `2026-08-30T16:21:01.763Z`
- updated_at_newest: `2026-09-06T14:20:17.560Z`
- Index `source_context_window`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_context_3`: unique=1, origin=u, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_context_2`: unique=1, origin=u, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_context_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### source_context_history
- context_date_oldest: `2026-08-17`
- context_date_newest: `2027-05-28`
- observed_at_oldest: `2026-08-29T04:32:04.000Z`
- observed_at_newest: `2026-09-06T14:10:15.534Z`
- last_success_at_oldest: `2026-08-29T04:32:04.000Z`
- last_success_at_newest: `2026-09-06T14:10:15.534Z`
- archived_at_oldest: `2026-08-30T16:21:01.763Z`
- archived_at_newest: `2026-09-06T14:20:17.560Z`
- created_at_oldest: `2026-08-29T04:32:04.000Z`
- created_at_newest: `2026-08-30T18:53:34.180Z`
- Index `source_context_history_source_window`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `source_context_history_window`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_context_history_2`: unique=1, origin=u, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_context_history_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### source_context_history_certifications
- context_date_oldest: `2026-08-24`
- context_date_newest: `2027-05-28`
- certified_at_oldest: `2026-08-30T16:21:01.763Z`
- certified_at_newest: `2026-08-30T18:53:34.180Z`
- Index `sqlite_autoindex_source_context_history_certifications_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### source_document_context
- observed_at_oldest: `2026-09-01T00:00:51.207Z`
- observed_at_newest: `2026-09-01T00:00:57.248Z`
- last_success_at_oldest: `2026-09-01T00:00:51.207Z`
- last_success_at_newest: `2026-09-01T00:00:57.248Z`
- created_at_oldest: `2026-09-01T00:00:51.207Z`
- created_at_newest: `2026-09-01T00:00:57.248Z`
- updated_at_oldest: `2026-09-01T00:00:51.207Z`
- updated_at_newest: `2026-09-01T00:00:57.248Z`
- Index `source_document_context_section`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_document_context_2`: unique=1, origin=u, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_document_context_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### source_document_context_history
- Index `source_document_context_history_source`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_document_context_history_2`: unique=1, origin=u, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_document_context_history_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### source_health
- last_attempt_at_oldest: `2026-08-29T02:00:09.492Z`
- last_attempt_at_newest: `2026-09-08T04:10:25.147Z`
- last_success_at_oldest: `2026-08-29T02:00:09.492Z`
- last_success_at_newest: `2026-09-08T04:10:25.147Z`
- last_known_good_at_oldest: `2026-08-29T02:00:09.492Z`
- last_known_good_at_newest: `2026-09-08T04:10:25.147Z`
- refresh_after_at_oldest: `2026-09-08T04:20:12.552Z`
- refresh_after_at_newest: `2026-09-08T08:10:23.895Z`
- updated_at_oldest: `2026-08-29T02:00:09.492Z`
- updated_at_newest: `2026-09-08T04:10:25.147Z`
- States: [{"status": "FRESH", "count": 3}, {"status": "NO_SOURCE", "count": 1}, {"status": "OK", "count": 1}, {"status": "REFRESH_FAILED", "count": 1}, {"status": "UNCHANGED", "count": 6}]
- Index `source_health_source`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_source_health_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### sources
- last_checked_at_oldest: `2026-08-27T19:01:55.000Z`
- last_checked_at_newest: `2026-09-08T04:00:25.487Z`
- last_imported_at_oldest: `2026-08-27T19:01:55.000Z`
- last_imported_at_newest: `2026-09-08T04:00:25.487Z`
- created_at_oldest: `1970-01-01T00:00:00.000Z`
- created_at_newest: `2026-08-29T19:24:44.740Z`
- updated_at_oldest: `1970-01-01T00:00:00.000Z`
- updated_at_newest: `2026-09-08T04:00:25.487Z`
- Index `sqlite_autoindex_sources_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### system_state
- updated_at_oldest: `1970-01-01T00:00:00.000Z`
- updated_at_newest: `2026-09-08T02:07:50.810Z`
- Index `sqlite_autoindex_system_state_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### work_evidence
- observed_due_at_oldest: `2026-06-01T17:30:00.000Z`
- observed_due_at_newest: `2026-12-19T04:59:00.000Z`
- observed_at_oldest: `2026-08-27T19:01:55.000Z`
- observed_at_newest: `2026-09-08T04:00:25.487Z`
- observed_assessment_date_oldest: `2026-12-15`
- observed_assessment_date_newest: `2026-12-15`
- Index `work_evidence_work_active`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_work_evidence_2`: unique=1, origin=u, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_work_evidence_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### work_items
- due_at_oldest: `2026-06-04T03:59:00.000Z`
- due_at_newest: `2026-12-19T04:59:00.000Z`
- created_at_oldest: `2026-08-27T18:37:16.000Z`
- created_at_newest: `2026-09-08T01:11:10.075Z`
- updated_at_oldest: `2026-08-27T19:01:55.000Z`
- updated_at_newest: `2026-09-08T01:11:10.075Z`
- assessment_date_oldest: `2026-12-15`
- assessment_date_newest: `2026-12-15`
- Index `work_items_assessment_date`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `work_items_course_due`: unique=0, origin=c, partial=0; physical bytes unavailable.
- Index `sqlite_autoindex_work_items_1`: unique=1, origin=pk, partial=0; physical bytes unavailable.

### write_budget_state
- initialized_at_oldest: `2026-08-29T16:31:31.879Z`
- initialized_at_newest: `2026-08-29T16:31:31.879Z`
- updated_at_oldest: `2026-09-08T04:12:12.114Z`
- updated_at_newest: `2026-09-08T04:12:12.114Z`

## Query plans and growth findings

| Query | Observed plan |
| --- | --- |
| `SELECT * FROM source_context WHERE active=1 AND context_date >= '2026-09-01' AND context_date <= '2026-09-15'` | SCAN source_context |
| `SELECT * FROM source_document_context WHERE active=1` | SCAN source_document_context |
| `SELECT * FROM manual_tasks WHERE task_scope='SCHOOL' AND status='ACTIVE' AND (due_at IS NULL OR due_at >= '2026-09-01')` | SEARCH manual_tasks USING INDEX manual_tasks_status_due (status=?) |
| `SELECT * FROM legacy_manual_done ORDER BY marked_at,item_key` | SCAN legacy_manual_done; USE TEMP B-TREE FOR ORDER BY |
| `SELECT * FROM work_items ORDER BY work_id` | SCAN work_items USING INDEX sqlite_autoindex_work_items_1 |
| `SELECT * FROM work_evidence ORDER BY work_id,evidence_id` | SCAN work_evidence USING INDEX work_evidence_work_active; USE TEMP B-TREE FOR LAST TERM OF ORDER BY |
| `SELECT * FROM reconciliation ORDER BY created_at,issue_id` | SCAN reconciliation; USE TEMP B-TREE FOR ORDER BY |
| `SELECT * FROM collector_state ORDER BY source_id` | SCAN collector_state USING INDEX sqlite_autoindex_collector_state_1 |
| `SELECT * FROM source_context WHERE active=1 AND context_date >= '2026-09-01' AND context_date <= '2026-09-15'` | SCAN source_context |
| `SELECT * FROM source_document_context WHERE active=1` | SCAN source_document_context |
| `SELECT * FROM manual_tasks WHERE task_scope='SCHOOL' AND status='ACTIVE' AND (due_at IS NULL OR due_at >= '2026-09-01')` | SEARCH manual_tasks USING INDEX manual_tasks_status_due (status=?) |
| `SELECT * FROM legacy_manual_done ORDER BY marked_at,item_key` | SCAN legacy_manual_done; USE TEMP B-TREE FOR ORDER BY |
| `SELECT * FROM work_items ORDER BY work_id` | SCAN work_items USING INDEX sqlite_autoindex_work_items_1 |
| `SELECT * FROM work_evidence ORDER BY work_id,evidence_id` | SCAN work_evidence USING INDEX work_evidence_work_active; USE TEMP B-TREE FOR LAST TERM OF ORDER BY |
| `SELECT * FROM reconciliation ORDER BY created_at,issue_id` | SCAN reconciliation; USE TEMP B-TREE FOR ORDER BY |
| `SELECT * FROM collector_state ORDER BY source_id` | SCAN collector_state USING INDEX sqlite_autoindex_collector_state_1 |

Current source_context window query scans 434 rows; its existing index begins with course_id, while the global window has no course predicate. History has 518 rows with section/date indexes. Full work/evidence scans feed fail-closed integrity and canonical college assembly, not just presentation. At this scale a speculative new index or pruning the integrity inputs is not justified. The new context read metrics report actual cursor rows read/written and rows returned without extra queries. No DB latency improvement is claimed from output projection alone.

Baseline get_context network round trips: 290.615, 213.937, 221.213 ms; Worker reported 36 ms total on the final call. Backend timing was internally collected but previously discarded at the Worker boundary; it is now exposed in detailed timing_ms along with cursor counters. Old worker_serialization=0 was a placeholder and is now null (unavailable), avoiding a false measured-zero claim.

Duplicate candidates: current source source_id/date/text groups=0; work course/title/due groups=0; history same source/date/text groups=30, repeated rows=30. Equal text is not equal provenance: snapshot fingerprints, structure, locator and observation/archival identity must also agree. These candidates were preserved. Integrity reported zero orphaned manual state/evidence and no invalid course references; full foreign-key audit was empty. Rich history and evidence are the bulk of storage, not accidental canonical duplicates.

Receipt/inbox retention is mutation-triggered and bounded, so idle expired records can remain beyond their nominal age; this is documented, not an unbounded retry log. Collector state contains six replaceable cache records. Outbox is empty. History/reconciliation growth is intentionally unbounded durable evidence; monitor size as enrollment/time grows. No rows or bytes were deleted.

## All 19 tool classifications

| Tool | Path | Decision |
| --- | --- | --- |
| get_context | Fast semantic | Compact canonical planning default; detailed/history opt-in |
| diagnose_system | Fast semantic | Summary default; complete diagnostic view opt-in |
| check_integrity | Fast semantic | Keep full categories: only 1,336 bytes on capture |
| query_database_readonly | Detail / diagnostic | Bounded forensic/proposal data retained |
| get_inbox_entries | Fast semantic | Already bounded; 317-byte empty capture, count + has_more |
| resolve_inbox_entries | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| import_captured_items | Detail / diagnostic | Bounded forensic/proposal data retained |
| mark_done | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| unmark_done | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| set_manual_note | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| create_manual_task | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| create_todo | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| update_manual_task | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| set_manual_task_status | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| delete_manual_task | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| import_course_plan | Detail / diagnostic | Bounded forensic/proposal data retained |
| set_work_status | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| resolve_blackboard_due_conflict | Mutation confirmation | Exact resulting state, stable ID, version and idempotent receipt retained |
| refresh_blackboard_ics | Fast semantic | Keep explicit refresh outcome, LKG and eligibility confirmation |

diagnose_system baseline 16,595 bytes; same-payload summary projection 1,985 bytes. get_inbox_entries baseline 317 bytes, check_integrity 1,336 bytes; no benefit from removing their meaningful fields. Production mutations and provider refreshes were not executed merely to benchmark.

## Interface and preservation

Ordinary get_context returns view=planning. planning_evidence owns each returned record; broad responses no longer duplicate full provider caches, teacher planning fragments, ManualDone ledgers or college forensic evidence. Date/window selection remains in the canonical planning adapter. view=detailed or include_history=true returns the rich compatible shape. Retained snapshots remain intentionally retrievable with query_database_readonly. Detail pointers include the original requested range.

All active manual IDs and lifecycle authority remain separate by scope. Events keep raw title/description/start/end/type including empty and null values. No English event classifier was added. Teacher completion_effects resolve only exact stored fragments; absent effects mean unknown, never completed. The raw row still includes other actions. Source references, entity versions, item keys and work IDs survive. Optional Statistics policy/discovery and Calc authenticated scheduled self-relay are unchanged.

Validation and deployment results will be appended after candidate qualification.

Cloudflare API basis: [SQLite storage API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

## Local validation

Full Node suite: 243 passing tests. Worker suite: 130 passing tests in 17 files.
Certification: 15/15 (13 import/parsing and 2 source rotation).
Apps Script pure/LMS/Quick Capture checks and syntax checks passed.
Type checking, lint and Wrangler dry-run passed. The initial full verify run stopped
at lint: five existing unused destructuring names in planning-context plus the
now-unused rows helper replaced by measured reads. Aliases were corrected, the
helper's introduction (`195dc43`) and remaining references were inspected, and the
unused wrapper was removed. Type/lint/dry-run then passed. A focused real-DO test
also confirms context read counters report zero writes and positive rows/queries.

Information preservation is covered by fast-context.test.mjs plus the MCP
integration test: active manual IDs and scopes, terminal filtering, duplicate hints,
raw event dates/text, notes/header topology, exact partial completion, college IDs
and completed state, failed source diagnostics and non-mutating detail projection.
Existing planning, course policy/discovery, provider selection, history, mutation
lifecycle and scheduled self-relay regressions all remain enabled in the full suite.

## Production qualification and measured backend follow-up

Commit 145074f passed the authenticated private-source candidate gate, all 19 MCP
schemas, same-window fast/detail equivalence, Calc raw-source presence, Statistics
Book HW event/policy, HEALTHY diagnostics and integrity before promotion. Production
qualification passed afterward. Real context counters: 15 queries, 2,986 rows read,
1,180 returned and zero written; observed Worker round trip was 27 ms. Runtime
sub-millisecond timers reported zero backend durations, so these do not establish
literal zero query cost.

All 30 equal-text history groups have different structure, fingerprints and
observation timestamps. None are duplicate-equivalent snapshots; no cleanup is safe.

A further measured read inefficiency was found: the assembler fetched all six
collector result blobs but consumed only SCHOOLOGY. By-provider live blob bytes:
Schoology 27,010; Blackboard 110,072; HOME 133,395; SCHOOL bridge 4,542. Moving the
existing exact provider predicate into SQL avoids materializing **248,009 unused
bytes per context assembly**, while retaining every cache and all current normalized
teacher/college evidence. History `6fb61ea` confirms this read was introduced solely
for Schoology cache assembly. The six-row table still needs no new provider index.
A real SQLite regression keeps a 100 KB unrelated cache stored and proves it is not
returned by the context cache query.

Post-promotion database_bytes was null because WriteBudgetGuard's SQL wrapper did
not forward the read-only accessor. The wrapper now forwards databaseSize while
continuing to reject unscoped writes; a real-DO regression checks both properties.

## Final production measurements

Worker commit `a11caccb4fc5cc2a5cbad2366b6d33711ddc04f2`, version
`13a6b656-5683-47fb-b006-c61ea879ce00`, deployment
`b9780773-cf57-41a6-a2e5-297b7c06fd9e` at 2026-09-08T04:37:30.0069Z,
100% traffic. Both candidates passed the authenticated private-source gate and
representative MCP qualification before promotion. Final unpinned production checks
passed all 19 schemas, full/fast same-window equivalence, raw Calc teacher evidence,
Statistics event/policy, COMPLETE coverage, HEALTHY diagnostics and integrity.
The deployed metadata commit intentionally excludes this documentation-only report.

Physical SQLite size: **2,543,616 bytes**. Physical before-size was unavailable;
no physical shrink claim is made. Per-index physical attribution remains unavailable.
The final read-only inventory covers all 23 application tables; the attempted single
compound inventory exceeded SQLite's compound SELECT limit, so separate read-only
queries were used without changing the SQL safety boundary.

| Read tool | Final bytes | Observed round-trip ms |
| --- | ---: | ---: |
| get_context_0 | 43,399 | 191.212 |
| get_context_1 | 43,399 | 170.936 |
| get_context_2 | 43,399 | 159.374 |
| get_context_detailed | 225,594 | 180.892 |
| diagnose_system | 1,985 | 146.611 |
| diagnose_system_detailed | 16,620 | 162.202 |
| check_integrity | 1,336 | 111.783 |
| get_inbox_entries | 317 | 101.482 |

Final context backend counters: 15 queries, 2,986 rows read, **1,175 returned**,
**0 writes**. Rows read are unchanged: six cache rows are still scanned; filtering
prevents unused blobs from reaching JavaScript, not a claim of fewer billed row
reads. No index was added for a six-row configuration table. Final detailed Worker
measurement: 42 ms including SQLite round trip. The three ordinary round trips
were 191.212, 170.936 and 159.374 ms versus baseline 290.615, 213.937 and 221.213 ms.
These small live samples include network and runtime variance and do not prove a
controlled backend latency gain. Runtime query timers all returned zero at their
available resolution; serialization remains explicitly unavailable on Worker.
Local serialization measurements are separately reported above.

Tool-list schemas occupy 118,431 bytes; output-schema completeness is preserved for
all 19 tools. Large forensic output remains deliberate: detailed/history context is
225,594 bytes, versus 43,399 for ordinary planning. No ordinary call requires the
model to chain multiple detail reads to see the retained planning evidence.

| Table | Before rows | After rows | Before value bytes | After value bytes |
| --- | ---: | ---: | ---: | ---: |
| _sql_schema_migrations | 13 | 13 | 687 | 687 |
| collector_state | 6 | 6 | 276198 | 276198 |
| courses | 6 | 6 | 1296 | 1296 |
| google_mirror_outbox | 0 | 0 | 0 | 0 |
| inbox_entries | 13 | 13 | 3141 | 3141 |
| legacy_manual_done | 48 | 49 | 9657 | 9844 |
| manual_entity_versions | 76 | 77 | 11557 | 11731 |
| manual_notes | 4 | 4 | 1036 | 1036 |
| manual_state | 6 | 6 | 2026 | 2026 |
| manual_tasks | 12 | 12 | 2469 | 2469 |
| mutation_receipts | 110 | 111 | 96661 | 97464 |
| reconciliation | 225 | 225 | 90073 | 90073 |
| source_context | 434 | 434 | 202034 | 202034 |
| source_context_history | 518 | 518 | 313921 | 313921 |
| source_context_history_certifications | 292 | 292 | 64032 | 64032 |
| source_document_context | 3 | 3 | 1438 | 1438 |
| source_document_context_history | 0 | 0 | 0 | 0 |
| source_health | 12 | 12 | 5240 | 5240 |
| sources | 10 | 10 | 4955 | 4955 |
| system_state | 65 | 65 | 5575 | 5575 |
| work_evidence | 506 | 506 | 248179 | 248179 |
| work_items | 258 | 258 | 84281 | 84281 |
| write_budget_state | 1 | 1 | 75 | 75 |

No rows or bytes were removed by this pass. Natural scheduled collection remained
active during measurement; any value-length changes reflect live operational state,
not a benchmark write. Integrity before and after is true, with no reported orphans.

Backend follow-up validation: 16 focused Worker tests passed across write-budget,
context and MCP suites, then the added selective-cache regression passed with the
8-test context suite. Type checking, lint and Wrangler dry-run passed after the
follow-up. The earlier full suite remains 243 Node / 130 Worker plus 15 certification
checks; two added Worker regressions bring the covered Worker test inventory to 132.

Remaining limits: the readable fast payload exceeds 30 KB; physical per-table/index
size is unavailable; existing full canonical integrity scans remain intentionally
fail-closed; durable history has no destructive expiry policy; mutation-triggered
retention can lag during idle periods. These are explicit constraints, not claims of
unimplemented cleanup. No production data was mutated for benchmarking, no deployed
migration changed, and the Calc authenticated self-relay remains intact.

Git: pass began at b81f210 on main; implementation commits are 145074f and a11cacc.
The original three in-progress files were continued and committed, not discarded.
No unrelated uncommitted files existed or were included. Final report changes are
committed separately; main is fetched and pushed without rewriting history.
