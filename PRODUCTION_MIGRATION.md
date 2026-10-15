# SCC Lite production migration handoff

> Historical August 2026 migration record. Its Google storage architecture and deployment
> instructions are retired. See [the current Worker guide](mcp-worker/README.md) and
> [the SQLite-only deployment record](docs/quarter-transition-deployment-2026-10-15.md).

## Production files

- `SCC_Lite_Main.gs` is the HOME Apps Script. It owns recursive Schoology source discovery, current `SourceTargets`, `HomeSourceCache`, and the authenticated Apps Script API used by the Worker.
- `SCC_Lite_Bridge.gs` is the SCHOOL Apps Script. It follows `SCHOOL`-owned `SourceTargets` and owns only `SchoolSourceCache`.
- The production Worker is `/Users/developer/Documents/SCC-Lite/mcp-worker/src/index.ts`; its Wrangler project is `/Users/developer/Documents/SCC-Lite/mcp-worker`.

The production Apps Script identities are existing projects and are updated in place: HOME `SCC Lite` is Script ID `HOME_APPS_SCRIPT_ID_PLACEHOLDER`; SCHOOL/Bridge `SCC Bridge V2` is Script ID `SCHOOL_BRIDGE_SCRIPT_ID_PLACEHOLDER`. Do not create a new Apps Script project or replace either deployment.

## Active architecture

`get_context` runs live Schoology reads in parallel with authenticated Apps Script reads of `HomeSourceCache`, `SchoolSourceCache`, and `ManualDone`. ChatGPT receives formal live Schoology facts, whole-year raw dated teacher evidence, machine-readable source health, and the user completion overlay. HOME and SCHOOL background jobs materialize compact target/system health state as reserved rows in their existing source-cache sheets, so steady-state requests derive health from the cache reads they already need instead of separately reading `SourceTargets` and `_System`. A compatibility fallback reads those sheets only if the reserved rows have not yet been created after deployment. Request-time code never performs source discovery or opens a teacher document.

Source rows are keyed by `section_id + date`. `get_context` exposes the selected row as the stable `SCCSRC1|owner|section|date` reference used by native `set_manual_note`; physical coordinates are never API identity. A successful refresh fully replaces only the refreshed section with the complete snapshot extracted from its current authoritative source; other sections are left intact. Discovery, access, parsing, and validation complete before cache mutation, so those failures retain the previous section snapshot. The source date is only a structural anchor date; due-date language remains raw teacher text. `ManualNote` survives replacement when the same canonical section/date remains.

Parser choice is based on detected source layout, never course identity. Supported layouts are row-per-date document tables, calendar grids whose date row is paired by column with the content row below, spreadsheet rows with a detected structural date column, and standalone units with an explicit leading date. Once a document establishes a weekday calendar layout, later month tables may omit repeated weekday headers. Consecutive spill rows resolve against the calendar heading across previous/current/next month boundaries. Unknown or ambiguous layouts fail closed without replacing the cache.

`SourceTargets.enabled=false` pauses HOME discovery/refresh for that section and prevents the SCHOOL bridge from consuming it. A refresh does not silently re-enable a disabled target.

## Additive college LMS model

The existing LMS tabs remain in place and are extended through the HOME Apps Script API. `LmsCourses` and `CourseSources` describe the course and source identities; `WorkItems` is the canonical work table; `WorkEvidence` stores one observation per source item; `ManualState` is protected user authority; and `Reconciliation` records ambiguity, conflicts, and source disappearance. `LmsDataModel` remains the human-readable contract. The legacy `ManualDone` table is not migrated, deleted, or used for college work.

`import_course_plan` accepts structured records produced by ChatGPT from the course-plan PDF. Apps Script does not parse PDFs. Re-imports preserve `work_id` values for the same source item, mark omitted evidence inactive, and leave the canonical work row available. `sync_ics` accepts only Worker-parsed structured events; the Blackboard bearer URL is a Worker secret and never enters the workbook. `set_work_status` writes only `ManualState`. `check_integrity` is read-only. `get_context` returns the legacy context plus a `college` object and supports an explicit bounded term window while keeping the ordinary seven-day window.

Due precedence is manual override, active Blackboard ICS, course-plan PDF, optional REST, then the canonical work row. The Worker respects `X-PUBLISHED-TTL` / `refresh_mode`; failed or malformed ICS refreshes record health and retain last-known-good evidence.

Blackboard ICS is account-wide rather than course-scoped. The corrected `sync_ics` path prefers explicit course metadata, otherwise uses the configured course’s existing canonical WorkItems plus conservative mechanical title aliases and due-date agreement. It does not create WorkItems for unrelated events. Ambiguous candidates remain active evidence with an open reconciliation record; historical evidence from an earlier over-broad sync is inactivated and its event issue resolved when the same UID is now identified as out of scope. Canonical WorkItems, stable IDs, ManualState, and legacy ManualDone remain unchanged. `refresh_blackboard_ics` reports total parsed events as `event_count` and adds `scoped_event_count` and `ignored_event_count`.

When a rotating source is already SCHOOL-owned, newly selected replacement URLs remain on the SCHOOL bridge instead of being re-probed by HOME. First-time sources and sources previously owned by HOME still use the normal access classifier.

`ManualDone` and `Courses` are never rewritten by background refreshes. Foreground completion mutations scan the key column and update one row or append one row without explicit flushes. Native ManualNote mutations update only the selected cache cell and return confirmed state. Schoology remains GET-only. `SchoologyItems`, `RestrictedSources`, `LiveSyllabi`, and any other old generated-data tables are not read or written by the new refresh paths.

## Authentication boundary

The Worker exposes standard OAuth 2.1 authorization-code + PKCE endpoints and bearer-token verification for ChatGPT custom MCP connectors. No custom client header is required. `SCC_MCP_LOGIN_SECRET` is entered only in the browser authorization page; ChatGPT receives the resulting standard access/refresh tokens. A Durable Object makes authorization codes single-use.

The Worker-to-Apps-Script hop uses a separate HMAC shared secret in signed, replay-protected requests. The HOME Apps Script keeps `SCC_MCP_SHARED_SECRET` in Script Properties; the Worker keeps the same value as `SCC_APPS_SCRIPT_SHARED_SECRET`. Neither secret is returned or written to `_System`.
The canonical request retains the method, operation, `from`, `to`, timestamp, and nonce, and signs the lowercase hexadecimal SHA-256 digest of the exact UTF-8 request body rather than embedding the raw body. The body is still transmitted unchanged and verified before dispatch.

## Required deployment setup

HOME Apps Script Script Properties:

- `SCHOOLOGY_CONSUMER_KEY`
- `SCHOOLOGY_CONSUMER_SECRET`
- `SCC_MCP_SHARED_SECRET`

Worker secrets:

- `SCHOOLOGY_CONSUMER_KEY`
- `SCHOOLOGY_CONSUMER_SECRET`
- `SCC_APPS_SCRIPT_URL`
- `SCC_APPS_SCRIPT_SHARED_SECRET`
- `SCC_OAUTH_SIGNING_SECRET`
- `SCC_MCP_LOGIN_SECRET`
- `COLLEGE_BLACKBOARD_ICS_URL` (private bearer URL; never put it in Sheets, source code, or logs)

Set `SCC_MCP_RESOURCE_URL` to the exact public Worker `/mcp` URL when deploying behind a custom domain. The Durable Object binding is defined in `wrangler.jsonc`.

## Verification completed

- JavaScript syntax checks passed for both Apps Script files.
- Focused generic-layout fixtures passed in both Apps Script implementations for row-per-date Docs, paired-row calendar grids, later month tables without repeated weekday headers, previous/current/next-month spill rows, numeric and blank content rows, and spreadsheet sheet-boundary/header isolation.
- A source row containing “due Monday 8/24” remains on its structural source date and does not create a second anchor.
- Complete section replacement checks passed: old `[8/20, 8/21, 8/24]` plus successful new `[8/21, 8/25]` produces exactly `[8/21, 8/25]`; invalid replacement input leaves the original array unchanged.
- Weekend weekly-source rotation, narrow HOME/SCHOOL permission classification, disabled-target preservation, and omitted `ManualDone` metadata preservation received focused checks or static audit coverage.
- Worker TypeScript check passed.
- Worker lint passed.
- Wrangler dry-run passed with the `SccAuthState` Durable Object binding.
- Local OAuth discovery, PKCE exchange, bearer issuance, and authorization-code replay rejection passed.

- HOME source was pasted into the existing project and reloaded from Drive with the LMS API, 370-day window, conflict-reconciliation, and ICS-health markers present; its existing production deployment was updated in place to version 14 under deployment ID `LEGACY_DEPLOYMENT_ID_PLACEHOLDER`.
- SCHOOL/Bridge source was pasted into the existing project and reloaded from Drive with the bridge contract marker present; its existing deployment was updated in place to version 3 under deployment ID `SCHOOL_BRIDGE_DEPLOYMENT_ID_PLACEHOLDER`.
- The production Worker was deployed as version `6d633b4c-28f1-491d-81b2-560a3160c73a`; its production tool list includes the four additive LMS operations.
- The live PSY 1100 AU26 import completed with 63 canonical WorkItems and 63 WorkEvidence rows. Production `check_integrity` returned `ok: true`, zero unresolved reconciliation issues, zero duplicate candidates, and zero stale ICS sources.
- The secure ICS refresh path was exercised in production and returned `NOT_CONFIGURED` because `COLLEGE_BLACKBOARD_ICS_URL` is not yet present in the Worker secret store; no URL was written to the workbook or logs.

## Latest production verification — 2026-08-27

- HOME Apps Script was updated in the existing project and existing web-app deployment in place to version 17. The production `scc-lite-mcp` Worker was deployed in place as version `a3d72616-da24-4e94-a564-169c10ad9f76`.
- A forced production Blackboard ICS refresh completed with `status: OK`: 185 events parsed, 58 scoped to the configured course, 127 ignored as unrelated, 58 linked, and 0 unlinked.
- Production readback shows 63 canonical WorkItems with stable IDs, 248 total evidence rows, 185 total ICS evidence rows, and 58 active linked ICS rows. No canonical WorkItems were created, deleted, or renamed.
- The refresh resolved all 181 historical `UNLINKED_ICS_EVENT` reconciliation records. Two `CONFLICTING_DUE_DATE` records remain open for inspection; no ambiguous candidates, duplicate IDs, orphaned records, or stale ICS sources were found.
- `ManualState` remains empty and unchanged; the 13 legacy `ManualDone` rows remain unchanged. The final integrity result is `ok: false` only because the two genuine source conflicts remain open; active unlinked ICS events are zero and Blackboard ICS health is `OK` with no recorded error.

Rollback copies of the pre-migration Apps Script files are under `.migration-backups/20260821-201701/`. The pre-migration Worker source is `/Users/developer/Documents/SCC-Lite/mcp-worker/src/index.ts.before-production-20260821-203447.bak`.

Repair-time backups of the immediately preceding canonical files are under `.repair-backups/20260822-150642/`.
The follow-up calendar-scope backup is under `.repair-backups/20260822-152840/`.
