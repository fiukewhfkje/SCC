# Broad schoolwork coverage hardening — 2026-08-25

## Root-cause diagnosis (recorded before the production change)

The backend already returned the evidence needed to avoid the reported omission. `SCC_Lite_Main.gs` reads each cached teacher-source row once, keeps its prose raw, filters only by requested anchor-date window, and returns `section_id`, course, date, source metadata, text, and freshness. The Worker filters those rows only to enabled configured sections. It does not rank source items behind Schoology assignments or filter them for homework labels or due dates. Schoology and Apps Script reads also run in parallel.

The failure remained possible at the downstream reasoning boundary:

- `get_context` described Schoology as “live formal ... facts” but teacher rows as “nearby dated raw teacher evidence.” It said teacher text should be interpreted, but never said that teacher rows are a first-class source of work or that Schoology is not the sole source.
- Neither the tool description nor the returned `semantics` object imposed coverage: a broad answer did not have to account for every distinct plausibly actionable item in every relevant course's teacher rows.
- The contract did not say that a missing due date or missing `HW`/“homework” label is not grounds for exclusion, or that ambiguity must be surfaced with a qualification.
- A dated source row can contain several actions. Exact duplicate extraction blocks are cheaply collapsed by `sccCombineDatedUnits_`, but repeated text inside one intentionally raw row is not parsed or deduplicated. The old contract did not require the model to split such a row into distinct actions and semantically deduplicate repeated mentions. In the Physics row, this made `1-D Kinematics Practice 1` easy to overlook beside the formally corroborated Student Survey.
- `ManualDone`, Schoology submission states, source health, and stale last-known-good evidence were present and behaved correctly, but the contract did not connect them to a final broad-query coverage check.

Therefore the reported Physics result was a downstream model-reasoning error that an under-specified semantic contract allowed. The data path was adequate; the contract was not. An architectural rewrite or brittle server-side NLP would add complexity without addressing the primary cause.

## Chosen fix and performance rationale

Harden the existing MCP tool description and the response's static machine-readable `semantics` contract. Require all-course teacher-source coverage, splitting multi-action rows, semantic deduplication, uncertainty labels, correct time classification, and completion reconciliation. Keep teacher prose raw so ChatGPT can interpret it semantically.

This adds no Schoology request, Apps Script request, source read, discovery pass, cache read, parsing pass, model call, or sequential request stage. The only request-path cost is serializing a small static set of semantic fields already attached to the response.

## Baseline before the production change

- `./verify.sh`: PASS (44 Worker tests; Apps Script syntax/pure tests; TypeScript; lint; Wrangler dry-run).
- Live `./benchmark --samples 7`: unavailable because neither `SCC_MCP_LOGIN_SECRET` nor `SCC_BENCHMARK_TOKEN` is configured in this workspace.
- Equivalent mocked `getProductionContext` hot-path microbenchmark: 1,000 sequential iterations, one configured Physics course, in-memory mocked Apps Script/Schoology responses, same 2026-08-18 through 2026-09-01 window. Median 0.147 ms; p95 0.357 ms; mean 0.206 ms. This measures Worker aggregation/contract construction and serialization inputs, not real network latency.

## Final performance result

The identical 1,000-iteration mocked production-path benchmark after the change measured median 0.136 ms, p95 0.301 ms, and mean 0.190 ms. The small decrease is ordinary run-to-run noise; there is no measurable processing regression. On the representative fixture, the static semantics expanded the JSON payload from 1,269 to 2,021 bytes. A 100,000-iteration serialization comparison measured 0.000550 ms before versus 0.000636 ms after per response, a roughly 0.000086 ms (0.086 microsecond) increase. No new processing timing stage was introduced.

The fixture test asserts the same five upstream calls. Live before/after production measurements were subsequently collected through the existing authenticated SCC Lite connection; see the deployment continuation below.

## Benchmark authentication continuation — 2026-08-26

Historical shell evidence shows that production benchmarks were enabled by `read -s` followed by `export SCC_MCP_LOGIN_SECRET`, then several benchmark runs in the same Terminal shell. The value was correctly absent from shell history. There was no shell-startup export, launchd variable, benchmark wrapper, `.env`/`.dev.vars` loader, Codex shell snapshot, or durable Codex configuration containing the value. The earlier autonomous behavior therefore lasted for the life of that exported shell environment; the old process no longer exists.

The established local credential store is `~/.scc-lite/credentials.json`, a user-owned mode-`0600` regular file. Before this continuation it held only `consumer_key` and `consumer_secret`, used for local Schoology developer access. The benchmark now optionally reads `mcp_login_secret` from that same store, with existing environment variables retaining precedence. No new credential file or authentication subsystem was introduced.

## Production deployment and live verification — 2026-08-26

The previous production version predated the semantic-contract change. The tested Worker was deployed through the existing Wrangler configuration as version `64d99692-06fc-44b0-8be8-edfb73e9e42f`. No production secret, OAuth configuration, Apps Script deployment, or source configuration was changed.

Equivalent 30-sample authenticated production runs used the same 2026-08-19 through 2026-09-02 window. All 60 calls succeeded without partial upstream results.

| Metric | Before median / p95 | After median / p95 |
| --- | --- | --- |
| Client end-to-end | 3,914 / 10,583 ms | 4,119 / 12,266 ms |
| Worker total | 3,433.5 / 10,212 ms | 3,561 / 11,695 ms |
| Schoology branch | 437 / 498 ms | 425 / 532 ms |
| Apps Script round trip | 3,389.5 / 10,212 ms | 3,314 / 5,109 ms |

The Worker median changed by 127.5 ms while the Schoology and Apps Script medians were slightly lower. Long-tail variation remained concentrated in the existing Apps Script/network path (including one post-deployment maximum of 19,472 ms), not in a new processing stage. The result does not indicate a practically meaningful semantic-contract regression.

The live response advertises all hardened semantic flags. Its AP Physics 1 row anchored on 2026-08-25 contains Constant Motion Lab, 1-D Kinematics Practice 1, Student Survey, and the repeated practice mention. Schoology separately returns Student Survey and Motion Man PhET, while ManualDone separately records their completion. Relative to the 2026-08-25 regression date, Motion Man PhET was upcoming/due the next day. The deployed contract therefore requires the distinct practice action to be accounted for even though it has no matching formal Schoology assignment, and it prevents completion evidence for other items from hiding it.

After the user added `mcp_login_secret` to the existing local credential store through a hidden prompt, the literal `./benchmark 30` workflow also completed: 30 successful calls, zero failures, and one graceful `course_config` partial caused by the existing 30-second Apps Script timeout. Its median/p95 values were 3,320/18,180 ms client end-to-end, 3,290/18,150 ms Worker, 428/481 ms Schoology, and 3,230/4,950 ms Apps Script. The isolated course-config timeout inflated the Worker tail; the medians and branch timings remained consistent with the before/after runs and do not indicate a semantic-contract regression. Future benchmark shells need no export because the benchmark automatically loads the existing mode-`0600` store after checking environment variables.

## Semantic-evaluation policy

Production never calls an LLM. Deterministic tests inspect the exact exported MCP description and a representative production response assembled from realistic fixtures. The development-only manual evaluation procedure is documented with those fixtures; an actual model may be used manually, but no paid or external model dependency is added to tests or production.
