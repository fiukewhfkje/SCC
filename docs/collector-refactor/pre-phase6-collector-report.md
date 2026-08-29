# SCC Lite collector refactor report

Date: 2026-08-29

Branch: `codex/scc-p6-collector-refactor`

## Base and commits

- Original requested checkpoint: `2977005` (Phase 5).
- The user superseded that base after Phase 6 certification.
- Certified Phase 6 base: `b702cc9` (`certify SQLite-first manual writes`).
- Collector-only checkpoint cherry-picked onto Phase 6: `54e851f`.
- Completed collector implementation and local tests: `3a9f0ba`.
- This report is committed separately after the implementation so the implementation commit can be recorded exactly.

The resulting history is certified Phase 6 `b702cc9` followed only by collector-specific work. The
`codex/scc-sqlite-migration`, `main`, syllabus, and auth-spike branches/repositories were not
modified.

## Scope and architecture

The new code is isolated under `mcp-worker/src/collectors/`. It owns provider access, bounded
fetching, response parsing, normalization, source health/freshness, semantic fingerprints,
conditional request metadata, retry policy, and provider-specific scheduling decisions.

The common `CollectorResult` boundary carries:

- stable provider, source, scope, source-type, and item identities;
- observation time, completeness, and explicit source disappearance;
- normalized items and bounded provider reconciliation metadata;
- normalized health, freshness, conditional request, retry, and safe error metadata;
- a canonical SHA-256 semantic fingerprint and optional no-change decision.

Only complete results receive a semantic fingerprint. Provider errors cannot be represented as a
successful empty dataset. `disappeared=true` is legal only for a complete empty observation; it is
evidence for later reconciliation and is not a request to delete canonical history.

The fingerprint covers stable source identity, disappearance state, normalized item content, and
item-level reconciliation metadata. It intentionally excludes fetch-only metadata such as a Drive
revision or HTTP header, so a provider metadata change without a semantic content change can remain
a no-op.

No collector module imports or calls the Phase 6 repository. No collector creates a generation,
mutation receipt, entity version, optimistic-concurrency rule, or Google outbox entry. The future
adapter must preserve Phase 6 manual authority and write only source-owned domains.

## Files and modules

- `mcp-worker/src/collectors/result.ts`: provider-independent result, health, error, stable JSON,
  and semantic fingerprint contract.
- `mcp-worker/src/collectors/credentials.ts`: AES-256-GCM encrypted HOME refresh-credential
  lifecycle and redeploy-safe storage interface.
- `mcp-worker/src/collectors/home-google.ts`: bounded Drive metadata and Docs/Sheets reads using an
  encrypted stored grant and refresh-token renewal.
- `mcp-worker/src/collectors/schoology.ts`: GET-only Schoology HMAC-SHA1 client, redirect resigning,
  bounded pagination, and user/section/assignment/event normalization.
- `mcp-worker/src/collectors/school-google-bridge.ts`: authenticated minimal bridge request contract
  and normalized response parser.
- `mcp-worker/src/collectors/blackboard.ts`: HTTPS/conditional ICS fetch adapter around the existing
  SCC parser.
- `mcp-worker/src/collectors/canvas.ts`: dormant-by-default Canvas source and local string-only ICS
  adapter using the shared SCC ICS parser.
- `mcp-worker/src/collectors/policy.ts`: Retry-After parsing, bounded exponential backoff with
  jitter, and conditional headers.
- `mcp-worker/src/collectors/orchestrator.ts`: configurable per-source cadence decisions; it does not
  hard-code or activate a global schedule.
- `mcp-worker/src/collectors/index.ts`: collector-only exports.
- `mcp-worker/tests/*collector*.test.mjs` and `mcp-worker/tests/fixtures/*collector.ics`: local-only
  mocks and fixtures.

## Existing SCC implementation reused

- `mcp-worker/src/lms.ts` remains the source of truth for Blackboard ICS unfolding, RFC5545-style
  content lines, timezone/date conversion, duplicate UID rejection/deduplication, UID-family
  identity, safe description/location handling, TTL, and course hints. Blackboard and dormant
  Canvas both reuse it.
- Existing SCC source identity and evidence conventions informed stable source/item IDs. Blackboard
  UID, source anchor, due evidence, and course hints remain available for the future reconciliation
  adapter.
- Existing Phase 6 tables (`sources`, `source_context`, `work_evidence`, `source_health`) were read to
  define the narrow future landing adapter. Manual tables and the certified manual outbox were left
  untouched.
- Existing `SCC_Lite_Bridge.gs` shared-secret request model was preserved. No Apps Script code or
  deployment was changed.

## Auth-spike implementation reused

The read-only auth-spike repository was inspected at final commit
`1b77f1e989fffaef0d8046103754494c5bb0df9d`. The collector modules adapt its proven:

- AES-256-GCM refresh-credential envelope and storage abstraction;
- offline HOME access-token refresh exchange;
- bounded Drive metadata, Docs, and Sheets request shapes;
- safe provider error codes and response-size bounds;
- OAuth 1.0 HMAC-SHA1 normalization/signing;
- fresh Schoology nonce/timestamp behavior and redirect resigning.

No spike deployment, authorization, provider call, credential read, or repository write occurred.
Direct SCHOOL OAuth was not implemented or attempted.

## Reuse and provider evaluation

- Google’s current OAuth web-server guidance confirms offline refresh-token exchange and durable,
  encrypted refresh-token storage. Current Drive, Docs, and Sheets references confirmed bounded
  field masks, `supportsAllDrives=true`, Docs tab content, and the Sheets `ValueRange` response.
- Schoology’s REST reference and the proven spike supplied the bounded user, section, assignment,
  and event routes. No undocumented rate limit was invented; HTTP 429 and `Retry-After` are handled
  when observed.
- `ical.js` 2.2.1 was evaluated. It is mature, dependency-free, RFC5545-capable, and MPL-2.0, but
  replacing the established SCC parser now would add timezone bundling/behavior risk and disturb
  tested SCC-specific UID, redaction, course-hint, and duplicate semantics. The existing parser was
  retained. No third-party source was copied and no dependency was added.
- The Google client libraries were not added: the collector needs a small fixed Worker-compatible
  surface, and the proven direct REST helpers already eliminate arbitrary proxy behavior while
  preserving strict response bounds.

References:

- https://developers.google.com/identity/protocols/oauth2/web-server
- https://developers.google.com/identity/protocols/oauth2/resources/best-practices
- https://developers.google.com/workspace/drive/api/guides/enable-shareddrives
- https://developers.google.com/workspace/docs/api/how-tos/tabs
- https://developers.google.com/workspace/sheets/api/reference/rest/v4/spreadsheets.values/get
- https://developers.schoology.com/api-documentation/rest-api-v1/
- https://github.com/mozilla-comm/ical.js/

## Collector classifications

### HOME Google — PARTIALLY IMPLEMENTED

Implemented and locally tested: encrypted grant interface, AES-GCM tamper-safe credential use,
access-token renewal, refresh-token rotation persistence, safe missing/corrupt/expired grant
behavior, fixed Drive metadata reads, bounded Docs (including tabs) and Sheets reads, response size
limits, malformed response handling, stable normalized block/row identities, freshness, ETag/modified
metadata, and fingerprints.

Deferred: the Worker route/state wiring that creates the initial OAuth grant and the final SCC
dated-unit interpretation/SQLite ingestion adapter. The proven auth-spike PKCE/state/onboarding
implementation should be integrated with the existing Worker auth Durable Object rather than
creating a second state system. The collector never performs arbitrary Google proxying.

### Schoology — IMPLEMENTED AND LOCALLY TESTED

Implemented: direct HTTPS Worker adapter, OAuth 1.0 HMAC-SHA1 canonical signing, fresh
nonce/timestamp injection, redirect resigning, origin pinning, GET-only requests, bounded pagination,
current-user/section/assignment/event collection, safe provider errors, throttling/Retry-After,
partial-result preservation, health, and fingerprint output.

No live calls or stress tests occurred. Production credential/config/scheduler wiring is deferred.

### SCHOOL Google bridge — PARTIALLY IMPLEMENTED

Implemented and tested: authenticated request construction using the existing secret-in-body
contract, a versioned minimal read response contract, normalization into the common result, and
safe malformed/auth/provider failure behavior. The current deployed-style bridge returns a trigger
acknowledgement (`OK`), not the proposed read payload; the collector explicitly degrades instead of
treating that as an empty success.

Deferred: add the versioned `collect_source` response to the existing Apps Script project while
preserving its current authentication model, then deploy it in a separately authorized integration
task. Direct SCHOOL Google OAuth remains blocked by district policy and absent from this code.

### Blackboard ICS — IMPLEMENTED AND LOCALLY TESTED

Implemented: HTTPS ICS fetch, conditional ETag/Last-Modified requests, 304 no-change handling,
provider TTL, stable UID evidence identity, date-only and zoned datetime preservation, cross-month
events, exact duplicate collapse/conflict rejection, course hints, safe malformed/error behavior,
explicit disappearance, and common health/fingerprint output.

WorkItem matching, conflict adjudication, and historical PDF evidence remain canonical SCC
integration concerns and were deliberately not duplicated in the collector.

### Canvas — IMPLEMENTED AND LOCALLY TESTED (DORMANT)

Canvas is recognized as a separate provider. Its default is exactly `enabled=false`, `mode=NONE`,
and `schedule=null`; it performs no work and requires no credentials. The only functional future
mode is local `ICS` text normalization. It reuses the SCC ICS parser, preserves stable UID, title,
date-only versus datetime semantics without inventing times, produces common health/freshness and
fingerprints, supports semantic no-change, and safely degrades malformed input.

There is no Canvas PAT, OAuth, Developer Key, session/cookie auth, REST collection, network fetch,
grades, submissions, modules, or production behavior. Canvas observations remain distinct evidence
that can later coexist with syllabus evidence and Phase 6 `ManualState` authority.

## Health, cadence, and differential behavior

The common health model distinguishes `HEALTHY`, `UNCHANGED`, `PROVIDER_UNAVAILABLE`,
`AUTHENTICATION_UNAVAILABLE`, `AUTHORIZATION_BLOCKED`, `THROTTLED`, `MALFORMED_RESPONSE`,
`PARSE_FAILURE`, `PARTIAL`, and `STALE_DEGRADED`.

Schedules are input data per source. The orchestrator evaluates minimum intervals and explicit retry
gates; it neither modifies Wrangler Cron nor assumes the temporary ten-minute trigger is final.
Provider TTL/freshness targets remain configurable. Retry delay is bounded exponential backoff with
configurable jitter; an observed Retry-After takes precedence within the configured cap.

Complete identical content yields the same fingerprint and `changed=false`/`UNCHANGED`. Partial or
failed collection has no semantic fingerprint and cannot authorize replacement. A future ingestion
adapter can therefore skip all canonical application writes on semantic no-change and preserve the
last known good source data on failure.

## Validation

All validation was local and fixture/mock-only.

- `./verify.sh`: passed.
- Node tests: 118 passed.
- Workers-runtime/Vitest tests: 36 passed in 4 files.
- TypeScript (`tsc --noEmit`): passed.
- Oxlint on the full Worker and focused collector files: passed.
- New collector files formatted with `oxfmt`: passed.
- Wrangler dry-run: passed; no deployment occurred.
- Secret hygiene review: no real secret, token, key, or credential value was added. Test credential
  strings are explicit fixtures.
- `git diff --check`: passed.

The full-repository `oxfmt --check .` still reports eight pre-existing formatting differences in
`package.json`, `src/lms.ts`, four existing tests/fixtures, `tsconfig.json`, and
`worker-configuration.d.ts`. None is part of this collector diff; they were not rewritten to avoid
unrelated changes. The project’s authoritative `./verify.sh` nevertheless passes in full.

## Deferred Phase 6 integration

The smallest later adapter should accept one `CollectorResult`, compare its semantic fingerprint to
the last accepted source observation, and transactionally update only source-owned rows:

- `sources` access/check/import metadata;
- `source_context` for normalized HOME/SCHOOL teacher evidence;
- `work_evidence` for Schoology, Blackboard, and later Canvas observations;
- `source_health` for every attempt, including degraded/partial outcomes;
- source-owned reconciliation records where existing SCC matching rules require them.

It must not mutate `manual_state`, `manual_notes`, manual entity versions, manual mutation receipts,
the Phase 6 Google manual outbox, or manually resolved reconciliation decisions. It must preserve
historical evidence on disappearance and use differential updates so an identical result performs
zero application-data rewrites.

Likely files for that later wiring:

- `mcp-worker/src/index.ts`: scheduled/orchestrated invocation and environment binding only.
- `mcp-worker/src/scc-sqlite.ts`: one narrow collector-ingestion transaction/API, separate from
  `mutateManual` and its outbox.
- `mcp-worker/worker-configuration.d.ts`: typed collector secrets/config after the final deployment
  design is approved.
- `mcp-worker/wrangler.jsonc`: provider configuration and final cadence only during a deployment
  task; Canvas must remain absent/dormant unless separately enabled.
- `SCC_Lite_Bridge.gs`: versioned SCHOOL read response, only after a separate review/deployment
  authorization.

## Merge-conflict and open-question assessment

No certified Phase 6 core file was changed, so the current collector commits should merge without a
core conflict. The future integration adapter will necessarily touch `index.ts` and
`scc-sqlite.ts`, but that work is intentionally deferred until the collector ingestion transaction
semantics are designed against the final certified repository.

Questions for that task:

1. Which normalized HOME/SCHOOL structural parser output is the canonical `source_context` landing
   shape: raw structural blocks/rows or dated units produced by a Cloudflare port of the current Apps
   Script calendar/table logic?
2. Should collector ingestion receive its own idempotency receipt/generation namespace, or use only
   per-source fingerprint state inside one source-owned transaction? It must not reuse the manual
   outbox semantics accidentally.
3. Which existing reconciliation helpers should consume Blackboard/Schoology/Canvas evidence so
   manually resolved conflicts remain protected?
4. What provider-specific production cadences and freshness targets are supported by bounded live
   certification? No undocumented limits or final cadence are asserted here.

## Stop condition

Provider-side implementation is complete as far as safely possible without the final source
ingestion transaction, Apps Script read-bridge deployment, production credentials, or bounded live
certification. No collector was deployed, no Cron changed, no provider was authorized or called,
no production secret/data was accessed, and no Phase 7/8 work began.
