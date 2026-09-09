# Import discovery/parsing certification regression suite

This opt-in suite freezes the repaired import, discovery, parsing, and canonical
persistence behavior identified by the read-only import certification. The executable
suite is green; failures are regressions, not intentional checkpoint failures.

The fixtures are synthetic, minimized, course-agnostic representations of the source
shapes inspected during certification. They contain no teacher names, real course names,
credentials, private feed URLs, or complete provider file IDs.

## Run it

From `mcp-worker`:

```sh
node --test tests/certification/source-rotation.certification.test.mjs
npx vitest run --config vitest.certification.config.ts
```

Run both frozen suites, retain their individual output, and receive one combined result:

```sh
npm run certify
```

The first command protects generic current/next source selection. The second uses mocked
provider responses with the real HOME Google, SCHOOL bridge, Schoology, course-plan,
collector-ingestion, Durable Object SQLite, integrity, and `phase4Context` code paths.
Its routine-rotation case invokes the real scheduled collector entrypoint with isolated
configuration and storage. All persistence is disposable test state.

These commands remain separate from `npm test` so the expensive cross-boundary
certification is deliberate. Both commands must pass before a production deployment.

For a release that changes or redeploys the Worker, local tests are necessary but are not
the final deployment gate. After upload, run the permanent SCHOOL bridge gate against the
actual candidate version while production remains on the current version:

```sh
node --experimental-strip-types --test tests/school-bridge-auth.test.mjs
npx vitest run tests/school-bridge-auth.worker.test.ts
npm run deploy:pretraffic-school-guard -- \
  --candidate <candidate-version-uuid> \
  --current <production-version-uuid>
```

The first two commands protect fixed missing/mismatched-auth behavior, secret-safe
diagnostics, authenticated probe routing, last-known-good canonical preservation, and
deployment-gate logic. The final command is mandatory because secret binding state is
version-specific: it validates the real candidate's complete binding/config metadata,
attaches it at 0%, pins a probe request to that version, checks the executing version ID,
and proves live SCHOOL authentication. A nonzero result is a release blocker. Do not
promote, partially canary, or otherwise shift production traffic when candidate SCHOOL
authentication has not been proven.

## Fixture and finding map

| Case                           | Behavior protected                                                                          | Pipeline boundary                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Multi-tab Sheet                | Every relevant tab, semantic columns, academic-year rollover, and every dated unit          | Mock Google APIs → HOME collector → SQLite `source_context` → read model   |
| Row-per-date Doc               | Cell roles, literal headers, neighboring-row isolation, stable identity, and bounded change | Mock Docs API → classifier → collector ingestion → SQLite → read model     |
| Paired-row calendar            | Month context, repeated weekday headers, literal content, and cross-month dates             | Mock Docs API → classifier → collector ingestion → SQLite → read model     |
| Undated Doc paragraphs         | Outside-table order, no fake date/category, convergence, history, HOME/SCHOOL parity        | Mock Docs/bridge → classifier → document context/history → read model      |
| Weekday-prefixed bridge rows   | Structured cells and anchors such as `Monday, 8/24`                                         | SCHOOL bridge parser → collector ingestion → SQLite → read model           |
| Weekly rotation                | Newly published authoritative current/next source selection without course branching        | Sanitized discovery candidates → generic selector                          |
| Routine discovery/rotation     | Discovery, one selected bridge fetch, one stable context set, and replay convergence        | Mock Schoology + bridge → scheduled collector entrypoint → isolated SQLite |
| Schoology fidelity             | Descriptions, availability, provider identity, due dates, and explicit unknown truth        | Mock Schoology API → collector → WorkItem/Evidence → read model            |
| Blackboard/course-plan aliases | Safe alias merging, separate evidence, unrelated-work separation, and duplicate diagnostics | Course-plan + collector ingestion → SQLite → integrity/read model          |
| Unsupported Google layout      | Explicit parse failure, safe diagnostics, no bogus work, and healthy sibling isolation      | Mock Docs API → health/ingestion → SQLite completeness/read model          |
| Synthetic visibility           | Synthetic evidence never appears as ordinary assigned work                                  | Isolated canonical fixture → SQLite read model                             |
| Exact-date control             | Stable identity, deterministic fingerprints, and semantic no-change behavior                | Collector result → ingestion → SQLite read model                           |

## Canonical source structure

Teacher-source text remains in `source_context.context_text`. Optional literal source
structure is stored alongside it in `source_context.structure_json` and archived in
`source_context_history.structure_json`. Supported generic values are:

- `{}` when structure is unavailable;
- `TABLE_ROW` with ordered cells, optional literal headers, and literal cell text;
- `CALENDAR_CELL` for the existing paired-row calendar extraction;
- `SOURCE_ITEMS` for multiple structured items contributing to one canonical date.

Non-empty undated paragraphs and list items outside tables use the separate source-level
`source_document_context` record and `source_document_context_history`. Its generic
structure is `PARAGRAPHS`, an ordered array of `{index,text}` values. It retains explicit
source and section identity but has no context date and no backend semantic category.
Explicitly dated paragraphs remain on the dated path and are not duplicated. A month
heading actually consumed as a calendar anchor is likewise not duplicated, while
unrelated outside-table prose in that document remains source-level context.

Structure is deterministic and participates in semantic change and history behavior. A
pre-existing `{}` row may receive one bounded adoption update when structure is first
learned. The next equivalent collection must produce zero application writes and no new
history. Existing historical rows are not rewritten or assigned fabricated structure.

Physical source order is carried explicitly as numeric source-position paths rather than
derived from lexical item IDs. Mixed table and dated non-table content is composed;
prose already represented by a structured table row is not emitted twice. Header state is
scoped to each table, and malformed individual SCHOOL items cannot discard healthy
siblings or imply source disappearance.

The normal read path is collector/extractor → structural classifier → canonical SQLite
→ `get_context`. Dated rows are returned in `source_context`; current undated paragraphs
are returned in the bounded `source_document_context` branch with `context_scope: SOURCE`.
It never reconstructs structure from `collector_state.result_json`, and it adds no
synchronous Google or Apps Script read. Malformed dated structure falls back per row to
`{}`; malformed source-document structure becomes `null`. Both remain text-readable while
integrity and diagnostics report malformed current and historical canonical structure.

The backend preserves source facts only. Homework/classwork/test interpretation remains
the model's responsibility. `ManualTask` is independent user authority with separate
schema, tools, fast path, integrity rules, and response branch; source collection and
structure adoption cannot mutate it.

## Required assertions

The suites assert intermediate and persisted behavior where applicable:

- source selection and generic layout classification;
- complete table/tab/row/cell consumption and correct date/content association;
- literal headers and cells without semantic backend classification;
- stable provider, source, item, evidence, context, and structure identity;
- physical source ordering rather than lexical row-ID ordering;
- mixed table/prose preservation without duplicate canonical emission;
- undated paragraph order, no fabricated dates, HOME/SCHOOL parity, source-level read
  visibility, deterministic fingerprint/history, no-op replay, and bounded removal;
- WorkItem/Evidence creation and merge-versus-separation behavior;
- read-model fidelity and machine-readable source completeness;
- semantic no-op on identical replay and bounded writes for a real change;
- no silent conversion of unsupported, malformed, or failed parsing into healthy empty
  output.

## Current expectation

The source-rotation command contains two passing tests. The Worker certification contains
fifteen passing tests (thirteen import tests and two semantic release holdouts). Any nonzero exit is a release blocker and must be investigated;
assertions must not be relaxed merely to obtain a green checkpoint.
