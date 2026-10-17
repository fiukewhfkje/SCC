# SCC Lite production MCP

See the [local testing guide](../docs/testing.md) for the complete repository
verifier, focused suite commands, and shared test helpers.

SCC has **one canonical tool registry/contract**, registered by `createServer`
through `src/mcp-contract.ts`. `/mcp`, `/agent/mcp`, `/agent/tools/{tool}`, and
generated OpenAPI are adapters over that registry, not separate generations or
competing APIs. ChatGPT and Muse intentionally have identical user-facing tools.
The registry's minimal policy drives shared authorization/scheduling guards,
MCP metadata, OpenAPI extensions and the
[generated tool-policy reference](../docs/consumer-interpretation.md#canonical-tool-policy).
See [consumer setup](../docs/remote-agents.md) for transports and refresh steps.

The [October 2 repository audit](../docs/repository-audit-2026-10-02.md) records
the latest focused local validation and its production-verification limits.

This Worker exposes the existing school tools plus additive college LMS tools:

- `get_context` — live Schoology facts, first-class dated teacher evidence, undated source-level Google Doc paragraphs, machine-readable source health, `ManualDone`, and compact college work. If a college course has no work in the requested window, it returns up to three nearest unfinished upcoming items instead of silently omitting the course. Broad current-work answers must account for every distinct plausibly actionable teacher-source item in every relevant course; ambiguity is surfaced with a qualification instead of silently omitted.
- `mark_done` — authenticated `ManualDone=true` overlay.
- `unmark_done` — authenticated `ManualDone=false` overlay.
- `set_manual_note` — authenticated, idempotent set/complete replacement of one current teacher-row `manual_note`, identified by the exact `source_ref` from `get_context`; `note: null` clears it.
- `import_course_plan` — preview or atomically commit ChatGPT-interpreted course-plan records through the Phase 6 SQLite-authoritative mutation envelope. Preview is non-mutating; commit requires the exact proposal token, replans current conflicts, supports mutation receipts and optimistic entity versions, performs bounded differential writes..
- `set_work_status` — set `DONE`/`NOT_DONE` and optional manual overrides on one stable SCHOOL or college `work_id` in `ManualState`.
- `check_integrity` — read-only audit of duplicates, orphaned state, conflicts, unresolved reconciliation, and stale sources.
- `refresh_blackboard_ics` — fetch the private ICS only from the Worker secret, parse structured events, and synchronize evidence.
- `create_manual_task`, `create_todo`, `update_manual_task`, `set_manual_task_status`, and `delete_manual_task` manage independent SCHOOL tasks and GENERAL todos.

Trusted Chromebook Quick Capture uses authenticated `POST /capture` with exact `raw_text`, a required stable `mutation_id`, source, and optional explicit `captured_at`, timezone, and due time. Each capture immediately creates one ACTIVE GENERAL todo. Its full original text and provenance remain in `capture`, even when the display title is shortened to 500 characters. Retry IDs remain unique after ordinary mutation receipts expire. DONE and DELETED captures are never recreated by retries.

The sideloaded SCC Capture Watch app, complication, and backend AI dictation service
are retired. Watch capture now goes through the Muse WhatsApp side chat and the
canonical user-authorized tools described in [consumer setup](../docs/remote-agents.md).
Historical Watch captures and their retry/provenance compatibility remain readable;
the shared Quick Capture route and credential still serve Chromebook users.

The former `/inbox/capture` URL is a compatibility adapter to the same creation path for installed clients. Staging tools and mutations are retired. Schema 15 migrates pending captures exactly once; processed capture records remain as a read-only provenance and deduplication archive. No later import is necessary.

Provider assignments with retained but entirely inactive evidence are excluded from current
context when every supporting provider source is active and has fresh successful collector
health at least as recent as the evidence. Missing health, unknown freshness, incomplete or
failed collection, stale coverage, active evidence, and independent source authority preserve
last-known work. Explicit manual reopening or overrides also preserve it. This is a read-time
selection rule: canonical status, evidence, completion and provider IDs are unchanged, and
reappearing evidence restores the same work ID. Replacement titles are never fuzzy-merged.
`check_integrity.inactive_provider_work` reports canonical ACTIVE rows suppressed by this rule;
these handled withdrawals are informational and do not alone make integrity `ok: false`.
Historical rows remain available through read-only SQL. No migration or backfill is required.

Canonical SCHOOL and college work use `set_work_status` with the exact `work_id`. Provider refresh never replaces explicit ManualState. `mark_done`/`unmark_done` remain for source fragments and legacy identities without a canonical WorkItem. Exact provider assignment/event links share completion; no English matching is added. Completed work leaves actionable planning branches, with recent/relevant completion references retained. Historical data remains in detailed/history reads and SQL; unfinished canonical school work does not age out.

Schoology stays GET-only. The Worker owns routine source discovery, scheduling, and canonical
ingestion. Its scheduled handler uses a secret-authenticated self-relay into the Worker fetch
runtime, which calls the Apps Script web app to open school-account Google sources. The
question-time `get_context` path never crawls
Schoology folders or opens Google source files. Apps Script remains the narrow read/permission
boundary for Google sources the Worker account cannot open directly.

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
the SCHOOL path is raw Apps Script push extraction → the same Worker classifier →
collector ingestion. Both land in canonical SQLite before `get_context`. The normal read
is SQLite-only, bounds source-level document context to 250 active sources, does not
reconstruct structure from raw collector state, and adds no Google or Apps Script call.
Invalid stored structure is isolated to its record, returned as unavailable structure,
and surfaced for both current and historical records by integrity and diagnostics. First-class
`ManualTask` records remain separate user authority and are not derived from or mutated by
teacher-source parsing.

The college model is additive and does not migrate or rewrite legacy `ManualDone`. Every canonical college item has a stable `work_id`; every source observation is separate `WorkEvidence`; source disappearance marks evidence inactive and opens `Reconciliation` without deleting the work item. Due precedence is `ManualState` override, active Blackboard ICS, course-plan PDF, optional REST, then the canonical work row. Ambiguous source matches remain visible as reconciliation issues. The broad context endpoint accepts a bounded explicit term window (up to 370 days) while preserving the legacy seven-day default. Normal non-conflicting items return only their authoritative evidence record; conflicting items retain their complete evidence set, and unresolved reconciliation is filtered to returned work plus course-level issues with summary counts.

Course-plan PDF interpretation belongs to ChatGPT. The Worker accepts only a resolved structured proposal and performs deterministic identity, schema, date, provenance, duplicate, precedence, and conflict checks. In-class assessments use nullable `assessment_date` (`YYYY-MM-DD`) rather than fabricated clock times; online availability, submission deadline (`due_at`), and late window remain separate facts. `QUIZ`/`TEST` assessment dates enter normal SQLite-authoritative context 14 days ahead, while `MIDTERM`/`EXAM`/`FINAL_EXAM` enter 30 days ahead. Boundaries are inclusive, explicit ranges can retrieve items outside those windows, and all assessments remain stored.

Blackboard ICS feeds are account-wide. The SQLite collector checks explicit course identifiers, preserves independently established pre-collector UID bindings, and otherwise requires mechanical title identity plus nearby due-date agreement with independently sourced course work. Collector-created items cannot establish their own membership. Unverified entries remain in the stored collector snapshot, do not create current course WorkItems, and existing unverified evidence is inactivated on the next successful collection (including unchanged/304 responses). WorkItems, IDs, manual state and historical evidence are not deleted. Nearby unverified account events are reported without course attribution and make planning coverage incomplete.

Normal planning selects nearby teacher anchors (seven days before the requested start through the end), their latest revisions, and each course's latest available anchor when nearby evidence is absent. Explicitly reopened evidence, notes, and undated document context remain available. Current Schoology assignments and canonical unfinished school work survive old dates/cache rotation; past calendar events do not become overdue assignments. College overdue work uses a 30-day lookback before the requested start, extended by an open late window or explicit manual authority. Old or distant conflicts do not independently force inclusion. Selection exclusions are reported and never imply completion. Detailed/history retain forensic evidence; the canonical database and collectors remain authoritative. See `../docs/planning-audit-2026-09-14.md` for the audit and measurements.

Normal completion writes scan only the `ManualDone.item_key` column and update one physical row or append one row. Normal note writes resolve `SCCSRC1|owner|section|date` and update only `ManualNote`; exact retries do not duplicate a line. Both write tools return confirmed stored state and stage timings, so callers do not need a verification context read. Source refresh retains an existing note for the same canonical section/date.

Production before/after results and remaining Google latency are recorded in [`../WRITE_PERFORMANCE_2026-08-27.md`](../WRITE_PERFORMANCE_2026-08-27.md).

## SQLite authority and historical migration foundation

Phase 1 registers a separate SQLite-backed `SccDurableObject` through the `SCC_SQLITE` binding. Its explicit, versioned schema and typed repository helpers live in `src/scc-sqlite.ts`; Workers-runtime migration tests live in `tests/scc-sqlite.worker.test.ts`. Application migrations are tracked in `_sql_schema_migrations` rather than `PRAGMA user_version`.

SQLite is the sole canonical read/write authority. Collectors ingest directly into `SCC_SQLITE`; `get_context` reads stored state, and manual mutations commit only canonical rows, entity versions and idempotency receipts. No downstream spreadsheet is required.

## Backend reliability fixes (2026-09-25)

Exact capture retries resolve stored provenance before write-budget reservation. They remain
read-only and succeed at the budget hard stop; conflicting payloads still fail and new captures
still require budget. No schema migration or capture rewrite is required.

Blackboard and Schoology fetches have a 30-second deadline per HTTP request, including body
consumption. Decoded response bodies are bounded while streaming (5,000,000 characters for
Blackboard, 2,000,000 for Schoology). Failed Blackboard body reads record incomplete provider
health and preserve last-known evidence. Unexpected failures in one configured source are
reported as `COLLECTOR_SOURCE_FAILED` and do not prevent later sources from running. Global write-budget failures still halt the run. Scheduling
intervals and sequential provider request ordering are unchanged.

Explicit `STATUS:CANCELLED` on a complete Blackboard event is retained in the collector snapshot.
Ingestion inactivates only that source's evidence; canonical work, manual overrides, completion,
and historical data remain. Cancelled observations are excluded from unverified-account-event
warnings. Reappearing events reuse the existing work identity. Malformed/incomplete events still
fail closed; this is not a general recurrence or cancellation-tombstone parser.

ICS timezone conversion handles transition mornings and follows RFC 5545 for repeated local
times (first occurrence) and nonexistent local times (pre-transition offset). Duplicate UID
validation uses a map while preserving conflicting-duplicate rejection.

Collector configuration returns scheduling metadata without copying stored `result_json`
snapshots. Snapshots remain available to ingestion, context assembly, and read-only SQL.
Read-only SQL accepts `CASE … END` expressions while still rejecting transaction statements,
multiple statements, and persistent write plans.

See [the implementation and validation notes](../docs/backend-reliability-2026-09-25.md).

## Authentication

The `/mcp` endpoint uses the standard OAuth 2.1 authorization-code + PKCE flow expected by ChatGPT custom MCP connectors:

1. ChatGPT discovers `/.well-known/oauth-protected-resource` after the Worker returns a normal OAuth bearer challenge.
2. ChatGPT uses the Worker’s authorization and token metadata.
3. The user signs in on `/oauth/authorize` with the deployment’s `SCC_MCP_LOGIN_SECRET`.
4. ChatGPT receives and refreshes a standard bearer token. No custom client header is required.

`SccAuthState` stores single-use authorization codes, Google authorization flows and encrypted grants. Code and Google-flow consumption rechecks state atomically after external budget accounting, so concurrent requests cannot both consume the same credential. The bearer token is audience-bound to the MCP resource URL and has a short lifetime.

## Required configuration

The Worker uses direct HOME Google OAuth and provider credentials. The SCHOOL Apps
Script is a read-only teacher-document permission boundary and writes no application storage.
Configure the Worker secrets:

```sh
npx wrangler secret put SCHOOLOGY_CONSUMER_KEY
npx wrangler secret put SCHOOLOGY_CONSUMER_SECRET
npx wrangler secret put SCC_OAUTH_SIGNING_SECRET
npx wrangler secret put SCC_MCP_LOGIN_SECRET
npx wrangler secret put COLLEGE_BLACKBOARD_ICS_URL
npx wrangler secret put SCC_WRITE_BUDGET_RECOVERY_SECRET
npx wrangler secret put SCC_INBOX_CAPTURE_SECRET
```

`SCC_INBOX_CAPTURE_SECRET` protects only the direct capture route; it does not grant MCP access
and is stored only in the Quick Capture Apps Script's `SCC_QUICK_CAPTURE_SECRET` Script Property. If it is unset, the route returns
`404`.

The standalone Apps Script Quick Capture page also requires these Script Properties:

- `SCC_QUICK_CAPTURE_URL` — the exact HTTPS Worker URL ending in `/capture`.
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

The `SCC_AUTH_STATE` and canonical `SCC_SQLITE` Durable Object bindings and migrations are declared in `wrangler.jsonc`.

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
  --current <production-version-uuid> \
  --expected-commit <full-candidate-git-commit>
```

The gate compares the candidate's binding metadata, runtime, placement, and handlers
against the current version; requires all critical bindings including the
`SCHOOL_BRIDGE_SECRET` secret binding; preserves the current version at 100%; and sends an
OAuth-protected request pinned to the 0% candidate with Cloudflare's version-override
header. The candidate must return its own `CF_VERSION_METADATA` ID and prove that the existing
shared secret authenticates and every active SCHOOL Google source is accessible through the existing bridge. Any inspection, OAuth, routing, version-identity, authentication, source-access, or configuration failure leaves production at 100% current / 0% candidate. Only after the gate reports PASS may the exact candidate be promoted.

Upload tooling must supply the candidate's existing secret bindings through the normal
secure deployment channel. The gate verifies secret presence/type and behavior; it never
reads, prints, compares, rotates, stores, or returns secret values. This 0% version-override
path is used because preview URLs are not available for Workers with Durable Objects.
See Cloudflare's documentation for
[version overrides](https://developers.cloudflare.com/workers/versions-and-deployments/version-overrides/),
[version metadata](https://developers.cloudflare.com/workers/runtime-apis/bindings/version-metadata/),
and [preview-URL limitations](https://developers.cloudflare.com/workers/versions-and-deployments/preview-urls/).

After promotion, apply triggers and verify actual scheduled collection before calling
the release complete. Version uploads do not apply trigger configuration. Capture the
promotion time in UTC and run:

```sh
npx wrangler triggers deploy
npm run verify:contract
npm run verify:scheduled -- \
  --expected-version <promoted-version-uuid> \
  --expected-commit <full-candidate-git-commit> \
  --since <promotion-time-in-ISO-8601>
```

The scheduled gate performs read-only diagnostics. Every active source must record
successful refreshes after the supplied time in two consecutive ten-minute slots,
with healthy coverage and clean integrity. Cached health and repeated observations
of one refresh cannot pass. Allow up to 25 minutes; a timeout blocks completion and
requires investigation. Scheduled handler failures propagate after both provider
groups have been attempted, and structured start/finish logs identify the deployed
version without including source contents or credentials.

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

## SCHOOL source scheduler

The ten-minute Worker Cron authenticates to `/internal/school-collector-relay` with the existing
`SCHOOL_BRIDGE_SECRET`. That fetch-runtime handler selects due SCHOOL targets, calls the Apps
Script `collect_source` action, validates and classifies the response, and performs canonical
ingestion. `setupSccLiteBridge()` removes legacy Apps Script scheduling triggers and installs
none. Apps Script remains only the native school-account Docs/Sheets reader.

Set the secret interactively before deployment:

```sh
npx wrangler secret put SCHOOL_BRIDGE_SECRET
```

The Apps Script `doPost` probe and collection actions are narrow production reader surfaces.
Routine scheduling uses `collect_source`; `probe_auth` is deployment diagnostics only.
Missing/mismatched shared secrets, invalid configured targets, and ingestion failures use fixed
error codes; arbitrary source or upstream
response bodies are never copied into client responses.

## Teacher scheduling and current notes

The live `get_context` contract assigns semantic interpretation of chronological teacher rows to the model. A row date identifies class activity, not an automatic homework deadline. Nearby repeated/differently worded work can be one ongoing assignment. When a likely ready-by point is inferred rather than explicit, ask the user before persisting any clarification.

Planning authority is: user-confirmed manual scheduling note > every provider/LMS due date > explicit teacher scheduling evidence > imported course plan > model inference > raw row/date appearance. Use an existing confirmed date without re-asking or surfacing weaker conflicts; revisit only for explicit user changes/removal or provenance/conflict questions. Confirmed work needed in class Thursday means Wednesday night for personal planning unless otherwise specified; do not fabricate a clock time, and preserve an exact user-supplied time.

`set_manual_note` stores the complete current user-provided/user-confirmed clarification. Strings replace, never append; null clears. Later corrections replace the old note. Receipts include `source_ref`, `previous_note`, `manual_note` (null when absent), and `entity_version`. Reuse `mutation_id` for exact retries and pass the current `expected_version` when available. Existing optional version protection remains: callers omitting it do not receive compare-and-set protection.

Compatibility: callers that previously sent additions must now send the entire desired note. Existing stored notes are not rewritten. Historical idempotency receipts replay unchanged and may omit `previous_note`. No database migration is needed. Clearing uses the existing empty-note storage representation; context may omit the empty note. Raw source, canonical/provider deadlines, completion, and equivalence remain unchanged. Approval and semantic reasoning are model instructions, not backend-verifiable conversational guarantees. See [the multi-day scenario](../docs/teacher-scheduling-notes.md).

## Canonical MCP and planning contract v4

The current [response contract](../docs/mcp-response-contract-v4.md) and
[release verification](../docs/planning-v4-release.md) describe the deployed interfaces.

ChatGPT `/mcp`, Muse `/agent/mcp`, and `/agent/tools/{tool_name}` use one
registry, schemas, validation, responses, descriptions and mutation implementation.
Both user-facing integrations support the same read/write tools. Writes preserve
authenticated caller attribution and require explicit `user_authorization`;
scheduled requests reject semantic writes and may claim only question metadata.
Old read-only OAuth grants require reauthorization. Refresh consumer tool lists
and API schemas after deployment. See [remote integration setup](../docs/remote-agents.md).

Required actionable work defaults to NOT_DONE/ACTIONABLE/ACTION_REQUIRED until
explicit user DONE or trusted positive completion evidence. Weak Schoology
metadata is not proof. Optional work/events remain informational; genuine
requirement, identity or evidence conflicts remain ambiguous. Schema 19 stores a
fixed 2026-10-04 cutover: earlier provider-only work stays HISTORICAL/INFORMATIONAL
unless explicitly reopened. Teacher-backed and user work retain their authority.
Refresh does not change the cutover or reopen history. Existing manual states,
equivalence links and source histories are preserved.

Confirmed in-class assessments are informational UPCOMING/TODAY/HISTORICAL;
they never need DONE to avoid overdue status. Makeups and explicit reopens remain
actionable. `set_assessment_classification` persists ASSESSMENT, NOT_ASSESSMENT,
or removes the override with UNCLASSIFIED. User decisions outrank providers.
Keyword candidates are provisional questions only. Morning-of prompts are claimed
once; at 15:00 Eastern an unanswered candidate becomes low-priority informational
UNRESOLVED, without completion or homework inference. Answer planning first and
ask at most two useful unresolved questions.

`set_manual_note` accepts exactly one `work_id` or `source_ref`: a string replaces
the current annotation, null clears. Canonical notes never create completion
state. Clearing a DONE work note leaves status and its completion timestamp intact.
Imported teacher/source text is immutable. Note appending through work status is
retired; use the same note tool for either target.

### Compact planning and forensic access

Normal `get_context(view="planning")` is built inside SQLite's Durable Object
and crosses the internal boundary already compact. It contains relevant work,
nearby teacher rows, manual notes, completion exclusion references, college work,
coverage warnings, and assessment questions. Literal document excerpts select
explicit date mentions plus neighboring undated context; no blank-date inheritance
is asserted. Excerpts are bounded to 40 lines/8,000 characters per source; unknown
dates or limits produce a review flag and detailed retrieval instructions.

Full documents, parsed structures, raw provider evidence, completion provenance,
and stored histories remain available in detailed context and read-only SQL.
No source information is deleted to compact planning. Row dates remain source
anchors, not automatic due dates. Current sources outrank historical snapshots;
manual scheduling notes remain user authority. [Teacher-source hardening](../docs/teacher-source-hardening.md)
remains the ingestion preservation contract.

Lightweight performance logs and MCP `_meta.performance` expose validation,
execution, serialization, bytes and section sizes; reads also expose SQLite/build
and internal round-trip timings. No telemetry database rows are written. Run the
fixture-only benchmark with:

```sh
node --experimental-strip-types scripts/benchmark-planning-v4.mjs
```

See [the v4 release report](../docs/planning-v4-release.md) for measured results,
migration/rollback boundaries and pending production verification.
