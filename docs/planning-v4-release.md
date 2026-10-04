# SCC planning/MCP v4 release report

Status: [PR #1](https://github.com/fiukewhfkje/SCC-Lite/pull/1) was reviewed,
merged and deployed on **October 4, 2026**. Production MCP/OpenAPI verification,
schema 19 migration checks, read-only measurements and the authorized Respondus
note clearing passed. Consumer account-side refresh, old OAuth reconnection and
external Muse scheduled-job configuration remain pending because this session
has no access to those settings. See the production results below.

Implementation commit: `d8a1a45e21881aab356a3170c7c9fd047ceb4dac`.
Merged/deployed code: `a7f5d6a0ac12a4a7d07f68c1553fac7cc5da7f9e` on `main`.
Worker version: `35e8703b-39fc-4576-818a-3425597195ce` at 100% traffic.
The merged history preserves the separate HOME compact transport production fix/history
(`a262dcb` and its verification documentation) through a normal merge. It does
not overwrite that deployed change with main's older collector implementation.
The merged commit above is the deployed code identity; subsequent verification
and documentation commits do not change the deployed Worker code.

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
the cutover. **Production migrated to schema 19 on October 4, 2026.** A private
pre-deployment snapshot of all 26 application tables was saved before promotion;
exact live comparisons confirmed existing manual/completion authority and work
items were preserved.

Record the active Worker version and available SQLite recovery bookmark/backup
before rollout. Prefer a forward fix retaining v4 authority. A code rollback can
leave additive tables in place; do not drop them or reverse user writes. v3 does
not understand stored classification/annotation authority, so pause writes and
Muse schedules if reverting to v3. Its old assessment acknowledgement must not
resume automatically. The compact planning route fails closed while an older
Durable Object version lacks it; verify both Worker and Durable Object readiness
before resuming integrations after rollout.

## Production verification — October 4, 2026

The previous version was `95f569da-614a-455a-b63c-f414bb038863`, commit
`a262dcbc5b5a7fa8cf3a0ae97fb28f27458ea302`, schema 18. The release now runs
`35e8703b-39fc-4576-818a-3425597195ce`, merged commit
`a7f5d6a0ac12a4a7d07f68c1553fac7cc5da7f9e`, schema 19, Worker 4.0.0.
The SCHOOL authentication/configuration/real-source gate passed with the candidate
at 0% before promotion. Existing secrets, bindings, runtime and placement were
preserved. Existing SCHOOL/HOME collectors and Apps Script deployments are used.

Live candidate and unpinned production checks passed for ChatGPT MCP, Muse MCP,
REST and generated OpenAPI: all 22 tool contracts match, all output schemas are
present, both planning and detailed responses validate, SDK/REST results agree,
signed cursors reset safely and repeated polls are quiet. Invalid credentials,
wrong resource audiences and unauthorized writes are rejected. Both MCP surfaces
reject semantic writes with `x-scc-execution-mode: scheduled`, including requests
with an authorization declaration. The retired acknowledgement tool is absent.
Fresh Muse OAuth grants support `scc:read scc:write`; a live read-only grant's
attempted mutation was rejected with PERMISSION_DENIED before storage access.
Existing consumer grants were not modified.

The live reliability audit passed with zero failures, exact selected projection
agreement and explicit bounded omission reasons. It checked 14 active work items,
174 teacher/document facts and stored source counts: 116 current teacher rows,
54 historical rows and four source documents in detailed access. Current planning
retains the selected teacher facts and literal excerpts. Current required work
was verified NOT_DONE/ACTIONABLE without completing coursework. Assessment
decision precedence, once-only claims, cutoff and disappearance behavior are
covered by fixtures; no real classification or prompt was written as a test.

Migration comparisons preserved all 65 manual states, 133 compatibility completion
rows, 60 aliases, 198 provenance rows, five source notes, 39 manual tasks and 342
work items exactly. The fixed cutover is 2026-10-04. The private 5,079,746-byte
SQL snapshot and detailed capture remain in the execution workspace, outside Git.
They are retained under the ignored `.migration-backups/planning-v4-2026-10-04/`.
The snapshot is a sequential read export, not an atomic database/PITR backup.
Its collector timestamps may differ across tables; manual authority was also
compared directly after migration.

The stale Respondus note was rechecked against the exact expected text and cleared
through `set_manual_note` with optimistic entity version and mutation ID
`v4_respondus_stale_note_clear_01`. Canonical work ID:
`work:7dae6d90:173d9bc7-7365-4d88-865e-0c3747dbddc3`. Direct SQL verified
`manual_note=''`, no `work_notes` row, DONE unchanged, and `status_set_at` still
`2026-10-04T02:34:47.186Z`. All completion provenance remained identical.
The final health/integrity checks passed; outbox pending=0, failed=0, converged
at authority/Google generation **182**.

Three sequential authenticated samples per view measured actual production reads:

| View/window | Payload bytes | Median round trip | Selected teacher rows |
| --- | ---: | ---: | ---: |
| Planning, Oct 4–5 | 70,215 | 443 ms | 26 |
| Planning, Sep 27–Oct 11 | 103,045 | 420 ms | 61 |
| Detailed, Sep 27–Oct 11 | 2,227,710 | 805 ms | all retained rows |

Planning reads report zero SQLite writes and preserve four document excerpts.
These are this environment's observed round trips, not a same-time latency
comparison with the older release. The earlier v3 payload measurements came
from separate snapshots. Zero synchronous CPU-stage clocks remain a runtime
measurement limitation. Aggregate samples are in
[planning-v4-production.json](payload/planning-v4-production.json).

Review/verification follow-ups corrected the pre-traffic gate's runtime credential
lookup, benchmark v4-envelope unwrapping, and live audit's timing/excerpt comparison.
The audit still rejects literal instruction loss. Final Node checks passed
**434/434**; Worker **226/226**, certification **17/17**, Apps Script checks,
TypeScript, lint, generated-contract consistency and bundle dry run also passed.
Both merged feature branches and the temporary local branch were deleted;
HOME transport history remains reachable from main.

## Remaining consumer account actions

The server-side contract and deployment are complete. This session can verify
fresh protocol clients but cannot refresh account-managed ChatGPT/Muse tool caches,
reconnect existing OAuth grants, or edit Muse's existing external scheduled job.
Available connector management capabilities and plugin discovery provided no
applicable account-refresh or Muse configuration tool. No account-side completion
is claimed.

1. Refresh ChatGPT's SCC MCP tools and Muse's OpenAPI from
   `https://scc-mcp.example.workers.dev/agent/openapi.json` (4.0.0),
   or refresh Muse MCP `/agent/mcp` if that is its configured transport.
2. Reconnect old read-only OAuth integrations with `scc:read scc:write` if user
   interactions need writes. Existing Muse bearer credentials remain valid.
3. Preserve Muse's chosen schedule and configure its scheduled SCC requests with
   `x-scc-execution-mode: scheduled`. Read `data`, remove the retired automatic
   assessment acknowledgement workflow, and use `assessment_questions` plus
   `claim_assessment_prompt`; persist classifications only after explicit YES/NO.

See the [current response contract](mcp-response-contract-v4.md) and
[consumer instructions](remote-agents.md). External notification delivery remains
unverified; the Worker does not create notification jobs.
