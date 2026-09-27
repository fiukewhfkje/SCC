# Agent assessment capability update — September 27, 2026

The bearer-authenticated Muse bridge now has one narrow reversible write:
`acknowledge_today_assessment` / `POST /agent/assessment`. Existing OAuth read sessions
remain read-only. Refresh the connector from the existing OpenAPI URL; keep its credential
and working User-Agent. Muse performs semantic classification; the backend enforces signed
exact today identities, current state, weekday after-3-PM timing, provenance and guarded undo.
No backend model or paid inference call is used. Candidate scope is not an assessment label.
See [the contract, audit and release report](planning-assessments-2026-09-27.md).
The general read-only restrictions below apply to every other operation.

# Personal-agent access

SCC already runs in Cloudflare Workers, with private SQLite Durable Objects, canonical
reconciliation, a planning projection, OAuth, Streamable HTTP MCP and a ten-minute ingestion
Cron. This bridge reuses `getProductionContext` → `buildPlanningResponse`, exactly the normal
`get_context` planning path. No LLM, upstream source fetch during planning, Mac process, tunnel or database public endpoint is added. The assessment audit table is an additive migration. Existing `/mcp`, its tools, Reminder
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
| `/agent/mcp` | Streamable HTTP MCP: `get_context`, `get_changes_since`, `health`, `diagnostics`; bearer access also offers `acknowledge_today_assessment` |
| `/agent/context` | POST `{}` or `{ "from": "YYYY-MM-DD", "to": "YYYY-MM-DD" }` |
| `/agent/changes` | POST the same range options plus optional `cursor` |
| `/agent/health` | Authenticated GET: context availability, timezone, coverage, `diagnostics_recommended` |
| `/agent/diagnostics` | Authenticated POST `{}`: sanitized diagnostic classification and guidance |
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


## Health, diagnostics and quiet transient handling

Normal briefs make **one `get_context` call directly**. It already includes the planning payload,
`system_health`, overall `coverage_state`, per-course coverage and `coverage_warnings`. If healthy
and complete enough, produce the homework brief. Call `diagnostics` for degraded/incomplete
coverage, suspicious warnings, unexpected request/poll/auth/network behavior, or explicit
troubleshooting. `health` remains an optional lightweight health-only sanity probe when the user
wants to check SCC; it is not a prerequisite or recommended extra call for every brief. Health
performs the same single canonical planning read as before; it does not run the system audit. Diagnostics combines that planning read with the existing bounded, read-only
`getSystemDiagnostic` audit. It adds no provider request, database write, cursor change, refresh,
LLM, incident database, background task, cache, or scheduling cadence.

`POST /agent/diagnostics` and MCP `diagnostics` accept only `{}` and return the same projection.
`overall` is HEALTHY, DEGRADED or ACTION_REQUIRED; `coverage_state` is separate. Each active
issue has a stable `issue_id` and `instance_id`, severity, known/transient classification,
persistence evidence, affected layer, impact, retry/escalation guidance and whether developer
action is normally required (null means unknown). Safe evidence includes hashed scope/signal
references, validated timestamps, boolean availability, bounded failure count, and Worker version.
Unknown raw codes/messages, course names, source IDs, URLs, SQL, paths and internal dumps are not
copied. The recognized Calc label is fixed text. `unknown_issues` indexes unclassified issues.
Output is capped at 32 coverage warnings and 32 source checks per existing collector, with explicit
truncation issues. Missing checks/truncation must never be interpreted as resolution.

`notification` is distinct from health:

- `QUIET`: checks passed; do not send an operational alert.
- `QUIET_RECHECK`: only an exact recognized transient is active, integrity/authority pass,
  last-known-good evidence is available and not stale, and the collector failure streak is one.
  **Do not bother the user about the backend issue; give the normal homework brief from usable
  context.** Retain the evidence and recheck at a client-chosen time.
- `NOTIFY`: briefly identify what is degraded. Give a clear fix only when verified; otherwise say
  the cause/fix is not established and provide the next diagnostic/escalation step. Unknown,
  persistent, materially inaccurate context or genuine backend trouble warrants a concise report
  and, when supported, a low-risk fix/pitch the user can send to Astra. Never invent
  a credential reset or backend change. Deduplicate unchanged notices using `instance_id`.

SCC does not store the caller's history. Compare retained issue identities/evidence; persistence
across checks or expanding impact overrides `QUIET_RECHECK`. A collector streak greater than one
is already labeled persistent and not quiet. A known transient that clears is quietly resolved.
A retry must not trigger ingestion; these reads observe subsequent ordinary collection. Incomplete
coverage never means no work, and absence never establishes completion. Preserve all existing
teacher evidence, manual-note precedence, completion and deadline interpretation rules.

## Known operational quirks and classification boundaries

The maintained code registry is `mcp-worker/src/agent-diagnostics.ts` (`KNOWN_AGENT_ISSUES`).
It contains recognition rules and fixed impact/retry/escalation text, not a historical incident log.

| Condition | Evidence and handling |
| --- | --- |
| `GOOGLE_BRIDGE_REDIRECT_HTML_404` | Commits `9c571a9` and `f43e2a4`, plus `school-bridge-auth` regression tests, record Google's redirected HTML 404 on `script.googleusercontent.com`. The collector already retries the original request once. Recognition requires the matching active collector failure, redirected HTML response, failed retry, matching observation, and failure streak. A successful retry is not an active issue. Only isolated, non-stale first failures qualify for quiet handling. |
| `GOOGLE_BRIDGE_SOURCE_CURRENTNESS_STALE` | AP Calculus BC `SOURCE_CURRENTNESS_STALE` with last-known-good evidence was independently present on the previous rollout and candidate. It concerns document/source currentness, not proof of a core SCC failure. **It is not proven to be a harmless HTTP transient.** Existing tests show successful collection/recovered 404 can coexist with stale currentness. Retry conservatively and keep persistent/incomplete coverage visible. Other stale sources do not match this narrow registry entry. |

Two additional historical boundaries are documented but are **not** automatic transient matches:

- [Scheduled Google HTML 403](calc-collection-recovery-2026-09-07.md): Google rejected direct
  scheduled-event requests before Apps Script while fetch-event requests succeeded. The existing
  authenticated self-relay is the established workaround. Google's internal edge rule is unknown.
  A recurrence could be a relay regression or another authorization failure; a generic 403 must
  not be silently dismissed or diagnosed as a bad secret. Diagnostics does not probe providers.
- [Retired-health misclassification](sqlite-migration/diagnostic-health-fix-soak.md): old telemetry
  once overrode active collector health. This layer reuses the corrected system diagnostic's
  active source selection and ignores historical rows; it does not reimplement source precedence.

## Confirmed workers.dev Browser Integrity Check compatibility issue

Cloudflare may reject legitimate agent requests using Python/default non-browser User-Agents
with **HTTP 403 / Cloudflare error 1010 before the SCC Worker executes**. This is a confirmed
edge compatibility issue on SCC's `workers.dev` endpoint, not a Worker User-Agent restriction
or evidence that a valid SCC credential has failed. Not every non-browser User-Agent is blocked.

Evidence from September 26, 2026:

- Muse reported `/agent/health` with the same valid bearer credential failing with
  `User-Agent: Python-urllib/3.12` and succeeding with a browser-compatible User-Agent.
- Cloudflare's security event for Ray `a4130f244976798a-DEN` at `2026-09-26T14:46:37Z`
  matched the SCC hostname, endpoint and Python User-Agent, with `action: block`,
  `source: bic` and `ruleId: bic`: **Browser Integrity Check**.
- Independent Python urllib requests reproduced authenticated Python UA → 403/1010 and
  authenticated browser UA → 200. Without credentials, the browser UA reached SCC and received
  401; the Python UA remained blocked at the edge.
- Earlier successful tests with `node`, `Muse`, a custom API UA and `Mozilla/5.0` did not cover
  `Python-urllib/3.12`; they did not establish compatibility for all non-browser clients.

**Current Muse workaround:** send a browser-compatible User-Agent on SCC requests while retaining
its existing bearer credential. Muse reports this works. This changes the client header used by
Cloudflare's edge checks; **it is not an authentication bypass**. SCC bearer authentication,
read-only authorization, rate limiting, Origin enforcement and legacy/write MCP isolation remain
unchanged. A working User-Agent does not grant access without a valid SCC credential.

No backend/security behavior was changed to address this issue. Keep the client workaround
unless a clean, configurable and narrowly scoped edge fix becomes available and is validated.
Do not broadly disable BIC, bot protection or WAF, grant all-zone security permissions, or add an
IP allowlist as a workaround. The available CLI credential could read the event but could not
access security settings/rulesets; the `workers.dev` zone was not selectable in token creation.
A configurable exception for this account has not been established; this is not a claim that
Cloudflare can never provide one.

Cloudflare documents [error 1010](https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1010/)
as browser-signature blocking and describes [Browser Integrity Check](https://developers.cloudflare.com/waf/tools/browser-integrity-check/)
and selective exceptions. Those general controls do not establish their availability for this
account's `workers.dev` hostname.

If it recurs, preserve UTC time, endpoint/method, HTTP status, response content type, Cloudflare
Ray ID, presence of `cf-mitigated`, and client/UA version, **without Authorization, cookies, tokens,
query strings or response bodies**. A Cloudflare challenge/HTML response is a transport clue,
not proof of bad SCC credentials. A fixed SCC JSON 401 indicates rejected credentials; 403
`invalid_origin` indicates the enforced Origin boundary. A 429 requires `Retry-After`; keep the
existing cursor. On reset, establish a quiet baseline; repeated resets with an unchanged saved
cursor merit a report. Do not weaken auth, rate limiting, Origin policy or write isolation.
Diagnostics cannot observe requests blocked before Worker execution, so these clues are client-side.

## Developer reports and improvement pitches

For persistent/unclassified trouble, provide the compact diagnostic response, Worker version,
UTC first/last observed times, retained issue identities, change in failure count/freshness,
retry outcome and the safe HTTP evidence above. Distinguish observed behavior from unknown causes.
A trusted developer can correlate hashed scope/signal references with the internal report.
Do not ask a personal agent to use legacy SQL, run commands or make backend changes.

Muse/ChatGPT may pitch a clearly useful, low-risk backend improvement grounded in observed
behavior: include the problem/evidence, proposed change, expected benefit, regression/security
risk and why it is worth doing. Agents must not implement it. Avoid speculative rewrites,
cosmetic refactors, unmeasured optimizations, architecture churn or dependency churn.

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
> Expose get_context, get_changes_since, health and diagnostics. Follow the full SCC interpretation
> instructions in the API description. For a normal brief call get_context directly once. If its
> health/coverage/warnings show degradation or anything unexpected, call diagnostics. Health is an
> optional standalone sanity probe, never a required preflight. Follow diagnostics.notification:
> give the normal brief quietly for isolated recognized transients with usable context; notify
> on persistence, materially inaccurate context or other issues with an evidence-backed cause and
> low-risk fix/pitch for Astra. State uncertainty instead of guessing. Fetch get_context, then establish
> a changes baseline and persist its next_cursor and context in your private persistent storage.
> Poll it again and confirm has_changes is false. Never use /mcp or request write/SQL access.

Muse should retain its working browser-compatible User-Agent for SCC requests; see the
confirmed BIC compatibility issue above. The bearer credential is still required.

When Muse presents its secure credential input, copy **only the token value** from the private
local file using this Mac command (it puts the value on the clipboard, not in terminal output):

```sh
python3 -c 'import json,pathlib,subprocess; v=json.loads((pathlib.Path.home()/".scc-lite/agent-credentials.json").read_text())["SCC_AGENT_READ_TOKEN"]; subprocess.run(["pbcopy"],input=v.encode(),check=True)'
```

Scheduling is entirely client-side and user-configurable after connection. Connecting SCC
creates no polling jobs, reminders, or notification schedules. If you choose to configure them,
set the timing, polling frequency, notification preferences, and delivery behavior in Muse or
your other agent client. SCC provides context and changes; it does not schedule or send
notifications. Phone notification delivery has not been verified for this integration.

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
  "allowed_tools": ["get_context", "get_changes_since", "health", "diagnostics"],
  "require_approval": "never"
}
```

Muse Code/other Streamable HTTP clients can use the same MCP URL and bearer header. For Muse
Code's documented settings format:

```json
{"mcp_servers":{"scc":{"transport":"streamable_http","url":"https://scc-mcp.example.workers.dev/agent/mcp","headers":{"Authorization":"Bearer ${SCC_AGENT_READ_TOKEN}"},"mode":"required","enabled":true}}}
```

No OpenAI API request or phone notification is claimed verified merely because the official
SDK HTTP smoke test passes.

## Troubleshooting and verification

404: feature disabled or wrong path. 401: wrong/rotated key or OAuth audience. 403: cross-origin
browser request. 429: respect the returned `Retry-After`. 503: retain context/cursor and try agent `diagnostics` when reachable. `health.ok` still means
the canonical read succeeded; `overall`, `coverage_state` and `diagnostics_recommended` identify
degradation. A readable snapshot can have incomplete coverage. Invalid dates/oversized input are rejected. Keep credentials out
of query strings, screenshots, prompts, logs, and Git.

Run `./verify.sh` from the repository root. New Worker tests exercise real SQLite → shared
context → REST and official SDK Streamable HTTP, read-only isolation, OAuth PKCE/replay/refresh,
notes, dates, completion/reopen, deadline changes/removal, cursor replay/reset/expiry/rotation,
rate limits, disabled mode and database failures. Existing semantic, collector, integrity,
Reminder-related contracts and certification tests remain unchanged. The separate live smoke
script checks actual HTTPS without writing schoolwork. See the rollout record for measured results.

## Official sources checked September 25–26, 2026

- [Meta consumer custom connectors](https://www.meta.com/help/artificial-intelligence/1687253048996149/)
- [Muse security, API/CLI connectors and VM](https://research.meta.ai/blog/security-and-safety-for-ai-agents-our-approach-with-muse)
- [Muse Code MCP and OAuth](https://dev.meta.ai/docs/muse-code/extending)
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
- Muse browser inspection reached the sign-in screen. At that rollout, consumer connector creation remained a
  user account setup step. Any scheduling or notifications are optional client-side choices
  after connection. ChatGPT's UI, an actual OpenAI model request, and iPhone notification delivery
  were not exercised; protocol/OAuth behavior was tested.
- Reminder MCP, UI, Watch and existing workflows were not changed. Their external live clients
  were not individually exercised. The pre-existing uncommitted Watch scheme edit was preserved.

The service is deployed and independently reachable over authenticated HTTPS. Muse has since
been reported connected by the user; refresh its connector schema to discover diagnostics. Scheduling is entirely client-side and user-configurable after connection.

## Diagnostics rollout — September 26, 2026

Runtime commit: `e0fd17d13ad4a935dfa556eb4687a703400627bc` (includes diagnostics implementation
`1022e0f181d933ae1920673b27ea1cd5313f659c`). Worker version:
`95295c05-721b-4f23-b9f2-c31cac2271aa`, verified at 0% and promoted to **100%** at
14:24:49 UTC. Previous production: `668a224f-cce8-45d8-8aa0-453feb35fea0`.
An earlier upload was superseded before traffic; only the context-first contract was promoted.

- Baseline full gate: 348 Node tests, 202 Worker tests, 17 certifications, Apps Script checks,
  benchmark, TypeScript, lint and dry-run passed.
- Final full gate: 363 Node tests, 203 Worker tests and 17 certifications passed, along with all
  other checks. One pre-existing `_meta` lint warning remains; no new lint warnings.
- SCHOOL configuration/auth/real-source-access gate passed for the exact candidate at 0%.
  All binding metadata and credential isolation were preserved. No migration or schedule change.
- Candidate and 100% production smoke passed: authenticated REST, official SDK calls to exactly
  `get_context`, `get_changes_since`, `health`, `diagnostics`; REST/MCP diagnostic parity;
  SQL/write-tool rejection; bridge-to-legacy and legacy-to-bridge credential rejection;
  quiet polling, invalid-cursor recovery and four User-Agent variants. Local tests also cover
  no User-Agent, Origin/auth/rate-limit boundaries and hostile diagnostic metadata.
- Candidate and production live reliability checks both retain exactly one failure:
  `source_health`. Integrity is `ok:true`, all 17 legacy tool output schemas remain, and selected
  planning/storage comparisons pass. Independent old-version and candidate reads return the same
  Calc `SOURCE_CURRENTNESS_STALE`, INCOMPLETE coverage and last-known-good timestamp. Diagnostics
  correctly returns DEGRADED/NOTIFY for that unresolved currentness condition. It is not claimed
  healthy or silently relabeled as a redirected-404 transient.
- Before implementation, Biology also returned an unclassified `INTERNAL` source warning. It
  cleared during ordinary collection before promotion. No collector or source fix was made.
- The old configured legacy `worker_git_commit` value remains unchanged to preserve deployment
  bindings. Use the exact Worker version and upload tag `e0fd17d` for this release's identity.
- Canonical interpretation, reconciliation, teacher precedence, notes, completion, ingestion,
  Reminder MCP, existing write MCP, UI, Watch, database schema and schedules were not changed.
  The pre-existing local Watch scheme edit remains uncommitted and intact. External Reminder,
  Watch, ChatGPT UI and actual Muse-network behavior were not individually exercised.

Muse action: refresh/reimport the connector's OpenAPI/tool definitions and context-first instructions.
Existing credentials remain valid. Keep the brief schedule entirely in Muse; SCC creates no job.

## Weekly syllabus weekend currentness

Follow-up production inspection confirmed the September 26 Calc warning selected `Week 6:
9/21 - 9/25` with successful discovery and collection. The old calendar rule marked it stale
immediately after Friday. This was a currentness-policy false alarm, not the Google HTTP-404
transient. The teacher's exact publication time is not independently established.

A successfully rediscovered Monday–Friday syllabus now remains current on the immediately
following Saturday/Sunday in the course timezone. Existing discovery freshness checks still
apply. Failed/overdue discovery, older weeks, non-weekly periods and Monday onward do not get
this allowance. A published upcoming replacement still wins through existing source selection.
Source dates and homework/deadline semantics are untouched; currentness does not assert that
next week's unpublished work is known. Persisted source health updates through ordinary
collection, without a repair/backfill or manually triggered ingestion.

Weekend correction rollout: runtime commit `ee5003c362f3b505e3fb279dd17dc80fe42e3003`, Worker
`12d5e6e0-d5c9-4705-9da5-627d93bdb074`, promoted to 100% at 14:31:54 UTC on September 26.
The exact candidate passed the 0% SCHOOL gate and agent bridge smoke; production bridge smoke
also passed. Full validation: 363 Node tests, 204 Worker tests, 17 certifications, type/lint/build
and root checks passed. Tests cover Saturday/Sunday, New York Monday boundary, failed/overdue
discovery, older/non-weekly periods and upcoming replacements. No data repair or forced ingestion
was performed. At immediate post-deployment verification, saved source health still contained
the pre-fix currentness warning; live reliability retained its source-health failure while integrity
and planning comparisons passed. Its eventual clearing after ordinary collection was not yet
observed in this rollout check.

### September 27 normalized contract update

Refresh the Agent OpenAPI/connector schema for API 1.1.0. `/agent/context` and Agent MCP
`get_context` now accept optional `view: "detailed"`; default planning is authoritative.
Daily planning + detailed is supported. Detailed/raw Schoology evidence never silently overrides
normalized planning state. Diagnostics remains separate and conditional on health/coverage/anomalies.
See [planning contract 3.0](backend-cleanup-2026-09-27.md). No scheduled task is modified by deployment.
