# SCC Lite maintenance freeze

Audit performed September 14, 2026 (final live verification September 15 UTC). **No production runtime change or deployment. No unexplained reliability failures remain.** Only the live checker, its new unit tests, and this report changed; frozen reliability fixtures are byte-for-byte unchanged.

## Releases being frozen

- Equivalence remains independent of completion. Schema 17 records `direct_done` and `inherited_done`; unlink preserves direct claims and removes inherited claims. Ordinary undo retains equivalence while clearing completion. Unknown historical provenance is conservatively preserved. Same-mutation completion/linking, relinking, rollback and receipt replay remain covered.
- The preserved-DONE MCP response fix allows `unmark_done` to return `done: true` only with the required cleared-equivalence and preserved-direct identities. Repository-to-MCP and retry regressions protect this contract.
- GENERAL future todos expose PENDING until `activate_at`; activation and due time are independent. Normal planning hides pending work, while detailed/SQL retain it. Watch and Quick Capture do not infer scheduling semantics.

See [the functional release report](functional-pass-2026-09-14.md) for implementation details.

## What the 135 failures represented

The original checker reproduced **135 failures** on the stated production commit/version. Health, integrity, schemas and storage-count checks passed. Every mismatch was audited using the current selection rules and aggregate live results, without production ID/title exceptions.

| Old assertion and assumption | Count | Finding and corrected invariant |
| --- | ---: | --- |
| Full detailed projection must equal planning | 1 | Detailed contains broader evidence; production selects before factoring/compacting and adds selection metadata. Compare the entire expanded production response against the complete selected pipeline, with an additional lossless compaction roundtrip. |
| Every unfinished college row must appear | 95 | These rows lack verified Blackboard course membership. Exclusion is intentional, not completion. Require a bounded membership reason. |
| Every unfinished college row must appear | 2 | Future work outside selection, without an applicable manual/assessment/nearest-upcoming exception. Require the actual date/policy reason. |
| Every current/historical teacher row must appear | 29 | Outside nearby anchors, without latest-anchor, manual-note or reopen retention. Require that bounded reason. |
| Every teacher revision must appear | 8 | Superseded revisions. Require a higher-ranked (or deterministically later tied) revision with its actual facts still present. CURRENT outranks history. |
| **Total** | **135** | **135 stale checker assertions; 134 intentional row omissions plus one aggregate comparison. Zero SCC runtime defects found.** |

The checker still examines every original manual/college item and teacher/document row. Unknown omission reasons fail; selected teacher evidence is additionally mandatory. Raw text is reconstructed from factored columns/cells and compared with notes, identity, authority and anchor. Schemas, storage counts and completion-resurrection checks remain. Both explicit planning and ordinary `get_context` are now audited.

Replay uses production functions and is not, alone, independent proof of selection correctness. Separate bounded omission checks, frozen expected outcomes, and corruption tests supply that protection. The 16 new checker tests cover valid omission/supersession and failures caused by removing manual/todo/recent/late-window/explicit/upcoming work, nearby/manual/latest teacher anchors, raw text, notes, documents, coverage and completion facts. Losing the selected winner of tied revisions also fails.

## Contract coverage retained

Existing planning-selection, semantic, payload, completion, manual lifecycle, Worker and certification suites still verify:

- Canonical unfinished Schoology work survives age/cache rotation; far-future live assignments remain evidence. Past generic events use overlap, not overdue-assignment rules. College overdue work retains the 30-day and open-late-window exceptions.
- Required outages mean incomplete coverage; optional absent teacher documents may be healthy. Current authority outranks history, with nearby/latest teacher anchors and raw text/manual notes retained.
- Explicit DONE and user-confirmed completion suppress clear repeats; independent unfinished actions survive. Physical duplicate evidence and equivalence can persist. Natural-language equivalence remains model-owned.
- Detailed/history/SQL retain forensic evidence; omission does not imply completion. Inert tombstones remain valid forensic state.

## Validation

- `./verify.sh`: **336 Node tests, 170 Worker tests, 17 certifications (15 Worker + 2 source rotation), all passed**. Includes migration, rollback/retry/idempotency, provenance, pending-todo and MCP response regressions; benchmark self-test; Apps Script pure/LMS/Quick Capture tests and three syntax checks; typecheck; lint; Worker dry-run build.
- Frozen structural campaign: **1,080/1,080**, including **720 historical contexts**. Existing exact cell/identity assertions and selected-pipeline corpus tests remain unchanged.
- Stored semantic decisions: **52/52**. Stored semantic holdouts: **12/12, 8/8, 4/4, 16/16, 8/8**. Structural holdouts: **12, 8, 4, 16, 8, 8 cases**, all declared obligations preserved (**105 total**). These are regression replays, not a new blind model evaluation; the structural-only payload holdout has no saved model response file.
- Changed-file formatting, lint and `git diff --check`: passed. Repository-wide formatting still identifies **12 unchanged baseline files**, ten in the frozen corpus plus `collector-ingestion.worker.test.ts` and `planning-selection.test.mjs`. The existing `measure-mcp-interface.mjs` lint warning also remains. No unrelated formatting rewrite was made.

### Planning measurements

Same private snapshot, exact production Git baseline `1acd3de53a0f40ed8e52b31a179421503e1e0db0`, in-memory Node/SQLite, 15 measured repetitions; excludes provider/network/model latency:

| Range | Bytes before → after | Median ms before → after |
| --- | ---: | ---: |
| Default | 47,372 → 47,372 | 44.12 → 39.65 |
| Narrow | 36,575 → 36,575 | 40.35 → 41.42 |
| Calc | 36,602 → 36,602 | 44.01 → 45.44 |

Runtime sources are identical. Timing differences are measurement variation, not an optimization or a demonstrated runtime regression. Live payload sizes vary with current source state; they are not the fixed-snapshot benchmark.

## Final production and repository state

Final live check at **2026-09-15 03:25:24 UTC**: **PASS, zero failures**; all 135 old failures classified. Both planning entry forms match the selected contract and return **51,859 bytes** (detailed: **796,394 bytes**). All **16 tools** publish output schemas; **six live responses** validate. SQLite-to-detailed counts preserve **77 current rows and 3 documents**, with **25 historical rows** also inspected. Production is **HEALTHY**, integrity **OK**, planning coverage **COMPLETE**. No persistent Calc bridge defect was observed; no bridge changes were made.

Production remains commit **`1acd3de53a0f40ed8e52b31a179421503e1e0db0`**, Worker **`76c84e91-c2ef-4340-b582-2eb45fd71de6`**. The maintenance commit intentionally advances Git without deploying a new Worker. Live operations were reads only; this audit created no production test data. Audit-created temporary files/processes are removed before handoff, with local `main` and `origin/main` synchronized and the working tree clean.

Maintenance caveats are the unchanged formatting/lint debt and the stated limits of snapshot/model regression evidence. There is no outstanding known reliability-check failure or release blocker from this pass.
