# SCC Lite structured syllabus/course-plan import

## Boundary and workflow

ChatGPT reads the uploaded PDF. It interprets tables, prose, headings, footnotes, inherited dates, and relationships; it must ask the user about any genuine semantic ambiguity before it constructs an import proposal. SCC Lite never receives the PDF bytes and contains no natural-language syllabus parser.

The existing `import_course_plan` MCP tool now has two modes:

1. `preview` validates a complete structured semester proposal against current SQLite state and performs zero persistent writes.
2. If preview reports identity or source-date conflicts, ChatGPT asks the user and submits explicit `conflict_resolutions` in another preview.
3. A successful preview returns `preview_token = scc-course-plan-v1:<SHA-256 of canonical proposal>`.
4. `commit` requires that exact proposal and token, reruns current-state validation, and applies the already-planned differential changes in one SQLite transaction.

An altered proposal cannot use an earlier token. A database change between preview and commit is safe because commit replans against current state and refuses any newly unresolved conflict. Obvious rows do not require individual approval.

## Structured proposal

The proposal contains canonical course identity; a logical source key, `COURSE_PLAN_PDF` type, title, optional version/revision, and locator; one to 2,500 structured items; and optional explicit conflict resolutions. Items carry a stable source item key, title, work type, requirement, optional submission deadline, optional date-only assessment day, optional availability start/end, optional late window, source anchor, concise provenance text, and notes.

Supported assessment types are `QUIZ`, `TEST`, `MIDTERM`, `EXAM`, and `FINAL_EXAM`. `assessment_date` is an exact `YYYY-MM-DD`. It is not converted to midnight, class time, or any other invented timestamp. `available_from`, `available_until`, `due_at`, and `late_until` require explicit ISO-8601 timestamps and remain semantically distinct.

## Identity, evidence, and reconciliation

Clients do not supply canonical source, work, or evidence IDs. The backend derives the source ID from canonical course plus logical source key, preserves an existing work association by source item identity, then tries conservative mechanical title normalization (including `Chapter`/`Ch`). A unique deterministic match reuses the stable `work_id`; no match creates a deterministic stable ID. Multiple safe candidates block preview until an exact `work_id` resolution is provided.

One canonical WorkItem can retain independent Blackboard and PDF evidence. Blackboard ICS outranks PDF evidence for canonical due-date selection. A differing active due claim blocks preview until the user explicitly acknowledges `preserve_due_precedence`; commit then preserves both claims and records the resolution in `Reconciliation`. Nothing silently destroys conflicting evidence.

Reimporting the same logical source and source item keys preserves WorkItems. Changed evidence updates only that evidence and its affected WorkItem. Omitted entries are marked inactive, recorded as `SOURCE_DISAPPEARED`, and never delete canonical history. A source revision is stored in source metadata. `ManualState` and legacy `ManualDone` are not read as import targets and are never written by this path; a `DONE` manual state therefore cannot be undone.

## Differential writes and transactions

Planning compares logical columns while excluding observation/update timestamps. An identical reimport produces zero application-row writes and does not refresh timestamps. A one-item revision writes only the source metadata row (when its revision changed), that WorkItem, and that evidence row. Removed items update only affected evidence, canonical status when necessary, and reconciliation. There is no semester/table replacement algorithm.

Production commit planning remains domain-specific, but the transaction is owned by the shared Phase 6 canonical mutation envelope. The envelope atomically applies the prepared source/work/evidence changes, advances the entity version and global authority generation only for a semantic change, stores the mutation receipt, and creates the durable Google outbox obligation. Injected failures after application writes and after the canonical write prove that application state, receipt, version, generation, and outbox all roll back together. The direct importer transaction remains only as a test/helper compatibility surface; the MCP commit path does not use it.

The Phase 6 entity is the logical course-plan source (`course_plan:<course_id>:<source_id>`). Exact mutation retries replay the durable receipt. Reusing a mutation ID with different input fails with `IDEMPOTENCY_CONFLICT`, and an optional stale entity version fails with `STALE_VERSION`. An exact semantic reimport stores only its receipt: zero application rows, no entity-version bump, no authority-generation bump, no outbox entry, and no downstream Sheet write.

Changed imports use the existing Phase 6 outbox, alarm, retry, acknowledgement, and per-entity Google generation guard. Delivery resolves the newest canonical state for the source, so an older queued entry cannot overwrite a newer import. Google receives the current course, source identity/version metadata, all source evidence (including inactive history), linked canonical WorkItems, and source reconciliation rows. SQLite authority overlay also prevents a subsequent stale full Google snapshot from erasing the plan before convergence.

## Assessment surfacing

The pure `shouldAutomaticallySurfaceAssessment` helper implements inclusive calendar-day windows:

- `QUIZ` and `TEST`: automatically surface from 14 days before `assessment_date`.
- `MIDTERM`, `EXAM`, and `FINAL_EXAM`: automatically surface from 30 days before `assessment_date`.

Exactly 14/30 days is included; 15/31 days is not. The Phase 5 SQLite-authoritative `get_context` path applies this as normal selection and labels an item pulled in only by the policy as `ASSESSMENT_WINDOW`. Explicit requested ranges can still retrieve assessments outside the automatic window. Stored date-only values remain `YYYY-MM-DD`; no time is invented. Availability start/end, submission deadline, and late window remain separate fields in both canonical state and evidence. The Google fallback/context shape carries the same fields and policy for compatibility.

## Phase 5/6 adaptation and certification boundary

This feature is ported onto certified Phase 6 commit `b702cc9` on branch `codex/scc-p6-syllabus-integration`. Existing Phase 6 schema version 3 is preserved; forward-only schema version 4 appends nullable assessment/availability columns and an assessment index. The Apps Script workbook upgrade accepts the certified Phase 6 headers as an exact prefix and appends only the new columns, including logical source/version metadata. It does not rebuild tables or rewrite existing rows.

This integration is locally certified only. It does not deploy a Worker or Apps Script version, mutate production data, change Cron, or change secrets. Bounded live certification is deferred until this branch and the separate collector-refactor branch are merged: deploy the combined Apps Script header/downstream support, deploy the combined Worker without changing authority or scheduler settings, preview one small interpreted plan, commit it with an expected version, verify SQLite read-after-write and one durable downstream obligation/convergence, read back the Google mirror, repeat the exact import to prove zero application writes/generation/outbox, and recheck integrity plus MM #3/MM #5 evidence.
