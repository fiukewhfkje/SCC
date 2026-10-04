# SCC planning/MCP v4 release report

Status: implemented, committed and validated. [PR #1](https://github.com/fiukewhfkje/SCC-Lite/pull/1)
is **open and unmerged**.
The user requested leaving merge/deployment to a fresh thread tomorrow because
published environment credentials are not visible in this session. No production
migration, deployment, consumer reconfiguration or coursework mutation was made.

Implementation commit: `d8a1a45e21881aab356a3170c7c9fd047ceb4dac`.
Branch: `feat/unified-planning-v4`; base/production branch: `main`.
The branch preserves the separate HOME compact transport production fix/history
(`a262dcb` and its verification documentation) through a normal merge. It does
not overwrite that deployed change with main's older collector implementation.
The PR's head includes this report; use its final commit as deployment identity.

## Architecture and behavior

One `createServer` and canonical registry now back ChatGPT MCP, Muse MCP and the
agent REST/OpenAPI adapter. Shared Zod validators, descriptions, normalization,
permission checks and write handlers replace the split implementation.
MCP/envelope/planning version is **4.0**; OpenAPI/Worker version is **4.0.0**.
Tool lists have 22 matching canonical tools. Authenticated write attribution
identifies CHATGPT/MUSE principals; legacy Muse bearer attribution is MUSE.

Every semantic write requires explicit `user_authorization` with confirmed=true
and the user's instruction. Scheduled requests send `x-scc-execution-mode:
scheduled`; semantic mutations are rejected even with that declaration. Only
atomic assessment prompt notification metadata may be written by a scheduled
brief. A model declaration is not server proof of a conversation; the client must
also enforce user authorization. Old read-only OAuth tokens do not gain write
scope without reauthorization. Provider disappearance is never completion or
permission to mutate. Post-cutover required work and prompted unresolved questions
survive provider disappearance. Automatic assessment acknowledgement/completion
and its special endpoint have been removed; its old audit table remains forensic.

Required actionable work without explicit DONE or trusted positive completion
is **NOT_DONE / ACTIONABLE / ACTION_REQUIRED**. Raw Schoology completed/weak
metadata remains untrusted. Explicit DONE, exact equivalence propagation, reopen,
optional work, informational events and true interpretation conflicts retain
separate authority. AMBIGUOUS means an actual requirement/type/identity/evidence
conflict, not missing completion. Optional NOT_DONE work stays optional.

Confirmed in-class assessments are informational **UPCOMING / TODAY /
HISTORICAL**, without a synthetic DONE requirement. Explicit reopens/makeup
signals retain actionability. ASSESSMENT and NOT_ASSESSMENT decisions are stored
separately from completion and outrank provider inference across refreshes.
UNCLASSIFIED deletes the override and prompt history so evidence resolution can
resume. Classification never changes completion status.

Conservative quiz/test/exam candidates are temporary projections over persisted
canonical work, not confirmed assessment writes. Morning-of, a transaction claims
the prompt once before **15:00 America/New_York**; ask only if should_ask=true.
YES writes ASSESSMENT/date; NO persists NOT_ASSESSMENT. At exactly 15:00 an
unanswered question becomes informational UNRESOLVED, with no completion or
normal-homework inference. Saved prompt metadata retains the unresolved record
through cache disappearance and preserves the asked date across provider
rescheduling/renaming. Nearby upcoming candidates remain in the requested
window; at most two low-priority unresolved questions are returned. Answer the
actual planning question first. Resolved decisions suppress repeated prompts.

`set_manual_note` targets exactly one `work_id` or `source_ref`. A nonempty string
replaces the note; null clears. Canonical notes can exist without creating a
completion/reopen state. On a DONE work item, clearing updates only its annotation
and audit/version metadata, preserving status, status_set_at and completion
provenance. Existing source-row note behavior remains; imported teacher text is
immutable. Work-status note appending is retired.

Planning is assembled compactly inside the SQLite Durable Object before the
internal HTTP boundary. Normal responses contain relevant work, nearby source
rows, bounded literal document excerpts, manual authority, completion exclusion
references, college work/instructions, coverage warnings and assessment questions.
Whole documents and parsed document structures are detailed/SQL paths. Nearby
teacher interpretation includes seven surrounding days, latest available anchor
fallback, and explicit notes/reopens. Per-document excerpts are capped at 40
lines/8,000 characters; college instruction excerpts at 2,000 characters. Missing
date indexes/limits have review/truncation markers. No source text, structures or
history is deleted from SQLite. Completion references use exact relevance,
recent 30-day evidence, and a small older same-course fallback, not every old
same-course completion merely because the course appears.

## Measurements

The reproducible fixture-only benchmark uses Node SQLite with the production
repository, six synthetic courses, 600 old document lines plus current
instructions, and 100 old completions; five warmups and 20 measured samples.
It compares deployed v3 source `a262dcb` against v4 on the same fixture. Values
are **local repository execution**, not production HTTP latency. A dash below means the operation was unavailable in v3.

| Operation | Before median ms | After median ms | Before bytes | After bytes |
| --- | ---: | ---: | ---: | ---: |
| small | 19.446 | 12.216 | 161738 | 14689 |
| ordinary | 18.767 | 10.320 | 161738 | 14689 |
| detailed | 17.680 | 19.940 | 1477539 | 1450390 |
| status | 0.814 | 0.779 | 638 | 638 |
| source_note | 0.173 | 0.181 | 434 | 434 |
| work_note | — | 0.195 | unavailable | 413 |
| assessment | — | 0.146 | unavailable | 449 |

Synthetic planning size drops **90.9%**. Ordinary planning build drops about
**45%**; JSON serialization drops from about 0.26 ms to 0.04 ms. Detailed remains
large and is slightly slower locally (roughly 2 ms), with source information
preserved. Status/source-note write costs are comparable; canonical note clearing
and user assessment classification did not exist in v3.

The SDK in-memory MCP benchmark includes validation, storage, canonical response
building and transport. These are local medians; production network overhead is
not represented.

| v4 write | Validation ms | Repository transaction ms | Response serialization ms | Server total ms | SDK round trip ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| status | 0.008 | 0.894 | 0.007 | 1.149 | 1.440 |
| work_note | 0.008 | 0.281 | 0.005 | 0.442 | 0.678 |
| assessment | 0.003 | 0.218 | 0.004 | 0.337 | 0.510 |

The v3 status SDK round trip was 1.261 ms;
v4 was 1.440 ms. New note/classification
operations have no equivalent v3 before benchmark.

Actual production v3 reads through the installed SCC connector:

| Window | Actual live v3 bytes | Local v4 projection bytes | Reduction | Retained nearby teacher rows |
| --- | ---: | ---: | ---: | ---: |
| Oct 4–5 | 226,136 | 69,237 | 69.4% | 26 |
| Sep 27–Oct 11 | 245,261 | 102,186 | 58.3% | 61 |

These projections replay a private captured detailed response locally; they are
**not deployed after measurements** or an exact SQLite migration replay. The live
detailed response was 2,203,497 UTF-8 bytes. No academic payload was committed;
only aggregate metrics and generated fixtures are in the repository.

Three sequential actual connector samples per v3 view gave median round trips:
small 1,373 ms, ordinary 664 ms, detailed 1,009 ms. Initial cold/concurrent samples
were roughly 1.9–2.6 seconds. The diagnostic SQLite round trip was 127 ms; a later
detailed read reported a 90 ms internal round trip. The remaining observed time
combines build/serialization/MCP/connector overhead, not provider fetching.
Healthy reads report zero synchronous provider time and zero SQLite writes.
v3's total-worker timer stopped before normalization, so it cannot isolate all
server CPU. No deployed v4 transport latency claim is made.

v4 adds log-only query/read, assembly/selection/build, transaction, validation,
response serialization, byte/section-size and total execution measurements, plus
MCP `_meta.performance` and read timing fields. No telemetry database rows or
payload contents are logged. Worker clocks may stay frozen during synchronous
CPU execution, so zero stage times are not evidence of zero cost. Client elapsed
time and internal round trips remain necessary. Normalized document text is
cached per read for completion-reference selection, avoiding repeated scans.
Raw results: [planning-v4-benchmarks.json](payload/planning-v4-benchmarks.json).

## Validation

- Node suite: **432/432** passed, including the structural 1,080-case campaign.
- Worker suite: **226/226** passed across 33 files.
- Certification: **17/17** (15 Worker plus 2 source-rotation cases) passed.
- Final targeted checks after excerpt/timing cleanup: 40 Node and 11 Worker checks
  passed; the final full Node rerun also passed 432/432.
- After the provider rename/reschedule safeguard, another 59 Node and 7 Worker
  checks passed, together with TypeScript, lint and whitespace checks.
- TypeScript, oxlint, generated-contract consistency, git diff whitespace checks
  and Wrangler production bundle dry run passed. Lint has SDK `_meta` naming
  warnings; Worker runs emit local teardown/alarm/sourcemap warnings without test
  failures. No remote AI/provider operations were exercised by fixture checks.
- Existing Apps Script pure, LMS and Quick Capture tests, benchmark self-test,
  and all three Apps Script syntax checks passed.

Eleven focused new tests cover required/optional/reopen/DONE/cutover behavior,
classification precedence/correction, the Eastern cutoff, prompt idempotency,
provider disappearance, note replacement/physical clearing, note-only state,
additive migration preservation, forensic retention and actual contract parity.
Existing tests were adapted to the revised semantics; obsolete acknowledgement
module/tests were deleted. No real coursework was marked DONE for testing.

## Migration and rollback

Schema **19** is additive: assessment_classifications, assessment_prompts,
work_notes, and fixed system-state cutover **2026-10-04**. Applied migrations are
transactional/idempotent. Existing ManualState, direct/inherited completion,
links, teacher documents and histories are not rewritten. A populated 18→19
fixture preserves manual state and equivalence; repeat migration preserves the
cutover. Older provider-only due days stay HISTORICAL/INFORMATIONAL unless
explicitly reopened; undated provider-only records use their persisted creation
age. Teacher-backed/user work keeps its existing authority. Refresh never slides
the cutover. **No production migration has been performed.**

Record the active Worker version and available SQLite recovery bookmark/backup
before rollout. Prefer a forward fix retaining v4 authority. A code rollback can
leave additive tables in place; do not drop them or reverse user writes. v3 does
not understand stored classification/annotation authority, so pause writes and
Muse schedules if reverting to v3. Its old assessment acknowledgement must not
resume automatically. The compact planning route fails closed while an older
Durable Object version lacks it; verify both Worker and Durable Object readiness
before resuming integrations after rollout.

## Production state and tomorrow's handoff

Observed production commit remains
`a262dcbc5b5a7fa8cf3a0ae97fb28f27458ea302`, Worker version
`95f569da-614a-455a-b63c-f414bb038863`, schema 18, Worker 2.0.0.
SCC is healthy, coverage complete, integrity healthy, no orphaned canonical
states/evidence or new reconciliation findings in the baseline; outbox pending
0, failed 0, converged at generation 181. No production data was changed.

The deployment target is the existing `scc-lite-mcp` Cloudflare Worker with both
MCP routes and generated REST/OpenAPI in that same release. Existing SCHOOL and
HOME collectors remain in place. No Apps Script schema/protocol change requires
a new Apps Script deployment. Actual deployed v4 identity is **pending**.

1. Merge this PR to main using normal GitHub flow, retaining HOME transport history.
2. In a fresh credential-aware environment, run the checked-in validation path;
   preserve all existing Worker secret/binding values and upload a candidate
   tagged with the final merged `SCC_BUILD_COMMIT`. Do not replace production
   secrets with benchmark credentials or rotate them.
3. Run the existing gate at 0% candidate traffic:
   `npm run deploy:pretraffic-school-guard -- --candidate <new-version> --current
   <current-version> --expected-commit <merged-sha>`. Only promote after PASS.
4. Verify both Worker and SQLite DO versions/schema; run
   `scripts/verify-consumer-contract.mjs` and `scripts/verify-agent-bridge.mjs`
   through Node's `--experimental-strip-types`. Both support candidate overrides;
   MCP checks may require the new DO version to be active. Verify deployed build
   identity, provider health, integrity and outbox convergence after promotion.
5. Refresh ChatGPT's MCP tool list and Muse's MCP/OpenAPI schema. Reauthorize old
   read-only OAuth connections. Scheduled Muse must send the scheduled-mode
   header and use the new prompt/confirmation workflow. External schedules and
   consumer caches were **not changed** by this PR preparation.
6. Benchmark production-safe planning/detailed reads, check teacher rows and review
   flags, and inspect a current required item without marking real schoolwork DONE.
   Verify assessment lifecycle/override/candidate behavior and production timings.
7. Clear the authorized stale Respondus note and physically verify it, then rerun
   health/integrity/outbox checks. The item was confirmed to exist and be DONE with
   the exact stale note during the baseline. **It is not cleared yet.**

Canonical clearing request, after confirming the note still matches:

```json
{
  "work_id": "work:7dae6d90:173d9bc7-7365-4d88-865e-0c3747dbddc3",
  "note": null,
  "mutation_id": "v4_respondus_stale_note_clear_01",
  "user_authorization": {
    "confirmed": true,
    "request": "Clear the stale Respondus canonical note; leave the item DONE."
  }
}
```

Use `set_manual_note` or POST `/agent/tools/set_manual_note`; include the current
entity version if available. Expected old text: “Already submitted. After it is
returned/processed, the remaining step is to get/download the PDF certificate.”
Then read manual_state directly via canonical read-only SQL for that exact work_id:
manual_note must be empty, status must remain DONE, status_set_at must match the
pre-clear value, and work_notes must have no remaining note row. An empty string
is the existing NOT NULL storage representation of an absent canonical note.
Do not mutate completion as part of this check.

Remaining risks are deployment/consumer refresh verification, the conversational
nature of caller-declared authorization, bounded excerpt review when source dates
are unindexed or instructions long, and the intentionally rich detailed payload.
No production after benchmark, mutation verification, migration, deployment, or
note-clear success is claimed in this report.
