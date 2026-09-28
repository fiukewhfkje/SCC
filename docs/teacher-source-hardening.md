# Focused teacher-source hardening

The primary regression corpus is the four screenshots supplied on 2026-09-28,
transcribed in `mcp-worker/tests/fixtures/teacher-source/screenshots.json`:
Physics (6 dated rows), AP CSA (5), AP Calculus BC (5), AP Biology (10 cells).
The Biology crop's visible `Oct 1` rollover supplies month context; the configured
observation supplies the academic year. No missing screenshot text or hyperlink
URL is invented. The stray visible `8` in Biology is retained, not interpreted.

Validation follows collector adapters → canonical SQLite ingestion → the same
`phase4Context` projection used by `get_context`. Windows include September 28–29,
October 1–3 and October 9 alone. The entire source evidence is retained in every
window, including CSA's October 5 capstone and October 9 book requirement, Calculus
8 PM deadlines, and Biology's extra-credit and notebook-check instructions.
Literal cells are checked independently against the transcription; dated rows and
calendar cells are checked for the expected dates and content relationships.

Additional regression cases cover unknown tables, moved/renamed columns, blank
continuations, abbreviated dates, inline date-cell instructions, mixed layouts,
ambiguous calendar row pairing, missing/divergent metadata, extraction limits,
resource hyperlinks, repeat-refresh convergence and incomplete-refresh retention.
These tests use local provider mocks and local Durable Objects, not production.

The existing source-document JSON envelope is reused. Additive `get_context`
semantics explain full-source scope, overlapping evidence, and date anchors versus
deadlines. No migration, canonical history redesign, retention change, work-item
creation or automated deadline interpretation is part of this change. Full literal
evidence increases payload size and creates one adoption revision on next refresh;
subsequent identical refreshes converge.

Bounds remain intentional. Unsupported/image-only material, formatting-only
meaning (e.g. a color legend), inaccessible linked-document contents and unsupported
source types are outside this text ingestion pass. Google Doc hyperlink labels and
HTTP(S) destinations are preserved, but destinations are not fetched. Existing
source-discovery title/range selection rules are unchanged; changing a weekly
source's naming convention may still require configuration/selection attention.
Yearless dates retain the existing academic-year convention.

This is local validation against screenshot transcriptions, not a live production
or model-behavior certification. A deployment and successful normal source refresh
are required before production `get_context` benefits from these changes.

## Validation result

`./verify.sh` passed after this change: benchmark self-test, legacy Apps Script and
Quick Capture checks, syntax checks, 410 Node tests, 215 Worker tests, 17 release
certification checks, TypeScript and deployment dry-run. Lint reported no errors
and one pre-existing `_meta` naming warning in `scripts/measure-mcp-interface.mjs`.
All 26 screenshot date units preserve their independently transcribed content and
literal cells. Source-document evidence is accessible in each tested window.
No production deployment, source refresh, migration or backfill was performed.

Because table evidence now uses existing document history, a real table change
can archive a full document snapshot in addition to changed dated rows. This is a
bounded increase in stored evidence, not a change to history identity or retention.
The recommendation is to freeze this focused text-ingestion implementation after
normal deployment and a successful source-refresh smoke check; source selection,
authorization and future provider availability remain operational concerns.
