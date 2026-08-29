# Phase 7 production qualification

Qualification was performed on 2026-08-29 (America/New_York). Phase 7 qualified the certified
post-Phase-6 architecture; it did not begin Phase 8.

## Verdict

**PHASE 7 DELIBERATE QUALIFICATION: PASS**

- Deliberate deterministic qualification is complete.
- Two read-path/observability defects were fixed, regression-covered, fully validated, deployed,
  and requalified.
- Residual elapsed-time observation is still pending. Because this qualification completed on a
  Saturday, the earliest justified decision point is after one normal Monday school-day cycle,
  2026-08-31 18:00 EDT. A 48–60 hour window is more informative than a ceremonial weekend-only
  24–36 hours.
- Phase 8A was not started. No branch was merged to `main`.

## Git

- Certified starting commit: `47d52530c5d3157e83f1cc6215e16ec7508c1d1d`.
- Certified checkpoint: `codex/scc-post-p6-integration`, verified locally and remotely at the exact
  starting commit before branching.
- Phase 7 branch: `codex/scc-phase7-qualification`, created from the exact starting commit.
- Fix checkpoint: `e2734c0838aa32d91314b4d7caac016b0463a22c` (`fix canonical integrity and health reads`).
- The final pushed branch tip is the documentation commit containing this report; its hash is
  reported in the final task handoff because a Git commit cannot contain its own hash.
- `main` remained `b98f7b83f36859efdbd491c57b34a92539e34757`.
- Phase 6 checkpoint `codex/scc-sqlite-migration` remained
  `b702cc97472fa73cf1265bd6271769637fe13a5b`.
- The syllabus and collector source branches were not modified.

## Qualification matrix

| Domain                             | Method                                                    | Result and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. Healthy steady state            | Local/runtime plus bounded live read-only                 | PASS. Three pre-fix and three post-fix `get_context` samples completed without failure or partial output. Post-fix latency was 105/149/159 ms end-to-end (median 149 ms) and 28/52/54 ms Worker/SQLite (median 52 ms). Schoology and course-config stages were 0 ms; `course_config_source=sqlite`; `upstream_errors={}`. Repeated reads did not invoke providers or mutate canonical state. A non-forced Blackboard call returned `SKIPPED_TTL_OR_NO_SOURCE`, proving TTL gating.                                                                                                                                                             |
| B. Scheduler/retry idempotency     | Runtime simulation                                        | PASS. `collector-result.test.mjs`, `worker-reliability.test.mjs`, `collector-ingestion.worker.test.ts`, and `phase6-writes.worker.test.ts` cover duplicate delivery, at-least-once alarms, retry gates, degraded/hard-stop suppression, exact receipt replay, and non-empty failure semantics. Retry metadata and alarms remain bounded.                                                                                                                                                                                                                                                                                                       |
| C. Stale/out-of-order observations | Runtime simulation                                        | PASS. Collector ingestion rejects an older result after a newer result; mirror tests reject stale snapshots and exact duplicates; Phase 6 delivery applies latest current state and generation-checked acknowledgement. Equal and same-day timestamp behavior is covered without overwriting newer state.                                                                                                                                                                                                                                                                                                                                      |
| D. Source disappearance            | Runtime simulation                                        | PASS. Explicit disappearance inactivates evidence/source context and opens reconciliation where required without deleting WorkItems. ManualState and legacy ManualDone remain separate and untouched. Failed or incomplete collection cannot represent an empty successful dataset.                                                                                                                                                                                                                                                                                                                                                            |
| E. Reconciliation                  | Runtime simulation plus live read-only                    | PASS. Tests cover true due conflict, same-day noise, ambiguous identity, preserved resolution, and equivalent refresh. Live canonical integrity reports 0 unresolved issues, 0 active source conflicts, and 2 resolved conflicts. MM #3 remains due `2026-10-26T03:59:00.000Z`; MM #5 remains due `2026-12-02T04:59:00.000Z`, each with Blackboard and course-plan evidence.                                                                                                                                                                                                                                                                   |
| F. Syllabus                        | Workers runtime                                           | PASS. `course-plan-import.worker.test.ts` covers zero-write preview, stale token, commit-time replanning, post-preview conflict rejection, exact no-op reimport, bounded one-item revision, date-only assessments, distinct availability/deadline fields, inclusive 14/30-day windows with 15/31-day exclusion, transactional rollback, and latest-state Google delivery. No production syllabus mutation was needed.                                                                                                                                                                                                                          |
| G. Outbox/downstream Google        | Workers runtime plus recent certified production evidence | PASS. Phase 6 tests cover atomic canonical/outbox commit, replay, stale/equal generation rejection, delayed latest-state delivery, acknowledgement, retry/backoff, failed-delivery retention, and alarm suppression under breaker limits. The certified starting state had 0 pending obligations; Phase 7 made no manual/syllabus mutation, and its collector run reported `google_outbox_entries=0`.                                                                                                                                                                                                                                          |
| H. Write-budget breaker            | Local/runtime plus bounded live telemetry                 | PASS. Both profiles, exact thresholds, UTC period rollover, invalid/corrupt fail-closed behavior, strict selection, hard-stop enforcement, bounded authenticated recovery, no permanent bypass, no-op accounting, and bounded counter bookkeeping pass in `write-budget.test.mjs` and `write-budget.worker.test.ts`. Live profile remained `PAID_MIGRATION`, mode `NORMAL`, with 2,507 rows used after the bounded collector check. `FREE` was not activated.                                                                                                                                                                                  |
| I. Deploy/restart persistence      | Actual single Worker deploy plus read-only verification   | PASS. Deployment from fix commit `e2734c0` produced Worker version `53634d44-a4c9-48ec-bc86-0901e1fdd4c0`. Post-deploy reads retained 211 WorkItems, 434 evidence rows, 0 ManualState, 16 ManualDone, 2 resolved conflicts, current collector health, and both MM resolutions. Recent Phase 6 certification supplies the equivalent generation/outbox persistence evidence, so no theatrical extra redeploy was performed.                                                                                                                                                                                                                     |
| J. Auth/provider boundaries        | Local/runtime plus live observation                       | PASS with residual monitoring. HOME refresh-token rotation, encryption, exact failure semantics, and bounded Docs/Sheets reads pass. Schoology OAuth1 signing, GET-only redirect boundaries, pagination, 429/Retry-After, and cache-only reads pass. SCHOOL remains the authenticated Apps Script read bridge; direct school Google OAuth is absent and placement remains `gcp:us-east4`. Blackboard malformed/failure/conditional response behavior and identity are covered. Canvas is disabled/dormant with no live call. Live source failures are explicit health states and preserved last-known-good data rather than empty replacement. |
| K. Failure containment             | Local/runtime fault injection                             | PASS. Provider timeout/malformed/auth failure, Apps Script non-ok, transaction rollback, reconciliation conflict, outbox delivery failure, retry exhaustion/backoff, hard stop, and corrupt budget state all preserve last-known-good state, remain observable, avoid duplicate identity and runaway writes, and have bounded recovery paths.                                                                                                                                                                                                                                                                                                  |
| L. Write amplification/quota       | Runtime plus one bounded live unchanged collector         | PASS. A forced Blackboard observation of unchanged semantic content at `2026-08-29T19:38:32.428Z` wrote 0 canonical application rows, 2 observability rows, 3 actual SQL rows, and 2 accounting rows. This exactly matches the certified fixed envelope and is materially below the old multi-thousand-row churn. No stress test or threshold-scale production write was used.                                                                                                                                                                                                                                                                 |

## Bugs found and fixed

### 1. `check_integrity` audited downstream Google instead of canonical SQLite

- Reproduction: before the fix, `check_integrity` returned the downstream Apps Script view (64
  WorkItems / 249 evidence rows and a stale ICS warning) while healthy `get_context` returned the
  canonical SQLite collector view (211 / 434 and no stale canonical source).
- Root cause: the MCP tool still called the signed Apps Script `integrity` operation synchronously.
- Fix: added a read-only Durable Object integrity route and routed `check_integrity` to SQLite.
- Regression: `worker-reliability.test.mjs` proves the integrity read addresses only the canonical
  SQLite binding. Post-deploy `check_integrity` returned canonical integrity `ok=true` at 211/434.
- Production impact: the old audit could report stale compatibility state as though it were
  canonical; canonical data and normal `get_context` authority were not corrupted.

### 2. Blackboard status selected an older duplicate health record

- Reproduction: canonical integrity and TTL state were current, and a non-forced refresh correctly
  skipped as not due, but `college.blackboard_ics` displayed the older imported health row.
- Root cause: context assembly used the first matching Blackboard health row. Both the imported
  legacy record and the collector-owned record can legitimately exist for one source.
- Fix: context assembly now chooses the matching record with the newest `last_attempt_at`.
- Regression: `phase4-shadow.worker.test.ts` seeds both records and proves the newer collector status
  is selected. Post-deploy production reports `UNCHANGED` with attempt/success
  `2026-08-29T19:38:32.428Z`.
- Production impact: observability was stale; scheduler TTL state, evidence, and canonical work were
  not stale or corrupted.

These were narrow local defects, not new capabilities, so no external library or open-source
subsystem was appropriate. Existing repository storage and MCP seams were reused.

## Production state at deliberate-qualification completion

- Certified starting Worker: `82dac367-89f9-4315-8430-ce20811c3eba`.
- Qualified/fixed Worker: `53634d44-a4c9-48ec-bc86-0901e1fdd4c0`.
- Apps Script production version: 28; Phase 7 made no Apps Script deployment.
- Read authority: SQLite. Healthy representative reads used `SQLITE_COLLECTOR_CACHE`, SQLite course
  configuration, no synchronous Schoology/Google provider stage, no fallback, and no upstream error.
- Write authority: `SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX`.
- Breaker: `PAID_MIGRATION`, `NORMAL`, 2,507 rows used in UTC month `2026-08` after the bounded live
  unchanged check; thresholds remain 5M warning / 10M degraded / 20M hard stop.
- Canonical integrity: PASS; 211 WorkItems, 434 evidence rows, 249 active evidence rows, no duplicates,
  orphans, invalid references, unlinked ICS events, unresolved reconciliation, active source
  conflicts, or stale canonical ICS sources.
- ManualState: 0. Legacy ManualDone: 16.
- Resolved source conflicts: 2. MM #3 and MM #5 are intact at the dates above.
- Blackboard: `UNCHANGED`, last attempt and success `2026-08-29T19:38:32.428Z`, no error, 14,400-second
  TTL.
- Google outbox: the certified baseline was converged at 0 pending. Phase 7 performed no canonical
  manual/syllabus mutation and the only live collector check created 0 outbox entries.
- Representative post-deploy latency: 105/149/159 ms end-to-end, median 149 ms; 28/52/54 ms
  Worker/SQLite, median 52 ms.
- Representative unchanged collector: 0 application rows, 2 observability rows, 3 SQL rows, 2
  accounting rows.
- High-school source health remains explicit rather than silently optimistic: HOME cached sources
  retained fresh last-known-good state; AP Calculus reports its existing refresh failure; AP
  Statistics reports no configured source; direct HOME grant attempts and the SCHOOL bridge have
  explicit authentication/malformed-response health records. Canonical reads remain complete from
  last-known-good SQLite state with no fallback. These states require residual observation for
  recovery/anomaly trends, not destructive production fault injection.

## Validation gate

`./verify.sh` passed after the fixes:

- benchmark self-test;
- Apps Script pure tests and LMS/storage tests;
- syntax checks for both Apps Script files;
- all 122 Node tests;
- all 75 Workers/Vitest tests;
- TypeScript;
- oxlint;
- changed-file formatting checks;
- secret/config hygiene tests;
- Wrangler dry-run;
- `git diff --check`.

## Residual observation

Baseline timestamp: 2026-08-29 15:41 EDT, immediately after post-deploy qualification. No active
Codex task should idle for this interval.

The deterministic tests cannot replace real elapsed evidence for recurring scheduler execution,
provider recovery/timing, ordinary Monday traffic, or absence of unexpected quota growth. At the
later decision point, compare against this exact baseline and check:

1. Worker version remains `53634d44-a4c9-48ec-bc86-0901e1fdd4c0` unless a separately reviewed fix
   was deployed.
2. Breaker remains `PAID_MIGRATION` / `NORMAL`; explain any material growth above 2,507 rows.
3. Unchanged collectors remain at 0 application rows and near the 3 SQL + 2 accounting envelope.
4. `check_integrity` remains SQLite-authoritative and green; reconciliation stays 0 unresolved;
   ManualState stays 0; ManualDone stays 16; MM #3/#5 remain intact.
5. `get_context` has no Google, Apps Script, Schoology, or Blackboard network stage, fallback, or
   upstream error while SQLite is healthy; compare latency with the 149 ms end-to-end and 52 ms
   Worker medians.
6. Blackboard health advances on its normal TTL without evidence churn.
7. HOME/SCHOOL source-health failures either recover or remain bounded, explicit, and backed by
   intact last-known-good data; investigate repeated malformed bridge/auth failures.
8. No outbox accumulation, retry/alarm spin, integrity change, or unexplained write amplification
   appears.

Recommended observation: through 2026-08-31 18:00 EDT at minimum (about 50 hours), extending to
2026-09-01 04:00 EDT only if Monday traffic or provider opportunities are too sparse. The next task
should make the residual PASS/HOLD decision from those observations. It must not begin Phase 8A
unless that decision is explicitly made.
