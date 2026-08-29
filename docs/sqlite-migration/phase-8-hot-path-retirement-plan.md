# Phase 8: retire Google storage from the operational hot path

> This is a pre-implementation plan, not a normative specification. Implementation may revise it when code inspection, live evidence, benchmarks, or tests show a safer or simpler design. Material deviations should document what changed, why, and the evidence supporting the change.

## Objective and precise definition

After Phase 7 certification, remove Google Sheets/Apps Script **storage** from normal SCC operation. “Hot path retired” means ordinary `get_context`, manual writes, normalized source serving, source health, integrity, and reconciliation remain correct when the old SCC operational spreadsheet and its storage endpoints are slow or unavailable.

This does not automatically remove Apps Script collectors. A collector may temporarily use Apps Script and Google APIs to read teacher Docs/Sheets, but it must publish normalized input directly to SQLite; it may not require an SCC cache/system Sheet round trip before SQLite can become current.

At this planning checkpoint, current collectors and Blackboard still depend on Google storage/snapshot mirroring, so Phase 8 requires real ingestion changes after Phase 7. No such implementation is included here.

## Dependency inventory

| Dependency/path | Current role | Phase 8 target/classification |
| --- | --- | --- |
| `getAppsScriptContext` / Apps Script `context` | Google operational read authority | Obsolete hot read; remove from normal path after fallback retention |
| `getProductionContext` Google branch | read/fallback and live Schoology merge | Keep shared merge; disable then remove Google storage provider |
| `runAppsScriptMutation` and Apps Script manual mutation helpers | Google operational write authority/mirror | Replace normal path with SQLite; retain bounded mirror adapter only while recovery policy needs it |
| `SCC_Lite_Main.gs` HOME refresh and cache/system sheets | collector/input plus operational storage staging | Collector reads may remain; publish normalized payload directly to authenticated Worker/SQLite; cache writes become optional mirror/inspection |
| `SCC_Lite_Bridge.gs` SCHOOL refresh, `SchoolSourceCache`, `_System` | collector/input plus storage staging | Publish normalized payload directly to Worker/SQLite; Sheets no longer gate freshness |
| Blackboard Worker flow | reads secret ICS, calls Google `sync_ics`/health, then mirrors snapshot | Ingest parsed normalized Blackboard state directly in one SQLite transaction; Google mirror optional |
| Schoology in `getProductionContext` | direct live GET-only provider, not Google storage | Keep collector/input path; isolate availability/source health |
| `getSqliteMirrorSnapshot` / `mirrorFromGoogle` | broad Google→SQLite migration/mirror | Disable by default after direct ingestion; retain only during bounded recovery window, then remove broad normal use |
| `/internal/sqlite-mirror` notifications | tells Worker to fetch Google snapshot | Replace with authenticated normalized ingest; disable old notification route |
| `/internal/sqlite-phase2` | secret-gated backfill/status/repair/benchmark | Disable by default; retain minimal audited export/restore/verify operations if useful |
| `check_integrity` Apps Script path | operational diagnostic | SQLite-native integrity only; Google comparison becomes offline recovery aid |
| Google reconciliation/source health/cache tables | authority/mirror/inspection | SQLite authority; optional read-only mirror with explicit recovery purpose |
| Phase 4 comparator/shadow logs | migration diagnostic | Disable after acceptance; remove later after evidence retention |
| migration benchmarks/fixtures | local verification/history | Keep deterministic fixtures/tests; remove production-only benchmark endpoint when no longer useful |
| Google spreadsheet itself | fallback, inspection, possible archive | Time-bounded read-only recovery surface; never hidden authority |

Future implementation must rerun a repository-wide search for Apps Script URLs, spreadsheet APIs, snapshot fetches, Google locks/properties/triggers, mirror notification URLs, operator routes, health/integrity/reconciliation calls, benchmarks, cron configuration, and documentation. The table is a starting inventory, not proof of absence.

## Proposed implementation sequence

1. Define a versioned normalized collector-ingest contract with source identity, observed/generated times, completeness, source generation/hash, payload hash, health, and stable entities. Authenticate it independently of migration secrets.
2. Add transactional repository ingestion that rejects stale generations and replaces only the owning source domain. Manual tables are never part of collector replacement.
3. Convert Blackboard first because parsing already runs in the Worker; write the normalized result directly to SQLite and mirror Google only if retained.
4. Convert HOME and SCHOOL Apps Script collectors to send their normalized results directly after reading teacher sources. Their cache/system Sheet writes become nonblocking optional mirror/inspection work.
5. Prove every collector through changed, unchanged, stale, missing, partial, duplicate, out-of-order, and recovery cases. Record bounded payload/row budgets.
6. Make SQLite-native source health, integrity, and reconciliation the only operational diagnostics.
7. Run the failure-independence acceptance below, then disable old Google snapshot/mutation routes by default.
8. Hold the recovery window, perform export/restore and rollback drills, then remove code classified `REMOVE-LATER` in a separately reviewed change.

Do not route every collector through a Google snapshot merely because Phase 3 already has that mechanism; it would preserve the dependency Phase 8 is meant to remove.

## Failure-independence test

### Local/Worker-runtime matrix

Inject an Apps Script storage client that always fails while keeping SQLite and direct collector fixtures healthy. Verify:

- `get_context` succeeds from SQLite, including high-school/college/combined, empty/nearest-upcoming, ManualState/Notes/Done, health, reconciliation, and stable ordering;
- every scoped manual write commits/returns SQLite success, queues or explicitly skips the unavailable Google mirror, and remains visible on the next read;
- duplicate/stale/out-of-order collector ingests are safe and source refresh cannot overwrite manual state;
- integrity/reconciliation/source-health diagnostics do not call Google storage;
- Google mirror outage is health-visible and repairable but does not degrade SQLite authority;
- Blackboard direct ingestion and sanitized HOME/SCHOOL ingest fixtures update SQLite;
- no hidden Apps Script retry loop increases latency or quota.

The current planning test proves only the authority-model core: healthy SQLite reads succeed with Google unavailable and committed SQLite writes remain successful through Google mirror failure. Direct collector independence is **not executable until Phase 8 ingestion exists**.

### Production-safe future proof

After local tests, use a dedicated configuration/fault-injection seam that blocks only old operational storage calls for a short approved window; never delete or corrupt Google data. Exercise one normal read/manual write and observe natural collector cycles, SQLite diagnostics, outbox behavior, and zero blocked Google-storage calls on the required path. Abort on any unexpected dependency. Repeat long enough to cross all configured collector classes before declaring independence.

## Retention and recovery policy

Keep a Google surface only when a named recovery procedure uses it. Initially retain a read-only mirror/inspection archive and last verified export while rollback remains plausible. Its retention period is evidence-based: at minimum, complete Phase 7 plus a full Phase 8 collector cycle, then successfully rehearse export, SQLite point-in-time restore, Google-mirror rebuild, and Google-unavailable operation. Only then choose a calendar duration based on observed incident-detection time, compliance/privacy needs, and Cloudflare's available recovery window.

Google mirror staleness must be explicit; it is not an emergency authority unless a documented recovery first converges it. Avoid permanent two-way sync. Prefer SQLite point-in-time recovery plus encrypted/versioned exports as the durable recovery design; determine exact retention only after validating account limits and restore objectives.

## Rollback playbook for collector retirement

Phase 8 rollback must preserve SQLite manual authority. If a new direct collector ingest is wrong, disable that collector's new publisher, keep last-known-good SQLite source data and accurate degraded/stale health, then temporarily restore only the old Google-to-SQLite source snapshot path for that source after proving its snapshot generation is newer and its transaction cannot touch manual domains. Do not revert reads or manual writes merely because one collector failed.

If SQLite itself is unhealthy, pause manual writes and use the Phase 6 convergence procedure before considering Google authority. Restore an isolated SQLite copy from point-in-time recovery/export, compare canonical/manual hashes and generations, then select the verified authority. A Google archive may seed source-normalized data, but it cannot overwrite SQLite-newer user state. Record every temporary route/flag enabled and remove it again only after the direct ingest repeats the Phase 8 acceptance matrix.

## Migration/operator cleanup

| Recommendation | Items |
| --- | --- |
| KEEP | schema migrations; deterministic fixtures; SQLite integrity/reconciliation; bounded export/import/hash verification; documented point-in-time restore; direct normalized ingest; recovery audit logs |
| DISABLE-BY-DEFAULT | `/internal/sqlite-phase2`; broad Google snapshot backfill/repair; `/internal/sqlite-mirror`; Google fallback after the recovery window starts; Phase 4 shadow/comparator; migration benchmarks; temporary cutover modes |
| REMOVE-LATER | obsolete Google context/manual storage calls; Apps Script SCC cache/system mutation paths once direct ingest is certified; broad snapshot serialization; temporary migration secrets/routes; shadow-only types/logging; obsolete benchmark endpoints and flags |

Never remove a recovery utility before identifying its replacement and passing a restore drill. Revoke/delete production secrets only in the later approved cleanup, not in this plan.

## Final acceptance tests

- SQLite is the sole normal read authority; healthy reads make zero Google storage calls.
- SQLite is the sole scoped manual-write authority; foreground success does not wait for Google.
- HOME, SCHOOL, and Blackboard normalized inputs reach SQLite directly; Schoology continues through its explicitly direct path.
- Collector duplicates, stale generations, partial payloads, disappearance, recovery, and day boundaries are correct.
- Source health, integrity, evidence relationships, stable IDs, reconciliation/conflicts, ManualState, ManualNotes, and legacy ManualDone pass full fixture and live checks.
- Google storage unavailable/mirror unavailable does not brick reads, writes, collectors, or diagnostics.
- A current backup/export restores to an isolated DO and matches counts/hashes/representative contexts.
- Read/write/storage budgets and production latency objectives remain within certified headroom.
- The dependency search and runtime blocked-call evidence show no unclassified Google operational storage path.
- Rollback/recovery documentation identifies exactly which authority can be restored and how newer manual state is protected.

Phase 8 is complete only after these tests pass, old operational routes are disabled by default, the retained Google surface has an explicit owner/purpose/expiry review, and the final dependency inventory is signed off.

Go only after Phase 7 certification, all direct collector implementations pass local/runtime tests, production-safe blocked-storage rehearsal is approved, restore and per-collector rollback drills pass, and the dependency inventory has no unclassified hot-path call. No-go on any hidden Google authority, incomplete source generation, manual-domain overlap, unbounded retry/write cost, or missing recovery evidence.

## Performance and quota expectations

Normal user read/write DO budgets should remain near the Phase 5/6 envelopes. Direct collector ingestion should remove Google snapshot fetches and avoid whole-dataset rewrites; measure actual per-source rows and index effects before deployment. Google operational storage traffic should reach zero on healthy reads, manual writes, integrity, health, and reconciliation. Temporary optional mirror calls and collector Google API reads must be separately labeled; migration/backfill, repair, restore drills, and stress traffic receive separate budgets.

Cloudflare limits and accounting can change, so revalidate the authoritative [limits](https://developers.cloudflare.com/durable-objects/platform/limits/), [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), and [SQLite API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) during implementation.

## Cross-phase architecture review

The simplest coherent sequence is one authority per domain:

- Phase 4 observes SQLite reads while Google owns reads/writes.
- Phase 5 moves only read authority; Google still owns writes and requires a read-after-write mirror barrier.
- Phase 6 moves manual write authority transactionally; a durable one-way outbox mirrors Google.
- Phase 7 changes no authority and certifies normal behavior.
- Phase 8 moves collector ingestion and removes Google storage from normal operation.

Important corrections to weaker migration assumptions:

1. Deferred Google→SQLite mirroring is unsafe for Phase 5 read-after-write unless eligibility is made pending before acknowledgement or foreground convergence is required.
2. Calling Google for a generation/hash on every SQLite read would not be a cutover; eligibility must be local and certified.
3. `waitUntil` alone is not a durable reverse mirror after Phase 6; transactionally record an outbox obligation.
4. Phase 6 rollback is a convergence operation, not a feature-flag flip.
5. Phase 8 cannot retire storage while HOME/SCHOOL/Blackboard still require Google cache/snapshot staging; they need direct normalized SQLite ingestion even if Apps Script collectors remain.
6. Avoid parallel per-feature flags and two-way synchronization. One read mode, one manual-write mode during rollout, monotonic generations, and one-way ownership are enough.

There is no circular dependency when Phase 8 collector ingestion follows Phase 7. The temporary Phase 5 foreground mirror latency disappears in Phase 6. The Phase 6 outbox can be retired with the optional Google mirror, while its idempotency/version patterns remain useful. Share generation/hash and health primitives rather than building duplicate observability per phase.

## Risks, alternatives, and evidence ledger

Keeping Google snapshot ingestion permanently was rejected because it fails the objective. Rewriting collectors outside Apps Script in Phase 8 was rejected as an unnecessary coupling to unresolved OAuth feasibility. Removing Google immediately was rejected until restore and failure-independence drills pass.

| Status | Evidence/conclusion |
| --- | --- |
| PROVEN LOCALLY | Test-only healthy SQLite read works with Google unavailable; committed manual state survives failed downstream mirror; manual domains survive modeled source refresh. |
| SUPPORTED BY EXISTING CODE/TESTS | Direct Schoology is already Worker-side; Blackboard parsing is Worker-side; SQLite repository supports normalized domains, generations, integrity, and repair fixtures. |
| EXPECTED BUT UNPROVEN | Versioned direct collector ingest can reuse repository normalization without broad snapshot staging. |
| REQUIRES LIVE PHASE 8 EVIDENCE | Zero hidden storage calls, all collector cycles, blocked-storage operation, restore objectives, latency, and final row budgets. |
| BLOCKED UNTIL PRODUCTION | Route disabling, secret cleanup, recovery-window expiry, and final retirement declaration. |
| REQUIRES FUTURE DESIGN DECISION | Ingest authentication/size limits, Google archive purpose/duration, backup/export destination, and precise remove dates. |

## Post-Phase-8 follow-on

“Potential follow-on: move Google collectors from Apps Script to Cloudflare TypeScript using direct Google OAuth / APIs, contingent on the isolated auth-spike results.”

That decision depends on HOME OAuth, SCHOOL Workspace OAuth, unattended refresh tokens, SCHOOL access to shared teacher Docs/Sheets, and direct Schoology Worker access. Do not assume those outcomes or label this follow-on “Phase 9” without an explicit future decision.
