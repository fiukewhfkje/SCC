# Phase 7: SQLite soak and stability certification

> This is a pre-implementation plan, not a normative specification. Implementation may revise it when code inspection, live evidence, benchmarks, or tests show a safer or simpler design. Material deviations should document what changed, why, and the evidence supporting the change.

## Objective and known starting state

Certify SQLite under normal user-visible read and manual-write authority while Google remains an intact fallback/mirror. Phase 7 is an operational evidence period, not an excuse to build another migration subsystem. It starts only after Phases 5 and 6 independently meet their completion bars.

At the present planning checkpoint, neither cutover exists: production reads and writes remain Google-authoritative and Phase 4 remains speculative. This playbook therefore defines future observation and decision rules; it does not claim production evidence.

## Invariants

- SQLite remains canonical for reads and scoped manual writes throughout a healthy soak.
- Google fallback does not silently become the normal path.
- Google mirror lag is observable and converges; it never overwrites newer SQLite state.
- Normal collectors, source-health transitions, manual actions, dates, reconciliation, and quota behavior are observed naturally.
- Time elapsed alone cannot pass the soak.
- Monitoring is compact and does not write once per read merely to observe reads.

## Recommended duration and rationale

Require at least three consecutive normal school days containing at least two local-midnight boundary crossings. If a weekend, holiday, collector outage, or unusually idle schedule prevents representative coverage, extend to five or more calendar days until three real school-usage days are observed.

This minimum should naturally include roughly 72 SCHOOL hourly opportunities, multiple HOME refreshes, about 18 four-hour Blackboard opportunities when configured, repeated Schoology reads, overnight source-freshness changes, and ordinary manual operations. Those are expected opportunities, not pass counts: missing schedules or feeds must be explained, and every configured source family needs at least one successful changed-or-confirmed cycle. The duration should be extended when evidence coverage is incomplete, not padded after it is complete.

## Compact metrics and evidence record

Use existing Worker/Cloudflare request metrics plus structured event logs. Persist at most a periodic/daily aggregate in SQLite; do not add an observability row per user read.

| Area | Record |
| --- | --- |
| Read path | `get_context` attempts/success/failure, authority selected, fallback reason/rate/duration, server/client latency percentiles, payload bytes |
| SQLite | DO availability, query/transaction latency, rows read/written, schema/generation, transaction failures |
| Parity | caught-up comparisons by category, benign/warning/critical counts, unresolved incident age |
| Mirror | SQLite authority generation, Google generation, pending/outbox count, oldest lag, attempts/success/failure, repair count |
| Data shape | stable-ID drift, WorkItem/evidence/manual/reconciliation counts and hashes, empty/nearest-upcoming selection |
| Sources | HOME/SCHOOL/Blackboard/Schoology refresh success, age, stale/fresh/recovered transitions, source disappearance |
| Manual | mark/unmark/status/note/conflict outcomes, retries/no-ops/stale conflicts; no sensitive note text in logs |
| Quota | daily DO requests, rows read/written/storage, Google mirror calls, repair and test traffic separately tagged |

Keep one concise daily adjudication record: observation window, deployment/config revisions, expected schedules, exercises performed, anomalies with owners, quota totals, latency summary, mirror convergence, and go/hold/rollback decision. Retain exact generations/hashes needed to reproduce an incident, not complete student payloads.

## Normal-use exercise checklist

Exercise SCC as it is ordinarily used; do not spam production merely to create counts.

- Use broad `get_context` windows at normal morning/evening times and inspect high-school, college, and combined cases.
- Mark one genuine item done; later unmark or revise a suitable item; add a real note; exercise an override/conflict only if naturally needed or with a bounded reversible test fixture.
- Let configured HOME and SCHOOL collectors run on their normal schedules.
- Observe a real Blackboard refresh and Schoology change when one occurs.
- Cross local midnight and verify today/tomorrow, source freshness, active evidence, stable IDs, and nearest-upcoming selection.
- Observe at least one mirror-behind transition followed by bounded convergence, plus a Google mirror failure/recovery if a safe controlled injection is approved.
- Verify legacy ManualDone and ManualState remain distinct and source refresh does not undo either.

Do not create fake schoolwork, repeatedly toggle state, force production backfills, or consume quota solely to satisfy a checklist. Record a category as unavailable and extend/postpone certification when it cannot be safely observed.

## Severity, response, and rollback triggers

### Stop and rollback immediately

- any lost, reverted, or cross-item user/manual state;
- wrong/missing WorkItem, due date, stable ID, authoritative evidence, or conflict resolution in a caught-up state;
- corrupted source-health or reconciliation that could mislead the user;
- persistent caught-up semantic divergence;
- SQLite data integrity failure or an authority ambiguity;
- inability to bound a growing Google outbox while rollback convergence is still possible.

For a read-only fault with Google known current, execute the Phase 5 authority rollback. For a post-Phase-6 write fault, first pause writes and execute the Phase 6 convergence playbook; never flip Google write authority while it may be behind.

### Fix-forward while soak clock resets

- isolated SQLite exception with correct automatic Google read fallback;
- bounded mirror delay/failure with intact SQLite authority and successful repair;
- performance regression, repeated fallback, schedule miss, or unexpected quota growth that has no correctness impact;
- a known comparator/telemetry defect.

Fix, validate locally, deploy under normal controls, and restart the minimum three-school-day evidence window. A material code/config change invalidates earlier sustained-operation evidence.

### Investigate without automatic reset

- one explained transient `MIRROR_NOT_CAUGHT_UP` that converges within the observed normal envelope;
- a pre-approved benign representation difference;
- a single provider failure correctly reflected in source health.

An investigation becomes a reset/blocker if it repeats, remains unexplained, or affects authority/semantics.

## Quota and performance guardrails

Use the Phase 5 conservative read envelope (49,250 rows/day for 50 × 985-row reads) and Phase 6 conservative write envelope (about 728 rows/day) as pre-soak hypotheses. Replace them with cursor/analytics evidence daily. Normal traffic, scheduled collectors, mirror retry, repair, migration, and deliberate testing must be reported separately.

Alert well before a platform limit; a suggested operational review threshold is sustained unexpected growth above 2× the measured normal baseline, not a claim that 2× is safe. Stop artificial testing before it threatens daily allowance. Current Cloudflare Free allowances are documented at [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/), and query/index accounting is described by the [SQLite API](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

Latency acceptance is comparison-based: common SQLite reads/writes must be no worse than the approved Phase 5/6 production objectives, with no unexplained p95 tail or increased failure rate. Set numeric SLOs from those cutover measurements rather than local workerd timings.

## Exit criteria for Phase 8

Every condition is required:

- the minimum representative duration and event coverage above are complete;
- SQLite served normal reads and every scoped manual mutation as authority;
- zero lost/reverted manual changes, authority ambiguities, integrity failures, or unresolved caught-up critical differences;
- fallback is absent or rare, explained, and repaired; no chronic hidden Google dependency;
- Google mirror/outbox converges after normal changes and at least one approved failure/recovery exercise;
- every configured collector/source family has healthy and correctly represented freshness evidence;
- stable IDs, work/evidence relationships, reconciliation, notes, legacy done, date boundaries, and nearest upcoming are verified;
- measured row budgets/storage and median/p75/p95 latency have comfortable headroom;
- Phase 5 and Phase 6 rollback rehearsals remain valid for the deployed revision;
- every warning is closed, explicitly benign, or owned with a reason it cannot affect Phase 8.

The final certificate should link the deployment/config revisions, daily records, benchmark report, parity adjudication, quota totals, mirror-repair exercise, rollback rehearsal, and explicit Phase 8 go/no-go sign-off.

## Exact code areas for future work

Primarily `mcp-worker/src/index.ts` structured logging and existing request/mirror health events; `mcp-worker/src/sqlite-repository.ts` compact generation/outbox health queries; Wrangler analytics/observability configuration if already available; and operator documentation. Prefer queries over new tables. Any telemetry schema must be separately justified and budget-tested.

## Alternatives, risks, and unknowns

Seven arbitrary calendar days was rejected as ceremony: it can include idle weekends yet miss the behaviors that matter. A high-volume synthetic soak was rejected because it distorts quota and provider behavior. Three representative school days is the minimum hypothesis, not an automatic pass.

| Status | Evidence/conclusion |
| --- | --- |
| PROVEN LOCALLY | The planning model exposes authority/fallback, mirror lag/failure, repair, stale delivery, rollback convergence, and quota boundaries without production mutation. |
| SUPPORTED BY EXISTING CODE/TESTS | Existing Phase 3/4 fixtures cover source health, parity categories, generations, repairs, manual overlays, and date/selection semantics. |
| EXPECTED BUT UNPROVEN | Three normal school days will include the anticipated schedule opportunities and enough ordinary manual use. |
| REQUIRES LIVE PHASE 7 EVIDENCE | Real traffic mix, provider changes, fallback frequency, tail latency, quota use, alarm/repair convergence, and midnight behavior. |
| BLOCKED UNTIL PRODUCTION | A soak certificate and permission to begin Phase 8. |
| REQUIRES FUTURE DESIGN DECISION | Numeric latency objectives and alert thresholds derived from Phase 5/6 baselines. |

Phase 7 is complete only when the exit certificate is approved. It creates no new authority model.
