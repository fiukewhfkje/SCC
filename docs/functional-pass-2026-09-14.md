# SCC Lite assignment equivalence and future GENERAL todos

These are separate features. ChatGPT owns semantic equivalence and natural-language timing. SQLite stores exact identities, explicit user state, and structured timestamps. There are no new provider calls, fuzzy title matching, embeddings, confidence scores, or capture heuristics.

## Assignment equivalence

`set_work_status` adds optional `linked_item_keys`, `linked_source_tasks`, `linked_work_ids`, and `clear_equivalence`. The combined explicit identity limit is 20. New links accompany `status: DONE`; ordinary `NOT_DONE` retains links. The existing `source_task` hashing function converts exact model-selected teacher fragments into stable keys. Canonical work IDs use internal `work:<work_id>` alias handles; existing work IDs themselves never change.

The existing `completion_aliases` table stores equivalence separately from the `legacy_manual_done.done` flag. Canonical mutations retain the existing `manual_state` authority and update linked canonical work statuses atomically. Exact provider evidence maps provider handles to their work IDs; ambiguous generic evidence handles shared by different work items cannot establish equivalence. Titles are never compared by the mutation layer.

Canonical explicit linking can join pre-existing completion ledgers: their physical rows, metadata and historical receipts remain, while aliases move to the selected root. Later completion/undo synchronizes retained ledger rows and canonical manual states. Legacy `mark_done` retains its existing conservative independent-ledger conflict behavior. `mark_done` and `unmark_done` both propagate through a stored group, including groups created by the canonical tool. Version checks, mutation receipts, transaction rollback, write-budget accounting and the existing downstream outbox remain in use. Equivalence itself is SQLite-only, as it was before this pass; Google/provider records are not rewritten to manufacture identity.

`unmark_done` also adds `clear_equivalence`. Correction uses canonical `NOT_DONE` or compatibility undo with `clear_equivalence: true`. The transaction removes completion inherited through the link, preserves explicitly requested DONE claims, including completions made in the same atomic mutation as the link and retained merged ledgers, and then deletes the alias relationships. Source records and independent title/due/note overrides remain. A response lists preserved independent DONE identities. Exact provider-supplied event/assignment identity remains a provider fact; genuine submissions are not undone.

Mutation responses report `equivalence_item_keys`, `linked_work_ids`, `affected_work_items` (work ID, title, resulting status), and `completion_status`. Correction also reports `cleared_equivalence_item_keys` and empty remaining links. Exact retries return the original receipt without duplicate writes. Conflicts and invalid identities roll back the whole mutation.

Planning retains individual evidence but makes additional linked unfinished representations informational references (`equivalent_to`), rather than separate actionable jobs. Existing completed-reference exclusions and provider submission semantics remain. Multi-action rows retain independent unfinished fragments.

Example using identities from the existing planning packet:

```json
{
  "work_id": "<returned Schoology work_id>",
  "status": "DONE",
  "linked_source_tasks": [{ "section_id": "<returned section_id>", "title": "Sugar Packets Lab" }],
  "mutation_id": "sugar_lab_done_001"
}
```

ChatGPT selects this link only when the same-course evidence clearly identifies the same real assignment. It then says: “Marked Sugar Packets Lab done. I also linked and completed the matching Schoology assignment Sugar Packet Lab.” No second planning read, diagnostic query, or extra duplicate-confirmation prompt is required. Ambiguous fragments remain independent.

## Future GENERAL todos

Schema migration **16** adds only nullable `manual_tasks.activate_at`, restricted to GENERAL rows. Existing ACTIVE/DONE/DELETED rows remain valid, stable IDs and source data are untouched, and no task-table rebuild or historical equivalence backfill occurs.

SQLite retains the existing stored lifecycle. For unfinished rows with a future activation timestamp the API reports effective `status: PENDING`; at that instant it reports ACTIVE automatically. `stored_status: ACTIVE` accompanies scheduled rows so detailed inspection can distinguish stored lifecycle from effective status. No scheduler, alarm or row-flipping job is required.

- `create_todo`: optional `status: ACTIVE | PENDING` (default ACTIVE), optional timezone-qualified `activate_at`. PENDING requires an activation timestamp. Supplying a future activation timestamp schedules the unfinished todo even if status is omitted.
- `update_manual_task`: optional `activate_at`; omission preserves it and null clears it. An activation edit postpones active/pending GENERAL work without reopening DONE/DELETED work. `due_at` remains independent.
- `set_manual_task_status`: adds PENDING and optional `activate_at`. PENDING requires GENERAL plus supplied/retained activation. ACTIVE clears activation and is early activation/restoration, including from soft deletion. DONE retains activation metadata. ACTIVE with a non-null supplied activation is rejected: use PENDING to schedule.
- `delete_manual_task`: unchanged soft deletion. It never physically deletes a row.

Normal planning excludes future PENDING todos. Detailed context exposes them in `pending_todos`; SQL retains their canonical rows. After activation, scheduled unfinished work becomes visible even if its independent deadline is farther away. Ordinary unscheduled todo selection remains unchanged. Timestamp validation rejects missing zones, natural-language strings, impossible calendar dates and malformed lifecycle values. The shared strict validator also closes the pre-existing February-30 rollover bug.

Watch, Chromebook, Quick Capture, and import pipelines gain **no future-todo interpretation**. Their capture code and provenance behavior remain unchanged. Model-side website/phone input is the semantic path. Todos do not send reminder notifications.

## Validation and release

The implementation is covered by dedicated SQLite equivalence and future-todo regressions, plus MCP input/output schema tests. Migration tests update their simulated rollback receipts and expected version count for migration 16; routing tests expect the new fail-closed completion-v3 and manual-task-v2 endpoints so an old Durable Object cannot silently ignore new fields.

Full required validation and deployment results are recorded below after release. The saved reliability corpus is unchanged. Stored semantic answer scoring is regression evidence, not a fresh independent model evaluation.

Repository-wide formatting already failed on 13 files at the baseline. This pass formats its touched files and leaves 12 pre-existing issues (including frozen corpus files) unchanged; it does not reformat the corpus. Changed-file formatting and whitespace checks are required to pass. The existing unrelated lint warning in `scripts/measure-mcp-interface.mjs` remains a warning.

Local complete-pipeline replay uses baseline `8b1245c` and the existing private canonical snapshot. Payload bytes remain exactly 47,372 (default), 36,575 (narrow), and 36,602 (Calc). Final aggregate timings are in `functional-pass-metrics-2026-09-14.json`; these are in-memory Node/SQLite measurements, excluding network and ChatGPT latency. The reproducible comparison tool is `mcp-worker/scripts/benchmark-functional-pass.mjs`.

Local release gate: **PASS** — 319 Node tests, 156 Worker tests, and 17 certification tests (15 Worker/import/semantic + 2 source rotation). Root `verify.sh` also passed benchmark, Apps Script/LMS/Quick Capture self-tests, JavaScript syntax checks, typecheck, lint (one existing warning), and the dry-run Worker build. All changed-file formatting and `git diff --check` passed.

The 1,080 structural needles passed unchanged, including 720 historical contexts. Saved semantic decisions scored 52/52; holdouts scored 12/12, 8/8, 4/4, 16/16 and 8/8, with full declared evidence preservation. The original frozen fixture files were not edited.

Schema 17 adds internal `completion_provenance` with separate `direct_done` and `inherited_done` claims per identity. Unlink clears inherited claims; ordinary undo clears both. The metadata stays outside planning payloads. Historical completions with unknown causality are conservatively preserved as direct at migration; no timestamp comparison classifies them.

Provenance correction validation: **PASS** — 319 Node tests, 169 Worker tests (including 17 equivalence/provenance tests), and 17 certification tests. The full `verify.sh` gate passes, including Apps Script/Quick Capture, typecheck, lint, and Worker dry-run build. Exact write-count assertions include the added provenance row. Regression coverage includes same-mutation completion/linking, existing direct completion, explicit completion of an already inherited DONE, ordinary undo, relinking, unrelated work, one-to-many links, rollback/retry, and retained provider event identities. Migration is additive and repeatable.

Replay against `e627b7d` retains exactly 47,372 / 36,575 / 36,602 payload bytes (default/narrow/Calc). Median milliseconds before → after: 39.51 → 37.33, 34.59 → 33.89, 33.36 → 33.61. Planning implementation and frozen reliability fixtures are unchanged.

Before this correction's deployment, the existing live reliability checker reports full-versus-selected projection, active-item and teacher-evidence mismatches on Astra's production commit itself (135 assertions across those three categories). Its health, integrity, version and schema checks pass. The checker compares unselected detailed evidence against intentionally selected planning output; it is preserved unchanged. Production verification must distinguish that baseline limitation from a new regression.

Production verification caught a response-contract defect: unlink correctly preserved direct DONE, but `unmark_done` still required `done: false`. The corrected output union permits `done: true` only with nonempty cleared-equivalence and preserved-direct identity lists. Completion status now reports the preserved effective state. Added schema and repository-to-MCP regression checks, including receipt replay. The complete release gate passes again: **320 Node tests, 170 Worker tests, 17 certification tests**. The isolated benchmark verification state was restored after the initial response failure.
