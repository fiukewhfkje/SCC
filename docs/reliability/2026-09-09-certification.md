# SCC Lite semantic reliability certification — 2026-09-09

**Recommendation: DO NOT FREEZE production yet.** The bounded local deterministic and
Astra-session evaluations pass, including newly constructed holdouts. Production remains
on the unchanged version that predates these fixes. Health is clean, but health alone
cannot certify absence of semantic omissions or demonstrate that tested fixes are live.

## Exact identities

| Identity | Value |
|---|---|
| Clean starting Git baseline | `d113d037884e750068901722a1484179d19f62dc` |
| Validated implementation/corpus commit | `c683860fc4ebfb6150170039120f3c9e38d889dd` |
| Branch | `main` |
| Package version | `scc-lite-mcp` `0.0.0` |
| SQLite schema, before and after | 15; no migration |
| MCP contract version | 2.0; additive optional teacher `source_authority` field |
| Production Worker, before and final check | `c037aa3f-36ff-4c32-9d70-ac53b181e229` |
| Production deployment at baseline | `fc696374-8f15-471c-b496-1d25ed3e4c5f`, 100% traffic |
| Production reported Git identity | `null`, deployment identity `UNAVAILABLE` |

The final report/health snapshot is a subsequent documentation-only commit; its exact
hash is in the task's final response and Git history. Production's version UUID was
verified through Wrangler deployment metadata and live `diagnose_system`. Its Git mapping
was not guessed. No Worker upload, traffic change, migration, or production repair was
performed. Provider data was not used as a mutation test fixture.

## Deterministic results

| Campaign | Composition | Result |
|---|---|---|
| Curated projection corpus | 25 scenarios: completion/identity 12, manual lifecycle/scope 6, dates 5, retained canonical work 2 | 25/25 |
| Generated structural campaign | 1,080 contexts × 31 rows × 3 cells | 1,080/1,080 needles preserved |
| Literal information obligations | 100,440 cell values; 33,480 row identities and authorities | 100% preserved |
| Historical generated cases | 720 of the 1,080 contexts | 720/720 |
| New SQLite boundary regressions | Old current row, old archived row, 2,501 dated rows, 251 undated documents | 4/4 |
| New focused historical regressions | Reopened historical projection, reprojection, old completion rementioned in undated document | 3/3 |
| Initial holdout preservation | 12 contexts, 27 declared item/fact obligations | 27/27 |
| Subsequent combined holdout | 8 queries over 4 contexts, 20 obligations | 20/20 |
| Final untouched document supplement | 4 queries over 1 new context, 10 obligations | 10/10 |

The generator varies first/middle/last row and cell, five dates (including old, overdue,
today and undated), numeric/named headers, whitespace, capitalization, repeated completed
text, mixed actions, and current/historical/reopened authority. It asserts every cell,
not just a string search for the needle. These are actual detailed and compact projection
calls on canonical-shaped input, not 1,080 separate provider imports or model calls.
Provider parsing/ingestion/storage coverage comes from the full existing certification
and Worker tests, plus the four new SQLite tests.

Information preservation is **100% of these declared obligations**. It is not a proof
that all possible production facts or arbitrarily large contexts have been enumerated.
Within the tested obligations there are zero unexplained dropped facts, false
suppression, incorrect identity merges, or date-window omissions after repair.

## Natural-language reasoning results

Per the user's instruction, Astra evaluated exported compact evidence within the current
Codex session. No paid model/API subsystem or external model client was built.

| Set | Questions / independent contexts | Structured precision | Structured recall | Pass |
|---|---|---|---|---|
| Development | 52 / 11: 14 intents × 3 phrasings on one agenda, plus 10 adversarial contexts | 100% | 100% | 52/52 |
| First holdout | 12 / 12 | 100% | 100% | 12/12 |
| Combined holdout | 8 / 4 | 100% | 100% | 8/8 |
| Final document supplement | 4 / 1 | 100% | 100% | 4/4 |

Total: **76 session-evaluated questions**, including 24 holdout questions. Scored outputs
use stable task/work/completion/evidence identities, ambiguity sets, allowed optional
items, direct completion answers, and source incompleteness. Zero observed resurrection,
false suppression, wrong-scope inclusion, date omission, ambiguity-resolution errors, or
source-policy violations occurred in the scored sets. `session-results.json` contains
the machine-scored results and run identities. Precision counts accepted optional
selections correctly; recall counts required selections. Scorer regressions deliberately
omit an action, resurrect a completed item, and conceal degraded coverage, and require
all three corruptions to fail.

These were same-session, self-authored scenarios and labels, not blinded independent
trials. Paraphrases were batched by fixed intent. Stored `astra-session-*.json` answers
are historical evaluation evidence: rescoring them is not a new model run. The fixtures
cover optional/EC distinction, partial rows, ambiguous practice, numerical headers,
GENERAL scope, completed work, overdue work, local midnight, DST and Sunday deadlines.
They do not test every possible English paraphrase or an actual ChatGPT/Watch UI session.

Holdouts were created only after the then-current development corpus passed, and none
failed or drove implementation tuning. Subsequent separately discovered reprojection and
undated-document bugs were repaired with development regressions, then fresh supplements
were created. All 24 holdout questions were rechecked against final code. The last
strictly untouched supplement is four questions on one new document context; earlier
sets supply broader coverage but are no longer untouched. This limitation is explicit.

A development fixture's legacy assignment key was corrected to the canonical key returned
by SCC before scoring. No expected semantic inclusion/exclusion was weakened to pass.

## Confirmed bugs and minimal repairs

| Failure path | Layer | Repair and permanent regression |
|---|---|---|
| Older active teacher row omitted even if its text contains work due today | SQLite date selection | Remove lower source-anchor-date bound; old-current SQLite regression |
| Archived evidence without a current counterpart disappears outside lookback | SQLite historical selection | Remove lower historical-anchor-date bound; old-archive SQLite regression |
| Silent loss after 2,500 dated rows | SQLite response selection | Remove silent cap; 2,501-row regression |
| Silent loss after 250 undated sources | SQLite document selection | Remove silent cap; 251-document regression through compact output |
| Detailed history disappears in compact output; authority unavailable | Compact projection | Include historical rows and retain `source_authority`; structural campaign and reopen regression |
| Explicitly reopened history is classified merely informational | Completion/projection precedence | Explicit manual reopen outranks historical default; targeted assertion |
| A second planning projection discards the historical branch | Reprojection | Consume both current and historical input branches; repeat-projection regression |
| Old completion is omitted when only an undated document rementions it | Completion exclusion/reference selection | Consider document evidence when retaining completion reference; old-document completion regression and final fresh supplement |

These are eight confirmed failure paths (the two row-date paths and two caps share
related causes). The active-row, archived-row, compact-history, reprojection,
undated-document-cap and document-completion failures were reproduced before their
respective fixes. The old dated cap was removed with retention repair and then tested
at 2,501 rows; the explicit-reopen precedence assertion was added with its compact fix.
Fixtures use synthetic data. No source-specific English classifier, fuzzy identity merge,
new storage architecture, or unrelated optimization was added.

## Existing coverage retained and rerun

- Completion, exact aliases, provider assignment/event linkage, cache aging, completion
  transitions: `completion-projection`, `completion-aliases.worker`,
  `school-completion.worker`, `manual-done`, and `planning-context` suites.
- Capture entry points, raw text, metadata, immediate ACTIVE GENERAL state, retry/delayed
  replay, completion/deletion: root Quick Capture tests, `direct-capture.worker`,
  `inbox.worker`, and manual-task suites. Watch transport behavior is covered by existing
  capture contracts; no physical Watch UI was exercised.
- Dedupe/structure/retention: import certification, `source-structure.worker`, projection
  suites, and the new full-cell campaign.
- College/Psych source precedence, Blackboard conflicts, manual overrides, future exams,
  timezone behavior: existing course-plan, collector, planning and Worker suites, plus
  session deadline/optional cases and DST/Sunday holdouts.
- Required/optional source policies, stale/failing sources, last-known-good behavior,
  Stats and Calc coverage: `course-source-policy.worker`, diagnostics, collector/import
  certification and SCHOOL bridge auth suites. Session cases also require incomplete
  coverage to remain explicit.

## Final verification and production

Final `bash verify.sh` completed successfully after all source fixes:

- Benchmark self-test, Apps Script pure-function/LMS/Quick Capture tests: pass.
- Apps Script syntax checks: pass.
- Node repository tests: **281 passed, 0 failed** (generated cases run inside one test).
- Worker tests: **133 passed across 22 files**.
- Import certification: **13 Worker tests + 2 source-rotation tests passed**.
- TypeScript: pass.
- Oxlint: exit 0 with warnings; not claimed warning-free.
- Wrangler deployment dry run/build: pass; no deployment.
- Real in-memory MCP/SQLite schema tests: pass as part of Worker suite.
- Separate complete session scoring and all preservation holdout commands: pass.
- `git diff --check`: pass before commit.

Live `diagnose_system` at `2026-09-09T04:25:15.050Z` reported HEALTHY, no warnings/errors,
SQLite read authority and `SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX` write authority, schema 15.
HOME Google, SCHOOL bridge, Schoology and Blackboard collectors were HEALTHY; Canvas was
EXPECTED_DISABLED. Live `check_integrity` returned `ok: true`, zero reconciliation issues,
zero duplicate candidates and zero source conflicts. It inspected 211 canonical work
items and 434 evidence records. History integrity covered 521 records, including 292
migration-certified records. These are integrity counts, not 521 semantic historical tests.
The sanitized snapshot is `production-health.json`.

## Remaining release blockers and limits

1. Tested implementation is not deployed. Production version identity is known, but its
   reported Git identity is unavailable. Apply the existing mandatory zero-traffic SCHOOL
   authentication gate to a candidate before any traffic change, then verify deployed
   context, integrity, source health and exact candidate identity.
2. Retaining older rows and removing silent caps increases payload size. No replacement
   truncation was introduced. The 2,501-row and 251-document tests prove bounded examples,
   not unlimited transport or model-context capacity. Production payload/consumer behavior
   for the candidate has not been measured.
3. The semantic evaluation is bounded, same-session, and not independent. The broad
   holdouts were first used at earlier checkpoints; the final untouched supplement is
   narrow. Universal zero omission and every deployment/client path are not proven.
4. Existing source-authority/supersession policy is preserved. Detailed SQL/history access
   remains available; this pass does not claim every historical version is actionable.

Local bounded certification passes. A production architectural FREEZE is withheld until
these release conditions are addressed; clean production diagnostics alone do not erase
the reproduced omission paths in the unchanged deployed baseline.
