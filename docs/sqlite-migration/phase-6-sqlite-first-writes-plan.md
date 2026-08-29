# Phase 6: SQLite-first manual writes

> This is a pre-implementation plan, not a normative specification. Implementation may revise it when code inspection, live evidence, benchmarks, or tests show a safer or simpler design. Material deviations should document what changed, why, and the evidence supporting the change.

## Objective and boundary

After Phase 5 is certified, make SQLite authoritative for user/manual operational mutations. Return committed SQLite state without waiting for Google; mirror to Google durably and asynchronously. Keep collector/import authority changes out of this phase unless code inspection proves they are required for consistency.

## Current write inventory

All MCP handlers are registered in `mcp-worker/src/index.ts:createServer` and call `runAppsScriptMutation` (near line 1315). It validates/normalizes enough to call Apps Script, receives the Google-authoritative result, then invokes `mirrorFromGoogle`; with a scheduler the mirror is deferred. Apps Script dispatch and `sccMutationResponse_` are in `SCC_Lite_Main.gs`.

| Operation | Current Google mutation | Authority/domain | Phase 6 disposition |
| --- | --- | --- | --- |
| `mark_done` / `unmark_done` | `sccUpsertManualDoneUnlocked_` (user lock) | legacy ManualDone, distinct from ManualState | SQLite-first |
| `set_manual_note` | `sccSetManualNoteUnlocked_` (script lock) | ManualNotes keyed by stable `source_ref` | SQLite-first |
| `set_work_status` | `sccLmsSetWorkStatus_` (LMS lock) | ManualState including status, due/title/requirement overrides and note append | SQLite-first |
| `resolve_blackboard_due_conflict` | `sccLmsResolveBlackboardDueConflict_` (LMS lock) | explicit user adjudication of WorkItem/reconciliation | SQLite-first, with stricter evidence preconditions |
| `import_course_plan` | `sccImportCoursePlan_` (LMS lock) | operator/source ingestion, not manual overlay | Remain Google/source-authoritative and mirrored until collector ingestion changes |
| `check_integrity` | read-only Apps Script operation | diagnostic | Use Phase 5 SQLite diagnostic; no mutation |

Current repository helpers `setManualState`, `setManualNote`, `setLegacyManualDone`, and `putReconciliation` prove storage shapes but are unconditional upserts. They do not yet provide durable idempotency receipts, entity versions/CAS, or an outbox. Existing response construction is Google-derived. These are Phase 6 implementation gaps, not reasons to fake authority now.

## Invariants

- A mutation succeeds only after its SQLite transaction commits canonical state.
- Google failure cannot roll back or make a committed user action appear failed.
- User/manual state always wins over source refresh, Blackboard, Schoology, repair, and backfill.
- Legacy ManualDone remains separate from ManualState.
- Exact retries are replayed from a durable receipt; reuse of an idempotency key with different input is rejected.
- Stale clients and stale downstream deliveries cannot overwrite newer state.
- A crash after commit cannot lose the obligation to mirror Google.
- Validation and transaction failure leave state, receipt, generation, and outbox unchanged.

## Proposed SQLite transaction model

Add a future schema migration (version/name decided during implementation) for:

- `mutation_receipts(mutation_id, request_hash, operation, result_json, committed_at, generation)` with bounded retention;
- `google_mirror_outbox(generation, mutation_id, operation, entity_key, status, attempts, next_attempt_at, last_error)`;
- a monotonic authority generation in metadata;
- per-entity version/generation on ManualState, ManualNotes, legacy ManualDone, and any reconciliation row altered by a manual resolution.

For each request: validate at the Worker boundary; send a stable `mutation_id`; repeat canonical validation inside the DO; begin one synchronous SQLite transaction; find the receipt; reject key/payload conflict; check stable target/evidence and optional expected version; apply all canonical changes; allocate one generation; insert receipt and outbox entry; commit; return the stored receipt/result. Use bound statements and account for SQLite's parameter limit. A failed transaction commits nothing.

No-op semantics need an explicit implementation decision. Recommended: create a receipt but do not bump entity version or enqueue a Google write when the requested semantic state is already current. Exact note retries must not append twice; normalize only the whitespace rules already promised by the tool.

Operation details:

- done/unmark: upsert only legacy ManualDone; preserve real Schoology submission facts.
- manual note: require an existing stable source reference (or documented tombstone rule), preserve existing text, append an exact new normalized line once.
- work status: atomically update status and supplied override fields; omitted override means unchanged unless the public API explicitly defines clear; note append deduplicates.
- due-conflict resolution: verify the conflict and selected evidence are still active/current, update the canonical WorkItem decision and reconciliation atomically, and reject a stale resolution.

## Durable downstream Google mirror

`waitUntil` is only the fast path, not durability. The committed outbox is the obligation. After response, attempt an immediate drain; retry with bounded exponential backoff from a DO alarm or an existing low-frequency repair trigger. Record last attempt/success/error and oldest lag. An operator repair drains deterministically and is safe to repeat.

Google endpoints must accept `mutation_id` and authoritative generation, store the last applied generation, and reject stale delivery. Prefer delivering the current bounded entity state at drain time rather than blindly replaying an old delta: if generations 10 and 11 race, either 11 arrives and 10 is rejected, or the later drain for 10 carries current generation 11 state. A periodic full manual-domain hash/resync closes missed-entry and retention gaps. Do not send the entire source snapshot per manual write.

Google mirror failure changes mirror health to degraded and retains the outbox; it does not change the user result. When Google is unavailable for hours, SQLite operation continues and the bounded queue/backoff protects quotas. Define alert thresholds from observed normal convergence, not guessed seconds.

## Failure, retry, and concurrency matrix

| Case | User result / authority | Health and repair |
| --- | --- | --- |
| Validation fails before SQLite | deterministic error; no change | no outbox |
| SQLite transaction fails/partial injection | error; old SQLite state | rollback proves no receipt/outbox |
| SQLite succeeds | success from receipt | SQLite canonical |
| SQLite + Google succeeds | success | outbox acknowledged, healthy |
| SQLite + Google fails | success | degraded; durable retry |
| Duplicate exact retry | same saved success | no state/timestamp/version/write churn |
| Idempotency key reused differently | conflict error | no change |
| Two same-entity writes | serialize; version/CAS determines winner | loser gets stale-version result |
| Note + status on independent domains | both compose | independent versions, global delivery generation |
| Done then undone rapidly | newer committed version wins | Google applies newest generation |
| Stale client after newer write | stale-version error | client rereads/retries intentionally |
| Delayed/stale Google attempt | user unaffected | reject or replace with current state |
| Worker dies after commit | prior success may be unknown to client; retry replays receipt | outbox survives; alarm/repair drains |
| Deferred task duplicated | user unaffected | generation/idempotency makes duplicate harmless |
| Google unavailable for hours | SQLite successes continue within queue policy | degraded, backoff, eventual/full repair |
| SQLite unavailable | mutation fails; never write Google first | retry with same mutation ID |

The local future model exercises all essential state-machine branches except real Worker death, DO alarms, and real Apps Script generation enforcement.

## Manual authority and source refresh

Collector/mirror transactions must never delete or replace manual tables. Source repair/backfill owns only source-normalized domains and may refer to manual overlays when assembling a read, not mutate them. A future destructive rebuild must export/reimport manual domains with generations and prove hashes before activation. Blackboard/Schoology facts remain evidence; they do not silently overwrite an explicit manual adjudication.

## Performance and budgets

Benchmark old and new `mark_done`, `unmark_done`, `set_manual_note`, status-only, each representative override, and conflict resolution. Use identical payloads, warm-up, at least 30 successful common-operation samples, and report failures plus median/p75/p95/min/max for validation, Worker-to-DO, SQL transaction, response serialization, client total, and separate deferred Google latency/attempts. Compare against recorded Google baselines (approximately 2.29 s mark, 2.78 s unmark, 3.36 s note; a later note run was about 2.48 s median) without treating those small samples as an SLA.

Conservative normal-day model: 10 manual mutations × 8 SQLite rows (entity, generation, receipt, outbox/index effects) = 80; existing collector mirrors excluding the previously modeled manual snapshot share ≈628; compact observability/outbox cleanup ≈20; total ≈728 row writes/day, 0.728% of the current 100,000/day Free allowance. This is a planning envelope, not measured SQL cursor telemetry. Google receives roughly one bounded mirror operation per semantic manual change plus rare repair; retries require a daily cap and alert. Migration/backfill, repair, and stress runs receive separate preflight budgets. Cloudflare counts index effects, so validate with cursor/write telemetry against [pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/) and the [SQLite API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

## Rollback and reconciliation playbook

A flag flip alone is unsafe once SQLite has newer manual data.

1. Freeze new manual mutations with a clear retry-later response; keep reads on SQLite if healthy.
2. Snapshot SQLite authority generation and export/hash ManualState, ManualNotes, ManualDone, and manual reconciliation decisions.
3. Drain or deterministically rebuild the Google mirror from current SQLite state; retry until Google records at least the frozen generation.
4. Compare domain hashes/counts and sample every changed item. Resolve any ambiguity in favor of SQLite/user state.
5. Only after zero pending outbox entries, generation catch-up, matching manual hashes, and an audited sign-off, switch writes then reads to Google.
6. If convergence cannot be proved, keep Google non-authoritative, retain SQLite reads, and leave writes paused while repairing. Never discard the newer SQLite state.

Rehearse this with divergent local fixtures and time the export/apply/verify procedure before Phase 6 go-live.

## Tests, go/no-go, and completion

Automate schema migration, transaction rollback at each statement boundary, receipt persistence/replay/conflict/retention, semantic no-op, note deduplication, all override semantics, missing/stale entities, two writers, stale CAS, done→undone, note+status, out-of-order/duplicate delivery, crash after commit, alarm repair, long Google outage, queue backpressure, source refresh, repair/backfill isolation, response compatibility, and rollback convergence.

Go only after Phase 5 is stable; mutation IDs are available end-to-end; outbox/alarm behavior works in Worker runtime; Google generation enforcement is tested; rollback converges every divergent fixture; quotas and latency pass. Decide whether MCP transport exposes a reliable retry ID; otherwise add an explicit mutation ID to tool input while preserving compatibility.

Phase 6 is complete when SQLite is authoritative for every scoped manual mutation, foreground responses do not wait on Google, durable Google convergence and repair are proven, retries/concurrency preserve user state, rollback is rehearsed, production latency is recorded, and amplification is bounded.

## Evidence ledger and unknowns

| Status | Evidence/conclusion |
| --- | --- |
| PROVEN LOCALLY | Simulated atomic pre-commit failure, exact replay, key conflict, stale version, concurrent-domain composition, failed/deferred repair, stale delivery, source-refresh isolation, and rollback convergence gate. |
| SUPPORTED BY EXISTING CODE/TESTS | SQLite transaction support, current manual table shapes, Google lock semantics, mirror/repair framework, and manual overlay preservation. |
| EXPECTED BUT UNPROVEN | Bounded entity mirrors plus periodic hash repair are sufficient and simpler than whole-snapshot-per-write. |
| REQUIRES LIVE PHASE 6 EVIDENCE | Real retry frequency, alarm reliability, Google outage recovery time, queue depth, latency, and write amplification. |
| BLOCKED UNTIL PRODUCTION | Authority switch and production rollback rehearsal. |
| REQUIRES FUTURE DESIGN DECISION | Stable mutation-ID source, receipt retention, no-op receipt policy, override-clear semantics, and final conflict-resolution transaction shape. |
