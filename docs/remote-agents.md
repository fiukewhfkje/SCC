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
| OpenAPI discovery | `/agent/openapi.json` | Public generated schema, API 4.0.8 |

The existing `SCC_AGENT_READ_TOKEN` secret name remains to avoid credential
rotation. A bearer matching that binding is assigned `sub: "MUSE"` and
`scope: "scc:read scc:write"` by `handleAgentRequest` in `src/agent-bridge.ts`;
it is a static secret, not an OAuth grant with stored legacy scopes. Its name
does not restrict it to reads, and no rotation is needed to add write scope.
OAuth credentials instead retain their granted scopes. Reauthorize an old
read-only OAuth integration requesting `scc:read scc:write` for the
`/agent/mcp` resource; refresh tokens do not silently acquire permissions.
Do not substitute a ChatGPT `/mcp` access token: OAuth resource audiences differ.

There is no IP, token-label, or consumer-specific write allowlist in the Worker.
HTTPS, same-origin validation when an Origin header is supplied, the shared
per-IP rate limit (429 with Retry-After), credential validation, broad scope
checks, and canonical tool guards still apply. Source inspection does not prove
which credential an external Muse installation currently sends or establish
Cloudflare account-level rules; verify that installation's existing credential
against the deployed Worker.

Deployment runs the CLI contract verifier against both MCP transports and generated
OpenAPI. Existing sessions may retain a cached tool list until they reconnect.
The simple read aliases `/agent/context`, `/agent/changes`, `/agent/health` and
`/agent/diagnostics` now return the same v4 envelope as MCP:
`schema_version`, `ok`, `operation`, `data`, `issues`, and `mutation`.
Callers must read `data`. The former automatic assessment acknowledgement tool
and `/agent/assessment` are retired. Do not retry them as completion writes.

## Muse interactive capture from WhatsApp

This replaces the retired sideloaded SCC Capture Watch app. Its Swift/Xcode project,
complication, backend dictation service, and Workers AI binding have been removed.
No custom Watch installation or weekly signing is needed for this capture path.

The user links the WhatsApp side chat in Muse. A dictated message reaches Muse,
which selects the canonical tool from the user's actual instruction and calls
`/agent/mcp` or `POST /agent/tools/{tool}` with its existing bearer. A general
capture uses `create_todo`; a school task uses `create_manual_task` with an exact
`section_id`. Do not infer a course from the capture time or class schedule.
Capture a standalone note as the todo's `note`; use `set_manual_note` to attach
a note to an existing exact `work_id` or `source_ref`.

For example, the user message `add a todo: buy milk` authorizes:

```http
POST /agent/tools/create_todo
Authorization: Bearer <existing Muse credential>
Content-Type: application/json

{
  "title": "buy milk",
  "mutation_id": "muse_capture_example_001",
  "user_authorization": {
    "confirmed": true,
    "request": "add a todo: buy milk"
  }
}
```

Generate a new mutation ID per instruction and reuse it only for identical
retries. Copy the user's exact instruction into `user_authorization.request`;
the example is not an authorization template for other messages. Read the v4
envelope's `ok`, `data.task` and `mutation` fields before reporting success.
`get_context` returns general captures in `data.planning_evidence.general_todos`.
Editing, completing/reopening and deleting captures use `update_manual_task`,
`set_manual_task_status` and `delete_manual_task` with the exact returned `task_id`
and a fresh authorization envelope for the user's instruction. Existing-work
completion, assessment, note, equivalence and course-plan tools use the same
authorization guard; see [the complete tool policy](consumer-interpretation.md#canonical-tool-policy).

This capture is an interactive user write. Scheduled Muse jobs must send
`x-scc-execution-mode: scheduled`; even a valid authorization envelope cannot
enable a semantic write in that mode. Do not turn a scheduled reminder or
provider update into a user instruction. `claim_assessment_prompt` is the only
scheduled-safe metadata write.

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
npm run verify:contract
node --use-env-proxy scripts/verify-agent-bridge.mjs
```

Both accept `--candidate <worker-version-id>` for Cloudflare version override.
They use `SCC_AGENT_READ_TOKEN` and the existing benchmark OAuth login flow
(`SCC_MCP_LOGIN_SECRET`), with private local credential-store fallback. These
checks are read-only except for a deliberately rejected unauthorized write.
The v4 release report contains migration, benchmark and deployment handoff details.

After the contract gate passes, an explicitly authorized live create/read/delete
check is available separately:

```sh
cd mcp-worker
# Set this to the actual user instruction authorizing the test todo and cleanup.
export SCC_MUSE_WRITE_CHECK_REQUEST='<copy the user instruction verbatim>'
npm run verify:muse-write
```

This uses `SCC_AGENT_READ_TOKEN` or the same existing private credential store;
it does not create or rotate a credential. Confirm that this is the credential
configured in Muse. It tests missing authorization and scheduled rejection, then
creates one uniquely named GENERAL todo, checks it in `get_context`, and deletes
it in a `finally` block. It verifies absence afterward. It prints only check
results and retry IDs. For an uncertain outcome, rerun with the same request and
the printed ID in `SCC_MUSE_WRITE_CHECK_ID`; identical mutation IDs are preserved.
The optional `--candidate <version-id>` flag works as on the contract gate.
Successful cleanup hides the deleted todo from planning; its DELETED tombstone
and ordinary mutation receipts remain as audit history. A fixture test in
`tests/agent-bridge.worker.test.ts` additionally counts
storage accesses to prove both denied calls return before touching SQLite.

Verified against production on October 17, 2026 using the existing opaque bearer
from the private Mac credential store, without rotating it. `npm run verify:contract`
passed for all 22 tools on ChatGPT and Muse at contract revision 4.0.3; diagnostics
reported HEALTHY with no integrity issues on Worker version
`c4d0c0d5-1944-40a6-834c-9e5b42f68777`. The authorized `verify:muse-write` run
`b67ff4ca-32a1-4232-9ebc-0df90b8c4a9e` passed create, visibility, both rejection
checks, and cleanup. The static bearer therefore has working read/write access;
no reauthorization or backend deployment was needed. Source inspection found no
Worker write allowlist, and the live write path accepted this credential.
These are direct API checks with the stored credential; they do not inspect
Muse's installed credential/schema cache or exercise the WhatsApp side chat.

## Contract release gate

Contract revision **4.0.7** is advertised by MCP initialize, OpenAPI `info.version`,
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
3. Run `node scripts/verify-agent-bridge.mjs` for the authenticated HTTPS/MCP smoke.
   The raw verifier establishes current server schemas and instructions; it does not
   claim to inspect a client-owned cache. Client-export files are not a deployment gate.
4. Run the live reliability audit and inspect source health after the scheduled collector
   cycle. Operational health remains visible separately from schema verification.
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
