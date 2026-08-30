# Import discovery/parsing certification regression suite

This opt-in suite freezes the desired behavior identified by the read-only import
certification. It intentionally tests behavior the current implementation does not yet
provide. It is separate from the normal green gate and must not be weakened merely to
make the checkpoint pass.

The fixtures are synthetic, minimized, course-agnostic representations of the real
structures inspected during certification. They contain no teacher names, real course
names, credentials, private feed URLs, or complete provider file IDs.

## Run it

From `mcp-worker`:

```sh
node --test tests/certification/source-rotation.certification.test.mjs
npx vitest run --config vitest.certification.config.ts
```

The first command freezes the reusable discovery/rotation rule exposed by the legacy
selection hook. The second uses mocked provider responses but the real HOME Google,
SCHOOL bridge, Schoology, course-plan, collector-ingestion, Durable Object SQLite,
integrity, and `phase4Context` code paths. Its F3 integration case invokes the real
`runConfiguredCollectors` routine entrypoint used by scheduled collection, backed by an
isolated configuration/ingestion binding and mocked Schoology materials plus SCHOOL bridge
responses. All persistence is isolated test state.

These commands are deliberately not part of `npm test`. A nonzero result is expected at
this checkpoint and means a desired behavior remains unimplemented.

## Fixture and finding map

| Case                               | Audit finding | Structural/provider behavior protected                                                                                                                                                           | Pipeline boundary                                                                                                      |
| ---------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Multi-tab Sheet                    | F2            | Enumerate every relevant tab, retain multiple semantic columns, apply academic-year rollover, and persist every expected dated unit                                                              | Mock Google APIs → HOME collector → collector ingestor → SQLite `source_context` → read model                          |
| Row-per-date Doc table             | F1            | Preserve cell roles, prevent neighboring-row contamination, provide stable identity/idempotence, and bound a one-row edit to one semantic row                                                    | Mock Docs API → HOME collector/classification → collector ingestor → SQLite → read model                               |
| Paired-row calendar grid           | F1            | Month context, repeated weekday headers, blank structure, date/content row pairing, cross-month boundaries, and named spill dates                                                                | Mock Docs API → HOME collector/classification → collector ingestor → SQLite → read model                               |
| Weekday-prefixed bridge rows       | F1            | Honor structured cells and anchors such as `Monday, 8/24`                                                                                                                                        | SCHOOL bridge payload parser → collector ingestor → SQLite → read model                                                |
| Weekly source rotation             | F3            | Select a newly published authoritative current/next weekly source without course-name branching                                                                                                  | Sanitized discovery candidates → generic legacy source selector                                                        |
| Routine weekly discovery/rotation  | F3            | Ignore an obsolete static pointer, discover old/new weekly materials generically, select and bridge-fetch only the newer source, retain one stable logical context set, and replay without churn | Mock Schoology materials + bridge → real `runConfiguredCollectors` → collector ingestor → isolated SQLite → read model |
| Schoology fidelity                 | F4            | Retain descriptions, availability, provider identity and due dates; represent uncollected submission truth as unknown                                                                            | Mock Schoology API → Schoology collector → collector ingestor → WorkItem/Evidence → Schoology read model               |
| Blackboard/course-plan aliases     | F5            | Merge mechanically unambiguous aliases into one WorkItem with independent Evidence, keep unrelated work separate, and detect an already-duplicated alias family                                  | Course-plan preview/commit + collector result → collector ingestor → SQLite → integrity/read model                     |
| Unsupported Google layout          | F1            | Treat unknown structure as `SOURCE_LAYOUT_UNSUPPORTED`, retain safe diagnostics, avoid bogus work/evidence, and keep an unrelated course usable                                                  | Mock Docs API → HOME collector → health/ingestion → SQLite → completeness/read model                                   |
| Synthetic certification visibility | F6            | Prevent explicitly synthetic evidence from appearing as ordinary assigned work                                                                                                                   | Isolated canonical fixture → SQLite read model                                                                         |
| Exact-date control                 | F1/F2         | Demonstrate that stable IDs and semantic no-change behavior remain green for a currently supported structured row                                                                                | Structured collector result → collector ingestor → SQLite → read model                                                 |

F1 covers the three demonstrated Google Doc parser failures and the broader requirement
that unsupported structures never become a healthy empty source. F2 covers the distinct
Sheet tab-completeness failure. F3–F6 map directly to the certification report.

## Required assertions

The suite asserts both intermediate and persisted behavior where applicable:

- source selection and generic layout classification;
- complete table/tab/row/cell consumption and correct date/content association;
- enough retained detail to answer plain-English questions without reopening the source;
- stable provider, source, item, evidence, and context identity;
- WorkItem/Evidence creation and merge-versus-separation behavior;
- read-model fidelity and machine-readable source completeness;
- semantic no-op on identical replay and bounded writes for a one-row change;
- no silent conversion of an unsupported or failed parse into “zero assignments.”

## Checkpoint expectation

At the unchanged certification implementation, only the exact-date stability control and
the Monday rotation control are expected to pass. The strict current/next rotation case
and the ten worker cases protecting F1, F2, F3, F4, F5, and F6 are expected to fail.
Their failure messages are the repair checklist; they must move to green through a
separately authorized implementation task, not by relaxing these assertions.

### Current results at commit time

| Test case                                      | Current result | Unchanged implementation behavior captured                                                                                                                                          |
| ---------------------------------------------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F3 selector control after the new week begins  | PASS           | The generic selector advances on Monday.                                                                                                                                            |
| Exact-date identity/idempotence control        | PASS           | One supported structured row reaches `source_context`; an identical replay has zero application writes.                                                                             |
| F3 current/next weekly selection before Monday | FAIL           | The already-published next authoritative source is not selected on the preceding weekend.                                                                                           |
| F3 routine weekly discovery/rotation           | FAIL           | `runConfiguredCollectors` makes no Schoology material request, sends the old configured file ID to the bridge, and persists the old week. Its identical replay is still idempotent. |
| F2 multi-tab Sheet                             | FAIL           | Only the unqualified first-tab range is read; later-tab content and academic-year rollover are absent.                                                                              |
| F1 row-per-date Doc                            | FAIL           | No structural classification is emitted and flattened rows contaminate a neighboring unit.                                                                                          |
| F1 paired-row calendar grid                    | FAIL           | No structural classification is emitted and no expected dated units reach SQLite.                                                                                                   |
| F1 weekday-prefixed bridge rows                | FAIL           | Structured anchors are ignored and no dated units reach SQLite.                                                                                                                     |
| F4 Schoology fidelity                          | FAIL           | Description and availability are dropped; the read model fabricates `NOT_COLLECTED` instead of explicit unknown/unavailable truth.                                                  |
| F5 alias merge                                 | FAIL           | Alias-equivalent observations become separate WorkItems with separate evidence sets.                                                                                                |
| F5 duplicate diagnostic                        | FAIL           | The mechanically equivalent alias pair is reported as zero duplicate candidates.                                                                                                    |
| F1 unsupported layout                          | FAIL           | The source is reported healthy/complete with no machine-readable unsupported-layout state.                                                                                          |
| F6 synthetic visibility                        | FAIL           | Explicitly synthetic evidence appears in ordinary workload context.                                                                                                                 |

The certification worker run is therefore 1/11 passing, and the discovery run is 1/2
passing. These failures are intentional at this checkpoint.

### Unrelated green-gate validation

- `node tests/scc_lite_pure_tests.js`: PASS.
- `node tests/scc_lms_tests.js`: PASS.
- `npm run type-check`: PASS.
- Normal Cloudflare Vitest configuration: 84/84 PASS. The certification config is not
  included.
- Existing top-level Node tests other than `phase4-boundary.test.mjs`: 129/129 PASS. The
  certification subdirectory is not included by the normal `tests/*.test.mjs` glob.

The aggregate `npm test` invocation currently reaches 130/131 top-level Node tests before
stopping on the pre-existing `Phase 8A healthy reads use only canonical SQLite` boundary
test. Its fixture hard-codes `target.today` as 2026-08-29 while `getProductionContext`
derives 2026-08-30 at this checkpoint, producing `SQLITE_CONTEXT_RANGE_MISMATCH`. The
certification task does not modify that unrelated test or production date behavior.
