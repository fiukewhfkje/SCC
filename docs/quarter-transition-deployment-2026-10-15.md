# Quarter transition deployment — October 15, 2026

PR #8 fixes Docs tab-boundary context and rejects partial malformed provider reads.
The follow-up removes the obsolete Google storage backend and its delivery, retry,
snapshot, comparator and health requirements. SQLite is the sole application authority.
HOME remains only an HTTP tombstone. SCHOOL retains only the reachable read-only
teacher-source functions, so Calc collection still feeds the Worker directly into SQLite.

The mistaken replacement-workbook repair was rolled back to HOME version 30, the
created workbook was deleted, and PR #9 was closed without merging.

Schema 20 drops only the retired delivery table and its operational checkpoints.
It preserves canonical completions, notes, equivalence, evidence, source history and
mutation receipts. The old adapter credentials are removed from the new deployment.
The SQL cleanup necessarily names the retired objects once so existing databases
can remove them. No shared Git history is rewritten.

Legacy storage-only tests are removed. Canonical context tests now seed SQLite rows
directly, retaining source ownership, freshness, manual authority, conflicts, evidence,
empty results and history coverage. Active source-rotation certification uses the
production TypeScript selector. The CLI contract verifier checks all 22 canonical tools
on both transports, OpenAPI, authorization and unchanged user state. The obsolete
operational-health assertion and mandatory client-export gate are removed.

Local validation passes: 430 Node tests, 218 Worker tests, 29 native Watch tests,
17 certifications, two Apps Script/provider test files and syntax checks, widget
contract, TypeScript, lint and deployment dry-run. Existing `_meta` lint warnings remain.
The removed cases cover retired storage implementations; canonical coverage remains.
The production authority snapshot is captured privately before promotion for an exact
after-deployment comparison.

Final deployment identity and live results will be recorded after promotion.
