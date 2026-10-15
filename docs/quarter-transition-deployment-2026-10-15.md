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

At 20:25 UTC, Worker version `661838dc-24f1-490b-b9be-59ea56a66967` served 100% of traffic,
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

## Collector scheduling recovery — 22:29 UTC

After the earlier verification, the deployed release completed six scheduled cycles
through 21:20 UTC. Collector state and Cloudflare invocation metrics then show no
further scheduled attempts, although HTTP reads, canonical integrity, provider
configuration and the write budget remained healthy. This was a scheduling interruption;
there is no evidence of a broken teacher Sheet import or SQLite ingestion path.
The platform's underlying reason for stopping invocations remains unconfirmed.

Reapplying the existing trigger preserved its old control-plane record. The same
`*/10 * * * *` trigger was recreated at 22:26 UTC. PR #11 merged as
`57c4c6a4d7020ea2ffa494f0d5b7280f3a4e183f`; its tree matches build
`eedd1e138a5b32f26d5bf1036f4a7c30e836690e`. A normal version upload produced
`c4d0c0d5-1944-40a6-834c-9e5b42f68777`, promoted to 100% at 22:29 UTC.
SCHOOL version 10 remains unchanged and its authenticated source probes pass.

Scheduled failures now propagate after both provider groups have been attempted,
with safe start/finish logs tied to the deployed version. The new read-only release
gate requires every active source to refresh after promotion in two consecutive
ten-minute slots. Existing healthy cached data cannot certify scheduled operation.
The retired migration handoff is explicitly marked historical.

Validation passed: 434 Node tests, 218 Worker tests, 29 Watch tests, 17 certifications,
provider/syntax checks, TypeScript, lint, dry-run, and Linux/macOS CI. Production
MCP/OpenAPI and agent HTTPS/MCP checks passed with the unchanged 4.0.3 public contract.
The 22:40 scheduled execution completed successfully; all six sources refreshed.
The 22:41 live reliability audit passed with HEALTHY status, clean integrity,
COMPLETE planning coverage and zero failures. Exact user-authority snapshots and
all 85 CSA dated rows matched the baseline after that real collection cycle.

The final scheduled-cycle gate result is recorded in [PR #11](https://github.com/fiukewhfkje/SCC-Lite/pull/11).
