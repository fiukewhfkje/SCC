# ChatGPT and Muse: canonical SCC MCP v4

Both integrations use `createServer` and the same registry in `mcp-contract.ts`.
Their tool lists, input/output schemas, descriptions, validation, permissions,
mutation handlers and interpretation instructions are identical. Authentication
and transport are adapters; they do not implement another planning model.

| Consumer | Endpoint | Authentication |
| --- | --- | --- |
| ChatGPT | `https://scc-mcp.example.workers.dev/mcp` | OAuth, `scc:read scc:write` |
| Muse | `https://scc-mcp.example.workers.dev/agent/mcp` | Existing Muse bearer or OAuth with those same scopes |
| API integration | `/agent/tools/{canonical_tool_name}` | Same Muse/OAuth credential and canonical envelope |
| OpenAPI discovery | `/agent/openapi.json` | Public generated schema, API 4.0.0 |

The existing `SCC_AGENT_READ_TOKEN` secret name remains to avoid credential
rotation; it now authenticates the same user-facing capabilities. Old OAuth
read-only grants retain their original scope. Reauthorize those integrations to
gain write access; refresh tokens do not silently acquire permissions.

After deploying, refresh both MCP tool lists and the Muse OpenAPI integration.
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
