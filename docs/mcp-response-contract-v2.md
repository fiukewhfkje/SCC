# SCC MCP response contract v2

This supersedes the response-contract status in `mcp-audit-checkpoint-2026-09-07.md`.
All 19 existing tools advertise a domain-specific `outputSchema` and return
`structuredContent`. Names, authentication scopes, SQLite authority, and write
receipts remain compatible. The response shape is intentionally versioned: clients
must read `structuredContent.data`, not parse JSON from text content. `benchmark`
accepts v2, unwrapped structured legacy responses, and historical JSON text responses.

## Fast planning and intentional detail

Ordinary `get_context` now defaults to `view: "planning"`: use its single
`planning_evidence.courses` surface, which groups coverage and work by course.
GENERAL todos remain separate in `planning_evidence.general_todos`. `view: "detailed"`
retains the rich shape described below; `include_history: true` also selects that
view and expands retained ledgers. `diagnose_system` defaults to `view: "summary"`;
request `view: "detailed"` for the complete diagnostic categories. Stable mutation
identities, raw event fields, teacher text/headers/notes and exact completion effects
remain in ordinary planning. Unknown teacher prose is not implicitly completed.
See [performance and storage audit](scc-fast-path-storage-audit-2026-09-08.md).

## Common envelope

`schema_version: "2.0"`, `operation`, `generated_at`, `ok`, `data`, `issues`, `mutation`.
`ok` describes successful tool execution; a successful integrity audit can have
`data.ok: false`. Domain findings appear in `issues` and their original detailed
categories. Each issue has `code`, `severity`, `entity_type`, nullable `entity_id`,
`message`, and `action_required`. Evidence is never replaced by a generic warning.

Tool failures return `isError: true`, `ok: false`, null data and structured issues.
Malformed successful domain results fail closed without suppressing schema errors;
mutation outcome is explicitly uncertain and the original mutation ID is returned.
MCP protocol/input-schema errors are produced by the SDK before the handler runs;
they do not claim a successful SCC domain envelope. Text content is a short status,
not a duplicate serialized response.

| Tool | Structured domain result |
| --- | --- |
| get_context | Planning evidence, current/historical teacher evidence, course coverage, manual/provider/college state |
| diagnose_system | Detailed operational categories, identity availability, normalized findings |
| check_integrity | Full database audit, detailed integrity categories; `audit_scope: DATABASE` |
| query_database_readonly | Rows, columns, limits, truncation, actual rows read and timing |
| get_inbox_entries | Entries, count and `has_more` (one lookahead row, no count scan) |
| resolve_inbox_entries | Canonical mutation receipt and resulting entry states |
| import_captured_items | Receipt and raw entries; `canonical_writes_applied: false`, `RETURNED_FOR_PROCESSING` |
| mark_done | Exact item key, done=true, completion timestamp and receipt |
| unmark_done | Exact item key, done=false, completion timestamp and receipt |
| set_manual_note | Opaque source reference, resulting note and receipt |
| create_manual_task | SCHOOL task with stable task_id and receipt |
| create_todo | GENERAL task with stable task_id and receipt |
| update_manual_task | Resulting task and receipt; optimistic version enforced |
| set_manual_task_status | Resulting task and receipt; explicit ACTIVE/DONE transition |
| delete_manual_task | Soft-deleted task and receipt |
| import_course_plan | Preview/commit union; proposal token/conflicts or canonical work IDs and receipt |
| set_work_status | Stable work ID, resulting manual state and receipt |
| resolve_blackboard_due_conflict | Work/issue IDs, resolved state, retained evidence and receipt |
| refresh_blackboard_ics | UPDATED / UNCHANGED / SKIPPED_TTL / FAILED, ingestion counts and selection metadata |

Raw provider/SQL/diagnostic extension fields are intentionally extensible records;
known control fields are typed. Schema registration is centralized in
`mcp-worker/src/mcp-contract.ts`. Tests exercise tools/list, every success/failure
schema, and real SQLite producer-to-consumer calls.

## Planning and authority

Ordinary `planning_evidence.courses` groups SCHOOL `manual_tasks`, assignments,
events, teacher sources (rows and document context), college work and
`completed_reference`. Each group carries its course identity, source policy and
coverage once. GENERAL todos remain a separate top-level planning collection.
Detailed mode retains the expanded domain sections and flat planning cards.

Missing collections mean empty. Missing completion/submission states mean UNKNOWN;
missing selection means REQUESTED_RANGE; generic events default to MODEL_OWNED and
AMBIGUOUS, except explicit DONE implies COMPLETED. Missing resolution basis means
SOURCE_EVIDENCE. `completed_reference` entries are explicitly DONE. No missing
teacher completion effect is proof that its English describes unfinished work.
Teacher rows retain text or readable named `columns`; only exact duplicate parent
text is omitted when recoverable by joining nonempty column texts with ` | `.
Duplicate/unnamed headers and extra topology retain their original structure.
Stable source references, notes, distinct actions and meaningful cells remain.

Only ACTIVE manual tasks are actionable. Their stable task_id and entity_version
support subsequent mutation. Missing teacher sources, provider submission, similar
titles, or absent imported matches cannot suppress them. Existing selection includes
undated ACTIVE tasks, inclusive New York due-calendar dates, and up to 24-hour
recent overdue work when the window contains today. GENERAL never becomes SCHOOL.
DONE/DELETED records stay stored but are not actionable. Setting ACTIVE explicitly
restores a soft-deleted task. Equal-title candidates remain UNCONFIRMED hints.

Schoology event selection uses inclusive requested-window overlap. Explicit instants
are compared in America/New_York; date-only/naive values retain their supplied
calendar date. Unknown or malformed dates remain visible with UNKNOWN_DATE for model
review. Events retain raw title, description, start/end, type, IDs and course context.
No event title keywords or English classifiers determine inclusion or actionability.
The detailed Schoology assignment branch retains the collector cache; the primary
planning section selects in-window or unknown-date assignments. College selection
retains documented requested-range/nearest-upcoming behavior.

Completion vocabulary is DONE / NOT_DONE / UNKNOWN; actionability is ACTIONABLE /
COMPLETED / INFORMATIONAL / AMBIGUOUS. Provider submission remains separately visible
and outranks a manual not-done overlay. Exact manual item-key overlays resolve assignments and events. Legacy scoped
assignment keys and current provider keys resolve the same identity. Copy a returned
item_key rather than reconstructing it from a title. Exact teacher fragment keys
resolve individual newline/semicolon fragments; prefixes, English meaning and row
anchor dates are not invented task identities. Use `source_task` with the exact
individual source fragment only when no returned item_key represents that task.

`mark_done` accepts explicit `linked_item_keys` and `linked_source_tasks` (20 combined)
for user/model-confirmed representations of the same work. Links persist atomically
with completion and share the canonical entity version and undo state. Conflicting
independent completion identities are rejected, never silently merged. SQLite schema
14 adds an alias table; existing migrations and historical rows remain untouched.
A dedicated completion mutation route makes older Durable Objects reject before a
write rather than silently ignore links during rolling deployment. Retry the same
mutation_id after upgrade; no fallback writes occur.

Course-grouped `completed_reference` supplies relevant or recent user-confirmed DONE
identities (30-day lookback from requested start, through requested end). Exact DONE
facts already present in selected planning cards are not duplicated. Full ledgers
remain in detailed/history mode. Net unfinished planning subtracts explicit DONE
and clear semantic repeats in these references or other completed planning cards.
Uncertain equivalence stays ambiguous; English interpretation remains model-owned.
One completed fragment never hides a distinct unfinished action in the same row.

`anchor_date` is a teacher row date, not a due date. `source_locator` preserves the
original document ID/locator; `source_url` is nullable and contains only URLs.
`source_id` is stable; `source_ref` is opaque. Copy SCCSRC1/SCCSRC2/future references
exactly. Only current active references accept notes. `row_last_changed_at`,
`row_observed_at`, `row_last_success_at` and `collector_last_success_at` are distinct;
unobserved timestamps are null, never guessed.

## Course source policy and discovery

`course-source-policy.ts` contains deployment defaults keyed by stable section ID.
Section `1000000004` (AP Statistics) requires Schoology and makes a teacher document
OPTIONAL. `courses.metadata_json.source_policy.teacher_document` can override the
expectation with REQUIRED/OPTIONAL. There is no course-name exception in health or
collection logic. Policy never disables Schoology or discovery.

`course_coverage` separates expected coverage from teacher configuration. Healthy
Schoology plus absent optional teacher source yields COMPLETE and factual
`teacher_source: {expectation: OPTIONAL, status: NOT_CONFIGURED}`. An adopted source
that fails or goes stale still affects coverage. Required Schoology failure makes
coverage INCOMPLETE while preserving cached evidence and manual authority.
Diagnostics expose the same factual policy result without inventing a missing-source
warning for optional absence. `system_health` in context describes canonical read
availability, not the complete operational diagnostic.

Audit finding: first-source adoption existed in operator-only Apps Script recovery;
the Worker previously only rotated already configured documents. The Worker now runs
a bounded daily initial-discovery check in the 12:00–12:09 UTC natural cron slot.
It reuses Schoology Google-link traversal and authority scoring. Only an unambiguous,
strong, current/undated candidate is read through the authenticated SCHOOL bridge.
Only a complete successful read is ingested; inaccessible/ambiguous candidates are
not promoted. Existing teacher configurations, including disabled ones, are respected.
No source absence writes a perpetual polling heartbeat. Existing per-traversal limits
(50 requests, 10 pages/collection, 2,000 materials, 500 candidates) remain in force.
Missed daily slots retry on the next day; no guaranteed immediate discovery is claimed.
After adoption the normal ten-minute collector cadence and existing rotation apply.

## History, mutations and operational limits

Full `source_context_history` and `source_document_context_history` snapshots remain;
no migrations or physical history columns changed. Current teacher rows are separate
from `historical_source_context`; history may expose superseded_at without pretending
that archival time is a due date. Ordinary `manual_done` includes relevant identities;
`include_history: true` exposes the full overlay and historical operational state.
`query_database_readonly` remains the bounded route to full persisted snapshots.
Removed the old 500-completion read cap: old completions must not resurrect work.
A 501-overlay regression proves the oldest selected assignment stays completed.
Historical certification remains evidence-specific; nothing was blanket-certified.
Existing A→B document retention, empty/disappearing source, migration and certification
regressions remain unchanged and pass.

Mutation metadata includes mutation_id, applied, idempotent_replay, entity_id and
entity_version. Generate IDs before execution and reuse on uncertain delivery. Replays
have applied=false even when the retained original receipt says changed=true. SQLite
optimistic concurrency is now enforced for manual update/status/delete, including
stale-version regressions. Authenticated identity, not caller `updated_by`, authors
college work-state mutations. Existing receipt retention is 30 days (pending outbox
receipts are protected); this is not an infinite exactly-once guarantee.

Inbox import still consumes raw captures before the model performs canonical writes.
The explicit handoff result/issue prevents falsely claiming canonical processing.
Use get_inbox_entries → canonical mutations → resolve_inbox_entries for safer
multi-step processing. A lease/state-machine redesign is deferred: it requires atomic
cross-tool completion/recovery design and client migration, not cosmetic renaming.
Raw captures/receipts remain recoverable under their existing retention policies.

Course-plan proposals still require preview/revalidation; eliminating proposal
retransmission requires server-held proposal persistence and is deferred. The exact
legacy conflict selector remains supported with stable resulting work/issue IDs;
an evidence-ID selector is a future compatible extension. Public restore_marked_at
remains for existing compensation behavior. Read-only SQL protections, migration
history and authentication are unchanged.

Worker version metadata exposes version identity/creation time, not fictitious traffic
deployment identity. A 40-hex release tag identifies the code commit. Scheduler and
self-relay execution telemetry are explicitly UNAVAILABLE when unrecorded; collector
success is not proof of a particular relay execution. Apps Script configured deployment
ID is distinct from its unavailable immutable version. No diagnostic starts a live probe.

The Calc invariant remains: scheduled event → authenticated same-worker self-relay →
normal fetch handler → Apps Script → private document → ingestion. Git history
`5d4c3c8` / `bb16da0` explains the reproducible direct-scheduled Google HTML 403.
The comment, authentication and regression tests remain. Initial discovery does not
add direct scheduled Apps Script egress or reactivate retired Apps Script schedulers.

Rolling deployment compatibility: Worker and Durable Object versions may differ during
Cloudflare deployment. ACTIVE manual lifecycle is normalized at the Worker presentation
boundary, including responses from the previous internal context version. Old internal
responses may temporarily lack course_coverage; they do not invent complete coverage.
The candidate gate probes Worker/SCHOOL bridge behavior at zero traffic; new canonical
coverage is verified after Durable Object promotion.

## Wire schema compaction

All 19 output schemas remain validated by the original Zod schemas. The advertised
JSON Schemas use standard local definitions/$ref only when smaller than inline
serialization. Nullable type unions and redundant JSON Schema defaults are compacted
without weakening constraints; SDK/Ajv equivalence tests cover both forms. Clients
should refresh tools/list for the grouped planning layout. See
[completion and interface audit](scc-completion-interface-audit-2026-09-08.md).
