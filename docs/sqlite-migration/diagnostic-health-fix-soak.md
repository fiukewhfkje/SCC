# Diagnostic active-health classification production soak

## Scope and root cause

This follow-up changed only `diagnose_system` health classification. It did not change collectors, cadence, scheduler ownership, Apps Script, providers, canonical ingestion, authority, breaker, outbox, migration, secrets, or source configuration.

Multiple `source_health` rows can share an active source ID. The prior diagnostic selected the first matching row in `health_id` order, allowing retired legacy HOME, SCHOOL, and Blackboard telemetry to override current `collector_state` and the newer collector-owned health row. Current Cloudflare scheduler ownership and `collector_state` prove which execution path is active.

The fix makes current `collector_state` authoritative and selects the matching health observation by `last_observed_at`, with freshest health as a bounded fallback. Older matching rows remain visible under `health_evidence.historical` as `RETIRED_HISTORICAL` with `affects_verdict:false`. Current active evidence is labeled `ACTIVE` with `affects_verdict:true`. No source-ID blacklist was added.

## Candidate and validation

- Exact code candidate: `b7e568b5adb75f8ad758fa03d09859c7bc5d8159`
- Branch: `codex/scc-final-integration`
- Focused diagnostics: 20 passed
- Full Node suite: 131 passed
- Workers/Vitest: 84 passed
- Benchmark self-test, Apps Script suites/syntax, TypeScript, oxlint, changed-file formatting, Wrangler dry-run, `git diff --check`, and `./verify.sh`: passed

Regressions cover stale retired telemetry with healthy active state, retained historical visibility, stale active HOME/SCHOOL/Schoology/Blackboard degradation, structural `ACTION_REQUIRED`, internal-read-only execution, zero provider fetch, and secret redaction. Existing tests retain no-migration, no-budget-write, no-alert, no-outbox-drain, and no-alarm-mutation guarantees.

## Deployment

- Worker version: `dcc162df-3454-4b25-912e-4f8c313b4961`
- Deployment timestamp: `2026-08-30T03:58:42.129Z`
- Traffic: `100%`
- Tag: `diagnostic-fix-b7e568b`
- Cron remained `*/10 * * * *`
- Apps Script remained Version 5 and was not redeployed

Wrangler reconfirmed 100% traffic on the exact candidate. No configuration file changed.

## Production diagnostic

The single required production invocation completed in `191 ms`, with `61 ms` SQLite time. It returned:

- overall: `DEGRADED`
- `action_required:false`
- reasons: current active HOME and SCHOOL failures

This was the correct new behavior, not the retired-telemetry false positive. The immediately preceding `03:51Z` natural slot had genuinely recorded HOME `grant_not_configured` and SCHOOL `bridge_authentication_failed`. Blackboard and Schoology were healthy. Retired legacy HOME, SCHOOL, and Blackboard rows remained present as `RETIRED_HISTORICAL` and did not affect the verdict.

The production tail showed the diagnostic itself made only `GET https://scc-sqlite.internal/diagnostics` and `GET https://scc-auth.internal/diagnostics`. It performed no provider request, diagnostic health mutation, alert, outbox drain, migration, or alarm mutation. The nearby write-budget event was explicitly `auth_state_oauth_code` from the benchmark client's OAuth authorization before the tool call, not a diagnostic write.

## Canonical integrity, breaker, and outbox

The post-slot canonical integrity audit returned `ok:true`:

- canonical/active work: `211/211`
- evidence/active evidence: `434/249`
- duplicates, orphans, invalid references, and unlinked ICS events: `0`
- unresolved reconciliation: `0`
- source conflicts: `0` active, `2` resolved
- stale ICS integrity sources: `0`

The diagnostic reported breaker profile `PAID_MIGRATION`, valid `NORMAL` state, and usage `3554` at diagnostic time. The one natural slot ended at `3593`; the later integrity client's OAuth-code accounting advanced it to `3599`. All remain far below warning thresholds. Outbox authority/downstream generations were `3/3`, pending/failed were `0/0`, and outbox was converged and not stuck.

## One natural post-deployment slot

Exactly one subsequent natural slot was observed at `2026-08-30T04:01Z` on Worker `dcc162df-3454-4b25-912e-4f8c313b4961`. Cron completed `outcome=ok` in `6,688 ms`.

- SCHOOL Version 5: one successful unchanged ingestion, `0` canonical / `3` SQL / `2` accounting
- HOME: three successful unchanged ingestions, each `0/3/2`
- Blackboard: one successful unchanged ingestion, `0/3/2`
- Schoology: one successful changed ingestion, `5` canonical / `12` SQL / `2` accounting
- Canvas: zero calls
- Duplicates, `429`, provider errors, and retry loops: none
- Breaker: `PAID_MIGRATION/NORMAL`

Schoology's five semantic changes were a real changed result, not an unchanged-write amplification failure. Every unchanged ingestion retained the established `0/3/2` envelope. HOME and SCHOOL recovered naturally from the prior slot's active failures.

## Boundaries and new baseline

Main and the Phase 7, alerts, Phase 8A, and diagnostics checkpoint worktrees remained untouched. Phase 8B was not started. No extra diagnostic invocation or additional natural slot was run.

The new diagnostic-fix soak baseline is `2026-08-30T04:01:28.426Z`. It supersedes the prior baseline only for this diagnostics-only Worker change.

## Final verdict

DIAGNOSTIC FIX DEPLOYED — NEW SOAK BASELINE ESTABLISHED
