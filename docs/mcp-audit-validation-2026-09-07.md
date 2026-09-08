# MCP audit validation — 2026-09-07 continuation

Starting HEAD: `9492ab2b9ce197c3177b1ccd5cd0307af8e08073`, branch `main`, fetched
`origin/main` matched. This continuation preserved and completed the existing
uncommitted audit work. No unrelated user files were discarded. See
[mcp-response-contract-v2.md](mcp-response-contract-v2.md) for the final contract,
policy, authority, history and deferred architecture decisions.

## Measurements

Same synthetic one-source fixture, 10 sequential in-memory MCP calls/tool. Diagnostic
fixture deliberately has unavailable SQLite; integrity fixture is healthy. Approximate
tokens are ceil(bytes/4), not a tokenizer. Timings are microbenchmarks, not production
latency or an optimization claim. Exactly one SQLite request/call before and after.

| Tool | Before bytes | After bytes | Before approx tokens | After approx tokens | Before median ms | After median ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| get_context | 7,774 | 3,570 | 1,944 | 893 | 0.407 | 0.595 |
| diagnose_system | 5,090 | 3,120 | 1,273 | 780 | 0.128 | 0.178 |
| check_integrity | 314 | 442 | 79 | 111 | 0.067 | 0.111 |

Tool definitions grew from **29,240 to 116,711 bytes** (0 → 19 output schemas). No total token/latency saving is claimed. Context/diagnostic response duplication and static semantics shrank; schema definitions and prominent evidence add size. A real production-sized comparison follows deployment qualification.

## Validation

`./verify.sh` passed: benchmark compatibility self-test; Apps Script pure/LMS and
Quick Capture suites; all three Apps Script syntax checks; **236 Node tests**, **130
Worker tests across 17 files**, **15 certification cases** (13 import/parsing and 2
source rotation); TypeScript; oxlint; Wrangler dry run. Later identity-tag handling
received focused diagnostics and TypeScript checks. SDK missing-source-map warnings
are non-fatal; test assertions were not weakened. New coverage includes real SQLite
MCP mutation chains, stale manual versions, every schema success/failure, optional
Stats coverage, first-source adoption, event overlap/timezones, missing provider
coverage, exact completion and >500 overlays.

No database migrations were introduced or edited. The production pre-change read-only
audit found HEALTHY diagnostics and `check_integrity.ok: true`. Production raw evidence
was held in private temporary files and was not committed. Deployed-version details
and post-deployment qualification are recorded after the guarded rollout.

## Production qualification and measured refinement

The first candidate stayed at zero traffic and exposed old internal context responses
without manual actionability fields. A focused rolling-version fix normalizes explicit
ACTIVE lifecycle without altering storage. Replacement version
`084e70fb-c9dc-4004-9248-87961ae3ac29` (code `30a7b40`) passed the authenticated
SCHOOL/private-document zero-traffic gate and was promoted. Production checks at
2026-09-08T02:18Z found 19 output schemas, clean integrity, HEALTHY diagnostics,
COMPLETE coverage, Stats OPTIONAL/NOT_CONFIGURED teacher source, 32 teacher rows,
26 selected events and one GENERAL todo. No SCHOOL task was ACTIVE at this check;
its lifecycle is user-owned, and test fixtures cover ACTIVE SCHOOL visibility.

The real v2 response measured 281,750 bytes (single read ~348 ms); the earlier live
legacy snapshot was 95,937 bytes at a different time. These are not identical snapshots
and no net size reduction relative to legacy is claimed. Breakdown proved excessive
planning/detail repetition. Compact planning cards reduced the *same v2 snapshot* to
229,835 bytes, saving 51,915 bytes (18.4%), while preserving full detailed evidence.
Synthetic final card measurement is 3,303 context bytes (~826 approximate tokens),
3,120 diagnostic bytes (~780), 442 integrity bytes (~111), and 113,211 tool-definition
bytes. One SQLite request/read remains. The real full response is still substantial.

Post-refinement tests: 238 Node cases and 130 Worker cases pass; type check and lint
pass. The final release identity and post-refinement production checks follow below.

A final diagnostic regression reproduced another LKG bug: `collector_state.result_json`
retains the last successful payload, so preferring its health hid a newer failed attempt.
Diagnostics now prefer source-health telemetry tied to the latest attempt and report
FAILED while retaining last_known_good_available. Focused diagnostic tests (26) and
Worker coverage/diagnostic tests (6) passed, along with TypeScript and lint.
