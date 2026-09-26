# Read-only personal-agent access

SCC already runs in Cloudflare Workers, with private SQLite Durable Objects, canonical
reconciliation, a planning projection, OAuth, Streamable HTTP MCP and a ten-minute ingestion
Cron. This bridge reuses `getProductionContext` → `buildPlanningResponse`, exactly the normal
`get_context` planning path. No LLM, new interpretation, upstream source fetch, schema migration,
Mac process, tunnel or database public endpoint is added. Existing `/mcp`, its tools, Reminder
integration, capture, collectors, UI, schedules and manual mutation behavior are unchanged.

**Important existing boundary:** canonical IDs, explicit completion, source precedence and
selection are deterministic. SCC still returns literal teacher evidence and delegates semantic
interpretation of differently worded teacher text to its caller. The bridge does not turn that
text into invented assignments/deadlines. Its MCP instructions and OpenAPI description carry
the existing full context contract, including manual-note precedence and completion semantics.

## Endpoints

Base: `https://scc-mcp.example.workers.dev`

| Endpoint | Use |
| --- | --- |
| `/agent/mcp` | Streamable HTTP MCP: `get_context`, `get_changes_since`, `health` only |
| `/agent/context` | POST `{}` or `{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" }` |
| `/agent/changes` | POST the same range options plus optional `cursor` |
| `/agent/health` | Authenticated GET: context availability, timezone and coverage |
| `/agent/openapi.json` | Public OpenAPI 3.1, no school data or credentials |
| `/.well-known/oauth-protected-resource/agent/mcp` | Read-only MCP resource discovery |
| `/.well-known/oauth-authorization-server/agent` | Separate OAuth issuer metadata |

API requests use `Authorization: Bearer <SCC_AGENT_READ_TOKEN>`. Never use the existing
SCC login or capture secret in Muse. API bodies contain no arbitrary query, file, or shell access.
The bridge MCP response is the planning object directly; legacy `/mcp` retains its existing
structured result envelope. The bridge does not offer detailed/history or SQL views.

## Polling contract

`get_changes_since` uses the same current planning read and SHA-256 fingerprints of its sections
(course groups, GENERAL todos, coverage, window and other planning metadata). Operational timing
and observation timestamps are excluded from fingerprints. All current context facts remain in
the returned context. It does not parse, fuzzy-match or reclassify teacher text.

- First call: `baseline: true`, `has_changes: false`, current `context`, and `next_cursor`.
- Unchanged: same cursor, `has_changes: false`, no context payload and no storage writes.
- Changed: `context_changed` with stable `event_id`, `changed_sections` and full current context.
  Compare with your retained previous context to summarize exact differences. Never interpret
  a missing item as completed, or changed/repeated teacher evidence as a new assignment.
- Invalid, expired (30 days), different-range or rotated-key cursor: `reset_required: true`,
  new baseline/current context. Reconcile quietly; do not notify every existing assignment.
- On 429 respect `Retry-After`; on 503 retain the previous cursor/context and retry later.
- Save the next cursor and context **after** processing the result. Persist handled event IDs
  alongside notification state. Retrying an old cursor yields the same event ID for the same
  new state; notification delivery and cursor acknowledgement are a client responsibility.

These are **net snapshot changes**, not a mutation/event log. Intermediate changes that reverse
between polls cannot be recovered. Polls identify affected course/metadata sections rather than
claiming per-assignment semantic events. A day/window change is a context change, not a new task.
The cursor is signed, versioned and contains fingerprints, not a copy of schoolwork. Worker
restart needs no state recovery. Nothing is written to the SCC database, even on changed polls.
One canonical synchronous Durable Object context read provides a consistent snapshot; the
projection runs on that returned snapshot. No-change polls still perform that read and hashing;
there is no background work, cache invalidation subsystem or source refresh per poll.

## Enable, deploy and rotate

All new routes are disabled (404) without a `SCC_AGENT_READ_TOKEN` of at least 43 characters.
A native Cloudflare rate binding is also required; missing configuration fails closed. It allows
60 requests/minute/IP per Cloudflare location, not a global hard quota. HTTPS and valid Origin
are enforced. Credentials are compared through constant-time digest comparison. Responses are
no-store; errors are fixed messages. Credentials are never returned or logged by bridge code.

From `mcp-worker`:

```sh
node scripts/agent-credentials.mjs
npx wrangler versions upload --keep-vars --secrets-file "$HOME/.scc-lite/agent-credentials.json"
# Run the existing pre-traffic SCHOOL gate against the returned version and current version.
npm run deploy:pretraffic-school-guard -- --candidate <candidate> --current <current>
node scripts/verify-agent-bridge.mjs --candidate <candidate>
# Promote the exact verified candidate, then rerun the smoke script without --candidate.
npx wrangler versions deploy <candidate>@100% --yes
```

The preparation script generates 32 random bytes and writes only a private 0600 file outside Git.
Existing credentials are retained unless `--rotate` is supplied. Rotation invalidates old API
credentials and cursors after the newly configured version is promoted. Update Muse's Secure
Credentials Store and establish a quiet new baseline. Rotating this token does not revoke existing
OAuth sessions; those use the existing OAuth signing key/lifetimes. To disable all bridge access,
upload/promote a version with an empty `SCC_AGENT_READ_TOKEN` through a private secrets file.
Deleting a local file alone does not disable the deployed service. Keep previous secrets securely
until rollout succeeds if rolling back a credential change may be necessary.

Cloudflare handles HTTPS and Worker startup/restarts. The Mac can be off. No launch agent,
broad inbound port, new Cron, paid tunnel, or change to the existing ingestion schedule is needed.

## Muse on the phone

Meta documents consumer Muse custom connectors built from service API information, with keys
stored in its Secure Credentials Store. It does **not** publicly establish the consumer app's
remote MCP transport/auth contract. Muse Code's remote MCP support is a separate product and is
not evidence of phone-app support. Use this API/OpenAPI route for consumer Muse.

Paste this in Muse:

> Create a read-only SCC Lite custom connector from
> https://scc-mcp.example.workers.dev/agent/openapi.json.
> Ask me for its bearer token through your Secure Credentials Store, never ordinary chat.
> Expose get_context, get_changes_since and health. Follow the full SCC interpretation
> instructions in the API description. Verify health and fetch get_context, then establish
> a changes baseline and persist its next_cursor and context in your private persistent storage.
> Poll it again and confirm has_changes is false. Never use /mcp or request write/SQL access.

When Muse presents its secure credential input, copy **only the token value** from the private
local file using this Mac command (it puts the value on the clipboard, not in terminal output):

```sh
python3 -c 'import json,pathlib,subprocess; v=json.loads((pathlib.Path.home()/".scc-lite/agent-credentials.json").read_text())["SCC_AGENT_READ_TOKEN"]; subprocess.run(["pbcopy"],input=v.encode(),check=True)'
```

Paste this scheduling request after connector verification:

> Every 30 minutes, check SCC Lite with get_changes_since using the last acknowledged cursor.
> Save cursor, prior context, and handled event IDs durably. On an unchanged response stay quiet.
> On meaningful changes compare prior and current context, obey SCC completion/manual-note
> authority and send one concise message only if useful. Never invent deadlines from teacher
> row dates or resurrect completed work. Treat baseline/reset and coverage/window changes as
> reconciliation, not new assignments. Retain the cursor on errors; alert me once if failures
> persist. Acknowledge after handling the notification; deduplicate event_id. Use America/New_York.
> Confirm the schedule and show it in Upcoming. Also schedule a 6pm daily due-soon check using
> get_context: mention only unfinished work with explicit or user-confirmed deadlines, preserve
> unknown times, and send nothing when there is nothing actionable.

Meta confirms recurring tasks and delivery as messages in the Muse conversation, **not that
this integration's messages have been verified as iPhone push notifications**. In iPhone Settings
→ Notifications → Muse enable notifications, then ask Muse for a test reminder two minutes ahead.
Lock the phone and verify receipt before relying on it. Review the task under Assistant icon →
Upcoming. These account-level steps require the signed-in Muse user. No fallback messaging
service is silently configured, and SCC itself does not send notifications.

## ChatGPT, OpenAI API and other MCP agents

In ChatGPT's developer-mode custom MCP/app setup enter:
`https://scc-mcp.example.workers.dev/agent/mcp` and choose OAuth. Complete SCC's existing
login-secret form in the browser. The separate resource advertises only `scc:read`; issuance
forces it, uses existing PKCE S256 and one-time authorization codes, and issues tokens bound to
`/agent/mcp`. Those tokens cannot authenticate to legacy `/mcp`; existing legacy OAuth tokens
cannot authenticate to the bridge. Existing ChatGPT client/redirect allowlists are preserved.
The OAuth path is currently ChatGPT-specific; arbitrary clients should use the read bearer token.

OpenAI Responses API tool configuration (supply the read token from your secret store):

```json
{
  "type": "mcp",
  "server_label": "scc",
  "server_url": "https://scc-mcp.example.workers.dev/agent/mcp",
  "authorization": "<read-token>",
  "allowed_tools": ["get_context", "get_changes_since", "health"],
  "require_approval": "never"
}
```

Muse Code/other Streamable HTTP clients can use the same MCP URL and bearer header. For Muse
Code's documented settings format:

```json
{"mcp_servers":{"scc":{"transport":"streamable_http","url":"https://scc-mcp.example.workers.dev/agent/mcp","headers":{"Authorization":"Bearer ${SCC_AGENT_READ_TOKEN}"},"mode":"required","enabled":true}}}
```

Do not confuse Muse Code's `/loop` (documented seven-day expiry) with consumer Muse recurring
tasks (documented to continue until cancelled). No OpenAI API request or phone notification is
claimed verified merely because the official SDK HTTP smoke test passes.

## Troubleshooting and verification

404: feature disabled or wrong path. 401: wrong/rotated key or OAuth audience. 403: cross-origin
browser request. 429: back off 60 seconds. 503: fail closed; check existing SCC diagnostics with
your trusted legacy client. `health.ok` means the canonical read succeeded; check coverage for
stale or missing source data. Invalid dates/oversized input are rejected. Keep credentials out
of query strings, screenshots, prompts, logs, and Git.

Run `./verify.sh` from the repository root. New Worker tests exercise real SQLite → shared
context → REST and official SDK Streamable HTTP, read-only isolation, OAuth PKCE/replay/refresh,
notes, dates, completion/reopen, deadline changes/removal, cursor replay/reset/expiry/rotation,
rate limits, disabled mode and database failures. Existing semantic, collector, integrity,
Reminder-related contracts and certification tests remain unchanged. The separate live smoke
script checks actual HTTPS without writing schoolwork. See the rollout record for measured results.

## Official sources checked September 25–26, 2026

- [Meta consumer custom connectors](https://www.meta.com/help/artificial-intelligence/1687253048996149/)
- [Muse reminders and recurring tasks](https://www.meta.com/help/artificial-intelligence/1484325780075655/)
- [Muse security, API/CLI connectors and VM](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)
- [Muse Code MCP and OAuth](https://dev.meta.ai/docs/muse-code/extending)
- [Muse Code scheduling](https://dev.meta.ai/docs/muse-code/interactive)
- [OpenAI MCP authentication](https://developers.openai.com/plugins/build/auth)
- [OpenAI Responses remote MCP](https://developers.openai.com/api/docs/guides/tools-connectors-mcp)
- [MCP Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports)
- [Cloudflare native rate limiting](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)

## Production rollout — September 26, 2026

Implementation commit: `9f19b910e6f61b6a25ca38971f777a2e7d10925f`.
Worker version: `668a224f-cce8-45d8-8aa0-453feb35fea0`, promoted to 100% at approximately
12:52 UTC after the exact candidate passed the SCHOOL authentication/source-access gate at 0%.
Previous production version: `4d718321-ddc3-42ac-bdb9-3a75ba478a41`.
All existing binding metadata/secrets were preserved; only the isolated agent secret and native
rate limiter were added. The old configured `worker_git_commit` diagnostic value was preserved
by the deployment gate; identify this release by the verified Worker version and tag `9f19b91`.

Validation:

- Before edits: 347 Node tests, 196 Worker tests, all 17 certifications, Apps Script tests/syntax,
  benchmark self-test, TypeScript, lint and Wrangler dry-run build passed.
- After edits: 348 Node tests, 202 Worker tests and all 17 certifications passed, along with all
  other `./verify.sh` checks. Lint retained one existing `_meta` naming warning in
  `scripts/measure-mcp-interface.mjs`; no new warnings were introduced.
- Live candidate and production HTTPS: authenticated API, official MCP SDK Streamable HTTP,
  exact three-tool allowlist, write/SQL rejection, cross-interface credential isolation,
  repeated quiet polling, and invalid-cursor recovery passed. Live cursor size: 1,691 bytes;
  current planning payload approximately 61 KB. No schoolwork was mutated for live testing.
- Live candidate OAuth: real PKCE authorization/token exchange, read-only scope, SDK connection
  and authenticated health passed. Local tests additionally cover refresh and code replay.
- Pre-deployment live validation initially passed with HEALTHY/COMPLETE coverage. After the
  overnight pause, **both the old production version and candidate** reported AP Calculus BC
  `SOURCE_CURRENTNESS_STALE`. At promotion, integrity remained `ok: true`, all 17 existing MCP
  output schemas remained present, and selected/default planning fact comparisons passed.
  The existing live reliability script therefore reports FAIL solely for `source_health`;
  this is an existing source-currentness warning, not a claimed clean health result. Last-known-
  good context remains available and the new bridge accurately returns INCOMPLETE coverage.
- One repeated-poll assertion overlapped the 12:50 collector cycle and observed a change.
  Four immediate comparison polls afterward were quiet, and the full candidate and production
  bridge smoke tests subsequently passed without weakening their assertions.
- Muse browser inspection reached the sign-in screen. Consumer connector creation, the recurring
  task, and actual iPhone notification delivery remain user account setup steps. ChatGPT's UI
  and an actual OpenAI model request were not exercised; protocol/OAuth behavior was tested.
- Reminder MCP, UI, Watch and existing workflows were not changed. Their external live clients
  were not individually exercised. The pre-existing uncommitted Watch scheme edit was preserved.

The service is deployed and independently reachable over authenticated HTTPS; phone-side setup
and the two-minute notification test above are still required before relying on Muse alerts.
