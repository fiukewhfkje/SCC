# Completion authority and MCP interface audit — 2026-09-08

## Scope and root causes

Started on clean main at `877c075a4bd3c664769faf47058001b3282a6a83`, matching
origin/main after fetch. This continues the completed storage audit; no destructive
cleanup or new database-wide optimization was justified. The in-progress changes
were preserved across continuations. No unrelated files were present.

Completion resurrection had three structural causes: source identity was reconstructed
from shortened natural-language titles; legacy `section:<section>:assignment:<id>`
keys differed from current `schoology:assignment:<section>:<id>` collector keys;
and events did not consume the authoritative completion overlay. Git archaeology
traced the legacy producer to `14654f8` and the normalized collector to `54e851f`.
The captured ledger included nine legacy scoped assignment identities. No historical
rows were deleted or rewritten to normalize them.

## Deterministic completion

Canonicalize only exact known provider key formats. Preserve existing physical
completion rows, receipt versions and timestamps; latest explicit transition wins
when both key formats exist. Assignments, events and exact teacher fragments now
consume the same overlay. Provider SUBMITTED remains separate from manual completion.
Manual SCHOOL/GENERAL lifecycle and college work status retain their existing tools.

Copy returned stable item keys. When a teacher fragment has no returned key, exact
`source_task` identity remains supported. `mark_done` can explicitly link up to 20
other item keys/source fragments. Additive migration 14 stores those aliases, with
foreign keys and transactional conflict rejection. Undo through any alias targets
the canonical entity/version. Mirror outbox payloads use the canonical identity.
No fuzzy matcher, English classifier or implicit title-based merging was added.
Existing independent completion states cannot be silently linked or overwritten.

A new internal completion mutation endpoint rejects on old Durable Objects before
writing. This avoids a rolling-version race where an older object ignores linked
identities. Existing endpoints remain for older Workers and other operations.

Recent/relevant DONE references are grouped by course for model semantic subtraction.
The window includes a 30-day lookback from requested start through requested end;
exact relevant completions also remain regardless of age. Exact facts already shown
as DONE are not duplicated. Partial teacher rows retain all separate actions. Clear
English reminders of completed work must be subtracted by the model; uncertain
identity stays ambiguous. No production completion records were fabricated or edited
for qualification.

## Measured interface bytes

Serialized tools/list result (not HTTP framing): BEFORE → AFTER; token figures are
only bytes/4 estimates. All 19 tools retain explicit output schemas and original Zod
validation. Local SDK/Ajv tests validate local references and equivalent nullable
constraints. Each schema is self-contained; there are no cross-tool references.

Total: **118,431 → 92,897 bytes (21.56% reduction)**. Estimated tokens: 29,608 → 23,224.

| Tool (ranked by new size) | Total before→after | Description before→after | Input before→after | Output before→after | New schema description bytes |
|---|---:|---:|---:|---:|---:|
| get_context | 36909→22370 | 2607→1674 | 821→816 | 33213→19612 | 3087 |
| import_course_plan | 8225→6887 | 686→686 | 2907→2815 | 4344→3098 | 440 |
| mark_done | 5499→5570 | 601→531 | 1375→2111 | 3252→2657 | 1083 |
| update_manual_task | 5696→4906 | 544→544 | 1131→1019 | 3734→3056 | 289 |
| create_manual_task | 5559→4805 | 649→649 | 889→813 | 3734→3056 | 222 |
| create_todo | 5445→4691 | 628→628 | 816→740 | 3727→3049 | 222 |
| unmark_done | 4958→4271 | 216→216 | 1212→1120 | 3255→2660 | 440 |
| set_manual_task_status | 4888→4136 | 263→263 | 592→518 | 3738→3060 | 289 |
| delete_manual_task | 4775→4023 | 224→224 | 531→457 | 3734→3056 | 289 |
| resolve_blackboard_due_conflict | 4688→3952 | 485→485 | 824→732 | 3068→2424 | 300 |
| set_work_status | 4598→3860 | 370→370 | 1120→943 | 2826→2265 | 349 |
| set_manual_note | 4275→3627 | 438→438 | 852→705 | 2707→2206 | 438 |
| import_captured_items | 4091→3608 | 551→551 | 249→244 | 3006→2528 | 171 |
| resolve_inbox_entries | 3984→3468 | 332→332 | 513→475 | 2849→2371 | 222 |
| diagnose_system | 3445→2841 | 528→528 | 164→159 | 2472→1873 | 105 |
| query_database_readonly | 3095→2691 | 416→416 | 221→216 | 2167→1768 | 105 |
| check_integrity | 3110→2572 | 554→554 | 274→197 | 1998→1537 | 157 |
| get_inbox_entries | 2648→2362 | 447→447 | 142→137 | 1779→1498 | 105 |
| refresh_blackboard_ics | 2513→2227 | 306→306 | 116→111 | 1804→1523 | 105 |

Common envelope/issue definitions remain in each tool because tools have independently
validated schemas. Repeated in-schema definitions use Zod's `reused: ref` conversion
only when serialized smaller. Redundant primitive descriptions, default JSON Schema
keywords, nullable anyOf wrappers and duplicate guidance were removed or consolidated.
The main offender remains get_context because it supports both rich detail and compact
planning. mark_done gains useful explicit-link inputs, partly offsetting compaction.
Annotations and metadata remain intact (typically 115–127 and 61–62 bytes per tool).

Reproduction: `node --experimental-strip-types scripts/measure-mcp-interface.mjs`
from mcp-worker. This performs no provider/database requests.

## Same-capture planning measurement

Captured ordinary response: **43,717 → 32,929 bytes (24.68% reduction)**. This is an offline reprojection of the same captured detailed evidence, validated against the output schema. The earlier audit's 43,399-byte capture differs slightly from this pass's 43,717-byte capture.

| Grouped section values | Bytes |
|---|---:|
| course_id | 79 |
| section_id | 60 |
| course_name | 108 |
| source_policy | 380 |
| coverage_state | 50 |
| schoology | 102 |
| teacher_source | 109 |
| kind | 49 |
| assignments | 2283 |
| events | 3701 |
| teacher_sources | 17390 |
| completed_reference | 4469 |
| college_work | 1682 |

These section values exclude enclosing property names/punctuation; they are not an
additive accounting of the full envelope. There are 41 compact completion references
(including completed college work), costing 4,469 bytes. Without this new correctness
surface the payload would be about 28.5 KB. Retaining useful completion facts explains
why the safe result is above the aspirational 30 KB target. No real work is removed.

Courses and teacher sources carry shared identities/policy once. Missing constant
states/defaults are defined in the schema and contract. Readable named teacher columns
replace only exact duplicate flattened text; duplicate/unnamed headers, extra cell
facts and topology retain structure. Raw event descriptions/dates, manual_note,
document context, explicit completion effects and separate unfinished actions remain.
ACTIVE manual SCHOOL tasks are prominent within courses; ACTIVE GENERAL todos remain
separate. DONE/DELETED manual tasks are never actionable. Similar imported titles and
unavailable teacher sources do not suppress manual work.

Detailed history remains intentionally rich. Captured baseline: detailed 226,474 B;
diagnose_system 1,985 B; check_integrity 1,336 B; empty inbox 317 B. Their measured
round trips were 224.7, 231.0, 366.9 and 144.3 ms respectively; planning 215.5 ms.
No refresh mutation was executed merely to benchmark. Its typed four-state result
(UPDATED/UNCHANGED/SKIPPED_TTL/FAILED) remains covered by schema tests.

## Validation and rollout

Full `./verify.sh`: 253 Node tests, 134 Worker tests across 18 files, 15 certification
checks, Apps Script pure/LMS and syntax checks, Quick Capture checks, TypeScript,
oxlint (one informational `_meta` naming warning), Wrangler dry run all passed.
Regressions cover CSA Turn and Talk #2, Physics Review, AP Classroom semantic-reference
fallback, Stats event completion, partial rows, legacy/current identity transitions,
atomic aliases/replay/undo/conflicts, old-DO rejection, manual visibility, table topology,
all 19 MCP schemas and compaction equivalence. No semantic test claims that a model's
English answer is deterministically controlled by backend code.

The Calc scheduled authenticated self-relay and Stats REQUIRED Schoology / OPTIONAL
teacher document / ENABLED discovery are unchanged. Existing history, LKG, fail-closed,
source discovery and source rotation regressions pass. SQLite reads gain one bounded
alias query after schema 14; pre-14 responses normalize aliases to empty. No speculative
storage rewrite or provider benchmark writes were introduced.

## Qualified production result

Implementation commit: `a722dc4e9778aecd1d2dae6d97e19661e3538989` (pushed main).
Worker version: `7a3bf4f8-f78c-4032-a240-f06c18a1dee8`, promoted to 100% after
private SCHOOL authentication and Calc source-read gate passed at 0% traffic.
Unpinned production reported that exact Worker commit/version, schema version 14,
14 migrations, HEALTHY diagnostics, COMPLETE coverage and clean integrity.

Candidate and production SDK qualification checked all 19 advertised schemas,
planning/detail equality for the same window, Stats Book HW raw description/dates,
Calc teacher evidence and Stats source policy. Two ACTIVE GENERAL todos were present;
no ACTIVE SCHOOL manual tasks existed in that live capture. SCHOOL visibility with
missing sources, similar imported assignments and lifecycle transitions is verified
using local regression fixtures, without creating production tasks.

| Production response | Bytes | Round trip ms |
|---|---:|---:|
| Ordinary planning (three calls) | 33,628 each | 207.3 / 240.3 / 193.1 |
| Detailed with history | 244,882 | 390.3 |
| diagnose_system | 1,985 | 167.5 |
| detailed diagnostics | 16,620 | 180.3 |
| check_integrity | 1,336 | 203.4 |
| empty get_inbox_entries | 317 | 86.7 |

Live teacher-source values total 18,089 B; other grouped section values match the
same-capture table above, including 4,469 B / 41 completed references. Source data
changed between the original capture and rollout, so 33,628 versus 43,717 is not a
controlled same-evidence comparison. The offline same-capture reduction remains
24.68%; tools/list reduction is 21.56%. Detailed payload growth includes newly
projected completion data and changed live source evidence; rich detail is intentional.

Production context counters: 16 queries, 2,996 rows read, 1,178 rows returned,
zero writes. Candidate with the old DO used 15 queries / 2,995 rows read. The extra
query reads explicit aliases after migration 14. Recorded SQLite round trip was
81 ms; backend sub-timings reported zero at available clock resolution and serialization
was unavailable. No controlled latency improvement is claimed from these small samples.
Selective collector-cache materialization from the prior pass is unchanged; this pass
did not separately instrument JS cache bytes. Database bytes were 2,568,192 after the
additive migration, with no cleanup or destructive rewrite.

Final review added a provider-key variant conflict regression: alias creation cannot
bypass an existing independent completion using its legacy spelling, and duplicate
legacy/current aliases canonicalize once. The focused three-test alias suite,
TypeScript and changed-file lint passed after this final adjustment (135 total Worker
tests now defined; the full run immediately before it passed 134).

Only implementation and audit-documentation commits were created. No branches or
worktrees were added; main remains the working branch. All original in-progress work
was included deliberately, no unrelated/generated files were committed, and no
pre-existing unrelated uncommitted files required preservation. Final documentation
commit and fetched main/origin equality are recorded in the final response.

