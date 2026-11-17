# SCC MCP response contract v4

This is the current contract for ChatGPT `/mcp`, Muse `/agent/mcp`, and
`/agent/tools/{tool_name}`. All 22 tools execute one canonical registry in
`mcp-worker/src/mcp-contract.ts`. OpenAPI `/agent/openapi.json` is generated from
that registry and reports API version 4.0.6. The Worker version is 4.0.6;
MCP envelopes and planning semantics are 4.0. The college wire encoding remains
`factored-college-v1`; expand its defaults and evidence tables before interpreting.

These MCP, REST and OpenAPI surfaces are adapters over that single contract,
not separate generations or competing APIs. ChatGPT and Muse have tool parity.
The registry's two-field policy drives shared guards and adapter metadata; see
the [generated tool-policy reference](consumer-interpretation.md#canonical-tool-policy).
This additive metadata does not change the v4 envelope or semantic versions.

## Envelope and failures

Read MCP `structuredContent.data` or REST `data`. The envelope contains
`schema_version: "4.0"`, `operation`, `generated_at`, `ok`, `data`, `issues`, and
`mutation`. Execution success and domain health are separate: an integrity tool
can execute successfully while its `data.ok` reports findings. MCP text is a short
status, not a duplicate payload. Failures return `isError: true`, `ok: false`,
null data and issues; uncertain mutation outcomes retain their mutation ID.
`benchmark` unwraps v4 and v2 envelopes and retains legacy response support.

## Reads and authority

`get_context` defaults to planning. It returns course-grouped work and coverage,
GENERAL todos, bounded literal document excerpts in
`teacher_sources[].document_excerpts`, exact completion references, assessment
questions and retrieval/review flags. Full documents, structures, history and
provider metadata remain in `view: "detailed"` / `include_history: true` and
`query_database_readonly`. Missing or truncated source coverage never means no work.

Schoology assignment `type` is the provider's original string, including
`discussion` and future values. Planning may omit type when absent; detailed
reads can return `null`. Completion, actionability, due dates, and assessment
classification come from the existing normalized fields and evidence.

Multi-tab Google Docs retain observed tab names in literal source evidence and tab
provenance in collector metadata. Calendar month/year context stays within each
tab. Tab names do not establish deadlines or override contradictory literal dates;
surface relevant uncertainty instead of silently correcting teacher data. New tabs
use the existing scheduled collection. Malformed tab entries fail the complete
collection and retain last-known-good evidence. No wire schema or identity changes
are required by this patch revision.

Required actionable work defaults to NOT_DONE / ACTIONABLE / ACTION_REQUIRED
until explicit user DONE or trusted positive submission evidence. Explicit reopen
outranks stale provider submission. Missing completion is not semantic ambiguity.
Schema 19 fixes the provider-history cutover at 2026-10-04; older provider-only
history remains informational unless reopened. Provider disappearance cannot
complete work or discard post-cutover unfinished work or user authority.

Confirmed in-class assessments use informational UPCOMING / TODAY / HISTORICAL
unless completion or explicit action requirements apply. User ASSESSMENT and
NOT_ASSESSMENT override provider inference; UNCLASSIFIED removes the decision and
prompt history. Candidate questions are temporary, not classification authority.
`claim_assessment_prompt` claims morning notification metadata once before 15:00
America/New_York. Ask only if `should_ask` is true. Unanswered candidates become
informational UNRESOLVED at the cutoff; answer planning first and ask at most two
useful unresolved questions. Classification does not change completion.

`get_changes_since` reports net snapshot changes. Baseline/reset is not a
notification; persist `next_cursor` after handling and deduplicate `event_id`.
`health` is optional; `diagnostics` and `diagnose_system` are operational checks,
not routine extra planning reads. SQL is read-only on both consumer surfaces.

## Writes, notes and permissions

Semantic writes on either surface require
`user_authorization: {confirmed: true, request: "the user's explicit instruction"}`.
The server validates the declaration; the client must establish actual user
authorization. OAuth requires `scc:write`; old read-only grants retain their scope
and need reconnection for writes. Existing Muse bearer credentials remain valid.
Caller attribution comes from authentication, not caller-supplied `updated_by`.

Scheduled requests must send `x-scc-execution-mode: scheduled`. This rejects
semantic writes even with a user-authorization declaration. Only
`claim_assessment_prompt` can persist notification metadata. Refresh OpenAPI/tool
definitions and configure that header in the consumer's existing scheduled job;
deploying the Worker does not edit external jobs or OAuth grants.

`set_manual_note` accepts exactly one `work_id` or `source_ref`. A string replaces
the note; null clears it. Imported text, completion, completion timestamp and
provenance remain unchanged. Note-only work has a `work_notes` row without a
synthetic completion override. Once completion state exists, its note lives in
`manual_state.manual_note`; empty string is the absent-note storage representation.
Work-status note appending and automatic assessment acknowledgement are retired.

Reuse `mutation_id` for uncertain retries and use the current entity's
`expected_version` where available. A returned receipt is the normal confirmation;
do not add routine follow-up reads. Exact equivalence and independent completion
authority retain their existing correction rules.

## Verification

Use `scripts/verify-consumer-contract.mjs`, `scripts/verify-agent-bridge.mjs`, and
`scripts/verify-live-reliability.mjs` with Node's `--experimental-strip-types`.
In proxy-based environments, use `NODE_USE_ENV_PROXY=1`. Credentials stay in the
configured environment; the pre-traffic gate also accepts `SCC_MCP_LOGIN_SECRET`.
Performance is observation metadata, separate from planning facts. Reliability
verification checks exact bounded instruction text and truncation flags and
continues to reject lost tasks, teacher evidence, completion facts and coverage.

See the generated [interpretation contract](consumer-interpretation.md),
[consumer setup](remote-agents.md), and [verified release report](planning-v4-release.md).
