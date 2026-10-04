# ChatGPT and Muse: canonical SCC MCP v4

SCC has **one canonical tool registry/contract**, registered by `createServer`
through `mcp-contract.ts`. `/mcp`, `/agent/mcp`, `/agent/tools/{tool}`, and generated
OpenAPI are adapters over that registry, not separate generations or competing APIs.
Both integrations use `createServer` and that same registry.
Their tool lists, input/output schemas, descriptions, validation, permissions,
mutation handlers and interpretation instructions are identical. Authentication
and transport are adapters; they do not implement another planning model.

Each registration declares only `policy: {kind: "read" | "user_write" |
"system_write", scheduled_allowed: boolean}`. `user_write` implies explicit user
authorization. The shared guards enforce these fields, MCP publishes them through
supported `_meta["scc/policy"]` plus derived `annotations.readOnlyHint`, and OpenAPI
publishes `x-scc-kind` and `x-scc-scheduled-allowed` on each operation. See the
[generated reference](consumer-interpretation.md#canonical-tool-policy) for every
tool's values and the preview/collector invocation policy. No per-tool OAuth
scopes or consumer-specific tool sets are added.

| Consumer | Endpoint | Authentication |
| --- | --- | --- |
| ChatGPT | `https://scc-mcp.example.workers.dev/mcp` | OAuth, `scc:read scc:write` |
| Muse | `https://scc-mcp.example.workers.dev/agent/mcp` | Existing Muse bearer or OAuth with those same scopes |
| API integration | `/agent/tools/{canonical_tool_name}` | Same Muse/OAuth credential and canonical envelope |
| OpenAPI discovery | `/agent/openapi.json` | Public generated schema, API 4.0.1 |

The existing `SCC_AGENT_READ_TOKEN` secret name remains to avoid credential
rotation; it now authenticates the same user-facing capabilities. Old OAuth
read-only grants retain their original scope. Reauthorize those integrations to
gain write access; refresh tokens do not silently acquire permissions.

After deploying, refresh/re-register **both** MCP integrations and the Muse
OpenAPI integration. Release completion is blocked until their actual loaded
schemas pass `npm run release:verify-consumers` below. Fresh SDK connections to
the Worker verify discovery, not an account's registered cache.
The simple read aliases `/agent/context`, `/agent/changes`, `/agent/health` and
`/agent/diagnostics` now return the same v4 envelope as MCP:
`schema_version`, `ok`, `operation`, `data`, `issues`, and `mutation`.
Callers must read `data`. The former automatic assessment acknowledgement tool
and `/agent/assessment` are retired. Do not retry them as completion writes.

## User authorization and scheduled execution

Every semantic write requires `user_authorization: {confirmed: true, request:
"the user's explicit instruction"}`. Missing authorization fails before storage
access. Preserve the exact returned identity and reuse `mutation_id` for uncertain
outcomes. The user-facing tools have parity, but a model declaration cannot prove
that a conversation actually authorized it; client authorization policy remains
necessary.

Clients must retain this required input property in model-visible schemas and
copy the user's actual instruction into it. With an exact item in context,
"Barron's is done", "mark Barron's done", and "that one's done" authorize the
corresponding DONE write in the same interaction. "ok do it" authorizes the
exact proposed action in context. Do not require a special phrase or another
confirmation. Ask about an ambiguous target; never synthesize completion from
provider evidence. If a schema transform hides this property, repair that
transform; do not rely on undocumented runtime injection or remove the guard.

Scheduled Muse jobs must send `x-scc-execution-mode: scheduled`. The server blocks
semantic writes in this mode even when an authorization declaration is supplied.
Only `claim_assessment_prompt` may persist notification metadata. Never synthesize
DONE, classifications, notes, or equivalence links from a brief, provider changes,
or disappearance. No deployment edits external Muse schedules automatically.

Morning-of, inspect `assessment_questions`; atomically claim an eligible question
and ask only when `should_ask` is true. YES uses `set_assessment_classification`
with ASSESSMENT/date; NO uses NOT_ASSESSMENT. At 15:00 America/New_York, no response
becomes an informational UNRESOLVED question, never inferred completion or overdue
homework. Answer the actual planning question first; ask at most two useful
unresolved questions. UNCLASSIFIED explicitly removes the user's decision and
prompt history. See [the generated interpretation contract](consumer-interpretation.md).

## Reads, polling, and verification

Normal briefs make one `get_context(view="planning")` call, normally today ±7
days. Planning contains bounded literal document excerpts and nearby rows; full
source documents/structures remain in `view="detailed"` and read-only SQL.
Unindexed or truncated excerpts have a review flag and a detailed retrieval path.
Do not assume omitted data is complete, DONE, or deleted.

`get_changes_since` uses signed restart-safe snapshot cursors. A baseline/reset
is not a notification. Save `next_cursor` after handling the response, deduplicate
`event_id`, and treat changes as net differences in planning, not a mutation log.
Diagnostics/SQL are forensic paths; health is optional, not a prerequisite to a
normal brief. HTTPS, origin checks, bounded bodies, rate limits and distinct OAuth
resource audiences are retained.

Production CLI verification (credentials stay in environment settings):

```sh
cd mcp-worker
node --experimental-strip-types scripts/verify-consumer-contract.mjs
node --experimental-strip-types scripts/verify-agent-bridge.mjs
```

Both accept `--candidate <worker-version-id>` for Cloudflare version override.
They use `SCC_AGENT_READ_TOKEN` and the existing benchmark OAuth login flow
(`SCC_MCP_LOGIN_SECRET`), with private local credential-store fallback. These
checks are read-only except for a deliberately rejected unauthorized write.
The v4 release report contains migration, benchmark and deployment handoff details.

## Contract release gate

Contract revision **4.0.1** is advertised by MCP initialize, OpenAPI `info.version`,
and each tool's `_meta["scc/contract"]`. Each tool includes a deterministic SHA-256
fingerprint of its schemas, instructions, security metadata, annotations and
policy. OpenAPI mirrors the per-tool identity on `x-scc-contract` and exposes an
aggregate registry identity at its root. The result `_meta` includes the invoked
tool's identity. Response envelopes retain `schema_version: "4.0"`.

1. Upload a candidate preserving existing bindings, variables, credentials and
   Worker placement. Run the existing pretraffic SCHOOL bridge gate and
   `npm run verify:contract -- --candidate <version-id>` before promotion.
2. Promote and run `npm run verify:contract` again. The gate exhaustively asserts
   authorization presence **and requiredness** on every raw user_write schema,
   live/source fingerprints, ChatGPT/Muse tools/list parity, OpenAPI parity,
   unauthorized rejection, scheduled rejection and unchanged coursework storage.
3. Refresh/re-register ChatGPT at `/mcp`, Muse at `/agent/mcp`, and Muse's OpenAPI
   integration from `/agent/openapi.json`. Preserve `scc:read scc:write`. Inspect
   schemas loaded **inside each consumer**; export their registered tool lists
   and imported OpenAPI, rather than downloading the raw endpoints again.
4. Run the mandatory release-completion command:

   ```sh
   npm run release:verify-consumers -- \
     --chatgpt-tools <chatgpt-registered-tools.json> \
     --muse-tools <muse-registered-tools.json> \
     --muse-openapi <muse-imported-openapi.json>
   ```

   Missing exports or stale fields, policies, instructions, fingerprints or
   operations fail this command. Deployment is not consumer rollout completion.
   `npm run deploy` automatically runs raw verification and this consumer gate
   through `postdeploy`; it exits unsuccessfully while consumer refresh evidence
   is missing. Supply export paths via the flags above or
   `SCC_CHATGPT_REGISTERED_TOOLS`, `SCC_MUSE_REGISTERED_TOOLS`, and
   `SCC_MUSE_IMPORTED_OPENAPI`. Version-upload/promotion releases must run the
   same gates explicitly.
   Consumer admin APIs are outside this repository; when unavailable, record the
   refresh/inspection as pending instead of claiming it happened.
5. Use fixture SQLite for successful regression writes. Only after the raw gates
   pass, perform the explicitly authorized production smoke write, with its
   original mutation ID. Report fresh native consumer tests separately from raw
   protocol tests; fixture payloads cannot prove model language understanding.

The MCP SDK already advertises `tools.listChanged: true` and sends
`notifications/tools/list_changed` for connected registration changes; this is
regression-tested. The Worker uses stateless request-scoped servers. Registering
tools before connection cannot broadcast a deployment to a disconnected consumer
cache. Revision/fingerprint comparison and the release-completion gate are still
required. OpenAPI responses use `Cache-Control: no-store`.
