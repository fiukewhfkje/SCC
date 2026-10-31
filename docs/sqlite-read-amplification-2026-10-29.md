# October 29 SQLite read incident

## Finding and confidence

**Confirmed code defect; very high confidence it caused the production spike.**
`equivalenceMember()` loaded every completion-provenance row, then called
`completionIdentities()` twice for every row inside its filter. Each identity
load executed two SQL queries: the Schoology collector JSON expansion and the
retained Schoology evidence/course join. Linking, inheritance checks, manual-task
projection, and receipt generation called the member helper repeatedly.

Consequently, member inspection cost approximately `2 * P * I` rows read, where
`P` is the provenance count and `I` is the cost of an identity load. Repeating
member inspection multiplied this by the affected group/receipt size. It was
database work hidden inside an apparently ordinary JavaScript filter.

`mark_done`, `unmark_done`, and `set_work_status` also reached this helper through
equivalence receipts and manual projection. Their inner mutation helpers separately
reloaded identities. Exact mutation-ID replay already returned after one indexed
receipt lookup and was not amplified. Repeating a link with a *new* mutation ID was
expensive even when the equivalence already existed.

Git blame traces the nested identity queries to `6022cbfc` (September 15), rather
than a newly introduced October 29 deployment.

## Production evidence, without production database access

Read-only Cloudflare GraphQL analytics were queried from the CLI with the existing
Wrangler OAuth credential. Namespace names came from the control-plane REST API;
deployment history came from `wrangler deployments list --json`. No SQL, Data
Studio, production diagnostics, collectors, or homework mutations were invoked.

For `scc-lite-mcp_SccDurableObject`:

| Observation | Cloudflare-reported value |
| --- | ---: |
| October 29 UTC total | 335,439 rows read |
| October 30 UTC before 01:49 (October 29 before 9:49 PM EDT) | 54,033 rows read |
| 01:48 UTC minute | 6,172 rows read; 1 invocation |
| **01:49 UTC minute (9:49 PM EDT)** | **21,337,738 rows read; 82 rows written; 4 invocations** |
| Five-minute bucket beginning 01:45 UTC | 21,343,910 rows read |
| Stored bytes throughout the incident hours | 12,480,512 |

The last listed production deployment was October 22, version
`d701fd46-6b0b-4fe0-8f98-c8fde7c9da42`. Storage grew only about 2% across the
preceding UTC day, and was flat through the spike. These observations support a
sudden expensive request over a traffic surge, deployment that day, or sudden
database-size explosion.

Cloudflare's [pricing documentation](https://developers.cloudflare.com/durable-objects/platform/pricing/)
specifies five million SQLite rows read daily on Free, resetting at 00:00 UTC
(8 PM EDT on these dates). Analytics reports more than that allowance here;
the timing/granularity of enforcement and accounting is not established by this
investigation. The invocation dataset's zero thrown errors does not contradict
application-level tool errors returned inside successful HTTP responses.

Minute-level analytics do not identify the four MCP operations. Attribution to
the two reported links is strongly corroborated by timing and reproduction,
but exact per-operation production reads and pre-incident table counts remain
unknown. Request-level logs would establish that final attribution.

## Local reproduction and before/after measurements

The same regression suite ran against baseline `0a01743` in a disposable Git
worktree and the fixed code. Both used the installed Cloudflare Vitest/workerd
SQLite runtime, the real schema, and `WriteBudgetGuard`. `remoteBindings: false`
kept all test storage local. No dependency or schema changes were needed.

The meter retains each SQL cursor and sums `rowsRead` **after consumption**,
including reads performed by writes and budget accounting. Queries are SQL
`exec()` calls. Setup, migrations, transport/authentication, and fixture assertions
are excluded. This uses [the runtime's actual cursor counters](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/),
not returned-row counts or SQL mocks. Elapsed times are single-run local wall
times, not production latency predictions or statistically repeated benchmarks.

Fixtures vary unrelated completed ledger/provenance records (`C`), retained
Schoology evidence rows (`E`), cached JSON events (`J`), and requested link members
(`G`). Each evidence row belongs to one canonical work. Linking a teacher/provider
pair also expands its canonical work, so `G=2` affects three representations.

### First link: independent scaling

| C / E / J / G | Queries before → after | Rows read before → after |
| --- | ---: | ---: |
| 20 / 100 / 100 / 2 | 995 → 62 | 139,545 → 597 |
| 100 / 100 / 100 / 2 | 4,195 → 62 | 622,025 → 837 |
| 300 / 100 / 100 / 2 | 12,195 → 62 | 1,828,225 → 1,437 |
| 100 / 300 / 100 / 2 | 4,195 → 62 | 1,447,225 → 1,637 |
| 100 / 100 / 300 / 2 | 4,195 → 62 | 1,034,425 → 1,037 |
| 100 / 100 / 100 / 4 | 7,665 → 82 | 1,140,621 → 855 |
| 300 / 1,000 / 300 / 2 | 12,195 → 62 | 13,954,025 → 5,237 |

### Operation sequence: C=300, E=1,000, J=300, G=2

| Operation | Queries before → after | Rows read before → after | Rows written, both | Local ms before → after |
| --- | ---: | ---: | ---: | ---: |
| First link | 12,195 → 62 | 13,954,025 → 5,237 | 36 | 7,812 → 59 |
| Exact receipt replay | 1 → 1 | 1 → 1 | 0 | 0 → 0 |
| Repeat link, new mutation ID | 7,321 → 40 | 8,375,195 → 5,243 | 5 | 4,640 → 31 |
| Second, distinct link | 12,314 → 61 | 14,092,127 → 5,255 | 33 | 7,923 → 54 |
| `mark_done` | 3,744 → 66 | 4,235,746 → 5,896 | 24 | 2,545 → 3 |
| `set_work_status(DONE)` | 3,731 → 53 | 4,235,739 → 5,889 | 11 | 2,661 → 4 |
| Ordinary undo | 3,744 → 66 | 4,235,750 → 5,900 | 22 | 2,539 → 3 |
| Clear equivalence | 3,725 → 47 | 4,235,732 → 5,882 | 9 | 2,676 → 3 |

All **56** measured operations across the seven fixture sizes preserved identical
rows-written counts. The first link uses about **2,664 times fewer reads**.
Both distinct links total **28,046,152 reads before / 10,492 after** in the large
fixture. Thus two links can easily consume the allowance without millions of
stored homework records. This is a measured synthetic result, not an assertion
that production contained exactly these records. The smaller 300/100/100 pair
totals 3,674,552 reads, demonstrating why production size and previous usage matter.

All per-operation results and selected production aggregates are retained in
[the benchmark JSON](completion-read-benchmarks-2026-10-29.json).

## Minimal fix and regression coverage

- Load provider identity data once per synchronous completion mutation, and pass
  it through the nested mutation helpers.
- Aggregate direct/inherited claims by canonical identity once per required
  provenance phase. Inheritance uses a pre-write snapshot; projection and receipts
  share a fresh post-write snapshot. Unrelated mutations load no completion snapshot.
- Reuse manual-task bootstrap provenance instead of rescanning for each task.
- Keep snapshots local to the mutation; later collector rotation and later
  completion writes remain visible. Keep existing bounded title lookups.

There are no schema migrations, index changes, dependencies, billing changes,
new production writes, or changes to tool schemas, homework interpretation,
completion rules, or MCP v4 consumer behavior.

The new tests enforce at most one Schoology identity scan per mutation, bounded
provenance/query/read/write counts as each fixture dimension grows, zero-write
receipt replay, direct versus inherited receipts, undo, canonical projection,
manual DONE bootstrap, canonicalized provider-claim aggregation, and identity
refresh after cache rotation. All seven performance cases failed on baseline
because of thousands of identity loads, and pass with the fix. Existing suites
cover independent direct completion on unlink, repeated correction, metadata
isolation, group merging, atomic rollback, provider aliases, and idempotency.

`./verify.sh` passed: benchmark self-test; 2 Apps Script suites; 435 Worker Node
tests; 221 Durable Object tests; frozen certification (15 Worker + 2 rotation);
TypeScript; lint; and Wrangler deployment dry run. Lint retains existing
underscore-naming warnings. Live provider availability is not established by
these local tests.

A subsequent focused regression also verifies the requested syllabus-rewrite
workflow: an old completion identity remains usable after its current teacher row
is absent; a differently worded replacement can be explicitly linked, inherit DONE,
be undone/recompleted, and safely unlinked while preserving direct completion and
both original titles. The existing MCP tools accept teacher `source_task` references
for this purpose. Semantic equivalence remains model-owned; similarity alone never
silently merges assignments. Current collected source text is available in context;
full retained snapshots and history can be inspected through bounded read-only SQL
when the user requests that inspection.

Reproduce fixed measurements:

```sh
cd mcp-worker
npm run test:worker -- tests/completion-read-amplification.worker.test.ts \
  --reporter=verbose --disableConsoleIntercept
```

For baseline comparison, create a detached worktree at `0a01743`, supply the same
locked dependencies, copy only the new benchmark test into it, and run the same
command. Failing the read-budget assertions is expected on baseline; do not
disable those assertions in the committed suite.

## Alternative paths and remaining limits

- **Collectors:** cron remains every ten minutes, with per-source eligibility
  checks and explicit provider retry delays. Unchanged Google/Schoology results
  skip application ingestion. Blackboard intentionally re-evaluates cached scope
  even on unchanged results. Normal ingestion uses indexed source/item and
  work/evidence lookups. New observations can repeatedly scan a course's active
  works for matching, and scope resolution scans courses per observation. Large
  imports could therefore amplify reads independently; no import burst or
  database growth was observed at this incident's spike. Collector behavior was
  not changed in this narrowly scoped fix.
- **Planning/polling:** planning's 21-query read assembly remains unchanged and
  counts consumed cursor reads correctly. At the reported 6,070 rows per context,
  roughly 824 context requests could exhaust five million reads. This is arithmetic,
  not measured incident traffic. Four namespace invocations in the spike minute
  argue against a high-volume polling storm. Deployment verification polling is
  a bounded operator script, not an autonomous production loop.
- **Other completion scans:** evidence, legacy state, and provenance still have
  intentional linear scans for compatibility. Each canonical-work status helper
  scans matching transition history; a group can repeat that work for up to 20
  canonical works. Work/manual/ledger title lookups use primary keys; the fallback evidence-title query can scan evidence once per affected member. All are bounded by group size. Link
  expansion has an in-memory quadratic evidence comparison; the 1,000-evidence
  fixed link took 59 ms locally. These remaining costs do not contain the removed
  per-provenance nested database identity reload. Huge datasets or high request
  volume can still consume quota; this fix does not promise unlimited free usage.
- `WRITE_BUDGET_PROFILE=PAID_MIGRATION` is an existing application **write** budget,
  not the Cloudflare account's billing plan or a read-quota guard. It was preserved.

## Safe recovery and release

The fix is code-only. Existing successful links and completion states need no
repair, replay, migration, deletion, or restoration. An exhausted read allowance
does not establish data corruption. Do not retry homework writes merely to test
recovery; check actual user intent/state before retrying a previously failed action.

1. Merge the validated PR. Upload the merged commit as a version, preserving
   bindings/secrets and setting `SCC_BUILD_COMMIT`; an upload alone shifts no traffic.
2. The exhausted quota day ends **October 30 at 8 PM EDT (October 31 00:00 UTC)**.
   Until access is permitted, avoid SQL/Data Studio, bulk diagnostics, forced
   refreshes, and repeated mutation attempts. Control-plane analytics remain safe.
3. The usual release uses the SCHOOL pre-traffic gate at 0%, then consumer-contract
   verification and two fresh scheduled slots. Its source probe needs canonical
   SQLite configuration. For this incident the user explicitly requested an
   expedited merge/deploy without the refresh wait or other live release delays.
   Promote the locally validated code only after comparing candidate versus current
   bindings, secret-binding presence/types, namespace IDs, runtime, handlers and
   placement through the control plane. Do not change cron, migrations, or data.
4. Record live SCHOOL source access, SQLite consumer-contract checks and fresh
   scheduled refreshes as **deferred**, not passed. Once quota permits access,
   verify the contract and ordinary collector recovery. Standard deployment
   commands remain in [the Worker README](../mcp-worker/README.md#deploy-and-connect).
5. Compare one normal planning request and a genuinely needed future mutation
   with usage analytics. Do not manufacture completion changes in production.
   Keep the prior Worker version for code rollback; rollback does not require
   reverting homework data and would reintroduce the old read bug.

Exact release status and version IDs belong in the release record; uploading a
candidate is not proof that production traffic was promoted or quota recovered.

## October 30 follow-up: alert window and live recovery

The follow-up email screenshot names reset time `2026-10-31 00:00:00 UTC`, which
is **October 30 at 8 PM EDT**. That is the same exhausted quota window described
above, not evidence of another quota day being exhausted after the fix.

Control-plane analytics checked through `2026-10-31 00:22 UTC` show:

- October 30 UTC: 21,394,046 SCC SQLite reads in total; the only large spike is
  the original 21,337,738 reads at 01:49 UTC, before the 02:18 deployment.
- No further SCC SQLite reads were reported between the deployment and reset;
  the exhausted allowance continued to block database access for that window.
- October 31 UTC, before verification: 5,502 SCC SQLite reads, with no new spike.
- The deployed fix remains version `58b63c51-dbad-41a7-bfd7-2153b7a30223`, commit
  `3a91c76`; both its PR and main-branch GitHub CI runs finished successfully.

At `2026-10-31 00:22:52 UTC`, live read-only checks confirmed reachable SQLite,
clean integrity, overall HEALTHY, COMPLETE planning coverage, and all six enabled
source collectors healthy with fresh observations around 00:21 UTC. A planning
request used **21 queries / 6,139 rows read / zero rows written**. There is no
evidence of a new read-amplification incident. The screenshot alone does not
establish the email's sending/delivery time or notification scheduling policy.

The previously deferred full consumer-contract verification did expose a
**separate real compatibility bug**: linked teacher planning tasks include
`equivalence_group_id` and `equivalent_to`, but their detailed-response schema did
not declare those fields. Strict MCP clients rejected otherwise valid detailed
context after equivalence linking. This is not the cause of the quota alert.

The narrow correction declares those two existing optional identity fields in
the shared planning-task schema and advances the contract patch version to 4.0.5.
It changes no SQL, mutations, source evidence, completion state or read/write cost.
The SDK-backed SQLite regression now links reworded teacher rows, reads detailed
context, completes and undoes the group, and reads it again. It reproduced the
live schema rejection before the fix. The captured live response also fails the
old strict JSON output schema and passes the corrected schema, without copying
production academic content into repository fixtures.

The full local verifier passed after this correction: 2 Apps Script suites,
435 Node tests, 222 Durable Object tests, all 17 certification cases, TypeScript,
lint (existing naming warnings), and the deployment bundle dry run. Live release
verification and the deployed version are recorded on the follow-up PR.
