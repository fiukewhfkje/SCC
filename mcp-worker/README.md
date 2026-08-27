# SCC Lite production MCP

This Worker exposes exactly four tools:

- `get_context` — live Schoology facts, first-class dated teacher evidence, machine-readable source health, and `ManualDone`. Broad current-work answers must account for every distinct plausibly actionable teacher-source item in every relevant course; ambiguity is surfaced with a qualification instead of silently omitted.
- `mark_done` — authenticated `ManualDone=true` overlay.
- `unmark_done` — authenticated `ManualDone=false` overlay.
- `set_manual_note` — authenticated, idempotent append to the `ManualNote` cell identified by a stable `source_ref` from `get_context`.

Schoology stays GET-only. Teacher source discovery and cache refresh run in Apps Script; the question-time Worker never crawls Schoology folders or opens Google source files.

Teacher text remains raw for semantic interpretation. It does not need a Schoology match, explicit due date, or homework label to be relevant. The response contract tells the assistant to split multi-action rows, semantically deduplicate repeated mentions, distinguish tonight/tomorrow/upcoming work, respect Schoology submissions and `ManualDone`, and disclose incomplete source health.

Normal completion writes scan only the `ManualDone.item_key` column and update one physical row or append one row. Normal note writes resolve `SCCSRC1|owner|section|date` and update only `ManualNote`; exact retries do not duplicate a line. Both write tools return confirmed stored state and stage timings, so callers do not need a verification context read. Source refresh retains an existing note for the same canonical section/date.

Production before/after results and remaining Google latency are recorded in [`../WRITE_PERFORMANCE_2026-08-27.md`](../WRITE_PERFORMANCE_2026-08-27.md).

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
```

Set `SCC_MCP_RESOURCE_URL` as a non-secret Worker variable to the exact deployed MCP URL, normally `https://<worker-host>/mcp`. If it is omitted, the Worker derives that URL from the request origin.

The `SCC_AUTH_STATE` Durable Object binding and migration are already in `wrangler.jsonc`.

## Deploy and connect

```sh
npm install
npm run type-check
npx wrangler deploy
```

Add the deployed `/mcp` URL as a custom MCP connector in ChatGPT. Leave authentication on the connector’s OAuth flow; do not configure an arbitrary header or bearer token manually.

## Local production benchmark authentication

The benchmark keeps environment-variable compatibility and checks credentials in this order:

1. `SCC_BENCHMARK_TOKEN` from the process environment.
2. `SCC_MCP_LOGIN_SECRET` from the process environment.
3. `mcp_login_secret` from the existing `~/.scc-lite/credentials.json` local store.

The local store must be a regular JSON file inaccessible to group and other users (normally mode `0600`). It already holds SCC Lite's local Schoology developer credentials; adding `mcp_login_secret` reuses that store rather than creating a second credential system. The benchmark never prints credential values.

The source project is kept at `~/Documents/SCC-Lite/mcp-worker` because it contains the existing Wrangler deployment configuration and dependency lockfile. The two Apps Script files in `~/Documents/SCC-Lite` are the canonical spreadsheet-side production files.

## SCHOOL bridge scheduler

The SCHOOL Apps Script web app is refreshed by this Worker’s hourly Cron Trigger, not by the unreliable Apps Script time-driven trigger. The Cron sends one authenticated JSON `POST` to the configured `SCHOOL_BRIDGE_URL`; the matching `SCHOOL_BRIDGE_SECRET` is a Wrangler secret and is never stored in this repository. The configured schedule is `0 * * * *`.

Set the secret interactively before deployment:

```sh
npx wrangler secret put SCHOOL_BRIDGE_SECRET
```
