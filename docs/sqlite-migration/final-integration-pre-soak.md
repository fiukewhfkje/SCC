# SCC Lite final-integration pre-soak report

This report records the final-integration candidate and the production preflight that stopped before Worker deployment. The stop was mandatory: the canonical integrity check returned `ok: false` because the Blackboard ICS source was stale. No clean final soak baseline was established, and Phase 8B was not started.

## 1. Exact base commit

The isolated work began at exactly `7fc3c96059413708fe972befc41d6b3364476882` (full-system diagnostics tip).

## 2. Branch and worktree

- Branch: `codex/scc-final-integration`
- Worktree: `/Users/developer/Documents/SCC-Lite-final-integration`
- The branch was created without switching or modifying the parked checkpoint worktrees.

## 3. Final code candidate commit

The validated code candidate is `f66cf2bbdf3a4db2b99d98cda1d2be5121dab5be` (`fix final collector integration`). It was pushed to `origin/codex/scc-final-integration`; the local and remote tips matched and the worktree was clean before this report-only follow-up.

## 4. Ancestry verification

`git merge-base --is-ancestor` succeeded for all required lineage checks:

- `16129c4953679539d0969a8fdbbdef17c950faa4` (Phase 7) is an ancestor of the exact base.
- `65caf6d09331fcbb385113ac2a89ef60ff9e0c78` (write-budget alerts) is an ancestor of the exact base.
- `dee90d8862fff629a9cbeedcf9b171a2d96b2de1` (Phase 8A) is an ancestor of the exact base.
- `7fc3c96059413708fe972befc41d6b3364476882` was the exact starting HEAD and is an ancestor of the candidate.

## 5. SCHOOL bridge audit and fixes

The complete `doPost` action path in `SCC_Lite_Bridge.gs` was traced. The candidate now authenticates first, rejects unsupported actions with `UNSUPPORTED_ACTION`, rejects unsupported contract versions with `UNSUPPORTED_CONTRACT_VERSION`, selects only the requested SCHOOL source, performs the minimum source read, and returns the structured payload. A narrow test hook was added so the pure Apps Script suite can exercise `doPost` without changing production behavior.

The `collect_source` branch does not fall through to `syncSccLiteBridge()`. Legacy sync behavior remains available only through its separate legacy path; it is not invoked by the new action.

## 6. Read-only `collect_source` proof

Focused pure Apps Script regressions prove that a valid authenticated `action=collect_source`, `contract_version=1` request succeeds and that invalid action/version/authentication inputs fail closed. Test spies prove that the contract path performs the requested source read while making zero calls to:

- `syncSccLiteBridge()`;
- SchoolSourceCache or SCC health/cache writers;
- the legacy SQLite mirror; or
- any canonical SQLite mutation from Apps Script.

The complete local gate passed: benchmark self-test; Apps Script focused/pure, LMS/storage, and syntax checks; 126 Node tests; 83 Vitest tests across 9 files; TypeScript; oxlint; changed-file formatting; secret/config hygiene; Wrangler dry-run; `git diff --check`; and `./verify.sh`.

Production contract certification is incomplete. Version 5 was published, but no post-publication SCHOOL `collect_source` execution occurred before the canonical-integrity stop. The most recent listed `doPost` execution predated the Version 5 publication time, so it was not misrepresented as proof.

## 7. Apps Script serving version

- Old immutable serving version: `4`
- New immutable serving version: `5`
- Version 5 publication: 2026-08-29 18:47 America/New_York

Version 5 was created from the exact tested bridge source in candidate `f66cf2bbdf3a4db2b99d98cda1d2be5121dab5be`. The existing deployment was updated in place. Because the post-Version-5 contract check did not complete, Worker deployment was not authorized.

## 8. Preserved Apps Script deployment ID

The deployment ID and URL were preserved; no replacement deployment was created:

`SCHOOL_BRIDGE_DEPLOYMENT_ID_PLACEHOLDER`

## 9. Legacy trigger disposition

The live SCHOOL Apps Script project showed two time-based `syncSccLiteBridge` triggers under the authorized SCHOOL account (`student@school.example`): one disabled trigger and one enabled/pending trigger, both displayed as “Owned by Me.” The enabled trigger had no recorded last run.

The enabled trigger was not deleted. Function name and ownership alone did not positively establish that it was safe to remove, and the integrity stop condition ended operational changes. It remains a blocking Phase 8A scheduler-retirement risk. Cloudflare therefore has not yet been certified as the sole routine scheduler owner.

## 10. Exact collector cadence semantics

The candidate uses one common `600`-second interval for every enabled collector: HOME Google, SCHOOL Google, Schoology, and Blackboard ICS. Eligibility is based on natural UTC slot identity, `floor(timestamp / 600 seconds)`, rather than `last_attempt + PT10M`.

An enabled collector may attempt once in each natural `:00`, `:10`, `:20`, `:30`, `:40`, or `:50` slot. A repeated invocation in the same slot is suppressed; the next natural slot is eligible even if the prior attempt occurred late. Retry-after, breaker suppression, and explicit disablement remain authoritative. A suppressed collector issues zero provider requests. Canvas remains disabled.

## 11. Provider-specific cadence exceptions

No hard provider constraint requiring a cadence slower than ten minutes was found, so the candidate has no provider-specific interval exception.

- [Google Sheets API quota documentation](https://developers.google.com/workspace/sheets/api/limits) specifies 300 read requests/minute/project and 60/minute/user/project; the bounded SCC Lite reads once per ten-minute slot are far below those quotas.
- [Google Docs API quota documentation](https://developers.google.com/workspace/docs/api/limits) specifies similarly minute-based read quotas, not a ten-minute minimum.
- [PowerSchool's Schoology system requirements](https://uc.powerschool-docs.com/en/schoology/latest/system-requirements) describe 50 API request credits replenished every five seconds and `429`/`Retry-After`; the candidate preserves retry-after suppression.
- Blackboard's `X-PUBLISHED-TTL:PT4H` is treated as a cache/download-frequency hint, not a hard request prohibition, consistent with the [Microsoft iCalendar extension specification](https://learn.microsoft.com/en-us/openspecs/exchange_server_protocols/ms-oxcical/1fc7b244-ecd1-4d28-ac0c-2bb4df855a1f) and the scheduling guidance referenced by [RFC 7986](https://www.rfc-editor.org/info/rfc7986). Existing conditional GET using ETag/Last-Modified and HTTP 304 remains in place.

The implementation reused the existing collector orchestrator, retry-after gates, breaker logic, conditional-request plumbing, semantic ingestion, and test harness. No new dependency or custom protocol client was needed. Current official provider documentation was checked instead of rebuilding solved provider infrastructure.

## 12. Final Worker deployment/version

The final candidate Worker was **not deployed**. Production remains on Worker deployment `53634d44-a4c9-48ec-bc86-0901e1fdd4c0`, deployed at `2026-08-29T19:41:02.936331Z` with 100% traffic. Cron remains `*/10 * * * *`.

Stopping before Worker deployment was required by the failed canonical-integrity preflight. The production Worker therefore still has its pre-candidate collector gates.

## 13. Final authority architecture

The local candidate preserves the intended architecture: external providers to Cloudflare-owned collectors, normalization into canonical Durable Object SQLite, and normal SCC MCP reads from SQLite only. Phase 8A tests verify no automatic Google authority fallback and no synchronous provider call in healthy `get_context`; alerts, read-only `diagnose_system`, cold operator-gated recovery, and dormant Canvas remain intact.

Production has not been certified in that final state because the Worker was not deployed and the ambiguous Apps Script trigger was not retired. Version 5 repairs the SCHOOL bridge, but end-to-end production still uses the old Worker until the blockers are resolved.

## 14. Three consecutive natural Cron-slot results

Not performed. Certification stopped during preflight before Worker deployment, so there are no three consecutive natural slots from the candidate and no soak claim.

One natural `2026-08-29T22:50Z` slot was observed on the old Worker only. It is retained as preflight evidence, not candidate certification.

## 15. HOME results

In the observed old-Worker `22:50Z` slot, three HOME Google sources completed successfully. Each reported `semantic_changes=0`, `actual_sql_rows_written=3`, and `accounting_rows=2`. This was bounded unchanged behavior, but it does not certify the new slot scheduler over three cycles.

## 16. SCHOOL results

No SCHOOL request occurred after Version 5 publication and before the stop. The old Worker's hour-based gate skipped SCHOOL in the observed slot. Consequently, authentication, structured response acceptance, Cloudflare normalization/ingestion, and absence of live legacy side effects remain locally proven but not production-certified.

## 17. Schoology results

Schoology did not run in the single captured old-Worker slot because the old production cadence gate remained in effect. There was no naturally occurring `429`/`Retry-After` to record. The candidate's once-per-natural-slot and retry-after behavior passed local tests only.

## 18. Blackboard results

Blackboard did not run in the captured old-Worker slot. The preflight integrity result identified `src:college:psy1100:au26:blackboard-ics` as stale; its last attempt/success was `2026-08-29T14:21:09.830Z`. This stale source is the canonical-integrity blocker. Conditional GET/304 cheap behavior remains covered by local tests but was not newly production-certified.

## 19. Canvas state

Canvas remains explicitly disabled in the candidate and made zero observed calls. Local scheduler coverage verifies it never runs.

## 20. Write-amplification measurements

The only natural production measurement, from the old Worker HOME collectors at `22:50Z`, was zero canonical application rewrites, three SQL rows, and two accounting rows per unchanged source. No severe amplification was observed. Local tests also preserve zero canonical application rewrites for semantic no-change and cheap Blackboard 304 handling.

There is no three-cycle candidate measurement because deployment was stopped.

## 21. Breaker state and usage

The production breaker profile remained `PAID_MIGRATION`; it was not changed. The observed state was `NORMAL`, and usage advanced in bounded increments from 2665 to 2680 during the old-Worker HOME activity. No unexpected alert transition was observed. The breaker itself did not cause the stop.

## 22. Canonical integrity and counts

Read-only production integrity returned:

- `ok: false`;
- canonical WorkItems: `211`;
- active WorkItems: `211`;
- WorkEvidence: `434`;
- active evidence: `249`;
- duplicate work/evidence: none;
- orphan ManualState/evidence: none;
- invalid course references: none;
- unlinked ICS evidence: none;
- unresolved reconciliation: `0`;
- active source conflicts: `0`;
- resolved conflicts: `2`; and
- stale ICS sources: `src:college:psy1100:au26:blackboard-ics`.

The stale Blackboard source made canonical integrity bad, activating the explicit `STOP before deployment` instruction. No refresh, repair, or broad production mutation was attempted to manufacture a pass.

## 23. MM #3 and MM #5

The combined lineage and full local gate preserve the MM #3/MM #5 invariants. The production preflight stopped before a fresh post-candidate diagnostic/invariant certification, so this report does not claim a new live certification. The previously qualified dates remain `2026-10-26T03:59:00.000Z` for MM #3 and `2026-12-02T04:59:00.000Z` for MM #5.

## 24. ManualState and legacy ManualDone

Read-only production context reported `0` ManualState rows and `16` legacy ManualDone rows. The models remain distinct, and local source-disappearance/manual-state regressions passed.

## 25. Reconciliation and outbox state

Unresolved reconciliation was `0`; active source conflicts were `0`, with `2` resolved conflicts. A fresh pending-outbox/generation snapshot was not completed before the mandatory stop, so outbox convergence, authority generation, and downstream Google generation are not newly certified here.

## 26. Production `diagnose_system` result

Not run. The candidate Worker exposing the final diagnostic/cadence combination was not deployed, and production diagnosis after a failed preflight would not establish the requested candidate baseline. Local tests prove `diagnose_system` is structured and read-only: it performs no provider refresh, migration, health mutation, breaker/accounting write, outbox drain, alert emission, or alarm mutation, and it retains redaction.

## 27. Performance samples

No candidate production performance sample was taken. A preflight `get_context` call on the old Worker included an approximately 8-second Apps Script round trip, which confirms the old production hot path rather than a valid comparison with the qualified Phase 7 medians (`~149 ms` end-to-end, `~52 ms` storage). It is not reported as candidate performance.

## 28. Parked branches and main

The parked checkpoint worktrees and `main` were not switched or modified by this task. All code and report changes were confined to `/Users/developer/Documents/SCC-Lite-final-integration` on `codex/scc-final-integration`. No merge to `main` occurred, no historical branch/worktree was deleted, and Phase 8B was not started.

## 29. New soak baseline timestamp

No soak baseline timestamp exists. The blocking preflight was recorded at `2026-08-29T22:53:40Z`; this is a stop timestamp, not a soak baseline.

## Final verdict

FINAL INTEGRATION BLOCKED — NO CLEAN SOAK BASELINE
