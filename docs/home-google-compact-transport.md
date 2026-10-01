# HOME Google compact transport recovery

The production HOME path is `runConfiguredCollectors` → `collectHomeGoogle` →
Google OAuth/Drive/Docs REST, not the Apps Script bridge. `response_too_large`
originated in the HOME collector's local 2,000,000-character raw JSON bound,
before the existing document normalizer. The stored Biology snapshot was 74,931
characters; CSA's healthy stored snapshot was 106,734. Stored size does not predict
the Docs API response size.

Google's [Docs API discovery contract](https://docs.googleapis.com/$discovery/rest?version=v1)
defaults `prettyPrint` to true. The user approved trying lossless compact transport
before adding a HOME chunk bridge. Ordinary documents keep their existing single
GET. Only an HTTP 200 Docs response exceeding the existing bound gets one new
full-document GET with `prettyPrint=false` and `includeTabsContent=true`.
No field mask, date selection, source transformation, pagination or higher limit
is used. Each accepted result comes from one complete response; revisions from
separate requests are never combined.

All HOME JSON bodies use the existing bounded streaming reader, which cancels on
oversize and preserves split UTF-8. Each HTTP request has a 30-second deadline
including body consumption. The compact attempt retains the 2M-character cap,
has no further retries, and fails closed on network/body/JSON/structure errors.
Normalization, fingerprints, ingestion, schema, planning, cadence, write budgets,
SCHOOL, LMS collectors and Google outbox logic are unchanged. Canonical ingestion
still receives one completed collector result; incomplete results update failure
health only and preserve last-known-good rows, snapshot and last-success.

`HOME_GOOGLE_COMPACT_TRANSPORT` logs contain source ID, transport outcome, request
count, successful decoded size and limit, or a fixed failure code. They contain
no document text, URLs or credentials. `response_body_read_failed` distinguishes
interrupted body consumption from invalid JSON or oversize.

Focused coverage includes a synthetic Biology source with 88,520 characters of
normalized result, 4,713,583 characters of indented raw JSON and 887,637 characters
of compact JSON. Both raw representations parse to the exact same object, and
the complete collector outputs match. Other tests cover ordinary one-response
behavior, cancellation, split UTF-8, inclusive 2M bound, a revision between
attempts, no retry loop, failed fetch/body/JSON/identity/table/provider cases,
exactly one ingestion, and eight failure cases retaining canonical last-known-good
state in real local Durable Objects. Physics/CSA fixtures match fingerprints
computed by executing the pre-change collector.

Local validation: `./verify.sh` passed (426 Node tests, 224 Worker tests, 17
certification checks, legacy/Apps Script/Quick Capture checks, TypeScript, lint,
and Worker deployment dry-run). Focused transport coverage: 16 Node and nine
Worker tests. Lint retains the pre-existing `_meta` warning in the interface
measurement script.

If a complete compact document exceeds the existing cap, refresh remains safely
degraded. The authorized next design is a bounded, immutable HOME snapshot/chunk
bridge, rather than further transport workarounds or truncation.

## Production verification, October 1, 2026

Implementation commit: `a262dcbc5b5a7fa8cf3a0ae97fb28f27458ea302`.
Worker version: `95f569da-614a-455a-b63c-f414bb038863`.
The required zero-traffic SCHOOL bridge gate passed before promotion to 100%.
Existing bindings/secrets and configuration were preserved. Only the Worker was
deployed; no Apps Script, schema or scheduling deployment was performed.

The normal 13:50 Eastern refresh recovered Biology at
`2026-10-01T17:50:16.643Z` (13:50:16.643 EDT). Compact transport was observed in
production: two document requests, complete response 538,734 characters, unchanged
2,000,000-character cap. HOME collector health is HEALTHY and Biology planning
coverage is COMPLETE. `response_too_large` cleared. The accepted Biology snapshot
contains 67 items (previously 65) and 77,609 normalized characters.

Physics and CSA refreshed at `17:50:20.201Z` and `17:50:23.161Z` respectively.
Their normalized items and fingerprints match the predeployment snapshots exactly;
both wrote zero canonical application rows (three SQL rows per normal observation).
Biology's 15 application writes / 49 SQL rows reflect two new dated rows, five
changed rows and their history, one source metadata update and the document update
and its history. HOME active dated rows rose from 161 to 163; all 161 prior active
rows remain. Sources remain 10, HOME documents remain three, and outbox remains
empty. Biology retains ten tables, 94 table rows and all 21 document blocks with
the same block indexes. SQLite integrity is clean. Normal planning returns the
exact current stored document text, including tables and links.

The first broad planning smoke matched selected facts and preserved all returned
evidence, but its overall result was FAIL solely for SCHOOL source health:
Calculus's 13:50 refresh received a Google HTML error page with HTTP 200
(`malformed_bridge_response`), retained last-known-good, and made global coverage
INCOMPLETE. SCHOOL code was not changed. The existing read-only source-access probe
passed afterward against this deployed version.

The normal 14:00 refresh cleared that transient SCHOOL warning without code or
configuration changes. Biology's new last-success is
`2026-10-01T18:00:07.899Z` (14:00:07.899 EDT); Physics and CSA succeeded at
`18:00:11.764Z` and `18:00:14.473Z`. All three HOME sources wrote zero application
rows and three normal SQL observation rows each. Biology again used the complete
538,734-character compact response. No further document/row history or outbox
entries were created.

Final HOME verification and `verify-live-reliability.mjs` both report PASS.
Overall health is HEALTHY; global and Biology coverage are COMPLETE. Integrity is
clean; 17 tools expose their output schemas; six live schema checks pass. Normal
default planning matches the expected selected projection, with ten active-item
and 165 teacher/document checks, zero validation failures, all 114 current stored
planning rows returned, and all four active planning documents returned. Physics
and CSA stored text, structure and all context rows remain byte-identical to the
predeployment read. Failed-read atomic retention is verified locally; no deliberate
failure was injected into production.
