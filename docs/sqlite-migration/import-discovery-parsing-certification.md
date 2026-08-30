# SCC Lite import discovery and parsing certification

## Verdict

This read-only audit did **not** certify the current import stack. The legacy Google cache contains substantial, mostly faithful teacher-source context, but the Cloudflare-native collector paths that now own routine refresh cannot reproduce that context for several real layouts. The Schoology collector also discards real assignment descriptions and does not collect submission state, and the canonical college model contains many separate WorkItems for plainly equivalent Blackboard/course-plan observations.

The failures are fidelity failures, not merely availability or formatting observations. No repair, refresh, ingestion, deployment, migration, alert, outbox action, source mutation, or canonical write was performed.

## Exact baseline inspected

- Audit date: 2026-08-30, America/New_York.
- Production Worker deployment: `dcc162df-3454-4b25-912e-4f8c313b4961`.
- Deployment tag/message verified read-only with `wrangler deployments list`: `diagnostic-fix-b7e568b`, code candidate `b7e568b5adb75f8ad758fa03d09859c7bc5d8159`, deployed 2026-08-30T03:58:42Z.
- Production MCP server: SCC Lite MCP `2.0.0`.
- Canonical read authority: SQLite; canonical write authority: SQLite primary with Google outbox.
- SQLite application schema: version 6, six migrations.
- Production integrity snapshot: 211 canonical/active work items, 434 evidence rows, 249 active evidence rows, no orphan IDs, no unresolved reconciliation, and two resolved source conflicts.
- Production diagnostic snapshot generated 2026-08-30T04:15:57.904Z: Schoology and Blackboard collectors healthy; all three HOME Google sources and the one SCHOOL Google source failing on authentication, with no current collector last-known-good; Canvas expected dormant.
- Scheduler owner: Cloudflare Worker, `*/10 * * * *`; all enabled providers use the natural ten-minute slot in the inspected code.
- SCHOOL deployment was treated as the stated Apps Script Version 5 read-only `collect_source` baseline. Production diagnostics do not expose the Apps Script version (`apps_script_deployment_version: null`), and the bridge was not manually invoked.

## Audit isolation and lineage

- Audit base commit: `7d9400f703a7d192296cf61517888092d0c44914` (`document diagnostic fix soak baseline`).
- Required production candidate `b7e568b5adb75f8ad758fa03d09859c7bc5d8159` was verified as an ancestor of the audit base.
- Audit branch: `codex/scc-import-parsing-certification`.
- Audit worktree: `/Users/developer/Documents/SCC-Lite-import-audit`.
- The audit worktree was created directly at the required base. No existing worktree was switched or modified.

## Method and safety boundary

Evidence was gathered using only:

- read-only production `diagnose_system`, `get_context`, and `check_integrity` calls;
- read-only Cloudflare deployment listing;
- direct GET-only Schoology API calls with the existing local credential store, without printing credentials;
- read-only Google Drive/Docs/Sheets connector inspection for HOME-owned artifacts;
- read-only export of the two SCHOOL-owned Calculus Docs through the already signed-in SCHOOL browser session after the Drive connector correctly returned 403;
- source review at the exact audit base;
- local unit, worker, and type checks.

No collector was manually run. In particular, `refresh_blackboard_ics`, `/internal/collectors/run`, Apps Script `collect_source`, canonical ingestion, and all mutation tools were not called.

## Complete configured source inventory

Safe identifiers below intentionally omit private URLs and full Google file IDs. The common Schoology collector is shown per configured course because discovery and course mapping are independently material.

| Source | Course | Provider / source type | Safe identifier | State | Actual artifact/feed and discovery mechanism |
| --- | --- | --- | --- | --- | --- |
| Physics teacher schedule | AP Physics 1 | HOME Google / Sheet | `legacy-source:HOME:1000000001`, Drive suffix `…XXXX01` | Active/configured; current collector failing | Four-tab `AP Physics 1 Syllabus 2026-2027` spreadsheet. Static SQLite source metadata points the Cloudflare collector to the file; current routine code does not crawl Schoology to rediscover it. A live Schoology material named `Live Syllabus` points to the same file. |
| CSA teacher syllabus | AP Computer Science A | HOME Google / Doc | `legacy-source:HOME:1000000002`, Drive suffix `…XXXX02` | Active/configured; current collector failing | One 52-row, four-column table in `AP CSA Quarter #1 Syllabus`. Static SQLite source metadata. Live Schoology contains this candidate plus an AI policy, a generic class syllabus, and accessibility material. |
| Biology teacher calendar | AP Biology | HOME Google / Doc | `legacy-source:HOME:1000000005`, Drive suffix `…XXXX03` | Active/configured; current collector failing | `AP Biology Calendar 26_27`, ten monthly paired-row calendar-grid tables. Static SQLite source metadata. Live Schoology contains a `Calendar` candidate pointing to the same file, plus a notebook table of contents and accessibility material. |
| Calculus weekly schedule | AP Calculus BC | SCHOOL Google bridge / Doc | `legacy-source:SCHOOL:1000000003`, configured Drive suffix `…XXXX04` | Active/configured; current collector failing | Configured `BC Week 2` two-column daily schedule. Static SQLite pointer is relayed to Apps Script Version 5 `collect_source`; routine Cloudflare code does not perform weekly Schoology rediscovery. Schoology already also contains Week 3, suffix `…XXXX05`. |
| Schoology | AP Physics 1 | Schoology structured API | section `1000000001` under `collector:schoology` | Active/configured/healthy | Static configured section ID; collector GETs user/sections, section assignments, and bounded user events. |
| Schoology | AP Calculus BC | Schoology structured API | section `1000000003` under `collector:schoology` | Active/configured/healthy | Same mechanism. |
| Schoology | AP Computer Science A | Schoology structured API | section `1000000002` under `collector:schoology` | Active/configured/healthy | Same mechanism. |
| Schoology | AP Statistics | Schoology structured API | section `1000000004` under `collector:schoology` | Active/configured/healthy | Same mechanism. No authoritative Google schedule candidate was found in the live materials scan; the only Google link found was shared accessibility material. |
| Schoology | AP Biology | Schoology structured API | section `1000000005` under `collector:schoology` | Active/configured/healthy | Same mechanism. |
| Blackboard calendar | PSY 1100 Introduction to Psychology, AU26 | Blackboard ICS | `src:college:psy1100:au26:blackboard-ics` | Active/configured/healthy | Account-wide private feed held only as a Worker secret, then scoped to the configured course. The raw URL was not read or exposed. |
| Course calendar import | PSY 1100 Introduction to Psychology, AU26 | `COURSE_PLAN_PDF` | `src:college:psy1100:au26:course-calendar-pdf` | Active/configured | `PSY 1100 16-week Web Calendar AU26 Final Version.pdf`, manually interpreted by ChatGPT into a structured proposal from pages 1–4; SCC has no PDF parser. |
| Certification fixture | PSY 1100 Introduction to Psychology, AU26 | `COURSE_PLAN_PDF`-typed synthetic source | `source:course-plan:0307044f` | Active/configured | One synthetic production certification item, not a real provider artifact. |
| Blackboard REST | PSY 1100 Introduction to Psychology, AU26 | Blackboard REST | `src:college:psy1100:au26:blackboard-rest` | Inactive/not configured | Optional OAuth enrichment; no active import path. |
| Canvas | None | Canvas ICS collector | `collector:canvas` family | Dormant/not configured | Code and tests exist, but diagnostics explicitly report expected disabled and unscheduled. |

No additional active source family appeared in authoritative production diagnostics, canonical `college.sources`, configured high-school courses, source health, or the live Schoology material scan.

## Distinct real parser/layout branches

1. HOME Google Sheets `ValueRange` rows with a date column in column B and semantic content spread across classwork, homework, quiz/test, and a trailing prose/joke column.
2. HOME Google Doc date-column table: one 52×4 CSA table.
3. HOME Google Doc paired-row monthly calendar grids: ten Biology tables, with date rows followed by content rows, blank structural rows, repeated weekday headers, cross-month cells, and spill rows.
4. SCHOOL Apps Script Doc row extraction: Calculus two-column weekly table, with weekday-prefixed dates such as `Monday, 8/24`.
5. Schoology assignment and event collections with pagination, provider IDs, section IDs, title, due/start/end, descriptions, availability, grading metadata, and separate submission endpoints.
6. Blackboard ICS line unfolding, property parsing, UID identity, timed UTC/local values, TZID values, and date-only `VALUE=DATE` values.
7. Human/model-interpreted course-plan proposal ingestion; this is deterministic structured validation and normalization, not PDF parsing.

The legacy Apps Script parsers additionally contain robust row-per-date, spreadsheet date-column, calendar-grid, cross-month, spill-row, and blank-structural-row logic. Those functions explain the fidelity of the existing `SCCSRC1` cache, but routine production refresh now uses the different Cloudflare collector/ingestor path.

## Compact certification matrix

Each path has exactly one overall classification.

| Source | Course | Discovery | Parser | Completeness | Intelligibility | Overall |
| --- | --- | --- | --- | --- | --- | --- |
| HOME Google Sheet | AP Physics 1 | PASS | PASS for first tab rows | FAIL | SUSPICIOUS | **FAIL** |
| HOME Google Doc table | AP Computer Science A | PASS | FAIL | PASS at block-read level | SUSPICIOUS | **FAIL** |
| HOME Google calendar-grid Doc | AP Biology | PASS | FAIL | FAIL | FAIL | **FAIL** |
| SCHOOL Google weekly Doc | AP Calculus BC | FAIL | FAIL | FAIL | FAIL | **FAIL** |
| Schoology API | AP Physics 1 | PASS | FAIL | FAIL | SUSPICIOUS | **FAIL** |
| Schoology API | AP Calculus BC | PASS | FAIL | FAIL | SUSPICIOUS | **FAIL** |
| Schoology API | AP Computer Science A | PASS | FAIL | FAIL | FAIL | **FAIL** |
| Schoology API | AP Statistics | PASS | FAIL | FAIL | SUSPICIOUS | **FAIL** |
| Schoology API | AP Biology | PASS | FAIL | FAIL | SUSPICIOUS | **FAIL** |
| Blackboard ICS | PSY 1100 | PASS | SUSPICIOUS | SUSPICIOUS | SUSPICIOUS | **FAIL** (canonical duplicate generation) |
| Real course-plan PDF import | PSY 1100 | PASS | SUSPICIOUS | SUSPICIOUS | PASS for stored examples | **FAIL** (canonical duplicate generation) |
| Synthetic certification source | PSY 1100 | NOT APPLICABLE | NOT APPLICABLE | NOT APPLICABLE | FAIL | **FAIL** |
| Blackboard REST | PSY 1100 | NOT APPLICABLE | NOT APPLICABLE | NOT APPLICABLE | NOT APPLICABLE | **NOT APPLICABLE** |
| Canvas | None | NOT APPLICABLE | NOT APPLICABLE | NOT APPLICABLE | NOT APPLICABLE | **NOT APPLICABLE** |

## Real-source inspection and source-to-parser fidelity

### AP Physics 1 Google Sheet

The live workbook has four visible tabs: `1st Quarter`, `2nd Quarter`, `3rd Quarter`, and `4th Quarter`. Bounded reads through row 200 found used rows through 54, 54, 60, and 66 respectively. The beginning, middle, and end were inspected. Examples include:

- 8/20: `Syllabus`, `Indirect Measurement Lab`, `HQSD Pretest`, and `Student Survey` across separate columns.
- 8/25: `Constant Motion Lab` and `1-D Kinematics Practice 1`, with the practice repeated in the homework column.
- 9/8: `1-D Kinematics Quiz` in both classwork and quiz/test columns.
- later tabs contain academic-year date structure and future no-school days through 5/28.

The existing legacy canonical cache has 195 Physics rows from all four tabs and preserves the sheet name, date, and complete row text. Its beginning/middle/end align with the live workbook.

The current Cloudflare collector requests one Sheets `ValueRange` using a single A1 range. With the default `A:ZZ` and no sheet qualifier, Google returns only the first tab. Applying the exact downstream date-row logic to the live first-tab values produced 19 semantic units and preserved the populated multi-column text. That branch is adequate for the current first-quarter rows, but the other three tabs are not read at all. This violates the explicit multi-tab and full-content requirement and guarantees loss as later-quarter content is populated.

### AP Computer Science A Google Doc

The live Doc contains one table with 52 rows and four columns: Day, Date, Lesson & Activities, and Exit Ticket/Homework. The first rows (8/19–8/21), middle rows (9/16–9/18), and final rows (10/14–10/16) were inspected. Important real details include nightly worksheet instructions, an 11 PM deadline, an AP Classroom completion range, and non-empty assignment descriptions in Schoology.

The legacy parser returns 43 dated rows and broadly preserves each row. The current HOME Google collector instead turns the entire table into one flattened top-level `GOOGLE_DOC_BLOCK`. The downstream line parser begins a unit at a numeric date line but appends the next row's weekday token before encountering the next numeric date. For example, the 8/19 unit acquires the following row's `Th`. This is a demonstrated neighboring-row association defect. It also discards table/column semantics, so downstream cannot reliably distinguish lesson activity from exit ticket/homework.

### AP Biology Google Doc calendar grids

All ten real tables were enumerated and sampled at the beginning, middle, and end. The first table contains the 8/20–9/4 schedule; later tables include repeated weekday headers, blank structural rows, test labels, and cross-month sequences including 8/31→9/1, 9/28→10/2, 12/28→1/1, and 3/29→4/2. The last table reaches 5/31. This is precisely the paired-row calendar-grid branch covered by the legacy regression tests.

The legacy canonical cache contains 186 Biology date rows and matches live beginning/middle/end evidence. The current HOME Google collector flattens each entire table into one text block. The downstream parser recognizes only full `YYYY-MM-DD` or numeric `M/D[/Y]` lines; Biology date cells are predominantly plain days (`20`, `21`, `31`) plus named spill cells (`Sept 1`, `Oct 1`, `Jan 1`). Month headings and paired row/column relationships are not passed to the downstream parser. A real-layout dry analysis therefore produces no faithful dated units from these tables. This is a material complete-content and calendar-alignment failure.

### AP Calculus BC SCHOOL Google Doc

The configured Week 2 Doc and the already-published Week 3 Doc were both inspected read-only through the SCHOOL account. Each is a five-row two-column daily schedule. Week 3 contains the 8/31 no-calculator quiz and 9/1–9/4 work.

Two independent defects are present:

1. The routine Cloudflare collector iterates the static configured source row and never runs the prior Schoology candidate-discovery/rotation algorithm. Production still points to Week 2 even though Schoology contains Week 3. On 2026-08-30, a request about next week therefore cannot see the published Week 3 schedule. The static pointer will not rotate on its own on Monday.
2. Apps Script Version 5 faithfully returns each Doc table row as a cell array, but the downstream Cloudflare parser only accepts exact numeric date strings. Real cells are `Monday, 8/24`, `Tuesday, 8/25`, and so on. It ignores the bridge-provided `anchor` metadata and therefore produces no dated context from this real layout.

The bridge itself is not too minimal: it preserves all row cells, row index, block kind, and anchor. The loss occurs after the bridge.

### Schoology

A direct GET-only collection against the five configured sections completed healthy and returned 17 current assignments, matching production titles, due values, provider IDs, and section mappings. Stable identities use `schoology:assignment:<section>:<assignment-id>` and `schoology:event:<event-id>`.

However, the real assignment collection contains meaningful fields that the collector's allow-list drops:

- `Class Autobiographies`: 1,189 description characters with substantive completion instructions.
- `Student Survey Form`: 690 description characters with submission instructions.
- `Join AP Classroom`: a non-empty description.
- every current assignment exposes `available = 1`, but the normalized collector omits `available`, and the read model consequently returns null.

The production read model also unconditionally emits `submission_state: NOT_COLLECTED`, `submitted_at: null`, and `late: null` for every cached assignment. The scheduled collector does not call the submission endpoint. This is not a faithful representation of a checked source fact; it is a fabricated default. The MCP description nevertheless tells ChatGPT to reconcile confirmed Schoology submissions.

Titles, due dates, course mappings, and provider identity passed. Description/details, availability, and submission fidelity failed. The events query is additionally fixed to today−7 through today+30, so a valid longer `get_context` range cannot reconstruct Schoology agenda events outside the cached horizon.

### Blackboard ICS

The private feed URL remained secret and was not available through a read-only raw-feed surface. Production health was current and unchanged, with a four-hour TTL. Canonical examples preserve title, course, timed due value, UID-derived item identity, timezone marker, all-day flag, and end time. Targeted tests pass for:

- folded content lines and escaping;
- UTC, local/TZID, and `VALUE=DATE` handling;
- cross-month events;
- duplicate UID rejection and deterministic item/evidence identity;
- failure without deletion and conditional no-change.

Because raw current events could not be compared directly, the parser-only result is SUSPICIOUS rather than PASS. More importantly, canonical matching fails for many real Blackboard/course-plan aliases, described below, so the overall path is FAIL.

### Course-plan PDF and synthetic source

The real PDF bytes were not present locally and were not discoverable as a Drive artifact. SCC intentionally has no PDF parser: ChatGPT interprets the PDF and submits a structured proposal. Canonical samples retain title, due date, late-until date, source page/week anchor, and explanatory source text sufficient for later plain-English answers. Fifty-nine real course-plan items are present.

Without the original PDF, source-to-proposal completeness cannot be independently certified, so the parser stage is SUSPICIOUS. The path is nevertheless FAIL overall because of demonstrated canonical duplication against Blackboard.

The second active `COURSE_PLAN_PDF`-typed source is explicitly synthetic and contains `Post-P6 Certification Practice Quiz`, assessment date 2026-12-15, and source text stating it is a synthetic production certification record. Because it is active and returned in normal college context, ChatGPT can present it as real schoolwork. That is not source-faithful.

## Identity, stability, and canonical cross-check

### What is stable

- Schoology assignment and event item IDs are provider-ID based and deterministic.
- Blackboard item IDs are source+UID based; evidence IDs are deterministic from source ID and item ID.
- Google canonical context identity is owner+section+date (`SCCSRC2|…`) and does not include refresh timestamps.
- Collector semantic fingerprints exclude observation timestamps; repeated identical results are stable and the targeted idempotence tests pass.
- Existing legacy context uses stable `SCCSRC1|owner|section|date` references.

### Demonstrated instability or mismatch

- HOME Doc block identity uses Google Docs `startIndex`. Edits before a block can shift that index. Date-based canonical context reduces the user-visible impact, but the raw collector identity is not content-stable.
- Routine Google discovery is absent; static file identity cannot follow a weekly or quarterly source replacement.
- The Schoology read model fabricates `NOT_COLLECTED` rather than retaining a source-backed submission identity/state.
- Blackboard/course-plan matching in `CollectorIngestor` only compares exact normalized titles. It does not apply the alias logic described in the README.

### Canonical duplicate evidence

Across the requested academic-year range, production returned 116 college WorkItems, including 58 with Blackboard evidence and 60 with course-plan evidence (the latter includes the synthetic item). A conservative same-due-date token comparison found **41 separate WorkItem pairs** whose titles become identical after only these common expansions: `Ch`→`Chapter`, `Lab Activity`→`LA`, and removal of `#`.

Representative pairs include:

- `Ch 1 Lab Activity 1: Perspectives in Psychology` vs `Chapter 1 LA #1 Perspectives in Psychology`, both due 2026-09-07T03:59:00Z.
- `Ch 1 SmartBook` vs `Chapter 1 SmartBook`, same due instant.
- `Ch 4 Lab Activity 2: Drug Effects` vs `Chapter 4 LA #2 Drug Effects`, same due instant.

Each side has a different WorkItem ID. These are not merely two evidence records on one logical item; they are duplicate canonical obligations. The production integrity audit reports `duplicate_candidates: 0`, so it does not detect this real alias family.

The existing Google legacy cache contains 429 rows in the academic-year read: Physics 195, CSA 43, Biology 186, and Calculus 5. Those rows justify the currently visible teacher context, but they are `SCCSRC1` legacy results last refreshed on 2026-08-29. They do not demonstrate that the new routine collectors can reproduce the same data; the current collector states explicitly have no current last-known-good.

## Concrete failures

### F1 — routine Google Doc parsing does not preserve real layouts

- Paths: HOME CSA, HOME Biology, SCHOOL Calculus.
- Parser: `normalizeDocument`/Version 5 bridge output → `CollectorIngestor.contextUnits`.
- Raw evidence: one 52×4 date-column table; ten paired-row monthly grids; weekday-prefixed weekly date cells.
- Parsed result: CSA has neighboring weekday contamination and loses column roles; Biology produces no faithful date units; Calculus produces no date units.
- Expected: one context unit per real date with the same row/cell content and correct month/year association.
- Impact: routine refresh can omit or misassociate teacher instructions; ChatGPT cannot answer what the source says.
- Likely root cause: the Cloudflare ingestor implements a small line/date heuristic and does not reuse the mature legacy structural parsers or bridge anchor metadata.
- Canonical affected: not yet overwritten because the new Google collectors have never completed successfully; current visible rows are legacy cache. A successful future run would expose the defect.
- Likely narrow repair scope: Google collector-to-ingestor structural contract and parser reuse only. No repair was attempted.

### F2 — Physics multi-tab workbook is only read from one tab

- Path: HOME Physics Sheet.
- Raw evidence: four visible quarter tabs.
- Parsed result: configured single `ValueRange` reads only the first sheet; 19 meaningful first-tab units are parsable, but later tabs are absent.
- Expected: all relevant configured tabs/ranges, with academic-year rollover preserved.
- Impact: later-quarter schedule content and no-school/test context cannot enter routine canonical context.
- Likely root cause: one unqualified Sheets values range rather than metadata enumeration plus bounded per-tab reads.
- Canonical affected: current legacy cache has all four tabs; the new path has not successfully replaced it.
- Likely narrow repair scope: bounded per-tab read configuration/enumeration and academic-year date handling. No repair was attempted.

### F3 — dynamic weekly discovery/rotation was removed from the routine path

- Path: SCHOOL Calculus.
- Raw evidence: live Schoology candidates include Week 1, configured Week 2, and published Week 3; Week 3 contains 8/31–9/4 content.
- Parsed/configured result: production continues to point to Week 2, and routine collector code never crawls materials or calls the selection logic.
- Expected: select the current/next authoritative weekly schedule according to the proven rotation rules.
- Impact: `What does the syllabus say is due next week?` is incomplete immediately, and the pointer becomes permanently stale without an external configuration write.
- Likely root cause: Phase 8A collector orchestration retained static source rows but not discovery.
- Canonical affected: Week 3 has no teacher-source context.
- Likely narrow repair scope: read-only discovery/selection before collection, preserving configured source identity and safety margins. No repair was attempted.

### F4 — Schoology details and submission truth are lost

- Path: common Schoology collector/read model for all five courses.
- Raw evidence: three current CSA assignments have non-empty descriptions (1,189, 690, and 76 characters); all current assignment records expose availability.
- Parsed result: descriptions and availability are omitted; the read model emits null availability and unconditional `NOT_COLLECTED` submission state.
- Expected: retain meaningful description/details and availability, and either collect real submission state or explicitly report it as unavailable/unknown.
- Impact: ChatGPT cannot answer `What does this assignment say?` for those assignments and can falsely imply that a submission check occurred.
- Likely root cause: restrictive assignment allow-list plus a hard-coded Phase 8A read projection.
- Canonical affected: yes; current production responses demonstrate the loss.
- Likely narrow repair scope: Schoology collector schema and read projection, plus read-only submission collection or honest unknown semantics. No repair was attempted.

### F5 — Blackboard/course-plan aliases create duplicate canonical obligations

- Paths: Blackboard ICS and real course-plan PDF.
- Raw/normalized evidence: 41 same-due pairs match after only common title abbreviation expansion.
- Parsed/canonical result: separate WorkItems and separate normal context entries.
- Expected: one stable logical WorkItem with independent Blackboard and course-plan evidence where identity is unambiguous.
- Impact: ChatGPT can double-count assignments and present duplicates as separate work.
- Likely root cause: collector ingestion uses exact normalized-title equality and does not apply the documented mechanical alias matcher; integrity uses the same insufficient candidate detection.
- Canonical affected: yes, broadly.
- Likely narrow repair scope: matching/identity and duplicate diagnostics for the demonstrated alias family, followed by a separately authorized repair plan. No repair was attempted.

### F6 — active synthetic certification work is user-visible

- Path: `source:course-plan:0307044f`.
- Source evidence: explicitly synthetic certification text.
- Canonical result: active `Post-P6 Certification Practice Quiz` returned as a normal PSY 1100 item.
- Expected: certification evidence must not be indistinguishable from real coursework.
- Impact: ChatGPT can invent an obligation that no real source assigned.
- Likely root cause: bounded production certification fixture remained active in canonical application data.
- Canonical affected: yes, one known WorkItem.
- Likely narrow repair scope: separately authorized fixture disposition; no repair was attempted.

## Suspicious observations and evidence limitations

- All four configured Google collectors are currently failing authentication. HOME reports `grant_not_configured`; SCHOOL reports `bridge_authentication_failed`. Production still serves legacy cached context, but the active collector diagnostic says no current last-known-good. This audit did not alter credentials or probe the bridge endpoint.
- Production diagnostics cannot prove the deployed Apps Script version. The audit inspected the Version 5-compatible source at the exact Git base and cached bridge output, but did not manually call the bridge.
- The private Blackboard feed could not be obtained through a read-only raw-feed surface. Current raw-event-to-normalized fidelity is therefore supported by production canonical samples and regression tests, not a full live event comparison.
- The original PSY 1100 PDF was unavailable. Stored source text is intelligible, but the 59-item proposal could not be checked for source omissions.
- The direct Schoology material scan was comprehensive across folders, documents, and pages for the five configured sections, but the current Cloudflare source configuration itself contains no dynamic discovery pass.
- File revision history was not required to demonstrate any finding and was not used.
- The 41 college duplicate pairs use a deliberately narrow mechanical comparison. It is a lower bound, not a claim that every same-date title is equivalent.

## Validation performed

- `node tests/scc_lite_pure_tests.js` — PASS. Covers legacy Google discovery, date-column tables, calendar grids, cross-month spill rows, blank structural rows, weekly/quarterly rotation, and stable source refs.
- `node tests/scc_lms_tests.js` — PASS.
- Targeted Node collector/parser/semantic tests — 31/31 PASS.
- `vitest run tests/collector-ingestion.worker.test.ts` — 6/6 PASS.
- `npm run type-check` — PASS.
- Production `check_integrity` — returned `ok: true`, but its zero duplicate-candidate result conflicts with the demonstrated 41 exact alias-equivalent pairs; this is evidence of a diagnostic blind spot, not evidence that the pairs are safe.

The passing tests support isolated contracts but do not contain end-to-end fixtures for the real HOME Doc tables, Biology paired-row grids through the Cloudflare ingestor, weekday-prefixed SCHOOL rows through the Cloudflare ingestor, non-empty Schoology descriptions, or the real Blackboard/course-plan alias family.

## Overall confidence assessment

Confidence in the **FAIL** verdict is high. The central findings are reproduced from current real source structures, current production outputs, direct read-only provider data, and exact deployed-candidate code. The inability to inspect the raw Blackboard feed and original PDF reduces confidence only in declaring those parsers independently complete; it does not weaken the demonstrated canonical duplicate failure. The Google authentication outage also does not mask the parser defects because the defects are evident from the exact real layouts and deterministic code paths that would run after authentication succeeds.

No production mutation or fix is authorized or included in this report.

IMPORT DISCOVERY / PARSING CERTIFICATION: FAIL
