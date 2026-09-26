# Backend reliability fixes — 2026-09-25

These changes address the read-only audit without replacing the architecture, changing source
refresh intervals, or adding provider calls to `get_context`. No database migration, data repair,
secret change or package upgrade is part of this change. Production rollout is recorded below.

## Correctness and failure handling

- Authorization-code and Google OAuth-flow consumption now rechecks and consumes stored state
  in a local storage transaction after write-budget accounting. External calls are outside the
  transaction. Sequential retries still avoid accounting; concurrent contenders cannot both
  consume the credential. A losing concurrent contender can still incur conservative budget
  accounting, as the reservation precedes its atomic recheck.
- Exact direct-capture retries validate their original payload and return the stored task before
  reserving writes. This works at the write-budget hard stop and does not recreate completed or
  deleted tasks. New captures and conflicting requests retain their checks.
- Read-only SQL permits `CASE … END`; standalone transactions and multi-statement queries are
  still rejected, and the existing persistent-write opcode validation remains in place.
- Blackboard and Schoology requests use 30-second per-request deadlines. Response decoding
  checks existing character limits incrementally, cancels oversized streams, and handles UTF-8
  characters split across chunks. Blackboard body failures produce incomplete provider health;
  failed downloads never turn into a successful empty snapshot.
- Unexpected collection/ingestion failure in one configured source returns an explicit failure
  and allows subsequent sources to run sequentially. Global write-budget failures still stop the
  run before further provider fetches. Errors are sanitized in logs. If ingestion
  itself fails, no attempt is made to force a health write through that failing storage boundary;
  the run result and log report the failure and prior stored health ages normally.
- Complete Blackboard events marked `STATUS:CANCELLED` retain cancellation metadata in the
  collector snapshot. Their provider evidence is inactivated through the existing withdrawal
  path, while canonical work IDs, independent authority, history, and manual state remain.
  Reappearance restores the same evidence/work identity. Cancelled observations do not appear
  in unverified account-event warnings. Incomplete cancellation tombstones and general recurrence
  support are outside this change; malformed feeds continue to fail closed.
- ICS local times verify the offset at the resolved instant. Repeated times select the first
  occurrence; nonexistent times use the pre-transition offset, following
  [RFC 5545 section 3.3.5](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.3.5).
  UTC and all-day dates keep their existing representation.

Atomic consumption follows the storage-transaction guidance in the
[Cloudflare storage documentation](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

## Efficiency

- Collector configuration selects scheduling metadata instead of transferring full cached
  `result_json` snapshots. Ingestion, context assembly, diagnostics, and SQL retain access to the
  stored snapshots; the cache-content regression test verifies this separately.
- Exact capture retries avoid the two budget-accounting writes.
- ICS duplicate detection uses a UID map and still rejects conflicting duplicates.
- Timezone formatters are reused in a bounded 16-entry cache; provider-controlled TZIDs cannot
  cause unbounded cache growth. Offset probes share the same formatter.

A local Node synthetic benchmark parsed 500 unique events using `America/New_York`, with one
warm-up and five measured iterations. Median time was 13.68 ms before and 5.67 ms after the
formatter/UID-map changes and DST fix. This is a parsing measurement, not a production latency
claim. Ordinary context queries gain no upstream requests or extra validation work.

## Regression coverage and validation

Added coverage for deliberately overlapping authorization/Google-flow requests (including real
Durable Object storage), capture replay at the budget hard stop, SQL CASE expressions alongside
mutation rejection, DST transitions and repeated/missing hours, streamed UTF-8 and body limits,
Blackboard body failures, per-source failure isolation, explicit cancellation, unchanged cancelled
feeds, and event reappearance with manual-state preservation.

The existing Schoology cache test now checks both the smaller configuration contract and the
full stored snapshot. Existing correctness assertions remain in place.

Run the repository validation gate with `./verify.sh`. It includes Apps Script tests/syntax,
Worker and Node tests, the unchanged 17-check certification gate, TypeScript, lint, and a Wrangler
build dry run. The final complete gate passed: 347 Node tests, 196 Worker tests, all 17 certification checks,
Apps Script tests/syntax, benchmark self-test, TypeScript, and the Worker dry-run build. Lint
completed with the pre-existing `_meta` naming warning in `scripts/measure-mcp-interface.mjs`.
The global-budget regression verifies that collection halts before fetching subsequent sources.
The implementation validation above preceded the separately authorized production rollout below.

## Deferred

Broad context-query pushdown, arbitrary SQL execution-cost controls, feed-sharing across
multiple courses, and general recurrence parsing need separate design or measurement. Historical
rows are not truncated or deleted. Existing deployment pre-traffic requirements still apply.

## Production rollout — 2026-09-26 UTC

Commit `7a186dc` was fast-forward merged and pushed to `main`. Worker version
`4d718321-ddc3-42ac-bdb9-3a75ba478a41` passed the required SCHOOL authentication and source-access
gate at 0% traffic, then was promoted to 100%. Previous production version:
`35be53b5-545e-4214-9f51-94a7c5617db6`.

Initial uploads were rejected by the configuration gate because they omitted the remote-only
`SCC_BUILD_COMMIT` binding; neither received traffic. The accepted candidate explicitly preserved
that baseline binding. Consequently, the legacy diagnostic `worker_git_commit` still reports its
prior configured value; use the verified Worker version ID and version tag `7a186dc` for this
release's identity. No secret values were changed.

Post-promotion live checks at approximately 00:48 UTC passed: OAuth authentication, `get_context`,
`SELECT CASE ... END` (proving the new Durable Object SQL validation is active), and
`check_integrity` (`ok: true`, zero unresolved reconciliation or duplicate candidates).
`diagnose_system` reported HEALTHY, schema 17, and the exact promoted version ID. All enabled
collectors reported HEALTHY. No manual academic data mutations were used for verification.
