# Full-System MCP Diagnostics Local Predeploy

Date: 2026-08-29

## Lineage and isolation

- Exact base commit: `dee90d8862fff629a9cbeedcf9b171a2d96b2de1`.
- Branch: `codex/scc-full-diagnostics`.
- Worktree: `/Users/developer/Documents/SCC-Lite-diagnostics`.
- Validated implementation commit: `99efc178038edb5ff244ca982966466ea4b0557c`.
- `16129c4953679539d0969a8fdbbdef17c950faa4` (Phase 7 qualification) is an ancestor.
- `65caf6d09331fcbb385113ac2a89ef60ff9e0c78` (write-budget alerts) is an ancestor.
- The new worktree was created directly from the requested Phase 8A pushed head. The Phase 7,
  Phase 8A, write-budget-alert, post-Phase-6, migration, source-feature, and `main` worktrees were
  not switched or modified.
- This branch is local implementation only. No Worker or Apps Script deployment, production
  request, provider refresh, production database operation, Cron/secret/profile change, Phase 8B
  work, or merge occurred.

## MCP surface

The single new MCP tool is `diagnose_system`. It requires SCC read scope, has an empty input object,
is annotated read-only/non-destructive/idempotent, and returns both JSON text for model visibility
and MCP `structuredContent`. The tool description explicitly states that it performs no repair,
provider refresh, health/counter write, alert emission, outbox drain, alarm change, migration, or
deployment.

The implementation follows the repository's existing `McpServer.registerTool` and Zod convention.
The current official [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)
implementation and examples were inspected for
`structuredContent`; the installed official SDK is reused directly. No new dependency, diagnostics
framework, protocol client, scheduler, persistence layer, or provider adapter was introduced.

## Diagnostic domains

One call returns these structured sections:

- `overall`: deterministic `HEALTHY`, `DEGRADED`, or `ACTION_REQUIRED`, generation time, concise
  summary/reasons, and action flag;
- `authority` and `integrity`: SQLite reachability, schema/migration information, canonical read and
  write authority, WorkItem/WorkEvidence/active-evidence counts, duplicate/orphan/invalid checks,
  reconciliation counts, source conflicts/staleness, ManualState/legacy ManualDone qualified counts,
  and the existing MM #3/MM #5 invariant results;
- `read_path`: SQLite-primary configuration, absence of automatic Google fallback, and absence of
  synchronous Google, Apps Script, Schoology, or Blackboard stages in the healthy path;
- `collectors`: HOME Google, SCHOOL Google bridge, Schoology, Blackboard ICS, and expected-dormant
  Canvas, including configuration, mode, per-source identity/name/type, health, attempts/successes,
  sanitized error, TTL/staleness, retry eligibility, semantic result, and last-known-good state;
- `school_bridge`: configuration/auth relay, `gcp:us-east4`, intentionally absent direct SCHOOL OAuth,
  last attempt/success/error, last-known-good availability, read-only bridge semantics, and explicit
  confirmation that no probe ran;
- `scheduler`: Worker Cron and ownership, legacy duplicate-owner detection, TTL gating, retries,
  alarm visibility, and suspicious retry-loop indication;
- `write_budget`: configured profile, UTC period type/current period, usage, reused profile thresholds,
  `NORMAL`/`WARNING`/`DEGRADED`/`HARD_STOP`, validation/rollover metadata, and safe recovery-endpoint
  configuration status;
- `alerts`: alert feature and event-id deduplication, structured-console transport, no external push,
  no SQLite-write dependency, and no test alert emission;
- `outbox`: authority/Google generations, pending/failed obligations, oldest age, retries, last
  success/attempt/error, convergence, stuck state, and downstream-only Google role;
- `reconciliation`: unresolved/resolved/critical, ambiguous identity, source disappearance, and oldest
  unresolved age;
- `auth`: safe HOME grant/encryption/scope metadata, Schoology configuration, SCHOOL bridge auth, and
  intentionally unused direct SCHOOL OAuth;
- `deployment`, `performance`, `write_amplification`, and `source_configuration`: safely available
  Worker/build/configuration metadata, bounded diagnostic latency, explicit missing telemetry,
  qualified `0 / 3 / 2` unchanged-write envelope, optional recurrence evidence, and source
  configuration distinctions.

Unavailable decorative or non-core metadata is returned as unknown and does not by itself degrade
healthy canonical state. If canonical SQLite is unavailable, the tool still returns a comprehensive
partial report with unknown subsystem states and an `ACTION_REQUIRED` core verdict.

## Deterministic verdict rules

`HEALTHY` requires reachable canonical SQLite, intact structural integrity and MM #3/MM #5,
qualified ManualState/ManualDone counts, a valid breaker below warning, no unresolved reconciliation,
converged downstream Google state, no stale/failing configured source evidence, no legacy authority or
scheduler resurrection, and no severe write amplification. Expected dormant Canvas, intentionally
absent optional sources, resolved historical conflicts, unavailable decorative telemetry, and
console-only alert delivery do not make the system unhealthy.

`DEGRADED` applies while canonical data remains readable/intact but a source is stale/failing, a
noncritical reconciliation item is open, a recent downstream obligation is pending, provider evidence
has a noncritical conflict/linkage issue, or the breaker is at `WARNING`/`DEGRADED`. A failing SCHOOL
bridge with last-known-good canonical data is degraded rather than canonical data loss.

`ACTION_REQUIRED` applies to canonical unavailability; structural duplicates/orphans/invalid
references; MM #3/MM #5 or qualified authority-count loss; invalid or `HARD_STOP` breaker state;
critical or ambiguous-identity reconciliation; an outbox obligation older than 24 hours; severe
unchanged-operation amplification (more than 10 application rows or at least 100 SQL rows when such
telemetry exists); enabled legacy fallback; or duplicate legacy scheduler ownership.

## Read-only and performance design

The Worker calls exactly two internal `GET` endpoints: the SQLite Durable Object diagnostic snapshot
and safe auth metadata. It does not use global/provider `fetch`. SQLite diagnostics use bounded
`SELECT`, indexed counts/min/max, the existing canonical integrity builder, the existing MM #3/MM #5
helper, and read-only alarm inspection. No benchmark or collector run occurs.

The existing write-budget `status()` is intentionally not used because it can roll an accounting
period and notify alert transport. `readOnlyStatus()` validates the stored row and computes pending
rollover metadata without writing or alerting. The Durable Object migration initializer is now lazy
for non-diagnostic operations; `/diagnostics` never calls it. A fresh unmigrated object returns a
read failure and creates no schema. Tests compare budget rows, application-table counts, outbox,
health, collector state, and alarm state before/after diagnostics and prove exact equality.

The diagnostic snapshot sanitizes collector results before leaving the Durable Object and excludes
items/provider metadata. The final serializer never includes grants, email, OAuth tokens, client or
consumer secrets, bridge/recovery/VAPID secrets, raw Blackboard URLs, raw feed URLs, or secret-bearing
configuration values. Error URLs and token-like fragments are redacted; a final serialized-output
guard rejects sensitive field names.

## Tests and validation

Focused diagnostics coverage includes every requested verdict and safety case: healthy; stale
noncritical source; structural integrity failure; warning/degraded/hard-stop/corrupt breaker;
recent/stuck outbox; critical reconciliation; resolved history; dormant Canvas; degraded SCHOOL with
last-known-good; no provider fetch; no mutation, alert, budget write, alarm, outbox, or migration;
write-amplification recurrence; legacy fallback; partial metadata; comprehensive canonical-failure
output; secret redaction; and MCP registration/structured output.

Exact local validation:

- Benchmark self-test: `1/1` PASS.
- Apps Script focused pure tests: PASS, `200` assertion calls.
- Apps Script LMS/storage tests: PASS, `140` assertion calls.
- Apps Script syntax checks: `2/2` files PASS.
- Node tests: `125/125` PASS, including `16/16` focused diagnostics tests.
- Workers/Vitest tests: `83/83` PASS across `9/9` files, including `2/2` read-only diagnostics tests.
- TypeScript: PASS.
- oxlint: PASS.
- Changed authored-file `oxfmt --check`: PASS for all six changed TypeScript/test files.
- Full-tree `oxfmt --check` continues to identify seven pre-existing, untouched baseline files
  (`package.json`, `src/lms.ts`, two existing tests, one existing fixture, `tsconfig.json`, and
  generated `worker-configuration.d.ts`); they were not rewritten as unrelated cleanup.
- Secret/config hygiene: PASS; no credential/private-key/token material added, cold recovery remains
  `false`, placement remains `gcp:us-east4`, breaker profile remains `PAID_MIGRATION`, and Cron remains
  `*/10 * * * *`.
- Wrangler dry-run: PASS; no deployment performed.
- `git diff --check`: PASS.
- `./verify.sh`: PASS.

## Intended ChatGPT-visible interpretation

- `HEALTHY`: “SCC is healthy. Canonical SQLite and its invariants are intact, Google downstream is
  converged, the breaker is normal, required evidence is current, and Canvas is expectedly dormant.”
- `DEGRADED`: “SCC canonical data is intact, but HOME Google is stale. Last-known-good evidence is
  still available, no fallback or repair ran, and the source/auth path needs attention.”
- `ACTION_REQUIRED`: “SCC needs operator action: the write-budget state is invalid (or canonical
  integrity/outbox safety failed). Diagnostics made no changes; use a separate authenticated repair
  workflow only after investigating the reported reason.”

## Handoff state

The validated implementation checkpoint is `99efc178038edb5ff244ca982966466ea4b0557c`.
The report-only commit containing this document is the final branch tip (a commit cannot embed its own
hash); the exact pushed tip is recorded in the task handoff. At handoff the branch is pushed to
`origin/codex/scc-full-diagnostics`, local and remote tips match, and the worktree is clean. No
production action occurred.

**FULL-SYSTEM MCP DIAGNOSTICS LOCAL PREDEPLOY: READY**
