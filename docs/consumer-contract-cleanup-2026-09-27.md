# Shared SCC consumer contract cleanup

Historical September 27 release record. See the [current v4 contract](mcp-response-contract-v4.md)
for unified permissions, schema versions, notes and assessment questions.

## Architecture and audit

Planning semantics remain 3.0 and factored-college-v1. Agent/OpenAPI is 1.2.0;
interactive MCP envelope remains 2.0. This is a schema/guidance release, with no
planning, completion, collector, database or permission migration.

Both consumers already imported `mcp-contract.ts`. Gaps were untyped branches,
duplicated enum declarations and no Agent MCP output schema. `semantic-contract.ts`
now defines the shared vocabulary; both transports and OpenAPI consume those schemas.
`context-instructions.ts` generates sectioned interpretation and capability-specific
instructions. `scripts/generate-contract-reference.mjs` generates the checked
[interpretation reference](consumer-interpretation.md).

The pre-change live audit confirmed RM Readiness inherited NOT_DONE / ACTIONABLE /
ACTION_REQUIRED. Its absent inline state was an encoding misunderstanding. Live
ChatGPT already included completion note cleanup on all four relevant tools; the
new contract gives it a labeled section, explicitly pairs exact completion with note cleanup, and
tests actual `tools/list` descriptions rather than just internal constants.

## Supported fields

- `actionability`: ACTIONABLE, COMPLETED, INFORMATIONAL, AMBIGUOUS. Detailed-only
  `pending_todos` can carry PENDING; those tasks are excluded from active planning.
- `planning_status`: ACTION_REQUIRED, COMPLETED, AMBIGUOUS, INFORMATIONAL, TODAY,
  UPCOMING, HISTORICAL. These are the actual implementation values.
- Shared completion, resolution, selection and reviewed assessment schemas apply
  across supported branches. Selection explains retrieval, not actionability.
- Schoology assignment `type`: assignment (native), grade_column (gradebook),
  external_tool (external activity). None establishes completion or assessment status.
- `assessment_kind=IN_CLASS` and `assessment_basis=REVIEWED_PROVIDER_CATEGORY`
  describe the bounded reviewed policy; absence is unclassified.
- College work and its defaults carry the same optional normalized properties.
  Shallow-merge course defaults followed by item properties, before generic omission
  rules. Explicit null overrides; absence inherits. Evidence templates/tables retain
  their published expansion rules. `expandPlanningPayload` remains the reference.
- Detailed `completion_aliases`, numeric 0/1 `completion_provenance`, `history_access`
  and subsystem-keyed `upstream_errors` are typed. Other provider/forensic maps remain
  explicitly extensible and non-authoritative. Raw provider completion cannot replace
  normalized planning state.

## Permissions and acknowledgement

Agent planning publishes typed `today_assessment_acknowledgement_scope` candidates:
exact item key, title, section, nullable source reference and opaque signed token.
The token is bound to `target.today`, identity and evidence digest. Issuance is not
classification or permission to execute before the weekday 3 PM Eastern gate.
Execution rechecks freshness and guards. ACKNOWLEDGE returns `undo_token`; UNDO
rejects intervening completion changes and preserves the existing reopening safety.
Receipts and candidate representations are schema'd on OpenAPI and Agent MCP.

ChatGPT keeps interactive exact writes and SQL. Its lack of the agent-only signed
acknowledgement tool is intentional: ordinary user completion already has exact
interactive operations. Muse retains only acknowledgement/undo writes, no note,
equivalence, task or SQL access. History metadata does not grant SQL capability.
The scheduled task is unchanged.

## Verification and refresh

`consumer-contract.test.mjs` tests actual MCP listings, JSON Schema validation,
all lifecycle enums, 1,080 generated contexts, default inheritance including explicit
nulls, detailed structures and real signed candidates. The normal repository gate
also covers acknowledgement safety, identity and completion behavior.

`node --experimental-strip-types mcp-worker/scripts/verify-consumer-contract.mjs`
checks live ChatGPT MCP and Agent MCP/OpenAPI using existing local credentials,
validates both views, checks RM Readiness when selected, and reports diagnostics
without user-state mutations or payload/credential logging. Optional `--candidate`
pins verification to an attached zero-traffic candidate.

Refresh/reimport Muse's cached OpenAPI from `/agent/openapi.json` (1.2.0), or refresh
its MCP tools if it uses `/agent/mcp`. Refresh ChatGPT's cached MCP tool definitions
to pick up the sectioned guidance. No scheduled prompt/task edit is required.
