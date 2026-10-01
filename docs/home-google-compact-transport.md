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
