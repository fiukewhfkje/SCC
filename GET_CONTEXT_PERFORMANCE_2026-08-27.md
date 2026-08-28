# SCC Lite `get_context` performance and college retrieval

## Regression reconstruction

The representative pre-college implementation is `b98f7b8`. Its recorded production `get_context` median was 3.23 seconds before the targeted-write work and 3.25 seconds afterward, so that work did not materially change reads.

`c7937ab` is the first materially slower implementation. It added the college context to the ordinary Apps Script response, including a schema/header validation pass followed by separate reads of `LmsCourses`, `CourseSources`, `WorkItems`, `WorkEvidence`, `ManualState`, `Reconciliation`, and `_System`. It also added a separate Worker-to-Apps-Script `courses` request; Schoology waited for that request before starting. Later commits `28f7093`, `906a7ae`, and `d8c6aad` changed request authentication, ICS scoping/evidence, and reconciliation behavior, but did not add another comparable read-path stage. `906a7ae` increased stored evidence to the current 248 rows, but measured evidence-read and in-memory processing times show that row count is not the primary regression.

The instrumented pre-optimization production run (9 samples) measured:

| Stage | Median | p75 | p95 |
| --- | ---: | ---: | ---: |
| Client end-to-end | 7.17 s | 7.50 s | 8.50 s |
| Apps Script round trip | 7.11 s | 7.45 s | 8.44 s |
| Apps Script backend | 5.53 s | 6.26 s | 6.64 s |
| High-school context | 1.33 s | — | — |
| College context | 3.46 s | 4.62 s | 5.16 s |
| Redundant college schema pass | 2.17 s | 2.32 s | 2.92 s |
| Schoology | 504 ms | — | 556 ms |
| Separate course-config request | 2.28 s | — | 4.30 s |
| Response payload | 34,701 bytes | — | — |

The seven college table/system reads had median times totaling about 1.41 seconds. College merge/filter processing was 10 ms and integrity construction was 7 ms. Therefore the measured college regression was almost entirely Google Sheets RPC work: about 2.17 seconds of duplicate schema/header reads plus about 1.41 seconds of required table/system reads. The separate course-config request was parallel with the slower Apps Script request, so it was wasteful and delayed Schoology startup but was not normally the critical-path maximum. The difference between the historical one-off approximately 8.4-second observation and the 7.17-second instrumented median is production variance; it is not evidence of another persistent five-second computation.

## Changes

- Removed the duplicate `sccEnsureLmsWorkbook_` schema pass from the read-only hot path. Each table read still validates its own exact header and fails closed.
- Included enabled Schoology course configuration in the main context response, eliminating the normal second Apps Script HTTP request.
- Started production Schoology reads speculatively with the known fallback configuration. The result is reused only when the authoritative configuration matches; otherwise SCC Lite refetches the exact configured courses. No cache or stale result is introduced.
- Built the college evidence index once, filtered work once, and measured Apps Script, Worker merge, serialization, and payload stages.
- Kept the legacy high-school date window unchanged. If an active college course has no work in the requested range, its next three unfinished due items are returned with `selection_mode: NEAREST_UPCOMING`.
- Returned one authoritative evidence record for ordinary non-conflicting items, full evidence for conflicts, embedded manual state only for returned work, and only relevant unresolved reconciliation plus summary counts.

No Sheet schema or table architecture changed.

## Production result

The optimized production run used the same Aug 20–Sep 3 window and 9 measured samples, with no warm-up discarded:

| Stage | Median | p75 | p95 | Min | Max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Client end-to-end | 6.11 s | 7.07 s | 8.00 s | 4.07 s | 8.00 s |
| Worker total | 6.05 s | 7.01 s | 7.94 s | 4.01 s | 7.94 s |
| Apps Script round trip | 6.05 s | 7.01 s | 7.94 s | 4.01 s | 7.94 s |
| Apps Script backend | 3.89 s | 5.39 s | 6.43 s | 2.51 s | 6.43 s |
| Spreadsheet open | 210 ms | 300 ms | 1.63 s | 176 ms | 1.63 s |
| High-school context | 1.42 s | 1.69 s | 1.86 s | 932 ms | 1.86 s |
| College context | 2.10 s | 2.96 s | 3.32 s | 1.29 s | 3.32 s |
| College schema pass | 0 ms | 0 ms | 0 ms | 0 ms | 0 ms |
| Schoology | 464 ms | 495 ms | 575 ms | 449 ms | 575 ms |
| Separate course-config request | 0 ms | 0 ms | 0 ms | 0 ms | 0 ms |
| Worker merge/filter | 0 ms | 0 ms | 0 ms | 0 ms | 0 ms |
| Worker serialization | 0 ms | 0 ms | 0 ms | 0 ms | 0 ms |
| Response payload | 38,879 B | 38,881 B | 38,882 B | 38,878 B | 38,882 B |

The normal median improved by 1.06 seconds (14.8%) from the instrumented 7.17-second baseline and by 2.29 seconds (27.3%) from the earlier approximately 8.4-second observation. The response is slightly larger than the old 34,701-byte empty-college response because it now contains the three required Psychology fallback items. An explicit full-term request measured 113,582 bytes, so the ordinary response is about 66% smaller while no longer omitting Psychology.

The remaining latency is not required by the logical college data volume, but it is currently dominated by variable Google Apps Script/Sheets RPC latency for the seven normalized tables and system health. The college architecture does not require another multi-second schema pass, full-semester serialization, or sequential Worker I/O. Further improvement would require a proven way to batch cross-sheet reads or move compact read materialization outside the request path; that should be evaluated separately rather than changing the normalized source-of-truth model.

## Verification and production identifiers

- `./verify.sh`: passed benchmark self-test, focused Apps Script tests, LMS storage tests, Apps Script syntax checks, 59 Worker tests, typecheck, oxlint, and Wrangler dry-run.
- Production nearby context: three PSY 1100 items, all due `2026-09-07T03:59:00.000Z` (Sep 6 at 11:59 PM ET), all `NEAREST_UPCOMING`, each with one Blackboard ICS evidence record.
- Explicit conflict context: MM #3 retained PDF evidence `evidence:fc0c82b0` and ICS evidence `evidence:fa69a5a0`.
- Final integrity: `ok: true`, 63 canonical/active work items, 248 evidence rows (121 active), 0 ManualState, 0 unresolved reconciliation, 0 active source conflicts, 2 resolved source conflicts, 0 unlinked ICS events, 0 stale ICS sources, Blackboard ICS `OK`.
- Apps Script project: `HOME_APPS_SCRIPT_ID_PLACEHOLDER`.
- Apps Script deployment: `LEGACY_DEPLOYMENT_ID_PLACEHOLDER`, version 21.
- Worker: `scc-lite-mcp`, version `a7c8f61f-475e-44a3-9c67-9327a3de1f27`.
