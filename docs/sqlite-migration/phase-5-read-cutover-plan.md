# Phase 5: SQLite `get_context` read cutover

> This is a pre-implementation plan, not a normative specification. Implementation may revise it when code inspection, live evidence, benchmarks, or tests show a safer or simpler design. Material deviations should document what changed, why, and the evidence supporting the change.

## Objective and boundary

Make SQLite the user-visible authority for `get_context` only after Phase 4 proves caught-up semantic parity. Google remains an intact mirror and automatic fallback. Phase 5 does not move any write authority.

Known starting state: Phase 4 is speculative local code. Production still builds and returns the Google-backed context; the SQLite context exists only in a `waitUntil` shadow. This plan must be reconciled with the final Phase 3 checkpoint and real Phase 4 evidence before implementation.

## Exact current path

| Concern | Current code |
| --- | --- |
| MCP registration and entry | `mcp-worker/src/index.ts`, `createServer`, `TOOLS.GET_CONTEXT` (registration begins near line 2275) |
| Google context call | `getAppsScriptContext` (`op=context`) and `getProductionContext` |
| Google context assembly | `SCC_Lite_Main.gs`, `doPost`/context dispatch and its context helpers |
| Live Schoology merge | `getProductionContext`; direct Schoology results are merged after the Apps Script context |
| SQLite mirror snapshot | `getSqliteMirrorSnapshot` and `mirrorFromGoogle` |
| Phase 4 SQLite assembly | service-binding request to `https://scc-sqlite.internal/phase4/context`; handled by `mcp-worker/src/phase4-shadow.ts` |
| Final authority | `getProductionContext` returns the Google/Schoology result regardless of the shadow result |
| Existing gate | `SCC_PHASE4_SHADOW === "true"`; absent from `mcp-worker/wrangler.jsonc`, so default is off |
| Operator routes | `/internal/sqlite-mirror` and secret-gated `/internal/sqlite-phase2` in `mcp-worker/src/index.ts` |

There is no current Phase 5 mode, SQLite fallback, or production cutover path. Phase 4 shadow failures are logged and cannot change the returned object.

## Invariants

- Unknown, absent, or malformed configuration selects Google.
- Shadow mode never changes the user response.
- SQLite is selected only by an explicit reviewed mode.
- ManualState, ManualNotes, legacy ManualDone, stable IDs, evidence, reconciliation, source health, ordering, payload shape, dates, and nearest-upcoming behavior remain compatible.
- A read never calls Google merely to decide whether a healthy, certified SQLite snapshot is current.
- A failed SQLite attempt may fall back once to Google; it must not loop.
- Google-primary mode never silently falls over to SQLite because that would be an unapproved cutover.

## Proposed implementation

### Authority mode

Use one configuration value with three explicit states (names may change):

1. `GOOGLE_PRIMARY` — default and rollback state; no SQLite user authority.
2. `SHADOW` — Google authority plus the existing background comparison.
3. `SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK` — SQLite authority when locally eligible; one Google fallback otherwise.

Parse fail-closed to `GOOGLE_PRIMARY`. Keep the configuration in Worker deployment config because it remains usable even when the Durable Object is unavailable. A separate dynamic kill-switch store is not initially justified: it adds another authority and can itself fail. If Phase 4 operations show that deployment-speed rollback is inadequate, add an independently available, tightly audited kill switch later.

Refactor `getProductionContext` into: (a) shared request/window validation, (b) one selected normalized storage-context provider, (c) the existing live Schoology fetch/merge, and (d) one response serializer. Do not duplicate the assembly rules in two branches.

SQLite eligibility should use data already stored with the local snapshot: schema supported, result valid, certified cutover generation, mirror `IN_SYNC`, no pending mirror, no unresolved blocking divergence, and acceptable source-health rules. Final Phase 3 production certification confirmed coherent hash/status/`in_sync` metadata after bounded differential repair and SCHOOL refresh. Phase 4 therefore treats explicit `in_sync=false` as ineligible even when the last successful hash still matches. Do not fetch a Google hash on each SQLite read.

### Read-after-write barrier required before cutover

Current MCP mutations pass a scheduler to `runAppsScriptMutation`; Google can acknowledge and the SQLite mirror can run later. Until that attempt begins, stored mirror health may still look `IN_SYNC`. An immediate SQLite-primary read could therefore return pre-mutation manual state.

The simplest Phase 5 transition is to keep Google authoritative for writes but wait for the existing foreground Google-to-SQLite mirror before acknowledging a successful manual mutation. If the mirror fails, preserve the already-valid Google success, mark SQLite ineligible/degraded, and make subsequent reads fall back to Google. This adds foreground write latency temporarily but closes the correctness hole without inventing a distributed pending-marker protocol. Implementation may instead prove a safe DO-side pending barrier, but must test the crash window explicitly.

### Fallback semantics

In SQLite-primary mode, fall back once to Google for DO unavailability, query/assembler error, malformed/incompatible result, integrity failure, mirror pending/degraded, uncertified generation, blocking comparator divergence, or a source-health condition explicitly classified as unsafe. Record a compact reason, duration, SQLite generation, and mode. Return the normal Google payload without surfacing an internal warning to the user when it is correct.

If Google is unavailable but SQLite is eligible, return SQLite. If neither is healthy, return one explicit service error with both causes summarized safely. A prior comparator warning does not permanently disable SQLite: only an unresolved blocking incident does. Alert on fallback rate/duration so fallback cannot mask chronic defects.

## Phase 4 to Phase 5 evidence gate

The gate is coverage-driven, not a magic comparison count. Observe at least three normal school days, spanning two local-midnight boundaries and every naturally scheduled collector class. Extend the observation until all available categories below have a caught-up comparison. If an event does not naturally occur, perform one bounded, reversible live exercise or postpone cutover; never manufacture a passing threshold.

Required coverage:

- multiple SCHOOL hourly cycles across fresh, stale, and recovered states;
- every configured HOME source and at least one changed HOME refresh;
- Blackboard refresh, changed feed, and stale/recovery behavior;
- live Schoology changes and combined high-school/college output;
- mark, unmark, status/override, note, and legacy ManualDone transitions;
- active/inactive evidence, reconciliation/conflict, source disappearance, empty windows, nearest-upcoming fallback, and timezone/date boundaries;
- mirror-behind followed by caught-up parity for each write/collector family;
- no unexplained caught-up `CRITICAL`/`DIVERGED` result and all `WARNING`s adjudicated.

Classification:

- `MIRROR_NOT_CAUGHT_UP`: acceptable only when Google is demonstrably newer, the relevant mirror delivery is pending/recent, and the next bounded expected delivery reaches parity. It is never SQLite-eligible.
- `BENIGN`: documented representation-only difference proven not to change stable IDs, semantics, selection, ordering, health, or user-visible payload. Maintain a narrow reviewed allowlist.
- `WARNING`: unknown difference, repeated lag, missed schedule, stale health, or comparator limitation; investigate and disposition before cutover.
- `DIVERGED`/`CRITICAL`: caught-up semantic mismatch, missing/extra work, wrong manual state, date, evidence, reconciliation, or health. It blocks cutover.

## Performance and quota plan

Run interleaved production observations over identical 15-day windows and representative empty/college/high-school/combined cases. After warm-up, collect at least 30 successful samples per common case/mode (the existing remote DO benchmark used 31); keep rare cases coverage-based. Report failures and partials, median/p75/p95/min/max, payload bytes, client total, Worker total, Worker-to-DO, SQL query/rows read, normalization/assembly, Schoology merge, and Google/Apps Script round trip.

Existing evidence is a baseline, not a promise: Google `get_context` n=9 had about 6.11 s client median and 6.05 s Worker/Apps Script round trip; the Phase 3 remote DO benchmark n=31 had 8 ms median, 9 ms p75, and 10 ms p95. Local workerd timings must not be presented as production latency.

Conservative normal model: 50 reads/day × 985 rows/read = 49,250 rows/day (0.985% of the current 5,000,000 Free-plan daily row-read allowance). This deliberately approximates a full production-shaped context rather than claiming query-plan precision. Migration, repair, and stress traffic are separate budgets; 6,000 such reads would exceed the allowance. Index scans/writes must be included in future telemetry. See Cloudflare's [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and [SQLite API accounting](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

## Implementation and live test matrix

Automate mode default/typo, Google authority, invisible shadow, explicit SQLite selection, kill switch, healthy SQLite with Google unavailable, each fallback cause, both unavailable, caught-up/behind/stale generations, malformed payload, query and assembler exceptions, empty data, stable ordering, payload compatibility, ManualState/Notes/ManualDone, conflicts, source health, active/inactive evidence, nearest upcoming, timezone/DST boundaries, and combined contexts.

Also retain all Phase 3/4 repository, parity, fixture, and Worker-runtime tests. In live verification, compare both semantic payloads on the same request, verify no additional Google call in a healthy SQLite-primary read, inject only production-safe faults, and record the exact config revision used.

## Rollback playbook

Trigger rollback for any caught-up semantic divergence, missing/incorrect work or manual state, ID drift, wrong due date/evidence/health/reconciliation, repeated or unexplained fallback, unacceptable latency/error rate, or DO availability incident.

1. Change the single authority mode to `GOOGLE_PRIMARY` and deploy only that reviewed config/code revision.
2. Verify one known high-school, college, combined, manual-state, and nearest-upcoming request is Google-authoritative.
3. Keep SQLite ingestion/shadow diagnostics running only if safe; otherwise disable shadow independently.
4. Preserve logs/generations and open an incident. Do not repair Google: it remained authoritative for writes and intact.
5. Re-enter shadow and repeat the full gate before a new cutover.

Target rollback time is one normal Worker config deployment plus smoke checks; measure it in a rehearsal. Automatic per-request fallback protects availability during that interval.

## Go/no-go and completion

Go only when final Phase 3 is certified, Phase 4 has the coverage above, the read-after-write barrier is proven, rollback is rehearsed, quota headroom is confirmed, and no warning lacks an owner/disposition. No-go on any unresolved authority ambiguity.

Phase 5 is complete only when SQLite is the measured user-visible `get_context` authority, healthy reads avoid Google storage, Google fallback works, the production benchmark is recorded, all caught-up differences are explained, rollback is verified, and user behavior is preserved. Writes remain Google-authoritative.

## Evidence ledger and unknowns

| Status | Evidence/conclusion |
| --- | --- |
| PROVEN LOCALLY | Test-only selector defaults to Google, makes shadow invisible, requires explicit SQLite, selects healthy SQLite without Google, and falls back for every modeled unsafe class. |
| SUPPORTED BY EXISTING CODE/TESTS | Phase 4 constructs SQLite only in the background; repository fixtures cover deterministic context, generations, stale rejection, repair, and manual overlays. |
| EXPECTED BUT UNPROVEN | One shared assembler refactor can preserve every response byte/ordering rule without undue complexity. |
| REQUIRES LIVE PHASE 4/5 EVIDENCE | Real comparator classification, mirror-lag envelope, availability, production latency, fallback frequency, row reads, and rollback time. |
| BLOCKED UNTIL PRODUCTION | Cutover certification and any statement that SQLite is faster for the user. |
| REQUIRES FUTURE DESIGN DECISION | Final mode names, whether deployment-speed rollback is sufficient, and exact source-health eligibility policy. |
