# Quarter transition audit — October 15, 2026

Quarter 2 already works for the configured courses. No source reconfiguration,
new discovery system, schema migration, data repair or polling change is needed.
The patch fixes loss of Docs tab context and partial-read acceptance found during
the audit. Production promotion is withheld because the live health and native
consumer release gates are not green; the existing production version stays at
100% traffic.

## Course verification

Read-only inspection used live canonical source configuration and collector
snapshots, connected native Google Docs/Sheets reads, and the existing tests.
Private source captures remain outside Git. Regression fixtures retain the
observed layouts with synthetic instructions and file identities.

| Course | Existing Q2 behavior and evidence |
| --- | --- |
| AP Physics 1 | Works. Same persistent workbook ID; all four visible quarter tabs are collected, in the actual order Q2/Q3/Q4/Q1. Q2 October 19–20 rows already exist. January 4 and spring dates resolve to 2027. Exact native headers, blanks, continuation text and assessment columns survive. |
| AP Computer Science A | Works. Same persistent Doc ID; its display title still says Quarter #1, but both Quarter #1 and Quarter #2 native tabs are read. Q2 begins October 19, with full loops/lab and monthly homework instructions. Repeated Docs indexes do not collide: existing table IDs use the global flattened block position, not tab-local startIndex. |
| AP Biology | Works. Same persistent annual Doc ID; all ten calendar tables are collected, through May 2027. Existing complete compact-transport fallback is preserved. |
| AP Calculus BC | Existing automatic weekly discovery works. Live selection is Week 9, October 12–16, with VALID currentness and five dated rows. The selector, recursive discovery, scheduling and SCHOOL bridge are unchanged. |
| AP Statistics | Schoology coverage works. A teacher document remains optional, with no configuration added. |
| Psychology | Existing Blackboard/course-plan path is unchanged; collector health was healthy. |

HOME Biology, Physics and CSA collectors were HEALTHY/UNCHANGED at the initial
17:10 UTC observation. The production Worker was contract revision 4.0.1,
version `681063e7-81ee-4e82-a155-d177216f4d8e`, build
`6eedbafd0b0b41b4aa7325d34992219cbcc456e5`.

## Actual defects and minimal correction

1. Docs traversal flattened away native tab names/IDs. Month headings and calendar
   parser state could then cross a sibling or nested tab boundary. Preserve
   multi-tab provenance and readable tab labels, scope preceding headings to the
   same tab, and reset calendar state at tab transitions. Global table/block
   indexes and dated item identities stay unchanged.
2. A malformed Docs tab/body/child-tab list or Sheets tab metadata entry could be
   silently omitted while the remaining source was reported complete. Reject the
   entire observation, allowing existing incomplete-result ingestion to preserve
   the last accepted snapshot, context, history and last-success timestamp.
   Legitimately empty tab content remains supported.

Single-tab Docs and Sheets fingerprints remain identical. Multi-tab CSA gains
provenance; all 88 dated collector items retain identical IDs, text, structure and
source order. Its existing duplicate dates continue to compose into 85 canonical
date rows, preserving distinct instructions rather than overwriting them.

No collector creates homework due times from these dates. Source-row dates stay
anchors. The same canonical owner/section/date references preserve existing notes
and fragment completion identities. Completion, manual state, equivalence,
assessment classification, WorkItems and provider ingestion are unchanged.

Shared interpretation guidance and generated documentation use revision 4.0.2.
ChatGPT, Muse MCP and OpenAPI still share one registry and the v4 wire schema.
The guidance explains observed tab context and prohibits silent repair of
contradictory teacher dates. Authorization requirements remain intact.

## Tests and performance

Five of seven new collector cases failed against the original implementation;
all seven pass after the patch. Four additional real local Durable Object tests
cover Q1 → Q2 → nested Q3, stable canonical references and user authority,
idempotent re-ingestion, and exact retention after malformed/failed collections.

`./verify.sh` passed: 454 Node tests, 241 Worker tests, 29 native Watch tests,
three legacy test files, 17 certification checks, Apps Script syntax, widget
contract, TypeScript, lint and Worker deployment dry-run. Lint reports existing
`_meta` naming warnings. No tests were weakened.

GitHub Linux repository verification and macOS Watch delivery checks also passed
for the implementation commit. The candidate agent HTTPS/MCP smoke test passed,
including authentication isolation, user-agent parity, unchanged quiet cursors,
and canonical authorization requirements.

Captured-layout collector replay uses 31 alternating measured pairs after four
warm-up pairs. Network responses are mocked; these are local collector processing
measurements, not Google service latency or production refresh durations.

| Source | Median ms, baseline → candidate | p95 ms, baseline → candidate | Requests, unchanged |
| --- | --- | --- | --- |
| Physics, all four tabs | 3.616 → 3.707 | 4.116 → 4.324 | 7 |
| CSA, both native tabs | 10.579 → 10.705 | 12.111 → 11.853 | 3 |
| Biology, annual calendar | 7.985 → 8.017 | 8.281 → 8.480 | 3 |

Requests include OAuth refresh and Drive metadata. A real oversized Biology
response can still require its existing additional compact GET. No request was
added by this patch. Normal `get_context` remains cache-first SQLite with no Google
request or discovery. Scheduling intervals, TTLs and response bounds are unchanged.

Normalized Physics/Biology item bytes are identical. CSA's internal collector
items grow from 234,887 to 240,680 bytes for tab metadata and labels; this snapshot
is not the normal planning response. Local ordinary planning stays 14,689 bytes,
with median 6.676 → 6.432 ms and p95 8.139 → 7.481 ms across 20 samples after five
warmups. The local detailed response size is also unchanged on the same fixture.

Local SQLite replay of the captured CSA source changes only the source document
and its archived revision: two application writes / four SQL writes on adoption,
with all 85 dated canonical rows byte-identical. Subsequent observations write
zero application rows / two observation SQL rows, exactly matching baseline.
Those raw SQLite counts exclude the unchanged production write-budget accounting.
Biology stays zero application / two observation writes. The synthetic four-tab
Physics replay has the same zero/two pattern.

Live alternating context requests against current production and the 0% candidate
(seven each) both returned COMPLETE coverage and 76,490-byte structured envelopes.
Median client latency was 962 → 1,039 ms, p95 1,033 → 1,563 ms. These small network
samples do not establish a regression; the read implementation is unchanged.
Both versions read the same accepted SQLite snapshot; no production collection
was forced. Payload measurements after tab-label enrichment remain pending the
blocked production rollout. Planning excerpt limits are unchanged.
The older `benchmark` text-only byte counter reports the 66-byte MCP status string,
so the live byte comparison explicitly measures structuredContent instead.

## Deployment gates and remaining limitations

Implementation commit: `d1340121916496d8de6bfee14649b42573349cc3`.
Candidate: `0e900a24-e0a1-444d-915f-17040721ef1a` (contract 4.0.2).
The earlier unpromoted upload `9d03b3bd-3d7d-4cde-bf73-e64c7d4b3691` was superseded
to supply the gate's required full build-commit binding; it never served traffic.

The SCHOOL pretraffic gate passed: candidate identity, preserved bindings,
runtime/placement, secret authentication and active SCHOOL source access were
validated while current production retained 100% traffic and the candidate 0%.
No secrets were read, changed or rotated. No Apps Script, schema, provider-source
or completion deployment was performed.

The raw contract verifier reached its final operational-health assertion after
checking all 22 tool schemas, source/runtime fingerprints, ChatGPT/Muse parity,
OpenAPI, and unauthorized/scheduled rejection. It failed because overall health
is ACTION_REQUIRED. Live reliability failed only `source_health` on both the
unchanged production version and the candidate: integrity is clean, all six
schema checks pass, selected projections match, all 135 current teacher rows and
four documents are returned, and planning coverage is COMPLETE.

The pre-existing health finding is the Google downstream mirror outbox: failed
obligations dating from October 7 onward repeatedly encounter a missing or
inaccessible Google destination, with a timeout also observed. Canonical SQLite
remains authoritative. These are not teacher-source ingestion failures. No
outbox records were deleted, retried manually, redirected or marked delivered.
Restoring that destination/access requires a separate operational repair.

The mandatory registered-consumer gate also fails closed because exports from
actual loaded ChatGPT/Muse tool lists and Muse's imported OpenAPI are unavailable.
Raw endpoint discovery cannot substitute for an account's refreshed cache.
Consumer refresh remains pending, per the existing release runbook. No permission
or schema-cache refresh is claimed.

Production promotion is withheld. The existing version remains the rollback and
serves 100% of ordinary traffic; the candidate remains attached at 0%. After the
mirror access repair, rerun the health, contract and reliability gates, promote
the exact validated build, observe a normal scheduled refresh, verify CSA's one
document revision and unchanged dated rows, and complete actual consumer refresh.

Teacher-side anomalies remain literal: CSA repeats November 11 and places
October 24–27 semester-exam rows after December 14. They are not corrected to
guessed dates. Future Q3/Q4 tab contents are discovered by the same mechanisms,
but unpublished work cannot be validated in advance. A missing/inaccessible
configured Google file already reports failure and preserves last-known-good.
An old file that remains accessible after a teacher silently replaces it cannot
be identified reliably for these persistent HOME sources; no speculative file
rotation is introduced.

Relevant contracts: [Google Docs tabs](https://developers.google.com/workspace/docs/api/how-tos/tabs),
[Cloudflare version deployments](https://developers.cloudflare.com/workers/versions-and-deployments/),
and [the repository release gates](remote-agents.md#contract-release-gate).
