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

## Production verification

PR #10 merged as `68af14f7a1a42a172915af39abe750bd60a1f44c` after Linux
repository verification and macOS Watch delivery checks passed. Its tree matches
tested build `71418afe2d6e928182e66d79fd65a09cadd4a08c` exactly.

Worker version `661838dc-24f1-490b-b9be-59ea56a66967` serves 100% of traffic,
with contract revision 4.0.3, unchanged `gcp:us-east4` placement and neither retired
storage credential. Source bytes match the validated upload. The SCHOOL pretraffic
gate, MCP/OpenAPI contract verifier and agent HTTPS/MCP smoke passed before promotion.
The raw contract verifier and live reliability audit passed again in production:
22 tools with output schemas, all six response schema checks, clean integrity,
COMPLETE coverage, matching planning projections and zero audit failures.

HOME deployment version 32 is the HTTP tombstone. The school owner deployed version
10 on the existing SCHOOL deployment ID; authenticated probes then verified the
production reader and configured source access. The SCHOOL manifest and URL remain
unchanged. No teacher source was edited.

At 20:26 UTC production health was HEALTHY. Schema 20 is installed, the retired
delivery table is absent and all retired delivery/snapshot checkpoints are gone.
An exact pre/post comparison preserved six source notes, 140 legacy completion rows,
90 manual states, 65 aliases, 234 completion provenance rows, one work note, 40 manual
tasks, 257 entity-version rows and all 85 CSA dated rows including stable references,
literal text and structures. Private snapshots and hashes remain outside Git.

Wrangler's current version-secret API returned an error. The installed older CLI
could remove credentials but omitted region placement when copying a version. The
guard rejected that unpromoted candidate. An isolated temporary copy of that CLI
preserved the existing region while performing the same version-copy operation;
the final candidate passed the full configuration guard. No repository dependency
or provider authentication was changed for this workaround.
