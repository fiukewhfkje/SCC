# MCP audit: first completed slice

This is a bounded start on the repository-wide audit, not completion of the full requested redesign. Starting HEAD: `79c87e724502f834043a836391a9737dc59aecbd`. The working tree was clean; `main` and fetched `origin/main` matched. Work stayed on `main`.

## Implemented contract fixes

- `set_manual_note.source_ref` is an opaque, nonempty string bounded to 200 characters. Clients copy the identifier exactly from `get_context`; versions must not be parsed or rewritten. The previous public regex rejected collector-generated SCCSRC2 references. SQLite still requires an exact match to an active source row before writing a note. Unknown references remain rejected.
- `get_context` and `check_integrity` now return their existing objects in `structuredContent`. Their compatibility text retains the same serialized payload. Raw text, structural cells, history categories, completion overlays, document context, timing, and identifiers are not projected away.
- MCP transport tests exercise actual `tools/call` input validation and serialization, both source-reference versions, detailed integrity failures, and permission denial without database access. Worker tests exercise both versions with bounded/idempotent note writes and rejection of unknown references.

No tools were added, removed, or renamed. No migration, collector, scheduling, or watchOS implementation changed. Manual planning selection and presentation changed as described below. No production deployment was performed.

## Contract status and remaining work

All 19 tools still lack formal `outputSchema`; this slice does not claim schema conformance. Seven tools now return structured success content: `diagnose_system`, `get_context`, `query_database_readonly`, `get_inbox_entries`, `resolve_inbox_entries`, `import_captured_items`, and `check_integrity`. The remaining twelve still need structured success results. Errors still use the existing text plus `isError` contract.

The next coherent contract revision should define domain-specific schemas, output versioning, and error semantics together, with transport-level conformance tests for all tools. Do not replace detailed evidence with a generic unconstrained object merely to advertise schema coverage. Preserve text-client compatibility deliberately when changing the text representation.

The repeated semantics payload, completion-history volume, current/historical health grouping, and timestamp normalization remain unchanged. Deterministic actionability is now explicit for manual tasks; teacher-source task resolution remains outstanding. In particular, this slice does **not** fix the completed AP Classroom reminder planning failure. Do not claim that raw teacher reminders have backend-resolved actionability. Exact task identity and multi-action regression tests are prerequisites; vague similarity must not suppress unfinished work.

Existing mutation receipts, expected-version checks, user/provider precedence, manual SCHOOL/GENERAL separation, and outbox behavior remain authoritative. The source-reference fix changes public validation, not mutation lookup or idempotency behavior. The wider producer/consumer inventory, Inbox processing audit, query plans, and backend performance audit remain outstanding.

## Historical evidence and Calc

Existing Worker coverage in `undated-source-document.worker.test.ts` verifies unchanged document observations cause no application writes, A-to-B changes archive A, paragraph removal retains snapshots, and empty paragraph observations inactivate current context while retaining history. This coverage passed. No history migration was edited.

Migration 8 creates `source_context_history_certifications` and seeds it only from `history:migrated:%` records. It is migration-provenance evidence, not a certification requirement for every later snapshot. A lower certification count than total history count is not by itself corruption. Never blindly certify all subsequent history.

Source CURRENT/HISTORICAL authority and the supported read-only SQL history retrieval path remain unchanged. Full snapshots remain canonical historical evidence; normal planning must not infer present actionability solely from history.

The Calc architecture remains scheduled event → authenticated same-Worker relay → normal fetch handler → Apps Script → private school document → ingestion. Git history `5d4c3c8` and `bb16da0` records why: direct scheduled egress receives Google HTML 403 before Apps Script `doPost`, while normal fetch context succeeds. The warning and regression guard remain intact. See `calc-collection-recovery-2026-09-07.md`. Production behavior was not re-probed in this slice.

## Measurements

Actual MCP `tools/list` JSON bytes: **28,495 → 29,240**, 19 tools in both cases. The description now explains manual-task actionability and selection; this is not a tool-definition token optimization. Before the manual-visibility addition, the intermediate definition size was 28,492 bytes.

Synthetic in-memory transport fixtures measured below, before the manual-visibility addition (empty manual-task sections). Before sizes are reconstructed by removing only the newly added `structuredContent` from the same response, keeping timing identical. Diagnostic uses an unavailable SQLite fixture; these are not production workloads. Approximate tokens use bytes / 4 rounded up, not a model tokenizer. Counts exclude the JSON-RPC envelope.

| Tool | Before bytes | After bytes | Before approximate tokens | After approximate tokens |
| --- | ---: | ---: | ---: | ---: |
| get_context | 3,977 | 7,690 | 995 | 1,923 |
| diagnose_system | 5,090 | 5,090 | 1,273 | 1,273 |
| check_integrity | 146 | 260 | 37 | 65 |

Wire size increases because structured content is added alongside compatibility text. No token savings, latency improvement, query reduction, or write reduction is claimed. A later measured contract revision must address duplicate presentation and static semantics. No production latency/read/write measurements were taken.

## Validation

`./verify.sh` passed: benchmark self-test; Apps Script pure-function/LMS tests; Quick Capture tests; three Apps Script syntax checks; **197 Node tests**; **124 Worker tests** across 15 files; **15 certification tests**; TypeScript; oxlint; Wrangler deployment dry run. This includes history, SQLite integrity/migrations, manual mutations, outbox, and Calc relay regression coverage. Four new MCP tests, one additional parametrized Worker case, and three new manual-visibility Worker tests are included in those totals. Existing mixed-provider context tests gained explicit state and ambiguity assertions.

After adding explicit unknown-reference assertions, the affected Worker suite passed again (**13 tests**). No production integrity audit was run, so production integrity and deployment identity are not asserted. Production rollout remains deferred pending the wider contract work and its deployment gates.

## Manual task visibility (additional requested implementation)

`manual_tasks` (SCHOOL) and `todos` (GENERAL) now appear immediately after `target` in `get_context`, ahead of source health and imported evidence. These first-class sections themselves provide resolved actionable manual work alongside the provider/college branches; there is no separate hidden debug agenda. Every returned task carries:

- `completion_state: NOT_DONE`
- `actionability: ACTIONABLE`
- `resolution_basis: MANUAL_TASK_STATE`
- its unchanged `task_id`, scope, title, note, due date, lifecycle status, and selection mode.

Only ACTIVE tasks are selected. Explicit update/status/delete operations remain the authority; provider completion, missing/stale teacher evidence, and title resemblance never suppress a manual task. DONE/DELETED records remain stored but are not returned as actionable. GENERAL remains separate from SCHOOL.

Selection preserves inclusive America/New_York due-calendar dates, all undated ACTIVE tasks, and tasks overdue by at most 24 hours when the requested window contains today. Removed the silent 500-candidate cap after inspecting introduction commit `0c8b3b8`: it could omit both undated tasks and relevant tasks after coarse date selection. The date and lifecycle predicates remain in SQL. The response can now grow with the number of relevant active tasks; any future pagination must explicitly preserve discoverability, not silently truncate. A 502-task regression verifies completeness and stable unique IDs.

`possible_duplicates` lists same-section Schoology assignments with equal titles after Unicode, case, and whitespace normalization. Each candidate includes its `item_key` and `identity_state: UNCONFIRMED`. It is a review hint only, never a completion or identity assertion. No fuzzy matching is used. An empty list does not certify uniqueness; cross-provider and semantically similar titles remain model-review questions. GENERAL todos are not matched against school assignments. Candidate indexing is linear in assignments plus manual tasks, rather than repeatedly scanning every assignment for every task.

Regressions cover unmatched manual work with missing source coverage, matching imported titles remaining visible/actionable, completed and deleted tasks excluded while their records survive, GENERAL undated/due/recent-overdue selection, and follow-up update/status/delete using IDs from planning output. Final `./verify.sh` passed after these changes. No production database or deployment was changed.
