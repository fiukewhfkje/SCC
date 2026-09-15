# Explicit equivalence independent of completion

`link_equivalence` accepts 2–20 exact members: `work_id`, `item_key`,
`source_task` (section/title/optional due date), or `task_id`. The MCP adapter
uses the existing source-task hash and namespaces manual task IDs as `manual:`.
No source identity algorithm, capture ingestion, or schema changes are involved.

The repository reuses `completion_aliases`, `legacy_manual_done` and
`completion_provenance`. A link-only group can have no DONE members. Linking
independently completed identities preserves their direct claims; other members
inherit completion. Exact Schoology evidence expands provider/work identities;
shared teacher rows and similar titles never establish equivalence.

GENERAL captures remain raw and course-free. Explicit linking after import changes
only equivalence and completion projections, never capture metadata or text.
Manual-task status changes propagate within an existing group. Standalone manual
tasks retain their existing lifecycle. Deleted tasks are never resurrected.

All completion/link mutations return `new_equivalence_links`,
`disclosure_required`, `disclosure_instruction`, and `equivalence_members`.
New links include both identities, available titles, source types, and completion
provenance. The tool descriptions and output schema require immediate disclosure.
This makes the obligation machine-readable; the server cannot guarantee that an
external assistant obeys it. The stored receipt retains the original disclosure facts for audit. Outward replay
reports changed=false, no new links and no disclosure requirement; link replay
reports already_existed=true and performs no writes, including budget accounting.

Correction uses existing undo/NOT_DONE with `clear_equivalence=true`. It dissolves
the selected equivalence set, preserves direct DONE claims, removes inherited-only
completion, and leaves other groups and source evidence intact. The response lists
affected members and their resulting completion effects.

Planning marks additional linked unfinished representations INFORMATIONAL with
`equivalent_to` and `equivalence_group_id`, including manual tasks. Raw evidence
remains available. Detailed context includes stored completion provenance. Reads
never create links.

Regression fixtures run in isolated test Durable Objects, discarded with the test
runtime. No production fixtures, SQL writes, or cleanup operations are needed.

## Completion edge-case follow-up

Correction never copies the requesting member's title, course or note onto another
identity's legacy ledger. Reopening a directly completed manual task clears its
completion overlay even after the equivalence was dissolved. Reopening a task still
completed through another member is rejected with
`TASK_COMPLETED_THROUGH_EQUIVALENCE`; correct/unlink first. No silent unlink occurs.
The MCP input/output shapes and schema version are unchanged; replay field semantics
and the manual-status tool description now make these behaviors explicit.
