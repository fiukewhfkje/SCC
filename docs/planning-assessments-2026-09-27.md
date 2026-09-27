# Completion authority, assessments, and Muse acknowledgement

## Findings and implementation

The collector read `/assignments`, which omits Biology grade columns and external-tool grade items. It now reads `/grade_items` with the same bounded pagination, authentication, failure preservation, and ingestion path. A live comparison found all previously collected assignment IDs in the broader feed. Existing `schoology:assignment:<section>:<id>` identities are retained: the prefix is a compatibility identity namespace; `type` exposes the actual provider kind (`assignment`, `grade_column`, `external_tool`). `grade_item_id` is retained separately: Biology grade columns have zero, and external tools use a different content ID. Dates, descriptions, category, points, and raw completion fields survive storage and the planning projection. No second planner or backend model was added.

Historical mark_done operations could create a teacher-task DONE claim without a provider equivalence link. Natural-language equivalence is intentionally model-owned; a source-task hash is not a provider relationship. Existing mutation machinery already maintains direct/inherited claims and exact provider/work links. The projection, however, copied only the alias root's state to aliases and could overwrite a newer alias reopen. It now resolves persisted components in both directions, including exact canonical work/provider relationships; latest explicit transition wins and a tied reopen wins conservatively. Provider submission can no longer override an explicit reopen. Raw ledgers and direct/inherited provenance remain available in detailed context. No title matching creates backend edges.

`OVERDUE` was an evidence-selection reason based on the requested window, not authoritative urgency. Schoology evidence now uses `PAST_DUE_PROVIDER_EVIDENCE`, retains explicit AMBIGUOUS actionability, and exposes separate `planning_status` for classified assessments. Completed representations retain DONE/COMPLETED state when selected in the requested window and cannot enter past-due selection merely because provider submission is absent. The shared MCP/Agent instructions explain the distinction. Raw evidence remains accessible.

## Live Schoology audit

Read-only raw API calls inspected assignments, grade items, and grading categories in all five active sections. Archived Calc teacher rows for 8/31 and 9/10 were also read; Biology and Physics rows were compared with the active teacher evidence. Private raw responses are retained in ignored `.repair-backups/planning-20260927/`, never committed.

| Course | Observed metadata | Deterministic in-class lifecycle |
| --- | --- | --- |
| Calculus BC | Six grade items, all `assignment`. Category `40000001` (“Assessments”) holds the three quizzes/assessment corroborated by 8/31, 9/10, 9/24 schedules. Progress check uses `40000004` (“Graded Assignments”). | Enabled for the reviewed category and Fall 2026 dates. High confidence in observed items; future use assumes continued category discipline. |
| Biology | 29 grade items: six assignments, six grade columns, 17 external tools. Category `40000002` (“Tests/Quizzes”) holds Unit 1 Test and organic-molecule, Ch 6, Ch 7 quick checks; separate classwork/lab and extra-credit categories. | Enabled for the reviewed category and Fall 2026 dates. High confidence in observed items. Unit 2 test appears in the teacher schedule; the provider's “test day attendance” is extra credit and is NOT classified as the test. |
| Physics 1 | 12 assignments. Quizzes and other work share `40000003` (“Total Points”). | No: category/type cannot distinguish an in-class occurrence from homework. High confidence in insufficiency. |
| Statistics | Eight assignments. Quizzes, book homework, and “Progress Checks A and B” share `40000005` (“Total Points”). Teacher-source coverage is optional/limited. | No: model-owned, medium confidence about scheduling without corroboration. |
| Computer Science A | 27 assignments; an “Assessments” category includes AP Classroom work and other differing deliverables. | No: category label does not establish an in-class occurrence. High confidence in mixed usage. |

No inspected item used type `assessment`. All 82 grade items reported `completed: 1` with empty `completion_status`, including future homework and explicitly reopened Juicemind work. Those fields are retained as raw facts but never accepted as student completion. `is_final` and dropbox flags also do not prove attendance/completion. This audit did not establish an authoritative per-student grade/submission signal for offline assessments; it does not claim grades are unavailable in every API object.

The reviewed category policies live in `assessment-policy.ts`, scoped by exact section/category IDs and dates through 2026-12-31. They do not parse title words, hardcode teachers, or treat every category named “Assessments” alike. New/unknown categories fail back to model interpretation. A new term needs a fresh review. This explicit bounded configuration follows existing course-source configuration conventions.

Future assessments remain upcoming study evidence; today's remain relevant today; past reviewed assessments are INFORMATIONAL/HISTORICAL without a fabricated DONE row. NOT_DONE, explicit action/makeup/postponed flags, or a manual note prevent historical suppression. Opaque teacher text still belongs to the caller: the model must honor evidence of absence/makeup/postponement even when it conflicts with a default provider lifecycle. Reliable metadata does not prove personal attendance.

## Muse contract and safeguards

The user explicitly chose Muse as the semantic classifier, with deterministic structural guards only. There is no independent model, AI invocation, or paid inference call. The existing AI binding remains unrelated Watch transcription infrastructure.

Normal Agent context adds `today_assessment_acknowledgement_scope`: exact identities, titles, source refs and signed capability tokens. Candidates are NOT automatic assessment classifications. They are unresolved provider items dated today or exact mechanical fragments of today's current teacher row. Broad titles, composite work, actual assessment meaning, postponed prose and the user's attendance remain Muse's responsibility. Therefore an incorrectly classified same-day homework item is structurally possible; this is the explicitly accepted trust boundary, not a claim of perfect server-side semantic enforcement.

`POST /agent/assessment` and bearer-authenticated MCP `acknowledge_today_assessment` accept only `{action: ACKNOWLEDGE|UNDO, token}`. No caller-supplied arbitrary IDs, titles, dates, links, deadlines or source edits are accepted. Tokens use the server-only OAuth signing secret with a separate signature domain; Muse's read bearer cannot mint them. Existing read-only OAuth sessions do not gain this write. Ordinary SCC write/SQL surfaces remain unavailable to Muse.

For a new acknowledgement the server requires an exact fresh candidate from canonical storage, today's Eastern date, a weekday after 3 PM, complete course coverage, and no explicit DONE/NOT_DONE, makeup/postponed flags or manual-note block. It rechecks canonical state after asynchronous hashing and before the atomic transaction. Changing context rejects the token. The 3 PM boundary conservatively follows the documented school schedule (all classes end by 2:35 PM); it is not a school holiday calendar. Muse must still confirm occurrence semantically.

Schema 18 adds a narrow acknowledgement audit table with source evidence, date, completion guard, result and state. The existing canonical completion/equivalence mutation runs atomically with that record; provenance is `MUSE_ASSESSMENT_ACKNOWLEDGEMENT` and the writer is `muse-assessment`. Existing provider links propagate completion; no new semantic equivalences are granted. Normal Google mirroring is scheduled. Deterministic per-item/day IDs make retries idempotent.

The returned signed `undo_token` reverses exactly that acknowledgement through normal reopen semantics. Undo is allowed on later days and retains equivalence. It rejects an intervening completion/link/manual-state change rather than erasing newer user authority. Direct unrelated completion is preserved. An undone acknowledgement cannot be reapplied from its old token. If a later independent user operation changed the item, use the normal SCC client for correction. Muse must retain the undo token; its acknowledgement record remains forensic evidence.

## Historical repair

The previously repaired Turn and Talk #3 and Sugar Packet(s) Lab are already linked; no duplicate repair was performed on them. The initial ledger audit found no remaining exact same-course title fragment among the then-collected active provider assignments.

The broader feed exposes eight high-confidence Biology reading/question counterparts of existing direct DONE teacher tasks: Chapter 3, Chapter 4, 5.1, 5.2, 5.3, 5.4, 5.5 and combined 7.4+7.5. `planning-repair-20260927.json` lists reviewed exact identities and titles. `repair-planning-equivalence.mjs` defaults to a complete precondition-checked dry run; `--apply` uses normal audited/idempotent `link_equivalence`, never arbitrary SQL writes or fuzzy matching. Existing direct completion remains direct; new provider representations inherit it. Corrections use normal `clear_equivalence` undo, preserving direct claims.

Intentionally unresolved: AI Policy Signed (8/28) versus Signed acceptable use policy (8/24), because stored text does not establish they are the same policy; Progress Checks A and B versus Progress Check B; intro extra credit versus the whole introduction reading; vocabulary/summary versus reading/questions; Eclipse composites versus individual programs; Cells iLab versus other lab work. No old Calc item was manually marked DONE.

## Validation and rollout

`./verify.sh` passed: 383 Node tests, 208 Worker tests, all 17 certifications, TypeScript, lint (one pre-existing warning), Apps Script checks and Worker dry-run build. Production verification, repair application and performance are recorded below after rollout. Consumer Muse execution cannot be tested from this workspace; HTTPS REST/MCP and the published connector contract are tested directly. Muse must refresh its connector from `/agent/openapi.json` to discover the one new operation, retain its existing credential and browser-compatible User-Agent, and follow the new acknowledgement instructions.

### Release follow-up: concurrent writes and note cleanup

The user completed Psych Chapter 4 LA #1, LA #2, SmartBook and CSA String Homework Worksheet #1–4 during release preparation. Read-only snapshots confirmed all four DONE rows before promotion. The Bio 7.3 note deletion is an explicit empty canonical note, retained rather than restoring an old snapshot. No backfill rewrites whole tables.

The MCP completion and planning descriptions now share a model-owned cleanup rule: explicit completion authorizes removing a pure “still need to finish this exact work” note in the same interaction using the existing manual-note mutation. Preserve unrelated useful information; disclose every successful cleanup/rewrite to the user. No backend NLP or automatic note deletion was added. Contract tests cover instruction discovery, preservation and disclosure.

A preserved `SCC_BUILD_COMMIT` deployment variable incorrectly overrode immutable Worker version tags. Diagnostics now prefer a valid version Git tag, retaining the variable only as a fallback. A regression test covers stale variables.

The degraded diagnostic is a pre-existing downstream mirror failure exposed by the user's legitimate note deletion: Apps Script rejected empty note strings (`SQLite ManualNote state is invalid.`), although SQLite correctly committed the deletion. All four collectors and canonical integrity were healthy. The Apps Script mirror now accepts explicit empty strings and rejects missing/malformed values; tests prove clearing, teacher-data preservation and rejection of stale generations. **That Apps Script fix is not deployed**: the user stopped computer use and no authenticated Apps Script CLI is available. The failed mirror delivery remains queued for retry; it does not supersede canonical note state or justify restoring the obsolete note. Worker promotion accepts this understood downstream-only limitation. Deploy the updated HOME `SCC_Lite_Main.gs` in place to finish mirror recovery; keep existing deployment identity, permissions and configuration.

Exact remaining manual steps: [HOME note-mirror update](manual-note-mirror-update.md).

### Production outcome

Worker commit `42a6a74cc6a6faef884b8a1ae46fd0798c64b231`, version `a3f647e3-0343-49ba-abc3-3825468c454f`, was promoted to 100% after the SCHOOL bridge pretraffic gate passed. Runtime revision reporting now matches the immutable tag. Schema 18 is active. The repository was fast-forward merged and pushed to `main`.

At the user's request, collection was triggered immediately through the API instead of waiting for Cron. The ordinary operator secret was not available locally, so a temporary zero-traffic version exposed only the existing Schoology collector behind normal SCC OAuth WRITE authorization plus an expiring release token. It ran once successfully at 2026-09-27T19:36:51Z; source was restored and routing returned exclusively to the production version. No temporary route or token was committed. The run retained 82 grade-item evidence records, created two missing canonical items, inactivated zero evidence records, and did not rewrite user state. Final provider counts: Physics 12, Calc 6, CSA 27, Stats 8, Biology 29. Previously collected assignment identities all remain present.

All eight manifest repairs were applied through `link_equivalence`, mutation IDs `planning_repair_20260927_0` through `_7`. Seven completed on the first pass; the last returned an error without a receipt, then succeeded using the same idempotency key. A subsequent dry run reports all eight already linked. SQL provenance verification confirms eight original direct DONE claims retained and eight provider counterparts inherited DONE. Exact provider event/canonical-work relationships were included by the existing equivalence machinery. The final planning projection reports every repaired provider item DONE/COMPLETED. The repair did not fabricate completion for historical Calc tests or modify ambiguous composites.

The newly linked reading/question representations are:

| Existing completed teacher task | Linked Schoology representation |
| --- | --- |
| Chapter 3 – Water and Life Mastering Biology Reading and Questions | Chapter 3 – Water and Life Reading and QS |
| Ch 4 – Carbon Reading and Qs | Chapter 4 Carbon Reading and Qs |
| Ch 5.1 Organic Molecules Overview Reading and Qs | Chapter 5.1 Intro to Macromolecules and Reactions Reading and Qs |
| Ch 5.2 Carbohydrates Reading and Qs | Chapter 5.2 Carbohydrates Reading and Qs |
| Ch 5.3 Lipids Reading and Qs | Chapter 5.3 Lipids Reading and Qs |
| Ch 5.4 Proteins Reading and Qs | Chapter 5.4 Proteins Reading and Qs |
| Ch 5.5 Nucleic Acids Reading and Qs | Chapter 5.5 Nucleic Acids Reading and Qs |
| Ch 7.4 and 7.5 Reading and Qs | Ch 7.4 + 7.5 Active and Bulk Transport Reading and Qs |

Production verification passed for detailed/default/planning context output schemas, exact selected-fact preservation, canonical integrity, complete course coverage, all enabled collectors, authenticated Agent REST, SDK Streamable HTTP MCP, quiet unchanged polling, invalid-cursor recovery, general-write isolation and the new OpenAPI operation. Forged acknowledgement tokens return 409; arbitrary extra item IDs and unsupported actions return 400. No real assessment was marked for a test: the production acknowledgement audit table remains empty. Local Worker tests exercised actual success, provenance, idempotency, stale-state refusal and undo with isolated fixtures.

The stock strict `verify-live-reliability.mjs` exits FAIL solely for its umbrella `source_health` check because diagnostics includes the known downstream Google mirror error. Its schema, facts, storage coverage, deployment identity and integrity checks pass. The additional explicit release check verifies every collector is healthy and allows only that exact understood downstream condition. This is an accepted remaining deployment limitation, not an all-green diagnostic claim. All repair mirror deliveries have drained; the only remaining outbox entry is generation 156, the user's Bio 7.3 note deletion, failed with `SQLite ManualNote state is invalid.`. Four concurrent DONE records were compared against their exact saved status, note and updated timestamp after collection/repairs, and the Bio note remains empty. No restore or rollback touched those writes.

### Performance and limits

Five live samples per surface, before versus after collection and completed repairs:

| Measurement | Before median | After median |
| --- | ---: | ---: |
| Worker → SQLite Durable Object round trip, detailed planning read | 121 ms | 103 ms |
| Full detailed MCP request | 428 ms | 390 ms |
| Normal planning MCP request | 338 ms | 342 ms |
| Agent REST context request | 218 ms | 212 ms |
| Detailed JSON bytes | 864,607 | 1,025,912 |
| Normal planning JSON bytes | 64,917 | 83,337 |
| Agent context JSON bytes | 64,917 | 83,381 |

These are small real-network samples with changed evidence volume and concurrent user activity, not controlled performance claims. SQLite read count stays 18 queries, zero writes; rows read rise from 4,265 to 4,421 as retained evidence/provenance grows. Per-stage storage timers round to zero in this runtime, so the DO round trip is the usable backend measurement, not a precise isolated SQL CPU measurement. The payload grows to retain missing assessment/grade-item facts and provenance; ordinary planning still needs one canonical read and no provider fetch, SQL fanout, secondary reconciliation request or model call.

During repair mutations, an overlapping measurement saw roughly 6.3-second median Agent responses and a failed context read; those contention-period samples were retained but are not used as steady-state results. After mutations completed, the final five samples succeeded. This is a remaining operational observation, not proof that latency cannot spike during writes.

Actual consumer Muse execution and reasoning were not exercised: no consumer session was driven, and computer use was stopped at the user's request. The REST/MCP path, published contract and rejection behavior were tested directly. Refresh the Muse connector schema to discover the operation. End-to-end Muse latency is therefore unmeasured. Further limits: category reliability is reviewed configuration through December 2026, not a universal Schoology guarantee; attendance and opaque postponement/makeup prose remain semantic judgments; weekday/3-PM guards do not encode school holidays; Muse's mistaken semantic classification is possible and reversible; no paid backend model was added. Ambiguous historical identities remain unlinked, as documented above.

### Final validation and handoff

The final full `./verify.sh` run passed 383 Node tests, 208 Worker tests, all 17 certifications, Apps Script pure/LMS/capture checks, syntax, TypeScript, lint and Worker dry-run build. One pre-existing lint warning remains in `scripts/measure-mcp-interface.mjs`; no new validation failure was suppressed. Added tests cover reversed equivalence, authoritative reopen, partial-title non-merging, reliable/unreliable assessment lifecycle, metadata collection, exact acknowledgement guards/undo, lifecycle output schemas, note-cleanup disclosure and immutable revision precedence. Apps Script tests additionally cover empty-note mirror deletion and stale-generation protection.

The only code deployment still requiring the user is the HOME Apps Script note-mirror fix; the exact replacement function and in-place deployment steps are in [manual-note-mirror-update.md](manual-note-mirror-update.md). No setup/reset function, secret change or new deployment URL is needed. Normal SCC reads and writes are already live. Final documentation is committed separately from the deployed runtime revision. The merged feature branch is retired; no worktree was created for this task.
