# SCC semantic reliability corpus

This corpus separates deterministic evidence preservation from session-based language
interpretation. It does not contain or claim an automated model/API integration.

## Development

- `curated.json`: 25 structured projection cases (12 completion/identity, six manual
  SCHOOL/GENERAL lifecycle, five deadline, two canonical cache-retention cases).
- `generate.mjs`: 1,080 structural needle contexts, each with 31 rows and three cells.
  Dimensions: first/middle/last row and cell, five dates, named/numeric headers,
  whitespace variants, mixed actions/repeated completed text, and current/historical/
  reopened historical evidence. 720 cases carry historical authority. Assertions compare
  all 100,440 literal cells, all 33,480 row identities/authorities, and each needle.
- `semantic.json`: 52 questions: 14 intents × three phrasings on one shared agenda,
  plus ten distinct adversarial contexts. Expectations use IDs, facts, exclusions,
  ambiguity, optional allowances, and source incompleteness, not exact prose.

From `mcp-worker`:

```sh
node --experimental-strip-types --test tests/semantic-reliability.test.mjs
npx vitest run tests/semantic-reliability.worker.test.ts
node --experimental-strip-types scripts/export-semantic-reliability.mjs > /tmp/scc-prompts.json
node scripts/score-semantic-reliability.mjs tests/fixtures/reliability/astra-session-dev.json
```

The two tests are also included in `npm test` and the root `verify.sh` gate. The Worker
suite uses disposable SQLite and exercises old active rows, archived rows, 2,501 dated
rows, and 251 undated documents. The generated campaign starts at canonical-shaped
input, then invokes the actual detailed and compact projections; it is NOT 1,080 live
provider imports. Existing import certification covers the provider/storage boundary.

The exporter deliberately omits expected answers. A real evaluator supplies `selected`,
`ambiguous`, `completed`, and `coverage_incomplete`. Selection includes any surfaced
uncertain actions; `ambiguous` identifies that subset. `completed` answers direct status
questions, not an unsolicited list of finished work. For raw teacher actions without a
returned key, use the canonical `sourceTaskItemKey` identity or the stable document
context evidence ID. The scorer never generates selections from expected labels.

## Session evidence and holdouts

`astra-session-*.json` files are explicit decisions recorded by Astra in this Codex
session. Scoring them again checks stored decisions; it does not run Astra again.
The same agent authored the labels and evaluated the evidence, so this is not blind
independent evaluation. Casual paraphrases were evaluated in batches with fixed intent.
One development fixture identity was corrected from a legacy assignment key to the
canonical key actually returned by SCC before semantic scoring; no semantic label was
relaxed to obtain a pass.

- `holdout.json`: 12 fresh contexts, first run after initial development passed.
- `final-holdout.json`: eight new queries over four combined contexts, first run after
  the subsequent reprojection fix passed development.
- `document-holdout.json`: four new queries over one document context, first run after
  the document-cap/completion regressions were repaired. This was the final untouched
  supplement; it is intentionally reported separately, not called a broad blind trial.

No holdout failed or drove implementation tuning. Later fixes came from separate
regressions. All holdouts were rechecked against the final code. They are now frozen
regression evidence and are no longer untouched for future certifications.

```sh
node --experimental-strip-types scripts/check-reliability-holdout.mjs tests/fixtures/reliability/holdout.json
node scripts/score-semantic-reliability.mjs tests/fixtures/reliability/astra-session-holdout.json tests/fixtures/reliability/holdout.json
```

Use the corresponding `final-holdout` or `document-holdout` filenames for the other sets.
Both helpers accept the corpus path; the scorer takes the response file first.

A passing corpus proves its declared obligations. It does not prove arbitrary source
English, unlimited payload sizes, or deployed behavior. See the certification report in
`docs/reliability/2026-09-09-certification.md` for release blockers and measured scope.

## Continuation release qualification

The user requested continued bug discovery and release qualification after the initial
report. `release-holdout.json` adds 16 fresh questions across 11 contexts, including
multi-event instructions, repeated projection, aged paraphrased completion, undated
reopen, healthy optional Stats coverage, failed Calc coverage and real coursework using
synthetic/test-fixture vocabulary. The new
`tests/certification/semantic-release-holdout.certification.test.ts` adds two fresh real
SQLite holdouts for winter local-midnight deadlines and 25 supplementary instructions.
They first passed after the continuation development tests passed; no implementation
was tuned against them. The certification runner now expects 15 Worker + 2 rotation tests.

The live read-only checker reuses the existing benchmark MCP transport:

```sh
node --experimental-strip-types scripts/verify-live-reliability.mjs --expected-version VERSION --expected-commit COMMIT
```

It validates live MCP schemas, source health, integrity, exact release identity,
SQLite-to-response counts, active identities and detailed-to-compact source preservation.
It prints aggregate counts only. It never mutates production coursework or provider data.
