# Calc collection recovery — 2026-09-07

## Decision

Use an Apps Script time trigger to read school-owned Google Docs/Sheets with native Apps Script
services, then push the raw versioned payload to the existing Cloudflare Worker for validation,
classification, and canonical SQLite ingestion.

This is the smallest reliable change because it reverses only the failing network edge. It keeps
the proven native `DocumentApp.openById`/`SpreadsheetApp.openById` reader, Worker-owned Schoology
Google-Doc discovery, canonical collector parser, idempotent ingestion, and existing
`SCHOOL_BRIDGE_SECRET`. It introduces no OAuth client, Google REST client, or second canonical
pipeline.

## Evidence and separated failures

1. **Cloudflare → Apps Script HTML 403.** Production Worker `fetch` reached
   `script.google.com` with the same authenticated JSON request shape used by the original
   collector, but received an HTML 403 before Apps Script `doPost` executed. Commit `2e21269`
   correctly classified and isolated that transport/authorization failure; it could not make
   Google admit the request.
2. **District blocking a new third-party OAuth client.** The direct Cloudflare → Google spike used a
   newly created OAuth client and was rejected by the managed school account policy. That is an
   administrative OAuth-client admission failure, not the production Apps Script 403.
3. **Apps Script → Docs REST API 401.** A separate spike called the Docs REST API from Apps Script
   without the required bearer authorization. Production never needed that hop: the existing
   reader already uses native Apps Script services under the school account. The 401 therefore
   does not diagnose either of the other failures.

The last known healthy production collection and the current failing implementation use the same
`collect_source` request construction. The changed behavior is at Google's web-app front door,
not in payload parsing or the native source reader. Existing production evidence also shows
Apps Script can call the Worker with `UrlFetchApp`, which makes the reversed edge the bounded,
already-established option.

## Runtime contract

- Apps Script requests due SCHOOL targets from `/internal/school-source-collector`.
- The Worker derives targets from canonical configuration, applies the ten-minute due gate, and
  performs bounded GET-only Schoology discovery when a dated source title requires rotation.
- Apps Script reads the selected Doc/Sheet with the existing native reader and posts the payload.
- The Worker authenticates the request, requires an exact configured source/section/file/type,
  overwrites observation time with server time, parses through the existing bridge parser, and
  ingests through the canonical Durable Object endpoint.
- Replays converge without application writes. A malformed or unrelated SCHOOL source cannot
  authorize an inbound payload for another source.
- Worker Cron does not initiate SCHOOL collection. Normal `get_context` remains SQLite-only.

## Deployment and bounded proof

Deploy the Worker candidate through the zero-traffic version gate. The gate proves the exact
candidate version, bindings, shared secret presence, and configured SCHOOL source identities
without attempting the known-blocked Cloudflare → Apps Script call. After promotion, update the
SCHOOL Apps Script source, run `setupSccLiteBridge()` once, and execute one bounded
`collectSccLiteSchoolSources()` run. Accept production only after the Apps Script execution
succeeds and canonical Calc collector/context state advances through the Worker.

No deployment step rotates secrets, modifies OAuth clients, or uses the Apps Script Docs REST API.
