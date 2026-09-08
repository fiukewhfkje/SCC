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
