# SCC Lite production migration handoff

## Production files

- `SCC_Lite_Main.gs` is the HOME Apps Script. It owns recursive Schoology source discovery, current `SourceTargets`, `HomeSourceCache`, and the authenticated Apps Script API used by the Worker.
- `SCC_Lite_Bridge.gs` is the SCHOOL Apps Script. It follows `SCHOOL`-owned `SourceTargets` and owns only `SchoolSourceCache`.
- The production Worker is `/Users/developer/Documents/SCC-Lite/mcp-worker/src/index.ts`; its Wrangler project is `/Users/developer/Documents/SCC-Lite/mcp-worker`.

## Active architecture

`get_context` runs live Schoology reads in parallel with authenticated Apps Script reads of `HomeSourceCache`, `SchoolSourceCache`, and `ManualDone`. ChatGPT receives formal live Schoology facts, whole-year raw dated teacher evidence, machine-readable source health, and the user completion overlay. HOME and SCHOOL background jobs materialize compact target/system health state as reserved rows in their existing source-cache sheets, so steady-state requests derive health from the cache reads they already need instead of separately reading `SourceTargets` and `_System`. A compatibility fallback reads those sheets only if the reserved rows have not yet been created after deployment. Request-time code never performs source discovery or opens a teacher document.

Source rows are keyed by `section_id + date`. `get_context` exposes the selected row as the stable `SCCSRC1|owner|section|date` reference used by native `set_manual_note`; physical coordinates are never API identity. A successful refresh fully replaces only the refreshed section with the complete snapshot extracted from its current authoritative source; other sections are left intact. Discovery, access, parsing, and validation complete before cache mutation, so those failures retain the previous section snapshot. The source date is only a structural anchor date; due-date language remains raw teacher text. `ManualNote` survives replacement when the same canonical section/date remains.

Parser choice is based on detected source layout, never course identity. Supported layouts are row-per-date document tables, calendar grids whose date row is paired by column with the content row below, spreadsheet rows with a detected structural date column, and standalone units with an explicit leading date. Once a document establishes a weekday calendar layout, later month tables may omit repeated weekday headers. Consecutive spill rows resolve against the calendar heading across previous/current/next month boundaries. Unknown or ambiguous layouts fail closed without replacing the cache.

`SourceTargets.enabled=false` pauses HOME discovery/refresh for that section and prevents the SCHOOL bridge from consuming it. A refresh does not silently re-enable a disabled target.

When a rotating source is already SCHOOL-owned, newly selected replacement URLs remain on the SCHOOL bridge instead of being re-probed by HOME. First-time sources and sources previously owned by HOME still use the normal access classifier.

`ManualDone` and `Courses` are never rewritten by background refreshes. Foreground completion mutations scan the key column and update one row or append one row without explicit flushes. Native ManualNote mutations update only the selected cache cell and return confirmed state. Schoology remains GET-only. `SchoologyItems`, `RestrictedSources`, `LiveSyllabi`, and any other old generated-data tables are not read or written by the new refresh paths.

## Authentication boundary

The Worker exposes standard OAuth 2.1 authorization-code + PKCE endpoints and bearer-token verification for ChatGPT custom MCP connectors. No custom client header is required. `SCC_MCP_LOGIN_SECRET` is entered only in the browser authorization page; ChatGPT receives the resulting standard access/refresh tokens. A Durable Object makes authorization codes single-use.

The Worker-to-Apps-Script hop uses a separate HMAC shared secret in signed, replay-protected requests. The HOME Apps Script keeps `SCC_MCP_SHARED_SECRET` in Script Properties; the Worker keeps the same value as `SCC_APPS_SCRIPT_SHARED_SECRET`. Neither secret is returned or written to `_System`.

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

The parser/cache repair itself has only local/static validation so far. HOME and SCHOOL source reads and the real source layouts still require one live refresh from each Apps Script account after the repaired files are pasted. No deployment was performed during this repair.

Rollback copies of the pre-migration Apps Script files are under `.migration-backups/20260821-201701/`. The pre-migration Worker source is `/Users/developer/Documents/SCC-Lite/mcp-worker/src/index.ts.before-production-20260821-203447.bak`.

Repair-time backups of the immediately preceding canonical files are under `.repair-backups/20260822-150642/`.
The follow-up calendar-scope backup is under `.repair-backups/20260822-152840/`.
