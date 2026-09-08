# SCC MCP response contract v2

This supersedes the response-contract status in `mcp-audit-checkpoint-2026-09-07.md`.
All 19 existing tools advertise a domain-specific `outputSchema` and return
`structuredContent`. Names, authentication scopes, SQLite authority, and write
receipts remain compatible. The response shape is intentionally versioned: clients
must read `structuredContent.data`, not parse JSON from text content. `benchmark`
accepts v2, unwrapped structured legacy responses, and historical JSON text responses.

## Fast planning and intentional detail

Ordinary `get_context` now defaults to `view: "planning"`: use its single
`planning_evidence` surface and `courses` coverage registry. `view: "detailed"`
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

`planning_evidence` is the first section. It includes distinct `manual_school_tasks`
and `general_todos`, selected Schoology assignments/events, current `teacher_rows`,
current `teacher_document_context`, and selected `college_work`. These coexist with
the detailed domain sections for compatibility and evidence review. Planning cards omit
duplicate cells/provenance/provider metadata and point to source_context or
college.work_items for full detail. Teacher cards retain raw text, notes and resolved
fragment identities. Repetition can still increase large response sizes; do not conceal
it as a token saving.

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
and outranks a manual not-done overlay. Exact manual item-key overlays resolve
assignments. Exact teacher fragment keys resolve individual newline/semicolon
fragments; prefixes, English meaning, anchor dates and fuzzy similarity are not
invented identities. Unmatched current teacher evidence is AMBIGUOUS. A fragment
without a safe writable identity retains its full text and needs model interpretation.
One completed fragment never completes another. Historical unmatched fragments are
INFORMATIONAL; exact completed historical fragments remain COMPLETED.

The observed CSA case contains a completed Schoology quizzes assignment and broader
teacher text mentioning assignments *and videos*. The assignment resolves COMPLETED;
the broader prose is not silently treated as identical. Semantic interpretation and
uncertainty remain model-owned. All raw teacher text, cells, links and notes survive.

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
