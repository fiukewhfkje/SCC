# SCC Lite production MCP

This Worker exposes the existing school tools plus additive college LMS tools:

- `get_context` — live Schoology facts, first-class dated teacher evidence, undated source-level Google Doc paragraphs, machine-readable source health, `ManualDone`, and compact college work. If a college course has no work in the requested window, it returns up to three nearest unfinished upcoming items instead of silently omitting the course. Broad current-work answers must account for every distinct plausibly actionable teacher-source item in every relevant course; ambiguity is surfaced with a qualification instead of silently omitted.
- `mark_done` — authenticated `ManualDone=true` overlay.
- `unmark_done` — authenticated `ManualDone=false` overlay.
- `set_manual_note` — authenticated, idempotent append to the `ManualNote` cell identified by a stable `source_ref` from `get_context`.
- `import_course_plan` — preview or atomically commit ChatGPT-interpreted course-plan records through the Phase 6 SQLite-authoritative mutation envelope. Preview is non-mutating; commit requires the exact proposal token, replans current conflicts, supports mutation receipts and optimistic entity versions, performs bounded differential writes, and creates a durable Google outbox obligation only when canonical state changes.
- `set_work_status` — set `DONE`/`NOT_DONE` and optional manual overrides on one stable college `work_id` in `ManualState`.
- `check_integrity` — read-only audit of duplicates, orphaned state, conflicts, unresolved reconciliation, and stale sources.
- `refresh_blackboard_ics` — fetch the private ICS only from the Worker secret, parse structured events, and synchronize evidence.
- `get_inbox_entries` — preview a bounded chronological list of raw `NEW` staging entries without consuming or cleanup. Rows may include a non-authoritative `schedule_hint` derived from capture/received time.
- `import_captured_items` — only on an explicit user request to import/process/clean the capture inbox, atomically return and consume a bounded batch. A required caller-generated `mutation_id` makes uncertain retries replay the exact batch; returned rows may include the same contextual schedule hint.
- `resolve_inbox_entries` — mark explicit staging IDs `APPLIED` or `DISMISSED` only after their canonical SCC writes succeed.

`POST /inbox/capture` is a separate server-to-server JSON capture route for school-safe
frontends. It accepts `raw_text`, an optional `source`, an optional `mutation_id` (or
`X-Idempotency-Key`), and an optional client `captured_at` ISO timestamp. It authenticates with
the isolated `SCC_INBOX_CAPTURE_SECRET`, stores the submitted text without semantic parsing,
and records server `created_at`/`received_at` plus the client timestamp only when it is sane
(within 90 days in the past and 15 minutes in the future). Resolved history is retained for
seven days; a bounded cleanup of up to 25 expired rows runs at most once per 24 hours inside a
later inbox mutation. Reads never run cleanup.

No schedule, startup path, polling loop, collector, `get_context`, or unrelated MCP call imports
or consumes captured entries. They remain `NEW` until `import_captured_items` is explicitly called
or their IDs are explicitly passed to `resolve_inbox_entries` after successful downstream work.
The import mutation selects a chronological batch and updates only those stable IDs inside the
same Durable Object transaction. New concurrent entries remain pending. The mutation receipt
stores the exact returned raw batch so retrying the same required `mutation_id` cannot lose or
substitute captures after an uncertain response.
Successful import responses also expose `timing_ms.sqlite_apply`, `timing_ms.sqlite_transaction`,
`timing_ms.sqlite_round_trip`, `timing_ms.worker_total`, and `timing_ms.mcp_handler`. These are
SCC Lite server-side timings and do not include ChatGPT connector or model wait time.

### Schedule context for short captures

The attached school schedule is committed as the human-readable source at
[`../context/school-schedule-2026-2027.md`](../context/school-schedule-2026-2027.md). Its
machine-readable projection at
[`../context/school-schedule-2026-2027.json`](../context/school-schedule-2026-2027.json) is
used by `src/schedule-context.ts` for deterministic runtime resolution. The projection keeps
Semester 2 as mod-order-only because the source does not provide verified clock times; it does
not invent them. Semester 1's runtime date window is deliberately conservative (`2026-08-01`
through `2026-12-31`) because the source labels Fall 2026 but does not state exact semester
boundary dates.

Schedule hints are added only when `get_inbox_entries` or `import_captured_items` returns rows.
The resolver uses a sane client `captured_at` first and falls back to server `received_at`,
converts through `America/New_York`, treats period ends as exclusive, and returns no hint for
gaps, weekends, out-of-window dates, or Semester 2 clockless mod entries. Each hint is marked
`confidence: "contextual_only"` and `authoritative: false`; it never selects a class, scope,
type, or due date and must never override explicit capture text. Capture acknowledgement and
all write paths remain schedule-free.

Schoology stays GET-only. Scheduled Worker collectors own routine source discovery and
canonical ingestion; the question-time `get_context` path never crawls Schoology folders
or opens Google source files. The SCHOOL Apps Script bridge remains a narrow authenticated
read boundary for Google sources the Worker account cannot open directly.

Teacher text remains raw for semantic interpretation. It does not need a Schoology match, explicit due date, or homework label to be relevant. The response contract tells the assistant to split multi-action rows, semantically deduplicate repeated mentions, distinguish tonight/tomorrow/upcoming work, respect Schoology submissions and `ManualDone`, and disclose incomplete source health.

### Canonical teacher-source structure

`source_context.context_text` remains the backward-compatible normalized dated teacher
text. `source_context.structure_json` preserves optional literal table headers and cell
boundaries; history rows carry the same field. Generic dated structures are `{}`,
`TABLE_ROW`, `CALENDAR_CELL`, and `SOURCE_ITEMS`.

Undated, non-empty Google Doc paragraphs and list items outside tables are canonicalized
once per source in `source_document_context`, with prior revisions in
`source_document_context_history`. They retain readable text plus ordered
`{"kind":"PARAGRAPHS","paragraphs":[...]}` structure, source identity, course/section,
and source title. They have `context_scope: "SOURCE"` and no date. The backend does not
classify either headers or paragraphs as homework, classwork, policy, reminders, tests,
or other semantic work types, and it never fabricates a date.

Extractors attach deterministic numeric source-position paths so same-date content retains
physical source order instead of lexical item-ID order. Dated prose stays on the existing
dated path and is not duplicated into source-level paragraphs. Dated prose and parsed
table rows are composed without dropping unique content or double-emitting prose already
represented by a table row. A dated row or undated document record may receive one bounded
update when structure is first learned; equivalent later collections converge without
application writes or history churn. A real undated paragraph change or removal archives
the prior deterministic fingerprint and performs only the bounded current-record update.

The HOME path is Google Docs API extraction → shared classifier → collector ingestion;
the SCHOOL path is raw Apps Script bridge extraction → the same Worker classifier →
collector ingestion. Both land in canonical SQLite before `get_context`. The normal read
is SQLite-only, bounds source-level document context to 250 active sources, does not
reconstruct structure from raw collector state, and adds no Google or Apps Script call.
Invalid stored structure is isolated to its record, returned as unavailable structure,
and surfaced for both current and historical records by integrity and diagnostics. First-class
`ManualTask` records remain separate user authority and are not derived from or mutated by
teacher-source parsing.

The college model is additive and does not migrate or rewrite legacy `ManualDone`. Every canonical college item has a stable `work_id`; every source observation is separate `WorkEvidence`; source disappearance marks evidence inactive and opens `Reconciliation` without deleting the work item. Due precedence is `ManualState` override, active Blackboard ICS, course-plan PDF, optional REST, then the canonical work row. Ambiguous source matches remain visible as reconciliation issues. The broad context endpoint accepts a bounded explicit term window (up to 370 days) while preserving the legacy seven-day default. Normal non-conflicting items return only their authoritative evidence record; conflicting items retain their complete evidence set, and unresolved reconciliation is filtered to returned work plus course-level issues with summary counts.

Course-plan PDF interpretation belongs to ChatGPT. The Worker accepts only a resolved structured proposal and performs deterministic identity, schema, date, provenance, duplicate, precedence, and conflict checks. In-class assessments use nullable `assessment_date` (`YYYY-MM-DD`) rather than fabricated clock times; online availability, submission deadline (`due_at`), and late window remain separate facts. `QUIZ`/`TEST` assessment dates enter normal SQLite-authoritative context 14 days ahead, while `MIDTERM`/`EXAM`/`FINAL_EXAM` enter 30 days ahead. Boundaries are inclusive, explicit ranges can retrieve items outside those windows, and all assessments remain stored.

Blackboard ICS feeds are account-wide. `sync_ics` first uses explicit course metadata when the feed provides it, then falls back to conservative membership in the configured course’s canonical work set using mechanical title aliases and due-date agreement. Unrelated events are ignored, ambiguous in-course candidates remain reconciliation evidence, and evidence created by an earlier over-broad sync is inactivated and its event issue resolved without deleting canonical work or changing manual state. The refresh response keeps `event_count` as the total parsed feed size and also reports `scoped_event_count` and `ignored_event_count`.

Normal completion writes scan only the `ManualDone.item_key` column and update one physical row or append one row. Normal note writes resolve `SCCSRC1|owner|section|date` and update only `ManualNote`; exact retries do not duplicate a line. Both write tools return confirmed stored state and stage timings, so callers do not need a verification context read. Source refresh retains an existing note for the same canonical section/date.

Production before/after results and remaining Google latency are recorded in [`../WRITE_PERFORMANCE_2026-08-27.md`](../WRITE_PERFORMANCE_2026-08-27.md).

## SQLite migration foundation

Phase 1 registers a separate SQLite-backed `SccDurableObject` through the `SCC_SQLITE` binding. Its explicit, versioned schema and typed repository helpers live in `src/scc-sqlite.ts`; Workers-runtime migration tests live in `tests/scc-sqlite.worker.test.ts`. Application migrations are tracked in `_sql_schema_migrations` rather than `PRAGMA user_version`.

This foundation is intentionally inert. No MCP handler or collector calls `SCC_SQLITE`, and the Durable Object's HTTP handler returns `404`. Production reads and writes remain Google-backed; there is no backfill, dual-write, shadow read, or cutover. The frozen baseline and Sheet-to-SQLite mapping are in [`../SQLITE_MIGRATION_BASELINE_2026-08-27.md`](../SQLITE_MIGRATION_BASELINE_2026-08-27.md).

## Authentication

The `/mcp` endpoint uses the standard OAuth 2.1 authorization-code + PKCE flow expected by ChatGPT custom MCP connectors:

1. ChatGPT discovers `/.well-known/oauth-protected-resource` after the Worker returns a normal OAuth bearer challenge.
2. ChatGPT uses the Worker’s authorization and token metadata.
3. The user signs in on `/oauth/authorize` with the deployment’s `SCC_MCP_LOGIN_SECRET`.
4. ChatGPT receives and refreshes a standard bearer token. No custom client header is required.

`SccAuthState` is a Durable Object used only to make authorization codes single-use. The bearer token is audience-bound to the MCP resource URL and has a short lifetime.

## Required configuration

Deploy the HOME Apps Script as a web app, executing as the HOME account. Its Script Properties must contain:

- `SCHOOLOGY_CONSUMER_KEY`
- `SCHOOLOGY_CONSUMER_SECRET`
- `SCC_MCP_SHARED_SECRET`

The Apps Script web-app URL and `SCC_MCP_SHARED_SECRET` are used only for signed Worker-to-Script requests. The Worker stores them as secrets:

```sh
npx wrangler secret put SCHOOLOGY_CONSUMER_KEY
npx wrangler secret put SCHOOLOGY_CONSUMER_SECRET
npx wrangler secret put SCC_APPS_SCRIPT_URL
npx wrangler secret put SCC_APPS_SCRIPT_SHARED_SECRET
npx wrangler secret put SCC_OAUTH_SIGNING_SECRET
npx wrangler secret put SCC_MCP_LOGIN_SECRET
npx wrangler secret put COLLEGE_BLACKBOARD_ICS_URL
npx wrangler secret put SCC_WRITE_BUDGET_RECOVERY_SECRET
npx wrangler secret put SCC_INBOX_CAPTURE_SECRET
```

`SCC_INBOX_CAPTURE_SECRET` protects only `POST /inbox/capture`; it does not grant MCP access
and is stored only in the Quick Capture Apps Script's `SCC_QUICK_CAPTURE_SECRET` Script Property. If it is unset, the route returns
`404`.

The standalone Apps Script Quick Capture page also requires these Script Properties:

- `SCC_QUICK_CAPTURE_URL` — the exact HTTPS Worker URL ending in `/inbox/capture`.
- `SCC_QUICK_CAPTURE_SECRET` — the same isolated value as the Worker secret above.
- `SCC_QUICK_CAPTURE_ACCESS_KEY` — a separate, capture-only passphrase entered by the user; it is
  never embedded in the served HTML. After a successful capture, the page remembers it in browser
  `localStorage` and prefills it on later visits; it falls back to tab-scoped `sessionStorage` when
  persistent storage is unavailable. The page's "Forget saved key" action clears both stores, and
  an access-key rejection clears the saved value.

`SCC_WRITE_BUDGET_RECOVERY_SECRET` protects the narrow `/internal/write-budget` operator status and
counter-repair route. It is not used by collectors or ordinary application requests. The active
write-budget profile is the non-secret Wrangler variable `WRITE_BUDGET_PROFILE`; it is currently
`PAID_MIGRATION`. After downgrading to Workers Free, change that one value to `FREE`, run the complete
validation gate, and redeploy. Unknown or missing profile values fail closed.

Set `SCC_MCP_RESOURCE_URL` as a non-secret Worker variable to the exact deployed MCP URL, normally `https://<worker-host>/mcp`. If it is omitted, the Worker derives that URL from the request origin.

`COLLEGE_BLACKBOARD_ICS_URL` is the private bearer-bearing Blackboard calendar URL. It belongs only in the Worker secret store. It is never written to Sheets, Apps Script logs, MCP responses, or repository files. If it is absent, scheduled refresh records `NOT_CONFIGURED` and preserves any last-known-good evidence.

The `SCC_AUTH_STATE` and inert Phase 1 `SCC_SQLITE` Durable Object bindings and migrations are declared in `wrangler.jsonc`.

## Deploy and connect

```sh
npm install
npm run type-check
npx wrangler versions upload
```

Do not shift production traffic directly after upload. Every candidate must pass the
SCHOOL bridge pre-traffic gate while it is attached to the active deployment at 0%:

```sh
npm run deploy:pretraffic-school-guard -- \
  --candidate <candidate-version-uuid> \
  --current <production-version-uuid>
```

The gate compares the candidate's binding metadata, runtime, placement, and handlers
against the current version; requires all critical bindings including the
`SCHOOL_BRIDGE_SECRET` secret binding; preserves the current version at 100%; and sends an
OAuth-protected request pinned to the 0% candidate with Cloudflare's version-override
header. The candidate must return its own `CF_VERSION_METADATA` ID, complete the narrow
Apps Script `probe_auth` exchange, and pass a read-only source-access probe for every
active SCHOOL Google source in canonical SQLite configuration. The source probe invokes
the real `collect_source` path, discards the returned source items, and returns only fixed
status codes, source IDs, and the executing Worker version ID. This catches an Apps Script
execution/source authorization failure that a secret-only probe cannot see. Any inspection,
OAuth, routing, version-identity, bridge-auth, source-access, or configuration failure
exits nonzero and leaves production at 100% current / 0% candidate. Only after `SCHOOL
bridge pre-traffic gate: PASS` may an operator promote the exact candidate version.

Upload tooling must supply the candidate's existing secret bindings through the normal
secure deployment channel. The gate verifies secret presence/type and behavior; it never
reads, prints, compares, rotates, stores, or returns secret values. This 0% version-override
path is used because preview URLs are not available for Workers with Durable Objects.
See Cloudflare's documentation for
[version overrides](https://developers.cloudflare.com/workers/versions-and-deployments/version-overrides/),
[version metadata](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/),
and [preview-URL limitations](https://developers.cloudflare.com/workers/versions-and-deployments/preview-urls/).

Add the deployed `/mcp` URL as a custom MCP connector in ChatGPT. Leave authentication on the connector’s OAuth flow; do not configure an arbitrary header or bearer token manually.

## Local production benchmark authentication

The benchmark keeps environment-variable compatibility and checks credentials in this order:

1. `SCC_BENCHMARK_TOKEN` from the process environment.
2. `SCC_MCP_LOGIN_SECRET` from the process environment.
3. `mcp_login_secret` from the existing `~/.scc-lite/credentials.json` local store.

The local store must be a regular JSON file inaccessible to group and other users (normally mode `0600`). It already holds SCC Lite's local Schoology developer credentials; adding `mcp_login_secret` reuses that store rather than creating a second credential system. The benchmark never prints credential values.

Use `--from YYYY-MM-DD --to YYYY-MM-DD` to measure a specific context window and `--dump` to inspect the returned payload. Context summaries report median, p75, p95, min, max, sample count, backend stage timings, Worker merge/serialization time, and response bytes. For example:

```sh
../benchmark --operation context --samples 9 --from 2026-08-20 --to 2026-09-03
../benchmark --operation context --samples 1 --from 2026-08-20 --to 2026-09-03 --dump
```

The source project is kept at `~/Documents/SCC-Lite/mcp-worker` because it contains the existing Wrangler deployment configuration and dependency lockfile. The two Apps Script files in `~/Documents/SCC-Lite` are the canonical spreadsheet-side production files.

Worker-to-Apps-Script HMAC canonicalization includes the HTTP method, operation, range fields, timestamp, nonce, and the lowercase hexadecimal SHA-256 digest of the exact request body encoded as UTF-8. The full JSON body is still sent unchanged and is verified against that digest before any operation runs.

## SCHOOL bridge scheduler

The SCHOOL Apps Script web app is refreshed by this Worker’s Cron Trigger, not by the unreliable Apps Script time-driven trigger. The Cron sends one authenticated JSON `POST` to the configured `SCHOOL_BRIDGE_URL`; the matching `SCHOOL_BRIDGE_SECRET` is a Wrangler secret and is never stored in this repository. During the active SQLite migration/debugging period, the configured schedule is temporarily `*/10 * * * *`. Before final collector architecture is complete, choose a steady-state per-provider cadence from observed provider rate limits, latency, freshness needs, Cloudflare quotas, Apps Script quotas, and differential-write telemetry; do not treat ten minutes as the permanent default.

Set the secret interactively before deployment:

```sh
npx wrangler secret put SCHOOL_BRIDGE_SECRET
```

The Apps Script `probe_auth` action authenticates only and performs no Drive, Docs,
Sheets, canonical-data, health, or lock operation. The Worker's authentication probe is
OAuth read-scope protected and returns only a fixed result code plus the executing Worker
version ID. Its separate source probe is also read-only and never returns source content.
Missing and mismatched secrets, upstream HTTP authorization, and source execution failures
use distinct fixed error codes; arbitrary upstream response bodies are never copied into
client responses.
