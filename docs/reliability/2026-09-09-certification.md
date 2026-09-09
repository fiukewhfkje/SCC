# SCC Lite semantic reliability certification — 2026-09-09

**Recommendation: FREEZE for the accepted bounded evaluation corpus.** All declared
deterministic preservation obligations and structured Astra-session selections pass,
including a fresh final holdout. The validated implementation is deployed at 100%
traffic, and live identity, schemas, preservation, source health and integrity pass.
This is bounded certification, not a proof about every possible input or client.

## Exact identities

| Identity | Value |
|---|---|
| Clean starting Git baseline | `d113d037884e750068901722a1484179d19f62dc` |
| First repair checkpoint | `c683860fc4ebfb6150170039120f3c9e38d889dd` |
| Final validated implementation/corpus commit | `8f41ee2ce640fffad12e66ddc6714de914810184` |
| Branch | `main`, pushed to origin |
| Package version | `scc-lite-mcp` `0.0.0` |
| SQLite schema, before and after | 15; no migration |
| MCP contract version | 2.0; additive evidence/linked-event metadata |
| Baseline production Worker | `c037aa3f-36ff-4c32-9d70-ac53b181e229` |
| Baseline deployment | `fc696374-8f15-471c-b496-1d25ed3e4c5f`, 100% traffic; Git identity unavailable |
| Final production Worker | `6ee13dd2-27a9-44a2-ae45-c76b747a19b3`, 100% traffic |
| Final live Git identity | `8f41ee2ce640fffad12e66ddc6714de914810184` |

The final documentation-only commit is identified in Git history and the task response.
The existing mandatory zero-traffic SCHOOL authentication gate passed before promotion.
Production data was not used as a synthetic mutation fixture.

## Deterministic results

| Campaign | Composition | Result |
|---|---|---|
| Curated projection corpus | 25 scenarios: completion/identity 12, manual lifecycle/scope 6, dates 5, retained canonical work 2 | 25/25 |
| Generated structural campaign | 1,080 contexts × 31 rows × 3 cells | 1,080/1,080 needles preserved |
| Literal information obligations | 100,440 cell values; 33,480 row identities and authorities | 100% preserved |
| Historical generated cases | 720 of the 1,080 contexts | 720/720 |
| SQLite development regressions | Old current/archive, 2,501 rows, 251 documents, three Eastern midnight/DST boundaries, 21 college evidence records | 8/8 |
| New focused historical regressions | Reopened historical projection, reprojection, old completion rementioned in undated document | 3/3 |
| Initial holdout preservation | 12 contexts, 27 declared item/fact obligations | 27/27 |
| Subsequent combined holdout | 8 queries over 4 contexts, 20 obligations | 20/20 |
| Document supplement | 4 queries over 1 new context, 10 obligations | 10/10 |
| Final fresh release holdout | 16 queries over 11 new contexts, 33 obligations | 33/33 |
| Final fresh SQLite holdout | Winter college deadlines/reprojection and real synthetic-material coursework with 25 sources | 2/2 |

The generator varies first/middle/last row and cell, five dates (including old, overdue,
today and undated), numeric/named headers, whitespace, capitalization, repeated completed
text, mixed actions, and current/historical/reopened authority. It asserts every cell,
not just a string search for the needle. These are actual detailed and compact projection
calls on canonical-shaped input, not 1,080 separate provider imports or model calls.
Provider parsing/ingestion/storage coverage comes from the full existing certification
and Worker tests, plus eight development SQLite regressions and two fresh SQLite holdouts.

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
| Document supplement | 4 / 1 | 100% | 100% | 4/4 |
| Final release holdout | 16 / 11 | 100% | 100% | 16/16 |

Total: **92 session-evaluated questions**, including 40 holdout questions. Scored outputs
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
failed or drove implementation tuning. Separately discovered bugs were repaired with
development regressions before constructing fresh supplements. The final untouched
release set contains 16 questions over 11 new contexts, with 33 preservation obligations,
and two new SQLite integration cases. It passed on first use after the final substantive
repairs. Earlier holdouts remain regression coverage; rerunning frozen answers does not
make them new blind trials. The final set also remains same-agent, self-authored evaluation.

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

The continued bug hunt found these additional failure paths:

| Failure path | Layer | Repair and permanent regression |
|---|---|---|
| Multiple events linked to one assignment overwrite independent event facts | Compact dedupe | Keep first event plus distinct `additional_events`, including provider IDs |
| Reprojected assignment loses its deadline | Planning replay | Use preserved provider deadline metadata when raw due is absent |
| Reprojected completed college work becomes active | Completion replay | Retain derived completion state when raw status is absent |
| Reprojected completed document work becomes active | Completion replay | Retain timestamped completion references and apply fresh transitions in order |
| Old completion mentioned in a manual note is omitted | Completion reference selection | Include normalized note evidence |
| Old completed work paraphrased in same-course evidence loses its completion reference | Completion reference selection | Retain relevant course references without fuzzy-completing any task |
| Explicitly reopened undated document task lacks correct completion metadata | Document projection | Apply canonical completion resolution to document tasks |
| College notes/instructions disappear in compact output | Compact evidence | Preserve notes, due provenance and source evidence |
| Supplementary college evidence is selected away or capped at 20 | Source selection | Preserve all active evidence; 21-record development and 25-record holdout checks |
| UTC date cuts off college deadlines still due tonight Eastern | Deadline selection | Use canonical Eastern calendar dates; Sunday, spring/fall DST and winter checks |
| Real coursework containing “synthetic”/“test fixture” is suppressed | Source exclusion | Identify synthetic fixtures only by reserved source ID prefix |

Together with the initial eight paths, these are 19 documented correctness failures.
Permanent coverage includes 39 Node reliability tests (the 1,080-case campaign is one
of those tests), eight development SQLite tests, structured session fixtures and two
fresh SQLite certification tests. Focused reproduction preceded fixes where practical;
some boundary assertions were added alongside the repair, rather than claimed as prior
red runs. The certification wrapper's expected inventory was also updated from 13 to
15 Worker cases so it correctly recognizes the two added tests.

No source-specific English classifier, fuzzy identity merge, new storage architecture,
external model subsystem or unrelated optimization was introduced.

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

`bash verify.sh` passed on exact implementation commit `8f41ee2`:

- Benchmark self-test, Apps Script pure-function/LMS/Quick Capture tests and syntax: pass.
- Node repository tests: **290 passed, 0 failed** (generated cases run inside one test).
- Worker tests: **137 passed across 22 files**.
- Certification: **15 Worker + 2 source-rotation tests = 17/17 passed**.
- TypeScript: pass. Oxlint: exit 0 with warnings, not warning-free.
- Wrangler build/deployment dry run: pass.
- MCP/SQLite schema tests, session scoring and all preservation holdouts: pass.
- `git diff --check`: pass.

The candidate passed the existing SCHOOL pre-traffic gate at 0%, then was promoted to
100%. The final read-only live qualification at `2026-09-09T15:22:05.380Z` confirmed the
exact Worker UUID and implementation commit above, HEALTHY diagnostics, successful
`check_integrity`, and COMPLETE source coverage. All 16 tools advertise output schemas;
five live response schema validations passed.

The baseline live storage comparison exposed 61 stored current teacher rows but only 28
returned. The final candidate returns **61/61 current rows**, five historical rows and
three documents. All **104 item-preservation checks** and **69 teacher/document checks**
passed, with zero live qualification failures. An immediate post-promotion probe still
observed the previous 28-row behavior; the later qualifying probe confirmed the full
61-row behavior. The cause of that transition was not independently established.

Measured final serialized payloads are 917,294 bytes detailed and 184,823 bytes planning,
versus baseline 573,802 and 73,626 bytes. The increase preserves evidence previously
omitted. Both live responses passed transport/schema/preservation checks; no replacement
silent truncation or speculative optimization was added. The sanitized aggregate result
is `production-health.json`; no private source text or credentials are included.

## Recommendation and remaining limits

**FREEZE:** development and final fresh holdout meet the requested 100% preservation,
actionable precision and recall on the accepted corpus. There are zero observed
unexplained dropped facts, resurrection, false suppression, incorrect identity merges,
date/scope omissions, ambiguity errors or source-policy violations in those checks.
No known unresolved correctness issue from this audit remains. Full verification and
production health/integrity pass, and the fixes are live.

This recommendation has explicit bounds:

- The 92 natural-language selections were evaluated by Astra in this session, with
  self-authored labels, not independent blind model trials or thousands of API calls.
- Generated contexts exercise canonical storage-shaped evidence and real projection;
  provider ingestion is covered separately by repository integration/certification tests.
- Finite boundary tests and measured live payloads do not establish unlimited transport
  or model context capacity. No physical Watch or ChatGPT UI session was exercised.
- Existing authority/supersession rules remain: historical evidence is retained where
  appropriate, but not every historical version is classified as actionable.
- Production health is a timestamped observation, not a guarantee against future provider
  outages or changes. Architectural freeze does not eliminate ongoing regression checks.
