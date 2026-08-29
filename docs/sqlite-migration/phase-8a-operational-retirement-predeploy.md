# Phase 8A operational retirement — local predeploy

## Verdict

**PHASE 8A LOCAL PREDEPLOY: READY**

This verdict is local-only. Nothing in this work deployed a Worker or Apps Script project,
changed a production trigger/Cron/secret/breaker profile, invoked a production provider or repair,
mutated production SQLite, or touched the Phase 7 residual observation baseline.

## Lineage and workspace

- Base commit: `65caf6d09331fcbb385113ac2a89ef60ff9e0c78`
- Included Phase 7 qualified lineage: `16129c4953679539d0969a8fdbbdef17c950faa4`
- Branch: `codex/scc-phase8a-operational-retirement`
- Isolated worktree: `/Users/developer/Documents/SCC-Lite-phase8a`
- Final implementation commit (code, tests, and initial report):
  `ea8fcfbb9ad03158be9b3db297ab013c8e80a283`.
- The final handoff records the later documentation-only branch-head commit that adds this immutable
  hash to the report.

## Authority decision

Automatic Google fallback for `get_context` is retired.

The final normal decision is:

```text
canonical SQLite healthy and structurally valid
  -> serve SQLite

canonical SQLite unavailable, malformed, or integrity-failed
  -> fail explicitly with a bounded SQLite diagnostic
  -> do not call Google, Apps Script, Schoology, Blackboard, or another provider
```

Phase 5's automatic fallback was a migration availability mechanism. Phase 7 proved SQLite
authority and provider-free healthy reads, while Phase 6 made SQLite the transactional manual-write
authority. Retaining silent Google fallback would now reintroduce a second normal authority whose
source data and manual state can lag canonical SQLite. A future rollback remains a deliberate,
convergence-gated operator procedure, not a request-time fallback.

`getProductionContext` now contains one canonical SQLite request and no Google, Apps Script,
Schoology, shadow, or fallback branch. Mirror health and the old cutover-generation flag no longer
gate canonical reads. SQLite context validation and SQLite-native integrity remain fail-closed.

Normal manual mutation selection is likewise fixed to `SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX`.
Unknown, absent, or historical configuration values cannot select Google-first writes.

## Legacy operational paths found and retired

| Legacy path found | Phase 8A normal state |
| --- | --- |
| `SCC_READ_AUTHORITY_MODE` values `GOOGLE_PRIMARY`, `SHADOW`, and `SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK` | Removed from Wrangler configuration and ignored by the final selector, which always returns `SQLITE_PRIMARY`. |
| `getProductionContext` Google context and course fallback | Removed from the normal function. SQLite failure is explicit and makes zero provider calls. |
| Phase 4 shadow comparison and `SCC_PHASE4_SHADOW` | Removed from normal reads and deployment configuration. Historical comparator code/tests remain for migration evidence. |
| `SCC_SQLITE_CUTOVER_MIN_GENERATION` mirror eligibility | Removed from normal configuration/read eligibility; Google mirror freshness can no longer control canonical authority. |
| `SCC_WRITE_AUTHORITY_MODE` Google-first branch | Removed from normal mutation dispatch and deployment configuration. |
| `runAppsScriptMutation` Google-authoritative mutation path | Retained as an unrouted cold compatibility helper; ordinary MCP tools cannot select it. |
| Apps Script `context`, `courses`, manual mutations, `sync_ics`, and health mutation API operations | The HOME API rejects them with `LEGACY_OPERATION_RETIRED`. Only cold snapshot readers and downstream `sqlite_manual_apply` remain accepted. |
| `/internal/school-refresh` scheduler relay and `SCHOOL_BRIDGE_RELAY_URL` | Route is a `410 LEGACY_SCHOOL_RELAY_DISABLED` tombstone; config removed; scheduler no longer self-relays. |
| `/internal/sqlite-mirror` routine whole-snapshot notifications | Remains a `410 LEGACY_ROUTINE_MIRROR_DISABLED` tombstone and is never called by the routine scheduler. |
| HOME Apps Script hourly `refreshSccLite` trigger | Setup deletes the old trigger and installs none. The legacy entrypoint is a tombstone. |
| SCHOOL Apps Script hourly `syncSccLiteBridge` / `syncRestrictedSources` triggers | Setup deletes both old trigger names and installs none. Both legacy entrypoints are tombstones. |
| SCHOOL bridge HTTP fallback to whole legacy sync | Replaced with `LEGACY_SCHOOL_SYNC_RETIRED`; only authenticated `collect_source` remains normal. |
| Old direct Schoology query assembly in `get_context` | Not reachable from normal reads. Schoology data comes from canonical collector state in SQLite. |
| Old Blackboard Apps Script mutation | Not reachable from the MCP refresh tool or scheduler; Blackboard ICS uses direct canonical collector ingestion. |
| Phase 3/4 routine broad snapshot mirror | Not reachable from normal reads, writes, Cron, bridge notifications, or MCP tools. |

Historical migration plans, fixtures, comparator code, parsers, and Google snapshot translation were
not aggressively deleted. That work belongs to Phase 8B only after the recovery window and restore
drills are complete.

## Cold recovery retained

The following mechanisms remain **COLD / OPERATOR-ONLY / NON-ROUTINE**:

- `/internal/sqlite-phase2` status, benchmark, backfill, and repair tooling;
- signed Apps Script `sqlite_backfill_snapshot` and `sqlite_mirror_snapshot` readers;
- the unrouted Google context/course compatibility readers;
- the unrouted Google-authoritative mutation/mirror helper for bounded rollback investigation;
- one-shot HOME and SCHOOL Apps Script cold recovery functions;
- deterministic migration fixtures, parity diagnostics, and integrity evidence.

The Worker recovery route now requires all applicable gates:

1. `SCC_COLD_RECOVERY_ENABLED=true` (normal config is exactly `false`);
2. the dedicated migration bearer secret;
3. `X-SCC-Cold-Recovery-Authorization: PHASE8A_OPERATOR_CONFIRMED` for `repair` or `backfill`.

The Apps Script one-shot recovery functions require the exact
`SCC_COLD_RECOVERY_CONFIRMATION=PHASE8A_OPERATOR_CONFIRMED` Script Property and delete it before any
provider or spreadsheet work. No trigger or HTTP normal path calls those functions.

Backfill/repair still enters `WriteBudgetGuard` with `RECOVERY` importance. It cannot bypass the
breaker. Full backfill also remains blocked after SQLite manual-write authority activation.

## Final scheduler and trigger ownership

One Cloudflare Worker Cron (`*/10 * * * *`) is the routine collector owner. Its order is:

1. `SCHOOL_GOOGLE_BRIDGE` through the authenticated minimal Apps Script read bridge;
2. `HOME_GOOGLE`, `SCHOOLOGY`, and `BLACKBOARD_ICS` through direct collectors;
3. a bounded downstream Google outbox repair drain.

Every collector retains its SQLite-stored TTL/retry gate and bounded backoff. SCHOOL-first ordering,
the authenticated read relay, and `gcp:us-east4` placement remain intact. Canvas is absent from the
scheduled provider set and remains `enabled=false`, `mode=NONE`, `schedule=null` with no credential
or network path.

Durable Object alarms remain the primary per-obligation Google-outbox wakeup. The Cron drain is a
bounded crash-recovery sweep over the same durable obligation, not a second state authority or a
provider collector. Google outbox delivery remains one-way and downstream-only.

No Apps Script project owns routine synchronization after Phase 8A. The later post-soak deployment
must deploy the local Apps Script changes and execute each setup/retirement function once to remove
already-installed production triggers; this task intentionally did neither.

## Apps Script role after Phase 8A

- SCHOOL Apps Script: authenticated, minimal, read-only `collect_source` bridge for Docs/Sheets.
- HOME Apps Script: downstream `sqlite_manual_apply` compatibility mirror, plus cold snapshot and
  one-shot recovery utilities.
- Neither project performs normal authority reads, normal source synchronization, Blackboard
  mutation, Schoology collection, or independently triggered routine synchronization.

## Write safety, breaker, and alerts

- Same semantic collector input with a later observation time is asserted at exactly:
  `0` application rows, `3` SQL rows, and `2` accounting rows.
- Stale observations remain zero-write rejected.
- Source disappearance preserves canonical work identity and manual domains.
- ManualState and legacy ManualDone remain separate and preserved.
- Syllabus preview/commit continues to use canonical SQLite with the Phase 6 transaction,
  generation/version, receipt, and downstream-outbox semantics.
- The Google outbox remains downstream-only and creates no Google-to-SQLite authority loop.
- `PAID_MIGRATION` remains `5M / 10M / 20M` warning/degraded/hard-stop.
- `FREE` remains `50K / 65K / 80K` warning/degraded/hard-stop.
- Local/production configuration remains `PAID_MIGRATION`.
- The breaker-alert transport and transition implementation from base commit `65caf6d` is unchanged;
  no production delivery credential or deployment was added.

## Regression coverage

Phase 8A coverage proves:

- healthy reads use only SQLite and exact semantic fixtures perform zero provider I/O;
- historical read-mode values cannot reactivate Google or shadow authority;
- SQLite failure is explicit and never starts Google/Schoology fallback;
- mirror `in_sync=false` cannot resurrect Google authority;
- normal writes cannot select Google-first behavior;
- the legacy SCHOOL relay and routine mirror routes are `410` tombstones;
- Worker Cron directly owns each provider once and never invokes broad mirroring;
- Apps Script creates no routine trigger and legacy entrypoints are disabled;
- cold recovery requires multiple explicit operator gates;
- retained recovery writes stay behind the breaker;
- collector canonical ownership, stale rejection, disappearance semantics, exact no-change writes,
  syllabus receipts/versions/outbox, ManualState, ManualDone, MM #3/MM #5 behavior, breaker profiles,
  breaker alerts, and dormant Canvas remain covered by the complete suites.

## Exact local validation

- Benchmark self-test: `1` suite, PASS.
- Apps Script focused pure tests: PASS, `200` assertion calls.
- Apps Script LMS/storage tests: PASS, `140` assertion calls.
- Apps Script syntax checks: `2/2` files PASS.
- Node tests: `109/109` PASS.
- Workers/Vitest tests: `81/81` PASS across `8/8` files.
- Targeted unchanged-ingestion Workers test: `6/6` PASS with exact `0 / 3 / 2` envelope.
- TypeScript: PASS.
- oxlint: PASS.
- Changed authored-file `oxfmt --check`: PASS. Generated Wrangler types were regenerated and left
  in generator-native format.
- Secret/config hygiene scan: PASS; no new credential/private-key/token pattern, cold recovery is
  disabled, placement remains `gcp:us-east4`, and profile remains `PAID_MIGRATION`.
- Wrangler dry-run: PASS; no deployment performed.
- `git diff --check`: PASS.
- `./verify.sh`: PASS.

Current Cloudflare behavior was checked against the official Durable Objects
[alarm](https://developers.cloudflare.com/durable-objects/api/alarms/),
[SQLite storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/),
[pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), and Worker
[Cron Trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/) documentation.
No new library or subsystem was needed: Phase 8A reuses the already-tested direct collectors,
canonical repository ingestion, Durable Object alarm/outbox, and write-budget guard. This avoids
introducing a second scheduler, protocol client, persistence layer, or recovery mechanism.

## Post-soak deployment checklist (later task only)

1. Verify the residual Phase 7 observation is formally PASS with no unresolved incident.
2. Verify the production Worker, Durable Object data, Cron, Apps Script deployments/triggers,
   secrets, breaker profile, and observation baseline still match the recorded Phase 7 baseline.
3. Deploy the exact reviewed Phase 8A branch commit recorded in the final handoff; do not rebuild
   from an uncommitted tree.
4. Deploy the matching HOME and SCHOOL Apps Script revisions, run their setup/retirement functions
   once, and verify the legacy HOME/SCHOOL triggers are absent. Apply only the reviewed Phase 8A
   config retirement; do not change the `*/10` Worker Cron.
5. Verify canonical SQLite is the sole read and manual-write authority and cold recovery remains
   disabled.
6. Run bounded healthy `get_context` cases and verify zero Google/Apps Script/provider calls.
7. Observe one bounded/natural cycle for SCHOOL-first, HOME, Schoology, and Blackboard collectors;
   verify TTL/backoff, direct canonical ingestion, disappearance behavior, and exact unchanged
   write envelope.
8. Verify the `PAID_MIGRATION` breaker thresholds, mode, accounting, fail-closed behavior, and
   recovery protection.
9. Verify breaker transition alerts/log transport without adding an unreviewed delivery credential.
10. Verify integrity plus MM #3/MM #5, ManualState, ManualDone, syllabus receipt/version/outbox,
    stale rejection, and source-disappearance domains.
11. Verify no legacy context/course/mutation operation, scheduler relay, whole-snapshot mirror,
    Apps Script trigger, or synchronous provider call appears in normal traces.
12. Run a bounded Phase 8A production certification, record exact commit/config/deployment IDs and
    counts, and stop on any authority ambiguity or unexpected write/provider traffic.

Do not begin Phase 8B cleanup until the Phase 8A recovery window and restore drills are explicitly
completed and approved.
