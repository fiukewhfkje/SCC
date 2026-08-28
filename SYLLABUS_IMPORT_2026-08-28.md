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

Commit is a single `transactionSync` boundary. Injected halfway-failure tests prove all course-plan application rows roll back together. This boundary is intentionally small so Phase 6 can wrap or replace it with the canonical mutation/generation/outbox mechanism without rewriting proposal validation or matching.

## Assessment surfacing

The pure `shouldAutomaticallySurfaceAssessment` helper implements inclusive calendar-day windows:

- `QUIZ` and `TEST`: automatically surface from 14 days before `assessment_date`.
- `MIDTERM`, `EXAM`, and `FINAL_EXAM`: automatically surface from 30 days before `assessment_date`.

Exactly 14/30 days is included; 15/31 days is not. Items outside the automatic window remain stored and queryable. Production `get_context` remains Google-backed on this branch, so wiring this policy into its normal response is intentionally deferred to the Phase 5 SQLite read-authority integration point.

## Phase 5/6 adaptation and live certification

This branch does not implement Phase 5 or Phase 6. The domain planner and SQLite transaction are separate from Google-backed `get_context` and generic mirroring. During the pre-Phase-6 period, a later complete Google-authoritative mirror could supersede SQLite-only course-plan changes; Phase 6 must place the commit boundary behind its canonical mutation/generation/outbox path and downstream Google convergence before production use.

No deployment, cron, secret, Apps Script, Google Sheet, production endpoint, or remote Durable Object validation is part of this work. Later bounded live certification should occur only after Phase 6 integration and available Cloudflare write quota, with one preview, one small controlled commit, readback through the then-authoritative SQLite path, and a no-change reimport proving zero application writes.
