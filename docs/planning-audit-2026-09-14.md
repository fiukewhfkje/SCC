# get_context planning audit — 2026-09-14

## Findings and attribution

1. **Blackboard ingestion contamination is confirmed.** The single active Blackboard source is `college:psy1100:au26`. Its normalized account-feed snapshot contains 185 events. There are 58 independently established Psych UID bindings and 127 other historical entries. The current SQLite `CollectorIngestor.applyWork` previously assigned every event to the configured source course and created unmatched WorkItems. All Blackboard events were also classified as assignments, including calendar entries. These are persisted canonical rows/evidence, not merely display artifacts.
2. **Planning retention amplified the contamination.** College overdue/undated work bypassed the range when it contained today; conflicts bypassed it regardless of age. Default planning contained 103 college items and 140 evidence rows. Ordinary events also acquired overdue treatment, including canonical Schoology event fallbacks.
3. **Teacher history had no lower date bound and returned superseded revisions.** The SQL included current and historical rows through `to`, with no `from` predicate. Default planning contained 96 teacher rows, including repeated earlier revisions. Dates are evidence anchors rather than deadlines, so simply dropping every old row would have violated the reliability corpus.
4. **Existing factoring was useful, but did not solve selection.** It reduced the baseline planning representation from 196,480 to 120,632 bytes (38.6%). It faithfully compressed irrelevant evidence rather than removing its eligibility. No factoring rewrite was necessary.
5. **Tool routing was already reasonably clear.** The existing description began “Primary one-call planning read” and explicitly described raw teacher text as first-class evidence. SQL was already labeled debugging access. The changes strengthen the ordinary-homework examples and prohibit routine diagnostic/SQL follow-up when the evidence is present. An unclear contract is not established as the primary cause.

The reproduced single planning call already contained the required Calc row before these changes. Diagnostics/SQL were unnecessary for that reproduced homework lookup. The large payload plausibly increased interpretation burden, but causation of the reported model escalation cannot be established: the original complete tool trace/final answer was not supplied, and no hidden reasoning was inspected. The stated 15→37 seconds is **ChatGPT end-to-end latency**, not a measured backend regression.

Git history shows interacting causes rather than a single payload regression: `6fb61ea` introduced the SQLite collector on August 29; `906a7ae` added the older Apps Script course-scope fix, which was not present in the SQLite path; `1d184ab` added retained teacher history; `d113d03` introduced the relevant college overdue/conflict retention path; `735d19e` added reversible factoring. The deployed version's tag has the correct seven-character prefix but an invalid full Git hash. Local baseline `3c63465c3788de7ebadb520dfc57201ad7de0473` reproduces the captured default planning payload size exactly.

## Blackboard policy and safe cleanup

The shared scope resolver uses explicit course metadata first, then established pre-collector UID bindings backed by independent course work, then mechanical title identity and a seven-day due-date tolerance against independent work. It does not infer course identity from POLS/Psych words in event titles, UID numeric ranges, or UID families. Collector-created evidence cannot bootstrap its own course membership.

All 58 existing Psych feed events pass the resolver; all 127 unrelated historical events fail membership verification. There are no rejected feed events dated August 24 onward in the captured snapshot. Calendar UID families now produce EVENT observations. Explicit course IDs from URL query parameters are preserved without preserving bearer URLs/tokens in anchors.

On successful ingestion, rejected events create no WorkItems/evidence. Existing rejected evidence is inactivated through the existing differential reconciliation path, including an unchanged response or cached 304 replay. Canonical rows, manual state, stable IDs and historical evidence remain intact. This is not a destructive migration or a source/polling reconfiguration. Existing unverified WorkItems are excluded from ordinary planning immediately, even before another refresh. Detailed/history and read-only SQL preserve inspection access. Old reconciliation issues are not falsely declared resolved merely because evidence is unverified.

Nearby unknown account events remain available as **unscoped evidence**, with incomplete planning coverage; they are never presented as verified Psychology assignments. SQL projects only event fields in the requested range rather than loading the entire rich Blackboard cache.

Evidence limitation: this audit read the canonical normalized ICS snapshot and parser implementation. The private raw bearer feed was not directly available locally; absence of metadata in the raw ICS is not claimed. All 185 stored events had empty parsed `course_hints`; stored UIDs identify calendar/discussion/gradebook object families, not course IDs. Blackboard documents that an external feed includes all course events from a year in the past/future: [official calendar documentation](https://help.anthology.com/blackboard/student/en/original-course-view/stay-in-the-loop/calendar.html).

## Planning policy and preserved authority

- Teacher anchors: seven days before `from` through `to`, latest revision per source/ref/date; latest available course anchor fallback, undated context, explicit reopens and notes survive. Full historical revisions remain in detailed/history.
- Current Schoology assignment evidence and canonical unfinished school work continue to survive old dates and cache rotation. Absence from a cache is not treated as completion. The corpus explicitly requires this behavior; no blanket Schoology age cutoff or synthetic completion was introduced.
- Calendar events use overlap; old events are not permanently overdue assignments.
- College work: verified course membership; requested dates and assessment/upcoming windows; overdue within 30 days before `from`, with open late-window/manual-authority exceptions. Conflicts alone do not force distant/ancient work into planning. Unverified events cannot crowd verified upcoming work out of the fallback.
- Manual tasks/todos and completion exclusions retain their existing authority. Omitted counts/policy are explicit; omission never means DONE. Completed references can increase when a formerly represented item moves to the exclusion branch.
- No synchronous provider network calls, authority changes, Google bridge changes, source enable/disable operations, or Schoology collection changes were introduced.

## Measurements

Private read-only captures are outside Git under `/tmp/scc-planning-audit-20260914`. Same-input local replay uses 17 captured tables, actual SQLite schema/indexes, and a frozen September 13 planning date. Tokens below are a **bytes/4 estimate**, not a tokenizer measurement.

| Scenario | Planning bytes before → after | College items | College evidence | Teacher rows | Estimated tokens |
|---|---:|---:|---:|---:|---:|
| Default, Sept 6–20 | 120,632 → 47,372 | 103 → 6 | 140 → 9 | 96 → 57 | 30,158 → 11,843 |
| Narrow, Sept 9–13 | 110,766 → 36,575 | 98 → 1 | 132 → 1 | 79 → 35 | 27,692 → 9,144 |
| Calc, Sept 9–10 | 70,873 → 36,602 | 21 → 3 | 57 → 5 | 75 → 31 | 17,719 → 9,151 |

Full aggregate results are in `planning-audit-metrics-2026-09-14.json`.

Default counts also changed from 17→1 canonical school fallbacks (old EVENT rows removed), while 13 assignments, 11 overlapping events, six courses and two todos remained. Completion references changed 54→56.

| Local median stage, ms | Default before | Default after |
|---|---:|---:|
| SQLite queries | 1.665 | 2.042 |
| SQLite normalization/assembly | 21.400 | 24.624 |
| Planning/completion normalization | 6.489 | 5.109 |
| New planning selection | <0.001 | 0.799 |
| Response building | 1.906 | 0.644 |
| Evidence factoring | 1.656 | 0.333 |
| JSON serialization | 0.251 | 0.132 |
| Full local replay | 33.159 | 35.434 |

Local narrow replay was 35.545→33.888 ms; Calc replay 30.881→33.455 ms. These are local Node/in-memory SQLite timings, **not production handler wall time**. There is a small scope-validation cost and no claimed major backend acceleration.

The initial live default planning MCP round trip was 343 ms median across five samples (287–467 ms). Detailed reported SQLite round trip/Worker time of 94 ms; detailed payload was 1,028,486 bytes. Detailed+history Sept 9–13 was also captured as a forensic control. Production CPU-stage timers return zero between I/O and serialization timing was unavailable; those zeros do not mean no CPU work. [Cloudflare's timer documentation](https://developers.cloudflare.com/workers/runtime-apis/performance/) explains this limitation. ChatGPT ingestion/thinking/final-response latency cannot be measured by this repository.

In default planning, AP Calculus occupied 9,093 bytes (7.5%); the two exact homework rows occupied 623 bytes (0.52%). After selection those figures are 5,860 bytes (12.4%) and 623 bytes (1.32%). In the Calc-specific range the exact row was 312 bytes, 0.44% before and 0.85% after. The evidence remains raw and attributable:

> Chapter 2.1: Limit Definition of Derivatives. Homework: Pg 132 11–53 odd, 61–69 odd, 79, 81, 87–89.

The before/after detailed replay remains approximately 1.03/1.05 MB; additions are scope/manual-state annotations, not forensic deletion. Full evidence for selected legitimate college work is preserved.

SQL audit: work/evidence/source/history are still broadly loaded for the shared detailed assembly. `EXPLAIN QUERY PLAN` showed an indexed work-evidence scan plus partial temporary ordering, and a teacher-history scan/sort. Queries were ~2 ms locally; no speculative database rewrite/index migration was justified. The new scope resolver pre-indexes independent title/date identities. Provider history still affects backend read cost; historical Blackboard activity no longer causes linear growth of the normal planning payload.

## Code and verification

- `blackboard-scope.ts`: shared independent membership and stable-UID rules.
- `collectors/ingestion.ts`: ingestion gate, event type, persisted structural hints, differential unchanged-feed repair.
- `lms.ts`: safe explicit course identifiers in structural provenance.
- `phase4-shadow.ts`: read-time scope annotations, bounded account-event SQL projection, verified upcoming fallback.
- `planning-selection.ts`: planning-only relevance/revision policy and transparent coverage.
- `index.ts`, `mcp-contract.ts`: primary-read hierarchy, planning projection, selection metadata schema.
- `benchmark-planning-selection.mjs`: private-snapshot, same-input local replay with stage timings/counts.

Full existing checks passed: 318 Node tests, 146 Worker tests, 15 Worker certification cases and two source-rotation cases; root Apps Script/Quick Capture/benchmark self-tests and syntax checks passed. TypeScript and Worker dry-run build passed. Lint has zero errors and one pre-existing `_meta` warning in `measure-mcp-interface.mjs`. The 15-test focused planning suite, including the six-course size bound, passed; the entire verification script was rerun after final SQL hardening.

The original corpus files and expected answers were not changed. The new entry point preserves every raw cell and authority across all 1,080 structural needles, all 25 curated expectations, and exact baseline projected facts across the 100 saved semantic/holdout cases. This is deterministic regression evidence, **not a fresh ChatGPT behavioral certification**. Three ingestion test fixtures now explicitly declare the course they were always intended to represent; their assertions were not weakened. New tests cover contamination/self-bootstrap rejection, legitimate ingestion, unchanged-feed cleanup/idempotency, old conflict bounds, teacher revisions, one-call Calc, manual/completion preservation, provider-call exclusion, event overlap, unknown-scope coverage, a 60 KB six-course bound, and growth through 5,000 historical account items.

## Risks and deployment

The 30-day college lookback is a stated relevance policy, not proof that older work is finished. Late-window/manual exceptions and detailed/history preserve access. Ambiguous or newly introduced course identifiers are withheld from verified Psych work and surfaced as unscoped current evidence. Established UID membership is retained only where independent pre-collector linkage exists. No history is deleted.

Initial implementation `0e35f1b33551694601cb0a39f022d967611d7780` passed the mandatory zero-traffic SCHOOL bridge gate and was promoted as version `7005fe20-e971-42b1-b26e-928c4c3b1fbe`. The gate's first OAuth attempt returned HTTP 500; the retry passed before promotion. Worker/Durable Object propagation was checked explicitly before collecting final live measurements.

The September 14 live default planning payload was 48,277 bytes (six college items, nine evidence rows, 59 teacher rows). Five MCP round trips had a 443.696 ms median (397–547 ms); detailed reported 230 ms SQLite/Worker time, 17 queries, 3,487 rows read, 1,312 rows returned and zero writes. These live samples span a date change from the initial baseline; the frozen replay above is the valid same-input size comparison. There is no demonstrated production backend speedup. A pre-existing Calc bridge `malformed_bridge_response` warning appeared on both old and candidate versions; last-known-good Calc evidence remained available and incomplete coverage was retained.

The normal forced Blackboard refresh inactivated 127 unrelated evidence rows and retained 58 active bindings. Work IDs (211 Psychology WorkItems) and manual-state hashes were unchanged; no WorkItems were created, evidence was not deleted, and no reconciliation or Google outbox entries were written. A second forced refresh reported UNCHANGED with zero canonical application writes. The post-cleanup Calc-range response still contains the exact homework problems.

Post-deployment verification also found that the unchanged-feed replay had invoked the existing canonical metadata update path: 42 titles/due-mode labels and 28 work types changed to generic provider labels. Deadlines and other fields were unchanged. Follow-up `df45b7b1bdcd37ef56cb3e129987d4c9a09efea4` suppresses canonical metadata updates during scope replay. It also adds bounded metadata restoration to the existing authenticated operator repair route, using full-row compare-and-swap preconditions, an atomic transaction, a 100-row limit, a four-field replacement allowlist, Blackboard-source validation, write-budget accounting, and idempotent retries. A 42-row restoration was prepared from the private before/after captures. No credentials, backup rows or private feed URLs are committed.

The full repository verification script passed again after this correction. Its added regression exercises enriched metadata preservation and stale-precondition rejection, replacement-field rejection, atomic rollback, and idempotency. Correction version `ad41a762-f634-4258-8410-009db90e0613` passed the zero-traffic gate and was promoted to 100% traffic on September 14. Upload completed with source-map upload disabled after stalled transfers; runtime bindings and authentication were preserved. The authenticated, bounded restoration succeeded at 17:13 UTC and restored all 42 affected WorkItems. A subsequent forced refresh wrote zero canonical application rows. Every Psychology WorkItem field now matches the captured pre-cleanup baseline; stable IDs and manual-state hashes remain unchanged. Blackboard evidence remains 58 active / 312 inactive, with no deletions. The final Calc-range response contains the exact homework row (38,284 bytes on the current live date). The temporary operator preview was stopped after verification.
