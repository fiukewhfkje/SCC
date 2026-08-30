# SCC Lite final-integration pre-soak report

This report records the completed final integration and the new production soak baseline. Provider/source freshness is treated separately from structural canonical integrity. The pre-deploy Blackboard condition was source-degraded under the old PT4H policy; canonical SQLite was intact, so it was not a deployment blocker.

## 1. Exact base commit

The isolated work began at exactly `7fc3c96059413708fe972befc41d6b3364476882`.

## 2. Branch and worktree

- Branch: `codex/scc-final-integration`
- Worktree: `/Users/developer/Documents/SCC-Lite-final-integration`

## 3. Final candidate commit

The exact production code candidate is `a260ada731cde323d03bf455f1726da78ac5b6b1` (`fix natural slot freshness suppression`). It was committed and pushed before deployment. This report-only commit follows it; production remains traceable to the exact candidate.

## 4. Ancestry verification

`git merge-base --is-ancestor` succeeded for `16129c4953679539d0969a8fdbbdef17c950faa4`, `65caf6d09331fcbb385113ac2a89ef60ff9e0c78`, and `dee90d8862fff629a9cbeedcf9b171a2d96b2de1`. The exact starting HEAD was `7fc3c96059413708fe972befc41d6b3364476882`; it is an ancestor of the final candidate.

## 5. SCHOOL bridge audit and fixes

The complete `doPost` path was traced. Version 5 authenticates first; validates `action=collect_source` and `contract_version=1`; selects only the requested SCHOOL source; performs the minimum Google read; and returns structured source data. It fails closed for invalid authentication, action, version, or source. The initial validated integration commit was `f66cf2bbdf3a4db2b99d98cda1d2be5121dab5be`.

Two Worker defects found during controlled cutover were corrected without changing the deployed Apps Script:

- `76eb0477ecb2f09eddc1e6a0e28f3b4a95fb9084` separated stale-source health from structural integrity and made staleness use the latest successful source-health observation.
- `a260ada731cde323d03bf455f1726da78ac5b6b1` stopped ordinary freshness metadata from acting as provider `Retry-After`, preventing 10-to-20-minute drift.

Each defective Worker deployment was rolled back to `53634d44-a4c9-48ec-bc86-0901e1fdd4c0` before the corrected candidate was deployed. Apps Script Version 5 was never rolled back.

## 6. Proof `collect_source` is read-only

Focused regressions prove successful authenticated collection, version validation, source selection, and zero calls to `syncSccLiteBridge`, SchoolSourceCache/system-health writers, the legacy SQLite mirror, or an Apps Script canonical mutation. Production natural slots then proved the Version 5 contract was accepted, normalized, and ingested once per slot with no legacy relay/mirror activity in Worker traces.

The final full gate passed: benchmark self-test; Apps Script pure/focused, LMS/storage, and syntax checks; 127 Node tests; 84 Vitest tests; TypeScript; oxlint; changed-file formatting; secret/config hygiene; Wrangler dry-run; `git diff --check`; and `./verify.sh`.

## 7. Apps Script serving version

- Old immutable serving version: `4`
- New immutable serving version: `5`
- Version 5 publication: `2026-08-29 18:47 America/New_York`

Version 5 remains deployed.

## 8. Preserved Apps Script deployment ID

The existing deployment ID and URL were preserved; no replacement deployment was created:

`SCHOOL_BRIDGE_DEPLOYMENT_ID_PLACEHOLDER`

## 9. Legacy trigger disposition

Under `student@school.example`, the live trigger dashboard showed one disabled historical and one enabled time-based `syncSccLiteBridge` trigger for `SCC Bridge V2`. After positive row-level identification and explicit user confirmation, only the enabled trigger was permanently deleted. The dashboard then showed one trigger: the disabled historical record. Cloudflare is the sole routine scheduler owner.

## 10. Exact collector cadence semantics

HOME, SCHOOL, Schoology, and Blackboard each receive at most one normal attempt in each natural UTC 600-second slot (`:00`, `:10`, `:20`, `:30`, `:40`, `:50`). Eligibility uses slot identity, not `last_attempt + PT10M`, so a late attempt does not defer the next slot. Same-slot duplicates are suppressed. Actual provider `Retry-After`, breaker suppression, and explicit disablement remain authoritative; skipped collectors issue zero provider requests.

## 11. Provider-specific cadence exceptions

There are none. Existing Google quotas, Schoology `429`/`Retry-After` handling, and Blackboard conditional GET support allow the common ten-minute cadence. Blackboard `X-PUBLISHED-TTL:PT4H` remains a freshness/cache hint, not a hard polling minimum. Existing clients, conditional-request plumbing, retry gates, breaker logic, semantic ingestion, and tests were reused; no new protocol client or dependency was introduced.

## 12. Final Worker deployment/version

- Candidate: `a260ada731cde323d03bf455f1726da78ac5b6b1`
- Worker version: `3c67bea3-b65b-4e0c-98ad-8ab89ad3f3e5`
- Deployment record: `7462c388-c05e-40a5-84f2-eb209fb888d5`
- Deployed: `2026-08-30T02:44:03.394Z`
- Traffic: `100%`
- Tag: `final-integration-a260ada`
- Cron: `*/10 * * * *`

Wrangler reconfirmed this exact version at 100% after certification.

## 13. Final authority architecture

External providers feed Cloudflare-owned background collectors; Cloudflare normalizes into canonical Durable Object SQLite; normal MCP reads use SQLite only. Production diagnostics report `SQLITE_PRIMARY`, no automatic Google fallback, and zero synchronous Google, Apps Script, Schoology, or Blackboard calls in healthy `get_context`. Google is downstream-only through the converged outbox. Legacy mirror is an operator-only tombstone; cold recovery remains operator-gated; placement remains `gcp:us-east4`; Canvas is dormant.

## 14. Three consecutive natural Cron-slot results

After legacy-trigger retirement, three consecutive natural slots completed on Worker `3c67bea3-b65b-4e0c-98ad-8ab89ad3f3e5`:

| Slot execution | HOME | SCHOOL | Blackboard | Schoology | Canvas | Cron wall time |
|---|---:|---:|---:|---:|---:|---:|
| `2026-08-30T03:21Z` | 3 | 1 | 1 | 1 | 0 | 6,001 ms |
| `2026-08-30T03:31Z` | 3 | 1 | 1 | 1 | 0 | 6,785 ms |
| `2026-08-30T03:41Z` | 3 | 1 | 1 | 1 | 0 | 7,520 ms |

Every invocation completed `outcome=ok`; there were no exceptions, duplicate same-slot ingestions, provider errors, or suspicious retry loops.

## 15. HOME results

All three HOME sources ran exactly once per slot. All nine ingestions were semantic no-change with `canonical_application_writes=0`, `actual_sql_rows_written=3`, and `accounting_rows_written=2`.

## 16. SCHOOL results

Version 5 served one authenticated read-only SCHOOL extraction per slot. All three were accepted and ingested with the `0/3/2` unchanged envelope. No `syncSccLiteBridge`, SchoolSourceCache write, legacy health/cache write, legacy mirror, or second provider read appeared in the normal Worker traces.

## 17. Schoology results

Schoology ran exactly once per slot with the `0/3/2` unchanged envelope. No natural `429`, provider failure, duplicate request, or `Retry-After` suppression occurred.

## 18. Blackboard results

Blackboard refreshed naturally in all three post-retirement slots and produced the `0/3/2` unchanged envelope. There was no `429`, provider failure, or rejection. This proves the old pre-deploy PT4H staleness was source freshness, not structural corruption, and that the new cadence successfully preserves last-known-good canonical data while refreshing it.

## 19. Canvas state

Canvas remained disabled and made zero calls in every observed slot.

## 20. Write-amplification measurements

The three slots contained 18 collector ingestions. Every ingestion changed zero canonical application rows and wrote only three SQL rows plus two accounting rows. Collector breaker usage rose by exactly 30 rows per slot: `3400→3430`, `3440→3470`, and `3470→3500`. The intervening `3430→3440` was explicitly labeled `auth_state_alarm_cleanup`, not collector activity. No severe amplification or unchanged-content rewrite recurred.

## 21. Breaker state and usage

The profile remained `PAID_MIGRATION` and the state remained valid `NORMAL`. The final diagnostic read reported usage `3512`, far below the warning limit. The additional post-slot rows came from bounded OAuth/auth-state accounting used by the read-only certification client, not collector amplification. No alert transition occurred; diagnostics emitted no alert.

## 22. Canonical integrity and counts

The final read-only integrity audit returned `ok:true`:

- canonical/active WorkItems: `211/211`;
- WorkEvidence/active evidence: `434/249`;
- duplicate candidates/work/evidence: `0/0/0`;
- orphan ManualState/evidence: `0/0`;
- invalid course references: `0`;
- unlinked ICS events: `0`;
- active/resolved source conflicts: `0/2`;
- stale ICS integrity sources: `0`; and
- canonical SQLite reachable, schema version `6`, six migrations.

The diagnostic authority inventory also includes historical/noncanonical rows (`236` work items and `474` evidence rows); the structural integrity scope above contains the canonical counts.

## 23. MM #3 and MM #5

Both historical invariants are green with linked evidence and resolved reconciliation:

- MM #3: `2026-10-26T03:59:00.000Z`
- MM #5: `2026-12-02T04:59:00.000Z`

## 24. ManualState and legacy ManualDone

ManualState is `0`; legacy ManualDone is `16`. Both match their expected authority counts. No unexpected manual-state loss occurred.

## 25. Reconciliation and outbox state

Unresolved and critical unresolved reconciliation are `0`; resolved reconciliation is `183`; ambiguous identity and source disappearance are `0`. Authority generation and downstream Google generation are both `3`. Outbox pending/failed are `0/0`; it is converged, not stuck, with Google downstream-only. Natural slots queried the bounded outbox without drain errors.

## 26. Production `diagnose_system` result

The exposed production tool returned structured output in `222 ms`; its bounded SQLite portion was `26 ms`. Overall status was `DEGRADED`, with `action_required:false`. Reasons were stale-degraded HOME, SCHOOL, and Blackboard source-health records. This is a source-health observability caveat: the diagnostic collector subsection still reads legacy source-health timestamps, while the final integrity audit reports no stale ICS sources and live logs prove successful natural execution of every enabled source at `03:21`, `03:31`, and `03:41Z`. Canonical integrity, authority, outbox, reconciliation, breaker, scheduler ownership, and read path were green. The tool performed no provider refresh, outbox drain, migration, alarm mutation, or alert emission and exposed no secrets.

## 27. Performance samples

Three bounded normal `get_context` samples succeeded without partial output: end-to-end `166/331/375 ms` (median `331 ms`) and Worker/SQLite `25/30/36 ms` (median `30 ms`). Provider and Apps Script stages were all `0 ms`. The client median is above the prior `~149 ms`, while the storage/Worker median improved from `~52 ms`; the difference is network/client residual rather than a storage or provider-path regression. Diagnostic latency was `222 ms`, including `26 ms` SQLite time. Natural cron wall times were 6.001–7.520 seconds.

## 28. Parked branches and main remain untouched

The main and parked worktrees remained clean at their original commits: Phase 7 `16129c4`, alerts `65caf6d`, Phase 8A `dee90d8`, and diagnostics `7fc3c96`. No merge to main occurred, no checkpoint branch/worktree was modified or deleted, and Phase 8B was not started.

## 29. New soak baseline timestamp

The fresh final-integration soak baseline is established at `2026-08-30T03:41:32.825Z`, after trigger retirement, three consecutive natural slots, final structural integrity, diagnostics, and performance sampling.

## Final verdict

FINAL INTEGRATION DEPLOYED — NEW SOAK BASELINE ESTABLISHED
