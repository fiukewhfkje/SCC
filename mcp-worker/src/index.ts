import {
	assessmentScope,
	assessmentDigest,
	readAssessmentToken,
	signAssessmentToken,
	ASSESSMENT_ACK_INSTRUCTIONS,
} from "./assessment-acknowledgement.ts";
import { readBoundedText } from "./collectors/response-body.ts";
import { handleAgentRequest, type AgentEnvironment } from "./agent-bridge.ts";
import { DictationService, type DictationAI } from "./dictation.ts";
import { configuredGoogleFileId, discoverRotatingSource } from "./collectors/rotating-source.ts";
import { buildPlanningResponse } from "./planning-selection.ts";
import { fastDiagnostic } from "./fast-context.ts";
import { discoverInitialSchoolSources } from "./collectors/initial-source-discovery.ts";
import { planningContext } from "./planning-context.ts";
import { registerSccTool, domainResult, domainFailure } from "./mcp-contract.ts";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { bytesToBase64Url, hmacBase64Url, signedAppsScriptRequest } from "./apps-script-client.ts";
import { prepareManualDoneRequest } from "./manual-done.ts";
import type { CoursePlanProposal } from "./course-plan-import.ts";
import type { ShadowSnapshot } from "./phase4-shadow.ts";
import {
	collectBlackboardIcs,
	collectHomeGoogle,
	collectSchoolGoogleBridge,
	parseSchoolBridgePayload,
	probeSchoolBridgeAuthentication,
	probeSchoolBridgeSourceAccess,
	collectSchoology,
	collectorDue,
	encryptCredential,
	HOME_GOOGLE_SCOPES,
	type CollectorProvider,
	type CollectorResult,
	type EncryptedGoogleGrant,
	type GoogleGrantStore,
	type SchoolBridgeTarget,
} from "./collectors/index.ts";
import type { ManualTaskMutationOperation, SccManualMutationOperation } from "./scc-sqlite.ts";
import {
	buildSystemDiagnostic,
	type RuntimeDiagnosticConfig,
	type SafeAuthDiagnostic,
	type SqliteDiagnosticSnapshot,
} from "./diagnostics.ts";

export { SccDurableObject } from "./scc-sqlite.ts";

type SccEnv = Env &
	AgentEnvironment & {
		AI: Ai;
		SCHOOLOGY_CONSUMER_KEY: string;
		SCHOOLOGY_CONSUMER_SECRET: string;
		SCC_APPS_SCRIPT_URL: string;
		SCC_APPS_SCRIPT_SHARED_SECRET: string;
		SCHOOL_BRIDGE_URL: string;
		SCHOOL_BRIDGE_SECRET: string;
		SCHOOL_BRIDGE_RELAY_URL: string;
		COLLEGE_BLACKBOARD_ICS_URL?: string;
		SCC_OAUTH_SIGNING_SECRET: string;
		SCC_MCP_LOGIN_SECRET: string;
		SCC_MCP_RESOURCE_URL?: string;
		SCC_SQLITE_MIGRATION_SECRET?: string;
		SCC_INBOX_CAPTURE_SECRET?: string;
		SCC_WRITE_BUDGET_RECOVERY_SECRET?: string;
		WRITE_BUDGET_PROFILE?: string;
		SCC_BUILD_COMMIT?: string;
		GOOGLE_OAUTH_CLIENT_ID?: string;
		GOOGLE_OAUTH_CLIENT_SECRET?: string;
		GOOGLE_TOKEN_ENCRYPTION_KEY?: string;
		SCC_AUTH_STATE: DurableObjectNamespace;
		SCC_SQLITE: DurableObjectNamespace;
		CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
	};

export async function handleSchoolBridgeAuthProbe(
	request: Request,
	env: SccEnv,
	fetchImpl: typeof fetch = fetch,
): Promise<Response> {
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	const principal = await authenticateRequest(request, env);
	if (!principal) return authChallenge(request);
	if (!hasScope(principal, READ_SCOPE))
		return jsonResponse({ ok: false, code: "INSUFFICIENT_SCOPE" }, 403);
	const versionId = String(env.CF_VERSION_METADATA?.id || "");
	if (!versionId) return jsonResponse({ ok: false, code: "CANDIDATE_VERSION_UNAVAILABLE" }, 503);
	const probe = await probeSchoolBridgeAuthentication({
		bridge_url: String(env.SCHOOL_BRIDGE_URL || ""),
		bridge_secret: String(env.SCHOOL_BRIDGE_SECRET || ""),
		fetch_impl: fetchImpl,
	});
	return jsonResponse({ ...probe, candidate_version_id: versionId }, probe.ok ? 200 : 503);
}

export async function handleSchoolBridgeSourceProbe(
	request: Request,
	env: SccEnv,
	fetchImpl: typeof fetch = fetch,
): Promise<Response> {
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	const principal = await authenticateRequest(request, env);
	if (!principal) return authChallenge(request);
	if (!hasScope(principal, READ_SCOPE))
		return jsonResponse({ ok: false, code: "INSUFFICIENT_SCOPE" }, 403);
	const versionId = String(env.CF_VERSION_METADATA?.id || "");
	if (!versionId) return jsonResponse({ ok: false, code: "CANDIDATE_VERSION_UNAVAILABLE" }, 503);
	let configuration: CollectorConfiguration;
	try {
		configuration = await collectorConfiguration(env);
	} catch {
		return jsonResponse(
			{
				ok: false,
				code: "SCHOOL_BRIDGE_CONFIGURATION_UNAVAILABLE",
				candidate_version_id: versionId,
			},
			503,
		);
	}
	const configured = configuredSchoolBridgeTargets(configuration);
	if (configured.invalid)
		return jsonResponse(
			{
				ok: false,
				code: "SCHOOL_BRIDGE_SOURCE_CONFIGURATION_INVALID",
				candidate_version_id: versionId,
			},
			503,
		);
	const targets = configured.targets;
	if (!targets.length)
		return jsonResponse(
			{
				ok: false,
				code: "SCHOOL_BRIDGE_SOURCE_TARGET_MISSING",
				candidate_version_id: versionId,
			},
			503,
		);
	const checkedSourceIds: string[] = [];
	for (const target of targets) {
		const probe = await probeSchoolBridgeSourceAccess({
			bridge_url: String(env.SCHOOL_BRIDGE_URL || ""),
			bridge_secret: String(env.SCHOOL_BRIDGE_SECRET || ""),
			target,
			fetch_impl: fetchImpl,
		});
		checkedSourceIds.push(target.source_id);
		if (!probe.ok)
			return jsonResponse(
				{
					...probe,
					candidate_version_id: versionId,
					source_id: target.source_id,
					checked_source_ids: checkedSourceIds,
				},
				503,
			);
	}
	return jsonResponse(
		{
			ok: true,
			code: "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE",
			candidate_version_id: versionId,
			checked_source_ids: checkedSourceIds,
		},
		200,
	);
}

export async function handleSchoolPushReadinessProbe(
	request: Request,
	env: SccEnv,
): Promise<Response> {
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	const principal = await authenticateRequest(request, env);
	if (!principal) return authChallenge(request);
	if (!hasScope(principal, READ_SCOPE))
		return jsonResponse({ ok: false, code: "INSUFFICIENT_SCOPE" }, 403);
	const versionId = String(env.CF_VERSION_METADATA?.id || "");
	if (!versionId) return jsonResponse({ ok: false, code: "CANDIDATE_VERSION_UNAVAILABLE" }, 503);
	if (!env.SCHOOL_BRIDGE_SECRET)
		return jsonResponse(
			{ ok: false, code: "SCHOOL_PUSH_SECRET_MISSING", candidate_version_id: versionId },
			503,
		);
	try {
		const configured = configuredSchoolBridgeTargets(await collectorConfiguration(env));
		if (configured.invalid || !configured.targets.length)
			return jsonResponse(
				{
					ok: false,
					code: "SCHOOL_PUSH_CONFIGURATION_INVALID",
					candidate_version_id: versionId,
				},
				503,
			);
		return jsonResponse({
			ok: true,
			code: "SCHOOL_PUSH_READY",
			candidate_version_id: versionId,
			configured_source_ids: configured.targets.map((target) => target.source_id),
		});
	} catch {
		return jsonResponse(
			{
				ok: false,
				code: "SCHOOL_PUSH_CONFIGURATION_UNAVAILABLE",
				candidate_version_id: versionId,
			},
			503,
		);
	}
}

export async function handleWriteBudgetOperator(request: Request, env: SccEnv): Promise<Response> {
	const secret = String(env.SCC_WRITE_BUDGET_RECOVERY_SECRET || "");
	if (!secret) return new Response("Not found", { status: 404 });
	const authorization = request.headers.get("authorization") || "";
	if (
		!authorization.startsWith("Bearer ") ||
		!(await constantTimeStringEqual(authorization.slice(7), secret))
	)
		return new Response("Unauthorized", { status: 401 });
	const stub = sqliteStub(env);
	if (request.method === "GET")
		return stub.fetch("https://scc-sqlite.internal/write-budget/status");
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	return stub.fetch("https://scc-sqlite.internal/write-budget/recovery", {
		method: "POST",
		headers: {
			authorization,
			"content-type": request.headers.get("content-type") || "application/json",
		},
		body: await request.text(),
	});
}

type SccCourse = {
	name: string;
	sectionId: string;
	courseId?: string;
};

type SccPrincipal = {
	sub: string;
	scope: string;
};

type AppsScriptContext = {
	course_coverage?: unknown[];
	target: {
		today: string;
		requested_range: { from: string; to: string };
	};
	source_context: unknown[];
	source_document_context?: unknown[];
	source_health: unknown[];
	source_health_summary?: unknown;
	source_system?: Record<string, unknown>;
	manual_done: unknown[];
	manual_tasks?: unknown[];
	todos?: unknown[];
	configured_courses?: unknown[];
	configured_courses_error?: string;
	schoology?: Record<string, unknown>;
	college?: Record<string, unknown>;
	timing_ms?: Record<string, unknown>;
};

export type SccReadAuthorityMode = "SQLITE_PRIMARY";

export type SccWriteAuthorityMode = "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX";

const READ_SCOPE = "scc:read";
const WRITE_SCOPE = "scc:write";
const ACCESS_TOKEN_SECONDS = 60 * 60;
const REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60;
const CODE_SECONDS = 10 * 60;
const SCHOOLOGY_API_BASE = "https://api.schoology.com/v1/";
const SCHOOLOGY_PAGE_SIZE = 100;
const SCHOOLOGY_MAX_PAGES = 100;
const MAX_CONTEXT_WINDOW_DAYS = 62;
const MAX_COLLEGE_CONTEXT_WINDOW_DAYS = 370;
const SCHOOLOGY_TIMEOUT_MS = 15_000;
const SCC_WORKER_VERSION = "2.0.0";
const SCC_ROUTINE_CRON = "*/10 * * * *";
const SCC_WORKER_PLACEMENT = "gcp:us-east4";

export const COMPLETION_NOTE_CLEANUP_INSTRUCTIONS =
	"On explicit user completion, inspect manual notes already in current planning context. The model owns semantic note cleanup: if a note purely says the SAME exact work still needs to be finished, mark that work DONE and call the normal manual-note mutation with its exact source_ref and note: null in the same interaction. No additional confirmation is needed for this completion cleanup. Never clear a note containing additional still-useful unrelated information; preserve that information if rewriting only the obsolete clause is clearly supported. Whenever clearing or rewriting a manual note as completion cleanup, MUST explicitly tell the user which note was cleared or changed, after the mutation succeeds. Do not claim cleanup succeeded if the mutation failed. Backend note storage stays opaque: no NLP or fuzzy parsing. For example, finished Bio 7.3 supersedes a pure still-need-to-finish Bio 7.3 note, but not an unrelated reminder on the same row.";

export const GET_CONTEXT_TOOL_DESCRIPTION =
	"Planning is the authoritative normalized interface; detailed is forensic evidence (raw provider metadata, aliases, direct/inherited state and completion provenance) and must never silently override normalized planning. Diagnostics is separate operational health. Unscoped captures/imports are valid GENERAL work; never assign a course from capture time or a class schedule. assessment_kind and assessment_basis describe narrowly reviewed classification; resolution_basis explains normalized state authority. HISTORICAL_ASSESSMENT is an informational selection reason unless explicit user state requires action; HISTORICAL does not claim completion or attendance. PAST_DUE_PROVIDER_EVIDENCE can remain AMBIGUOUS and never means completed or handled. Raw Schoology completed=1 and empty completion_status are untrusted, including for future/reopened work; raw metadata is retained in detailed only. Provider selection_mode only explains evidence selection: PAST_DUE_PROVIDER_EVIDENCE is not resolved overdue authority. Respect completion_state, actionability and planning_status; HISTORICAL in-class assessments are not overdue homework. Generic past items remain ambiguous until the model interprets teacher evidence. Explicit NOT_DONE outranks stale submission evidence. PRIMARY READ for normal current school/planning/homework questions. One get_context call is normally sufficient: answer homework questions directly from raw teacher rows. Do not call again or escalate to diagnostics or SQL unless required evidence is genuinely absent or the user is explicitly debugging SCC. For broad current work request today ±7 days. Default planning_evidence groups SCHOOL manual tasks, assignments, generic events, teacher rows and college work by course; GENERAL todos stay separate. ACTIVE manual work is authoritative regardless of source availability or similar imported titles. For what's left/what else/am I done/next: subtract explicit DONE/COMPLETED work and clear semantic repeats in completed_reference or other completed planning items. Silently exclude clear completed matches; never mention them merely to say they are done. User-confirmed completion outranks stale reminders. Never confidently resurrect completed work; genuinely uncertain equivalence is AMBIGUOUS. One completed action never hides a separate unfinished action. Persist newly recognized high-confidence equivalents with the separate equivalence-link mutation, even when unfinished, and immediately disclose every new link. Treat equivalent_to as another representation of the same assignment. Backend owns exact keys and explicitly confirmed links; natural-language interpretation is model-owned. Read raw teacher text, useful cells, document context and manual_note as first-class evidence, even without formal assignments or homework labels. Events use date overlap, not homework classifiers. Missing required or stale configured sources means incomplete coverage, not no work; optional absent Stats teacher documents do not fail coverage. Current source authority outranks history. College NEAREST_UPCOMING is explicit; preserve selected source precedence and conflicts. Copy stable item_key/source_ref/task_id/work_id exactly; use source_task with the exact individual raw fragment only when no key exists. completed_reference selects exact relevant identities plus DONE facts marked within 30 days before the window through its end. view=detailed/include_history retrieves caches, ledger and provenance; read-only SQL retrieves full stored snapshots. Teacher scheduling: A row dated X describes activity associated with that class day, not an automatic homework due date. Homework first appears on 9/15 -> therefore due 9/15 night is INVALID. Before assigning urgency or an effective planning deadline, interpret surrounding chronological teacher rows returned by get_context. Repeated or differently worded work may be one ongoing assignment: continued, extended, reviewed, discussed, checked or used later, disappearing and reappearing, or later given an explicit deadline. Perform this semantic interpretation yourself; do not rely on backend phrase parsing or fuzzy matching. If nearby rows materially affect interpretation or apparently equivalent work spans days, no user-confirmed scheduling note settles it, and a likely ready-by point is inferred but not explicit, proactively propose it and ask the user to confirm; do not silently invent a deadline or stop at ambiguity. Model notices pattern -> reasons -> asks -> user explicitly confirms -> only then use the manual-note mutation. No confirmation means no persistent scheduling mutation. Planning authority, highest first: USER-CONFIRMED MANUAL NOTE > every provider/LMS due date > explicit teacher-source scheduling evidence > imported course-plan evidence > model inference > raw row/date appearance. Once confirmed, simply plan using that date: do not re-ask, re-litigate surrounding rows, repeatedly explain inference, surface weaker conflicting dates, or replace the note because another source disagrees. Revisit only on explicit user change/removal or a specific provenance/conflict question. User-confirmed needed for class / in class / by class on day X means the night before X for personal planning unless the user specifies otherwise: Thursday class -> Wednesday night. This is a planning convention, not a teacher timestamp; never fabricate 11:59 PM or another clock time, and preserve any exact time supplied by the user. Clearing the note resumes ordinary source reasoning." +
	" " +
	COMPLETION_NOTE_CLEANUP_INSTRUCTIONS;

export const CREATE_MANUAL_TASK_TOOL_DESCRIPTION =
	"Create one first-class manual school task for an exact canonical high-school section_id. Send a concise title and optional exact ISO due_at with a timezone; the Worker stores structured time and does not parse natural-language dates. ChatGPT/caller must interpret day/date language before calling. When a due day is clear but no clock time is given, the caller convention is 11:59 PM America/New_York on that date; use a clearly stated time exactly when one is given. Supply the same mutation_id when retrying the same logical create so the retry is idempotent and returns the same task; different mutation IDs intentionally allow identical tasks.";

export const CREATE_TODO_TOOL_DESCRIPTION =
	"Create one first-class GENERAL personal todo in manual_tasks with no school section or course association. Send a concise title and optional exact ISO due_at with a timezone and optional note; the Worker stores structured time and does not parse natural-language dates. ChatGPT/caller must interpret day/date language before calling. When a due day is clear but no clock time is given, the caller convention is 11:59 PM America/New_York on that date; use a clearly stated time exactly when one is given. Todos are not reminders and do not send notifications. Defaults to ACTIVE. For future GENERAL work send status PENDING and exact activate_at; it is hidden from planning until that instant, then automatically ACTIVE. activate_at is when to act, independent of due_at. ChatGPT on website/phone resolves all timing; capture/import paths do not infer timing. Reuse mutation_id for idempotent retries.";

export const UPDATE_MANUAL_TASK_TOOL_DESCRIPTION =
	"Update one first-class manual task by task_id. Only supplied fields change. GENERAL activate_at postpones active work; null clears activation and makes unfinished work active now. Changing activation does not restore DONE/DELETED work. Send due_at as an exact ISO timestamp with a timezone; ChatGPT/caller interprets dates, using 11:59 PM America/New_York when only a day/date is given, because the Worker does not parse natural-language dates. Pass null to explicitly clear due_at or note; omission leaves the field unchanged. A SCHOOL task's supplied section_id is re-resolved to its canonical course name; a GENERAL todo cannot acquire a section or course. Reuse mutation_id for an idempotent retry.";

export const SET_MANUAL_TASK_STATUS_TOOL_DESCRIPTION =
	"Reopening clears direct completion. If another equivalent member still completes this task, reopening is rejected: correct/unlink the equivalence first. Set one manual task or GENERAL todo to ACTIVE, PENDING or DONE by task_id. PENDING requires GENERAL and an exact activate_at (supplied or retained); ACTIVE clears activation and activates early. DONE retains activation metadata. DONE removes it from unfinished/actionable context and ACTIVE is the undo/restoration path, including a soft-deleted task. Existing equivalence completion overlays are updated coherently with task status. Reuse mutation_id for an idempotent retry." +
	" " +
	COMPLETION_NOTE_CLEANUP_INSTRUCTIONS;

export const DELETE_MANUAL_TASK_TOOL_DESCRIPTION =
	"Soft-delete one manual task or GENERAL todo by task_id by setting status DELETED; the canonical row is retained and is no longer actionable. Reuse mutation_id for an idempotent retry. This never physically deletes the row.";

export const IMPORT_COURSE_PLAN_TOOL_DESCRIPTION =
	"Preview or atomically commit a ChatGPT-interpreted course-plan proposal. ChatGPT, not TypeScript, reads the PDF and must resolve semantic ambiguity before preview. Always call mode=preview first. SCC deterministically validates course/source identity, stable WorkItem matching, assessment dates/windows, provenance, duplicates, and database/source conflicts without writing. If preview reports conflicts, ask the user and include explicit conflict_resolutions in a new preview. Commit requires the exact preview_token and revalidates the proposal against current SQLite state before differential transactional writes. Never send PDF bytes, secrets, bearer URLs, or unresolved guesses.";

export const SET_WORK_STATUS_TOOL_DESCRIPTION =
	"Set the explicit user state for any canonical SCHOOL or college work_id to DONE or NOT_DONE. ManualState is user authority and is preserved separately from live source evidence. Optional due, requirement, title, and note fields are attached to that work_id; exact retries are idempotent. This never edits Blackboard or Schoology. Semantic equivalence belongs to ChatGPT: on explicit user completion, inspect already available same-course planning evidence and include exact linked_item_keys, linked_source_tasks or linked_work_ids for obvious equivalent assignments in this SAME atomic DONE mutation. Do not request permission for each obvious duplicate or repeat planning/debugging reads when current evidence is sufficient. If ambiguous, do not link; never complete a whole multi-action teacher row for one fragment. If any new semantic equivalence is persisted, MUST immediately disclose each newly linked representation to the user using new_equivalence_links. NOT_DONE propagates while preserving links. To correct a mistaken link send NOT_DONE with clear_equivalence=true: inherited completion is removed, direct completion is preserved, and the set is dissolved. Source evidence and per-work metadata remain intact." +
	" " +
	COMPLETION_NOTE_CLEANUP_INSTRUCTIONS;

export const CHECK_INTEGRITY_TOOL_DESCRIPTION =
	"Run a bounded read-only integrity audit of the additive college LMS model, first-class manual tasks, and canonical teacher-source structure. It reports duplicate work/evidence IDs, duplicate candidates, orphaned manual state/evidence, invalid course references, unresolved reconciliation, unlinked ICS events, source conflicts, stale Blackboard ICS sources, malformed or orphaned manual-task state, and malformed dated or source-level document structure. Healthy manual tasks do not require Evidence or Reconciliation. It never repairs or deletes rows.";

export const DIAGNOSE_SYSTEM_TOOL_DESCRIPTION =
	"DEBUGGING ONLY: ordinary homework/planning questions use the primary planning read, normally once. Use this for an actual SCC health problem, not to verify homework evidence. Run one comprehensive, bounded, read-only SCC Lite health diagnostic across canonical SQLite authority and integrity, read-path retirement boundaries, collectors, the SCHOOL bridge, scheduler/TTL/retries, write-budget breaker and alerting, Google downstream outbox, reconciliation, safe auth metadata, deployment configuration, performance evidence, and write amplification. It never repairs, refreshes providers, mutates health or counters, emits alerts, drains outboxes, changes alarms, runs migrations, or deploys anything.";

export const QUERY_DATABASE_READONLY_TOOL_DESCRIPTION =
	"FORENSIC/DEBUGGING ACCESS: ordinary homework/planning questions use the primary planning read, normally once. Do not use SQL as a routine follow-up when required evidence is already present. Run one bounded, read-only SQL statement against the entire canonical SCC SQLite database for debugging. It can inspect every table or view, sqlite_schema, SELECT and WITH queries, EXPLAIN QUERY PLAN, and an explicit set of read-only PRAGMAs. Writes, transactions, writable PRAGMAs, and stacked statements are rejected before execution, and SQLite's compiled statement plan is checked for persistent-write opcodes.";

export const RESOLVE_BLACKBOARD_DUE_CONFLICT_TOOL_DESCRIPTION =
	"Resolve one explicitly audited college due-date conflict by selecting an exact active Blackboard ICS claim as the canonical planning date while preserving the conflicting course-plan PDF evidence and stable work_id. The operation requires the exact course, canonical title, and both expected dates, changes only WorkItems and the matching Reconciliation record, and leaves ManualState and legacy ManualDone untouched. A later change to either source claim reopens conflict detection.";

export const SET_MANUAL_NOTE_TOOL_DESCRIPTION =
	"Set/create or fully replace the current manual note on exactly one teacher-source row; never appends. note: null clears the note. Pass the exact stable source_ref from the planning read and expected_version from the existing entity version when available; exact retries reuse mutation_id. Scheduling notes based on model inference require explicit user approval before writing: no confirmation means no persistent mutation. User-confirmed manual scheduling notes are authoritative planning overrides above every provider/LMS due date and all other evidence. Later explicit user corrections may replace the note; user deletion restores ordinary source reasoning. Raw teacher content, completion and equivalence state are unchanged. The receipt returns previous_note, manual_note and resulting entity version, so no follow-up context read is needed. SCC stores opaque user-provided/user-confirmed text; semantic teacher-schedule interpretation belongs to the model." +
	" " +
	COMPLETION_NOTE_CLEANUP_INSTRUCTIONS;

const sourceTaskInput = z
	.object({
		section_id: z.string().min(1).max(80),
		title: z.string().min(1).max(500),
		due_date: z
			.string()
			.regex(/^\d{4}-\d{2}-\d{2}$/)
			.optional(),
	})
	.describe(
		"Exact individual raw teacher fragment and section; do not shorten an existing identity or infer its due date from the row anchor. For a new model-defined task keep its chosen title/date identity unchanged.",
	);

export const SCC_TOOL_NAMES = Object.freeze({
	GET_CONTEXT: "get_context",
	MARK_DONE: "mark_done",
	UNMARK_DONE: "unmark_done",
	SET_MANUAL_NOTE: "set_manual_note",
	CREATE_MANUAL_TASK: "create_manual_task",
	CREATE_TODO: "create_todo",
	UPDATE_MANUAL_TASK: "update_manual_task",
	SET_MANUAL_TASK_STATUS: "set_manual_task_status",
	DELETE_MANUAL_TASK: "delete_manual_task",
	IMPORT_COURSE_PLAN: "import_course_plan",
	SET_WORK_STATUS: "set_work_status",
	LINK_EQUIVALENCE: "link_equivalence",
	RESOLVE_BLACKBOARD_DUE_CONFLICT: "resolve_blackboard_due_conflict",
	CHECK_INTEGRITY: "check_integrity",
	DIAGNOSE_SYSTEM: "diagnose_system",
	QUERY_DATABASE_READONLY: "query_database_readonly",
	REFRESH_BLACKBOARD_ICS: "refresh_blackboard_ics",
});

export const CONTEXT_SEMANTICS = Object.freeze({
	source_date_is_anchor_date: true,
	teacher_text_should_be_interpreted_by_model: true,
	manual_note_is_opaque_unstructured_context: true,
	manual_note_is_first_class_evidence: true,
	manual_note_should_be_interpreted_by_model: true,
	manual_tasks_are_first_class_work: true,
	manual_tasks_are_user_authority: true,
	manual_task_scope_is_backend_enforced: true,
	general_todos_are_first_class_manual_tasks: true,
	general_todos_are_separate_from_manual_school_tasks: true,
	general_todos_are_not_reminders: true,
	manual_task_semantic_deduplication_is_model_owned: true,
	manual_task_due_at_is_structured_not_natural_language: true,
	source_ref_is_stable_write_identity: true,
	teacher_source_history_is_retained: true,
	teacher_source_authority_is_explicit: true,
	source_health_is_machine_readable: true,
	schoology_is_not_the_only_source_of_work: true,
	teacher_source_rows_are_first_class_evidence: true,
	undated_source_document_context_is_first_class_evidence: true,
	undated_source_document_context_has_no_date: true,
	undated_source_document_context_is_not_due_today: true,
	undated_source_document_semantics_are_model_owned: true,
	broad_current_work_requires_every_course_source_coverage: true,
	plausibly_actionable_source_items_must_be_accounted_for: true,
	ambiguous_plausible_actions_must_be_surfaced_with_uncertainty: true,
	source_actions_do_not_require_due_dates_or_homework_labels: true,
	multi_action_source_rows_must_be_split_into_distinct_actions: true,
	repeated_source_mentions_should_be_semantically_deduplicated: true,
	classify_action_timing_as_tonight_tomorrow_or_upcoming: true,
	distinguish_source_fact_from_assistant_interpretation: true,
	schoology_events_are_agenda_evidence: true,
	schoology_events_are_not_assignments_or_completion_tracked: true,
	manual_true_can_mark_done: true,
	manual_reopen_overrides_stale_schoology_submitted: true,
	completed_items_must_not_hide_other_plausible_work: true,
	missing_or_unhealthy_sources_mean_incomplete_coverage_not_no_work: true,
	schoology_is_read_only: true,
	college_lms_uses_stable_work_id: true,
	college_lms_separates_evidence: true,
	college_lms_source_precedence_is_explicit: true,
	college_lms_manual_state_is_user_authority: true,
	college_lms_legacy_manual_done_is_preserved: true,
	college_lms_source_disappearance_preserves_work: true,
	college_lms_ambiguity_is_reconciled: true,
	college_lms_ics_bearer_url_stays_in_worker_secret: true,
	college_lms_pdf_is_model_parsed_structured_input: true,
});

type PaginationError = Error & { partialItems?: any[] };

function oauthEncode(value: string): string {
	return encodeURIComponent(value).replace(
		/[!'()*]/g,
		(character) => "%" + character.charCodeAt(0).toString(16).toUpperCase(),
	);
}

function makeSchoologyAuthHeader(consumerKey: string, consumerSecret: string): string {
	const params: Record<string, string> = {
		oauth_consumer_key: consumerKey,
		oauth_token: "",
		oauth_nonce: crypto.randomUUID().replace(/-/g, ""),
		oauth_timestamp: String(Math.floor(Date.now() / 1000)),
		oauth_signature_method: "PLAINTEXT",
		oauth_signature: consumerSecret + "&",
		oauth_version: "1.0",
	};

	return (
		"OAuth " +
		Object.entries(params)
			.map(([key, value]) => `${oauthEncode(key)}="${oauthEncode(value)}"`)
			.join(", ")
	);
}

export async function schoologyGet(
	url: string,
	consumerKey: string,
	consumerSecret: string,
	signal = AbortSignal.timeout(SCHOOLOGY_TIMEOUT_MS),
): Promise<Response> {
	let currentUrl = resolveSchoologyUrl(url, SCHOOLOGY_API_BASE);

	for (let redirectCount = 0; redirectCount < 6; redirectCount += 1) {
		const response = await fetch(currentUrl, {
			method: "GET",
			headers: {
				// A new header is generated on every loop, including redirects.
				Authorization: makeSchoologyAuthHeader(consumerKey, consumerSecret),
				Accept: "application/json",
			},
			redirect: "manual",
			signal,
		});

		if ([301, 302, 303, 307, 308].includes(response.status)) {
			const location = response.headers.get("location");
			if (!location) throw new Error(`HTTP ${response.status} redirect had no location`);
			currentUrl = resolveSchoologyUrl(location, currentUrl);
			continue;
		}

		return response;
	}

	throw new Error("Too many Schoology redirects");
}

function resolveSchoologyUrl(url: string, baseUrl: string): string {
	let resolved: URL;
	try {
		resolved = new URL(url, baseUrl);
	} catch (error) {
		const unsafe = new Error("Unsafe Schoology URL") as Error & { cause?: unknown };
		unsafe.cause = error;
		throw unsafe;
	}
	if (
		resolved.protocol !== "https:" ||
		resolved.hostname.toLowerCase() !== "api.schoology.com" ||
		Boolean(resolved.port && resolved.port !== "443") ||
		!/^\/v1(?:\/|$)/i.test(resolved.pathname)
	) {
		throw new Error("Unsafe Schoology URL");
	}
	return resolved.toString();
}

function withQuery(url: string, key: string, value: string | number): string {
	const parsed = new URL(resolveSchoologyUrl(url, SCHOOLOGY_API_BASE));
	parsed.searchParams.set(key, String(value));
	return parsed.toString();
}

export async function schoologyJson(url: string, env: SccEnv, signal?: AbortSignal): Promise<any> {
	const response = await schoologyGet(
		url,
		env.SCHOOLOGY_CONSUMER_KEY,
		env.SCHOOLOGY_CONSUMER_SECRET,
		signal,
	);
	if (!response.ok) throw new Error(`Schoology HTTP ${response.status}`);
	const payload = await response.json();
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
		throw new Error("Unexpected Schoology response schema");
	}
	return payload;
}

export async function schoologyAll(
	url: string,
	collectionKey: string,
	env: SccEnv,
): Promise<any[]> {
	const all: any[] = [];
	const visited = new Set<string>();
	const signal = AbortSignal.timeout(SCHOOLOGY_TIMEOUT_MS);
	let nextUrl = withQuery(withQuery(url, "limit", SCHOOLOGY_PAGE_SIZE), "start", 0);

	for (let pageCount = 0; nextUrl; pageCount += 1) {
		if (pageCount >= SCHOOLOGY_MAX_PAGES) {
			throwPaginationFailure(new Error("Schoology pagination safety limit exceeded"), all);
		}
		nextUrl = resolveSchoologyUrl(nextUrl, SCHOOLOGY_API_BASE);
		if (visited.has(nextUrl)) {
			throwPaginationFailure(new Error("Schoology pagination loop detected"), all);
		}
		visited.add(nextUrl);

		let payload: any;
		try {
			payload = await schoologyJson(nextUrl, env, signal);
		} catch (error) {
			throwPaginationFailure(error, all);
		}
		const page = normalizeArray(payload[collectionKey]);
		all.push(...page);
		const total = Number(payload.total);
		const linkedNext = payload?.links?.next ?? payload?.links?.next_page ?? "";
		if (linkedNext) {
			try {
				nextUrl = resolveSchoologyUrl(String(linkedNext), nextUrl);
			} catch (error) {
				throwPaginationFailure(error, all);
			}
		} else if (Number.isFinite(total) && total >= 0 && all.length < total) {
			if (!page.length) {
				throwPaginationFailure(new Error("Schoology pagination ended early"), all);
			}
			nextUrl = withQuery(nextUrl, "start", all.length);
		} else if (!Number.isFinite(total) && page.length >= SCHOOLOGY_PAGE_SIZE) {
			throwPaginationFailure(new Error("Schoology pagination metadata was missing"), all);
		} else {
			nextUrl = "";
		}
	}
	return all;
}

function throwPaginationFailure(error: unknown, partialItems: any[]): never {
	const failure = (
		error instanceof Error ? error : new Error("Schoology pagination failed")
	) as PaginationError;
	if (partialItems.length) failure.partialItems = partialItems.slice();
	throw failure;
}

export function dateInNewYork(at = new Date()): string {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/New_York",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(at);
	const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
	return `${get("year")}-${get("month")}-${get("day")}`;
}

export function addDays(isoDate: string, days: number): string {
	const date = new Date(`${isoDate}T12:00:00Z`);
	date.setUTCDate(date.getUTCDate() + days);
	return date.toISOString().slice(0, 10);
}

export function isIsoDateKey(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(`${value}T12:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function validateContextRange(
	from: string,
	to: string,
	maximumDays = MAX_CONTEXT_WINDOW_DAYS,
): void {
	if (!isIsoDateKey(from) || !isIsoDateKey(to) || from > to) {
		throw new Error("Context range must use valid ordered YYYY-MM-DD dates");
	}
	const span = Math.floor(
		(new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) /
			86_400_000,
	);
	if (span > maximumDays) throw new Error("Context range is too large");
}

function normalizeArray(value: any): any[] {
	if (Array.isArray(value)) return value;
	if (value == null) return [];
	return [value];
}

function primitiveId(value: unknown): string {
	if (typeof value === "string") return value.trim();
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	return "";
}

export async function getSubmissionState(
	sectionId: string,
	gradeItemId: string | number | undefined,
	userId: string,
	allowDropbox: any,
	env: SccEnv,
) {
	const gradeId = primitiveId(gradeItemId);
	if (!["1", "true"].includes(String(allowDropbox).toLowerCase()) || !gradeId) {
		return { submission_state: "NOT_TRACKABLE", submitted_at: null, late: null };
	}

	try {
		const data = await schoologyJson(
			`https://api.schoology.com/v1/sections/${encodeURIComponent(sectionId)}/submissions/${encodeURIComponent(gradeId)}/${encodeURIComponent(userId)}`,
			env,
		);
		const revisions = normalizeArray(data?.revision);
		if (revisions.length === 0) {
			return { submission_state: "NONE", submitted_at: null, late: null };
		}

		const validRevisions = revisions.filter(
			(revision: any) =>
				revision &&
				typeof revision === "object" &&
				!Array.isArray(revision) &&
				["0", "1"].includes(String(revision.draft)),
		);
		const malformedRevisions = validRevisions.length !== revisions.length;
		if (!validRevisions.length)
			throw new Error("Unexpected Schoology submission revision schema");

		const submitted = validRevisions.filter((revision: any) => String(revision.draft) === "0");
		if (!submitted.length) {
			if (malformedRevisions)
				throw new Error("Unexpected Schoology submission revision schema");
			return { submission_state: "DRAFT", submitted_at: null, late: null };
		}

		const timestamped = submitted.filter((revision: any) => {
			const created = Number(revision.created);
			return Number.isFinite(created) && created > 0;
		});
		const newest = timestamped.length
			? timestamped.reduce((left: any, right: any) =>
					Number(right.created) > Number(left.created) ? right : left,
				)
			: submitted[0];
		const created = Number(newest.created);
		return {
			submission_state: "SUBMITTED",
			submitted_at:
				Number.isFinite(created) && created > 0
					? new Date(created * 1000).toISOString()
					: null,
			late:
				newest.late == null || !["0", "1"].includes(String(newest.late))
					? null
					: String(newest.late) === "1",
		};
	} catch (error) {
		return {
			submission_state: "ERROR",
			submitted_at: null,
			late: null,
			submission_error: safeErrorMessage(error),
		};
	}
}

function normalizeAssignmentRecords(records: any[], fromDate: string, toDate: string) {
	const byId = new Map<string, { assignment: Record<string, unknown>; completeness: number }>();
	let duplicateRecords = 0;
	let malformedRecords = 0;
	records.forEach((assignment: any) => {
		if (!assignment || typeof assignment !== "object" || Array.isArray(assignment)) {
			malformedRecords += 1;
			return;
		}
		const id = primitiveId(assignment.id);
		const title = typeof assignment.title === "string" ? assignment.title.trim() : "";
		if (!id || !title) {
			malformedRecords += 1;
			return;
		}
		if (typeof assignment.due !== "string" || !assignment.due) return;
		const dueDate = assignment.due.slice(0, 10);
		if (!isIsoDateKey(dueDate)) {
			malformedRecords += 1;
			return;
		}
		if (dueDate < fromDate || dueDate > toDate) return;
		const normalized = {
			id,
			gradeItemId: primitiveId(assignment.grade_item_id) || id,
			title,
			due: assignment.due,
			published: assignment.published ?? null,
			available: assignment.available ?? null,
			allowDropbox: assignment.allow_dropbox ?? null,
		};
		const completeness =
			Number(Boolean(primitiveId(assignment.grade_item_id))) +
			Number(assignment.published != null) +
			Number(assignment.available != null) +
			Number(assignment.allow_dropbox != null);
		const current = byId.get(id);
		if (current) duplicateRecords += 1;
		if (!current || completeness > current.completeness) {
			byId.set(id, { assignment: normalized, completeness });
		}
	});
	const assignments = Array.from(byId.values(), (candidate) => candidate.assignment);
	const warnings: string[] = [];
	if (malformedRecords)
		warnings.push(`Ignored ${malformedRecords} malformed assignment record(s)`);
	if (duplicateRecords)
		warnings.push(`Ignored ${duplicateRecords} duplicate assignment record(s)`);
	return { assignments, warnings };
}

function schoologyEventDateKey(value: string): string | null {
	const trimmed = value.trim();
	const local = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/.exec(
		trimmed,
	);
	if (local) {
		const [, dateKey, hours, minutes, seconds] = local;
		if (
			isIsoDateKey(dateKey) &&
			(hours == null ||
				(Number(hours) <= 23 &&
					Number(minutes) <= 59 &&
					(seconds == null || Number(seconds) <= 59)))
		)
			return dateKey;
		return null;
	}

	const instant = new Date(trimmed);
	return Number.isNaN(instant.getTime()) ? null : dateInNewYork(instant);
}

function normalizeEventRecords(records: any[], fromDate: string, toDate: string) {
	const byId = new Map<string, { event: Record<string, unknown>; completeness: number }>();
	let duplicateRecords = 0;
	let malformedRecords = 0;
	let optionalMetadataRecords = 0;
	records.forEach((event: any) => {
		if (!event || typeof event !== "object" || Array.isArray(event)) {
			malformedRecords += 1;
			return;
		}
		const type = typeof event.type === "string" ? event.type.trim() : "";
		if (type && type !== "event") return;
		const id = primitiveId(event.id);
		const title = typeof event.title === "string" ? event.title.trim() : "";
		const start = typeof event.start === "string" ? event.start.trim() : "";
		const startDate = start ? schoologyEventDateKey(start) : null;
		if (type !== "event" || !id || !title || !startDate) {
			malformedRecords += 1;
			return;
		}
		if (startDate < fromDate || startDate > toDate) return;

		let optionalMetadataMalformed = false;
		const description = typeof event.description === "string" ? event.description.trim() : "";
		if (event.description != null && typeof event.description !== "string") {
			optionalMetadataMalformed = true;
		}
		const end = typeof event.end === "string" ? event.end.trim() : "";
		const validEnd = end && schoologyEventDateKey(end) ? end : "";
		if ((event.end != null && typeof event.end !== "string") || (end && !validEnd)) {
			optionalMetadataMalformed = true;
		}
		let allDay: boolean | null = null;
		if (event.all_day != null && event.all_day !== "") {
			if ([true, 1, "1", "true"].includes(event.all_day)) allDay = true;
			else if ([false, 0, "0", "false"].includes(event.all_day)) allDay = false;
			else optionalMetadataMalformed = true;
		}
		if (optionalMetadataMalformed) optionalMetadataRecords += 1;

		const normalized = {
			event_id: id,
			title,
			start,
			...(validEnd ? { end: validEnd } : {}),
			...(description ? { description } : {}),
			...(allDay == null ? {} : { all_day: allDay }),
			type: "event",
		};
		const completeness =
			Number(Boolean(validEnd)) + Number(Boolean(description)) + Number(allDay != null);
		const current = byId.get(id);
		if (current) duplicateRecords += 1;
		if (!current || completeness > current.completeness) {
			byId.set(id, { event: normalized, completeness });
		}
	});
	const events = Array.from(byId.values(), (candidate) => candidate.event);
	events.sort(
		(left, right) =>
			String(left.start).localeCompare(String(right.start)) ||
			String(left.title).localeCompare(String(right.title)) ||
			String(left.event_id).localeCompare(String(right.event_id)),
	);
	const warnings: string[] = [];
	if (malformedRecords) warnings.push(`Ignored ${malformedRecords} malformed event record(s)`);
	if (optionalMetadataRecords)
		warnings.push(
			`Ignored malformed optional metadata on ${optionalMetadataRecords} event record(s)`,
		);
	if (duplicateRecords) warnings.push(`Ignored ${duplicateRecords} duplicate event record(s)`);
	return { events, warnings };
}

async function getCourseEvents(
	course: SccCourse,
	env: SccEnv,
	requestedFrom: string,
	requestedTo: string,
) {
	let records: any[] = [];
	let eventError: string | null = null;
	try {
		const url = new URL(
			`https://api.schoology.com/v1/sections/${encodeURIComponent(course.sectionId)}/events`,
		);
		url.searchParams.set("start_date", requestedFrom);
		url.searchParams.set("end_date", requestedTo);
		records = await schoologyAll(url.toString(), "event", env);
	} catch (error) {
		const paginationError = error as PaginationError;
		if (!paginationError.partialItems?.length) {
			return {
				events: [],
				event_error: safeErrorMessage(error),
				event_warnings: ["Agenda events are unavailable for this course"],
			};
		}
		records = paginationError.partialItems;
		eventError = safeErrorMessage(error);
	}
	const normalized = normalizeEventRecords(records, requestedFrom, requestedTo);
	if (eventError)
		normalized.warnings.push("Event list is incomplete because later pagination failed");
	return {
		events: normalized.events,
		event_error: eventError,
		event_warnings: normalized.warnings,
	};
}

export async function getSchoologyContext(
	env: SccEnv,
	courses: SccCourse[],
	requestedFrom: string,
	requestedTo: string,
) {
	const started = Date.now();
	if (!env.SCHOOLOGY_CONSUMER_KEY || !env.SCHOOLOGY_CONSUMER_SECRET) {
		throw new Error("Schoology Worker secrets are missing");
	}

	const today = dateInNewYork();
	const fromDate = [addDays(today, -14), requestedFrom].sort()[0];
	const toDate = [addDays(today, 30), requestedTo].sort().slice(-1)[0];
	const mePromise = schoologyJson("https://api.schoology.com/v1/users/me", env);

	const assignmentListsStarted = Date.now();
	const assignmentListsPromise = Promise.all(
		courses.map(async (course) => {
			let records: any[] = [];
			let listError: string | null = null;
			try {
				records = await schoologyAll(
					`https://api.schoology.com/v1/sections/${encodeURIComponent(course.sectionId)}/assignments`,
					"assignment",
					env,
				);
			} catch (error) {
				const paginationError = error as PaginationError;
				if (!paginationError.partialItems?.length) {
					return {
						...course,
						assignments: [],
						error: safeErrorMessage(error),
						warnings: [],
					};
				}
				records = paginationError.partialItems;
				listError = safeErrorMessage(error);
			}
			const normalized = normalizeAssignmentRecords(records, fromDate, toDate);
			if (listError)
				normalized.warnings.push(
					"Assignment list is incomplete because later pagination failed",
				);
			return { ...course, ...normalized, error: listError };
		}),
	).then((results) => ({ results, elapsed: Date.now() - assignmentListsStarted }));

	const eventListsStarted = Date.now();
	const eventListsPromise = Promise.all(
		courses.map((course) => getCourseEvents(course, env, requestedFrom, requestedTo)),
	).then((results) => ({ results, elapsed: Date.now() - eventListsStarted }));

	const submissionsPromise = Promise.all([mePromise, assignmentListsPromise]).then(
		async ([me, assignmentLists]) => {
			const userId = primitiveId(me?.uid ?? me?.id);
			if (!userId) throw new Error("Could not determine Schoology user ID");
			const submissionsStarted = Date.now();
			const results = await Promise.all(
				assignmentLists.results.map(async (course) => {
					const assignments = await Promise.all(
						course.assignments.map(async (assignment: any) => ({
							item_key: `section:${course.sectionId}:assignment:${assignment.id}`,
							assignment_id: assignment.id,
							grade_item_id: String(assignment.gradeItemId ?? ""),
							title: assignment.title,
							due: assignment.due,
							published: assignment.published,
							available: assignment.available,
							...(await getSubmissionState(
								course.sectionId,
								assignment.gradeItemId,
								userId,
								assignment.allowDropbox,
								env,
							)),
						})),
					);
					assignments.sort((left, right) =>
						String(left.due ?? "").localeCompare(String(right.due ?? "")),
					);
					return {
						course_name: course.name,
						section_id: course.sectionId,
						error: course.error,
						warnings: course.warnings,
						assignments,
					};
				}),
			);
			return {
				results,
				assignmentListsMs: assignmentLists.elapsed,
				submissionChecksMs: Date.now() - submissionsStarted,
			};
		},
	);

	const [coursesWithSubmissions, eventLists] = await Promise.all([
		submissionsPromise,
		eventListsPromise,
	]);
	const courseOutput = coursesWithSubmissions.results.map((course, index) => ({
		...course,
		...eventLists.results[index],
	}));

	return {
		window: { today, from: fromDate, to: toDate },
		event_window: { from: requestedFrom, to: requestedTo },
		courses: courseOutput,
		timing_ms: {
			assignment_lists: coursesWithSubmissions.assignmentListsMs,
			event_lists: eventLists.elapsed,
			submission_checks: coursesWithSubmissions.submissionChecksMs,
			branch_total: Date.now() - started,
		},
	};
}

function base64UrlToBytes(value: string): Uint8Array {
	const padded =
		value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
	const binary = atob(padded);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
	return bytes;
}

function sqliteStub(env: Pick<SccEnv, "SCC_SQLITE">): DurableObjectStub {
	return env.SCC_SQLITE.getByName("authoritative-google-backfill-v1");
}

async function runCoursePlanImport(
	env: SccEnv,
	mode: "preview" | "commit",
	proposal: CoursePlanProposal,
	previewToken?: string,
	mutationId?: string,
	expectedVersion?: number,
	updatedBy = "chatgpt",
	scheduleMirror?: (promise: Promise<void>) => void,
): Promise<Record<string, unknown>> {
	if (mode === "commit" && !previewToken) {
		throw new Error("preview_token is required for commit");
	}
	const response = await sqliteStub(env).fetch(
		`https://scc-sqlite.internal/course-plan/${mode}`,
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				proposal,
				preview_token: previewToken,
				mutation_id: mutationId || crypto.randomUUID(),
				expected_version: expectedVersion,
				updated_by: updatedBy,
			}),
		},
	);
	const result = await response.json<Record<string, unknown>>();
	if (!response.ok || (mode !== "preview" && result.ok === false)) {
		throw new Error(String(result.error || `Course-plan ${mode} failed`));
	}
	if (mode === "preview") return result;
	const saved = result.result;
	if (!saved || typeof saved !== "object" || Array.isArray(saved)) {
		throw new Error("Course-plan commit response was malformed");
	}
	const committed = saved as Record<string, unknown>;
	if (committed.changed === true && committed.replay !== true && scheduleMirror) {
		scheduleMirror(
			drainGoogleManualOutbox(env, 4)
				.then(() => undefined)
				.catch((error) => {
					console.error("Phase 6 deferred course-plan outbox drain failed", {
						error: safeErrorMessage(error),
					});
				}),
		);
	}
	return {
		...committed,
		phase6_status: result.phase6_status ?? null,
		delivery_scheduling: result.delivery_scheduling ?? null,
		google_mirror: {
			status:
				committed.replay === true
					? "REPLAY_NO_NEW_OBLIGATION"
					: committed.changed === true
						? "QUEUED_DURABLE"
						: "NOT_REQUIRED",
		},
	};
}

export async function handleImportFidelityRepairOperator(
	request: Request,
	env: SccEnv,
): Promise<Response> {
	if (!env.SCC_SQLITE_MIGRATION_SECRET) return new Response("Not found", { status: 404 });
	const authorization = request.headers.get("authorization") || "";
	if (
		!authorization.startsWith("Bearer ") ||
		!(await constantTimeStringEqual(
			authorization.slice(7).trim(),
			env.SCC_SQLITE_MIGRATION_SECRET,
		))
	)
		return new Response("Unauthorized", { status: 401 });
	if (request.method === "GET")
		return sqliteStub(env).fetch(
			"https://scc-sqlite.internal/operator/import-fidelity-repair/plan",
		);
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	if (
		request.headers.get("x-scc-import-fidelity-authorization") !==
		"BOUNDED_CANONICAL_REPAIR_CONFIRMED"
	)
		return Response.json(
			{ ok: false, code: "IMPORT_FIDELITY_REPAIR_CONFIRMATION_REQUIRED" },
			{ status: 403 },
		);
	const body = await request.text();
	return sqliteStub(env).fetch(
		"https://scc-sqlite.internal/operator/import-fidelity-repair/apply",
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		},
	);
}

export function writeAuthorityMode(_value: unknown): SccWriteAuthorityMode {
	return "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX";
}

async function postSqlitePhase6(
	env: Pick<SccEnv, "SCC_SQLITE">,
	path: string,
	body: unknown,
): Promise<Record<string, unknown>> {
	const response = await sqliteStub(env).fetch(`https://scc-sqlite.internal${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	const result = await response.json<Record<string, unknown>>();
	if (!response.ok || result.ok !== true)
		throw new Error(String(result.error || "SQLite manual mutation failed"));
	return result;
}

export async function drainGoogleManualOutbox(env: SccEnv, limit = 4) {
	const response = await sqliteStub(env).fetch(
		`https://scc-sqlite.internal/phase6/outbox/next?limit=${Math.max(1, Math.min(20, limit))}`,
	);
	const pending = await response.json<{ ok?: boolean; entries?: unknown[] }>();
	if (!response.ok || pending.ok !== true || !Array.isArray(pending.entries))
		throw new Error("SQLite manual outbox query failed");
	let delivered = 0;
	for (const rawEntry of pending.entries) {
		if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) continue;
		const entry = rawEntry as Record<string, unknown>;
		const generation = Number(entry.generation);
		const payload = entry.payload as Record<string, unknown>;
		try {
			const google = await signedAppsScriptRequest(env, "sqlite_manual_apply", {
				method: "POST",
				body: payload,
			});
			await postSqlitePhase6(env, "/phase6/outbox/ack", {
				generation,
				delivered_generation: Number(payload.generation),
				entity_key: String(payload.entity_key || ""),
			});
			delivered += 1;
			console.log("Phase 6 Google manual outbox delivered", {
				generation,
				operation: entry.operation,
				google_status: google.status || google.result?.status || "APPLIED",
			});
		} catch (error) {
			await postSqlitePhase6(env, "/phase6/outbox/fail", {
				generation,
				error: safeErrorMessage(error),
			});
			console.error("Phase 6 Google manual outbox delivery failed", {
				generation,
				operation: entry.operation,
				error: safeErrorMessage(error),
			});
			break;
		}
	}
	return { pending: pending.entries.length, delivered };
}

export async function runAuthoritativeManualMutation(
	env: SccEnv,
	operation: SccManualMutationOperation,
	input: Record<string, unknown>,
	updatedBy: string,
	workerStartedAtMs = Date.now(),
	scheduleMirror?: (promise: Promise<void>) => void,
): Promise<Record<string, unknown>> {
	const mutationId =
		typeof input.mutation_id === "string" && input.mutation_id
			? input.mutation_id
			: crypto.randomUUID();
	const sqliteInput = { ...input };
	delete sqliteInput.mutation_id;
	const started = performance.now();
	// A distinct route makes old Durable Objects reject completion writes before
	// they can silently ignore explicit links during a rolling deployment.
	const mutationPath =
		operation === "mark_done" || operation === "unmark_done" || operation === "set_work_status"
			? "/phase6/completion-mutate-v3"
			: "/phase6/mutate";
	const response = await postSqlitePhase6(env, mutationPath, {
		mutation_id: mutationId,
		operation,
		input: sqliteInput,
		updated_by: updatedBy || "chatgpt",
	});
	const result = response.result;
	if (!result || typeof result !== "object" || Array.isArray(result))
		throw new Error("SQLite manual mutation response was malformed");
	const saved = result as Record<string, unknown>;
	if (saved.changed === true && saved.replay !== true && scheduleMirror) {
		scheduleMirror(
			drainGoogleManualOutbox(env, 4)
				.then(() => undefined)
				.catch((error) => {
					console.error("Phase 6 deferred Google outbox drain failed", {
						error: safeErrorMessage(error),
					});
				}),
		);
	}
	const sqliteMs = Math.round((performance.now() - started) * 1000) / 1000;
	console.log("Phase 6 SQLite-authoritative mutation committed", {
		operation,
		mutation_id: mutationId,
		generation: saved.generation,
		entity_version: saved.entity_version,
		changed: saved.changed,
		replay: saved.replay,
		sqlite_ms: sqliteMs,
	});
	return {
		...saved,
		phase6_status: response.phase6_status ?? null,
		delivery_scheduling: response.delivery_scheduling ?? null,
		google_mirror: {
			status:
				saved.replay === true
					? "REPLAY_NO_NEW_OBLIGATION"
					: saved.changed === true
						? "QUEUED_DURABLE"
						: "NOT_REQUIRED",
		},
		timing_ms: {
			worker_total: Date.now() - workerStartedAtMs,
			sqlite_commit: sqliteMs,
			google_mirror: null,
		},
	};
}

export async function runManualTaskMutation(
	env: Pick<SccEnv, "SCC_SQLITE">,
	operation: ManualTaskMutationOperation,
	input: Record<string, unknown>,
	updatedBy: string,
	workerStartedAtMs = Date.now(),
): Promise<Record<string, unknown>> {
	const mutationId =
		typeof input.mutation_id === "string" && input.mutation_id
			? input.mutation_id
			: crypto.randomUUID();
	const sqliteInput = { ...input };
	delete sqliteInput.mutation_id;
	const started = performance.now();
	const response = await postSqlitePhase6(env, "/manual-tasks/mutate-v2", {
		mutation_id: mutationId,
		operation,
		input: sqliteInput,
		updated_by: updatedBy || "chatgpt",
	});
	const result = response.result;
	if (!result || typeof result !== "object" || Array.isArray(result))
		throw new Error("SQLite manual task mutation response was malformed");
	const saved = result as Record<string, unknown>;
	const sqliteMs = Math.round((performance.now() - started) * 1000) / 1000;
	console.log("ManualTask SQLite-authoritative mutation committed", {
		operation,
		mutation_id: mutationId,
		generation: saved.generation,
		entity_version: saved.entity_version,
		changed: saved.changed,
		replay: saved.replay,
		sqlite_ms: sqliteMs,
	});
	return {
		...saved,
		downstream_mirror: { status: "NOT_CONFIGURED_NOT_REQUIRED" },
		delivery_scheduling: { alarm_rows: 0 },
		timing_ms: {
			worker_total: Date.now() - workerStartedAtMs,
			sqlite_commit: sqliteMs,
			downstream_mirror: null,
		},
	};
}

export async function handleQuickCapture(request: Request, env: SccEnv): Promise<Response> {
	if (!env.SCC_INBOX_CAPTURE_SECRET) return new Response("Not found", { status: 404 });
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	const authorization = request.headers.get("authorization") || "";
	if (
		!authorization.startsWith("Bearer ") ||
		!(await constantTimeStringEqual(
			authorization.slice("Bearer ".length).trim(),
			env.SCC_INBOX_CAPTURE_SECRET,
		))
	)
		return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
	const contentLength = Number(request.headers.get("content-length") || 0);
	if (contentLength > 8_192)
		return Response.json({ ok: false, error: "Request body is too large" }, { status: 413 });
	let body: {
		raw_text?: unknown;
		source?: unknown;
		mutation_id?: unknown;
		captured_at?: unknown;
		timezone?: string;
		due_at?: string;
	};
	try {
		const bodyText = await request.text();
		if (bodyText.length > 8_192)
			return Response.json(
				{ ok: false, error: "Request body is too large" },
				{ status: 413 },
			);
		const parsed = JSON.parse(bodyText);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
		body = parsed as typeof body;
	} catch {
		return Response.json(
			{ ok: false, error: "A JSON request body is required" },
			{ status: 400 },
		);
	}
	if (typeof body.raw_text !== "string" || !body.raw_text.trim())
		return Response.json({ ok: false, error: "raw_text is required" }, { status: 400 });
	if (body.raw_text.length > 5000)
		return Response.json({ ok: false, error: "raw_text is too long" }, { status: 400 });
	if (
		body.captured_at !== undefined &&
		body.captured_at !== null &&
		typeof body.captured_at !== "string"
	)
		return Response.json({ ok: false, error: "captured_at is invalid" }, { status: 400 });
	if (typeof body.captured_at === "string" && body.captured_at.length > 80)
		return Response.json({ ok: false, error: "captured_at is invalid" }, { status: 400 });
	const source = typeof body.source === "string" ? body.source.trim() : "school-capture";
	if (!source || source.length > 80)
		return Response.json({ ok: false, error: "source is invalid" }, { status: 400 });
	const mutationId =
		typeof body.mutation_id === "string" && body.mutation_id
			? body.mutation_id
			: request.headers.get("x-idempotency-key") || "";
	if (!/^[A-Za-z0-9_-]{8,160}$/.test(mutationId))
		return Response.json({ ok: false, error: "mutation_id is invalid" }, { status: 400 });
	try {
		const response = await postSqlitePhase6(env, "/capture/todo", {
			mutation_id: mutationId,
			raw_text: body.raw_text,
			source,
			captured_at: body.captured_at,
			timezone: body.timezone,
			due_at: body.due_at,
		});
		const result = response.result as Record<string, unknown> | undefined;
		if (!result || typeof result !== "object" || Array.isArray(result))
			throw new Error("SCC capture response was malformed");
		return Response.json(
			{
				ok: true,
				task: result.task,
				legacy_processed: result.legacy_processed === true ? true : undefined,
				// Old installed clients require an entry acknowledgement; both URLs create the same todo.
				entry:
					result.entry ??
					(result.task
						? {
								id: (result.task as Record<string, unknown>).task_id,
								created_at: (result.task as Record<string, unknown>).created_at,
							}
						: undefined),
				mutation_id: result.mutation_id,
				replay: result.replay,
			},
			{ status: result.replay === true ? 200 : 201 },
		);
	} catch (error) {
		return Response.json({ ok: false, error: safeErrorMessage(error) }, { status: 400 });
	}
}

export async function refreshBlackboardIcs(
	env: SccEnv,
	force = false,
): Promise<Record<string, unknown>> {
	const startedAt = Date.now();
	const run = await runConfiguredCollectors(
		env,
		new Set<CollectorProvider>(["BLACKBOARD_ICS"]),
		force,
	);
	const failed =
		!env.COLLEGE_BLACKBOARD_ICS_URL ||
		!run.selection?.length ||
		!run.ok ||
		run.results.some((row) => ["HEALTH_ONLY", "STALE_REJECTED"].includes(String(row.status)));
	const refresh_result = failed
		? "FAILED"
		: !run.results.length
			? "SKIPPED_TTL"
			: run.results.some((row) => row.status === "APPLIED")
				? "UPDATED"
				: "UNCHANGED";
	return {
		refresh_result,
		last_known_good_preserved: true,
		canonical_writes_applied: refresh_result === "UPDATED",
		next_eligible_refresh_at:
			run.selection
				?.map((row) => String(row.next_eligible_refresh_at || ""))
				.filter(Boolean)
				.sort()[0] || null,
		configuration_state:
			run.selection?.length && env.COLLEGE_BLACKBOARD_ICS_URL ? "CONFIGURED" : "NOT_CONFIGURED",
		status: failed ? "ERROR" : run.results.length ? "OK" : "SKIPPED_TTL",
		...run,
		ok: !failed,
		timing_ms: { worker_total: Date.now() - startedAt },
	};
}

function normalizeConfiguredCourses(value: unknown): SccCourse[] {
	const seen = new Set<string>();
	return normalizeArray(value)
		.map((course: any) => {
			const name = typeof course?.course_name === "string" ? course.course_name.trim() : "";
			const sectionId = primitiveId(course?.section_id);
			if (
				!course ||
				typeof course !== "object" ||
				Array.isArray(course) ||
				!name ||
				!sectionId
			) {
				throw new Error("Apps Script returned a malformed configured course");
			}
			return { name, sectionId, courseId: primitiveId(course.course_id) };
		})
		.filter((course) => {
			if (seen.has(course.sectionId)) return false;
			seen.add(course.sectionId);
			return true;
		});
}

export function readAuthorityMode(_value: unknown): SccReadAuthorityMode {
	return "SQLITE_PRIMARY";
}

class SqliteReadIneligibleError extends Error {
	readonly reason: string;

	constructor(reason: string) {
		super(reason);
		this.reason = reason;
	}
}

function sqliteContextFallbackReason(error: unknown): string {
	return error instanceof SqliteReadIneligibleError ? error.reason : "SQLITE_UNAVAILABLE";
}

function normalizeSqlitePrimaryContext(
	value: unknown,
	expected: { from: string; to: string; today: string },
): AppsScriptContext {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new SqliteReadIneligibleError("SQLITE_MALFORMED_CONTEXT");
	const context = value as Record<string, unknown>;
	if (
		!Array.isArray(context.source_context) ||
		!Array.isArray(context.source_health) ||
		!Array.isArray(context.manual_done) ||
		!Array.isArray(context.configured_courses) ||
		!context.college ||
		typeof context.college !== "object" ||
		Array.isArray(context.college)
	) {
		throw new SqliteReadIneligibleError("SQLITE_MALFORMED_CONTEXT");
	}
	const courses = normalizeConfiguredCourses(context.configured_courses);
	if (!courses.length) throw new SqliteReadIneligibleError("SQLITE_MALFORMED_COURSES");
	const target = context.target as Record<string, unknown> | undefined;
	const requestedRange = target?.requested_range as Record<string, unknown> | undefined;
	if (
		!target ||
		target.today !== expected.today ||
		!requestedRange ||
		requestedRange.from !== expected.from ||
		requestedRange.to !== expected.to
	) {
		throw new SqliteReadIneligibleError("SQLITE_CONTEXT_RANGE_MISMATCH");
	}
	const college = context.college as Record<string, unknown>;
	if (
		!Array.isArray(college.courses) ||
		!Array.isArray(college.sources) ||
		!Array.isArray(college.work_items) ||
		!Array.isArray(college.reconciliation)
	) {
		throw new SqliteReadIneligibleError("SQLITE_MALFORMED_CONTEXT");
	}
	const integrity = college.integrity;
	if (
		!integrity ||
		typeof integrity !== "object" ||
		Array.isArray(integrity) ||
		(integrity as Record<string, unknown>).ok !== true
	) {
		throw new SqliteReadIneligibleError("SQLITE_INTEGRITY_FAILED");
	}
	return context as AppsScriptContext;
}

async function getSqlitePrimaryContext(
	env: SccEnv,
	from: string,
	to: string,
	today: string,
): Promise<{
	context: AppsScriptContext;
	generation: string;
	roundTripMs: number;
	backendTiming: unknown;
	readMetrics: unknown;
}> {
	const started = Date.now();
	const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/phase4/context", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ from, to, today }),
	});
	if (!response.ok) throw new SqliteReadIneligibleError("SQLITE_CONTEXT_REJECTED");
	let result: {
		context?: unknown;
		snapshot?: ShadowSnapshot;
		timing_ms?: unknown;
		read_metrics?: unknown;
	};
	try {
		result = await response.json();
	} catch {
		throw new SqliteReadIneligibleError("SQLITE_MALFORMED_RESPONSE");
	}
	const snapshot = result.snapshot;
	const generation =
		snapshot && typeof snapshot === "object"
			? String(snapshot.generation || snapshot.captured_at || "CANONICAL_SQLITE")
			: "CANONICAL_SQLITE";
	return {
		context: normalizeSqlitePrimaryContext(result.context, { from, to, today }),
		generation,
		roundTripMs: Date.now() - started,
		backendTiming: result.timing_ms ?? null,
		readMetrics: result.read_metrics ?? null,
	};
}

export async function getSqliteIntegrity(env: Pick<SccEnv, "SCC_SQLITE">, courseId = "") {
	const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/phase4/integrity");
	if (!response.ok) throw new Error("SQLite integrity audit failed");
	const result = await response.json<unknown>();
	if (!result || typeof result !== "object" || Array.isArray(result))
		throw new Error("SQLite integrity audit was malformed");
	return {
		...result,
		audit_scope: "DATABASE",
		requested_course_id: courseId || null,
		...(courseId ? { course_id: courseId } : {}),
	};
}

export async function querySqliteDatabaseReadonly(
	env: Pick<SccEnv, "SCC_SQLITE">,
	sql: string,
	maxRows?: number,
) {
	const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/query/readonly", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ sql, max_rows: maxRows }),
	});
	const result: Record<string, unknown> = await response
		.json<Record<string, unknown>>()
		.catch(() => ({}));
	if (!response.ok) throw new Error(String(result.error || "SQLite read-only query failed"));
	return result;
}

export async function getProductionContext(
	env: SccEnv,
	from?: string,
	to?: string,
	_scheduleShadow?: (promise: Promise<void>) => void,
	includeHistory = false,
) {
	const started = Date.now();
	const today = dateInNewYork();
	const requestedFrom = from ?? addDays(today, -7);
	const requestedTo = to ?? addDays(today, 7);
	const requestedSpan = Math.floor(
		(new Date(`${requestedTo}T12:00:00Z`).getTime() -
			new Date(`${requestedFrom}T12:00:00Z`).getTime()) /
			86_400_000,
	);
	validateContextRange(
		requestedFrom,
		requestedTo,
		requestedSpan > MAX_CONTEXT_WINDOW_DAYS
			? MAX_COLLEGE_CONTEXT_WINDOW_DAYS
			: MAX_CONTEXT_WINDOW_DAYS,
	);

	let sqlite: Awaited<ReturnType<typeof getSqlitePrimaryContext>>;
	try {
		sqlite = await getSqlitePrimaryContext(env, requestedFrom, requestedTo, today);
	} catch (error) {
		const reason = sqliteContextFallbackReason(error);
		console.error("Phase 8A canonical SQLite get_context unavailable", {
			diagnostic_reason: reason,
			sqlite_ms: Date.now() - started,
		});
		const unavailable = new Error(
			`SCC canonical SQLite context is temporarily unavailable (${reason})`,
		) as Error & { cause?: unknown };
		unavailable.cause = error;
		throw unavailable;
	}

	const context = sqlite.context;
	const courses = normalizeConfiguredCourses(context.configured_courses);
	const enabledSections = new Set(courses.map((course) => course.sectionId));
	const cachedSourceContext = normalizeArray(context.source_context);
	const cachedSourceDocumentContext = normalizeArray(context.source_document_context);
	const cachedSourceHealth = normalizeArray(context.source_health);
	const sourceContext = cachedSourceContext.filter(
		(row) =>
			row &&
			typeof row === "object" &&
			!Array.isArray(row) &&
			enabledSections.has(primitiveId((row as Record<string, unknown>).section_id)),
	);
	const sourceHealth = cachedSourceHealth.filter(
		(row) =>
			row &&
			typeof row === "object" &&
			!Array.isArray(row) &&
			enabledSections.has(primitiveId((row as Record<string, unknown>).section_id)),
	);
	const sourceDocumentContext = cachedSourceDocumentContext.filter(
		(row) =>
			row &&
			typeof row === "object" &&
			!Array.isArray(row) &&
			enabledSections.has(primitiveId((row as Record<string, unknown>).section_id)),
	);
	const mergeStarted = Date.now();
	const schoology = context.schoology ?? {
		window: { today, from: requestedFrom, to: requestedTo },
		event_window: { from: requestedFrom, to: requestedTo },
		courses: [],
		timing_ms: { branch_total: 0, source: "SQLITE_COLLECTOR_CACHE" },
	};
	const result = {
		target: {
			today,
			requested_range: { from: requestedFrom, to: requestedTo },
		},
		course_coverage: normalizeArray(context.course_coverage),
		manual_tasks: normalizeArray(context.manual_tasks),
		todos: normalizeArray(context.todos),
		source_health_summary: context.source_health_summary ?? {
			status: "DEGRADED",
			warnings: [
				{
					course_name: "SCC Lite",
					section_id: "",
					status: "UNAVAILABLE",
					warning_code: "source_health_summary_unavailable",
					using_last_known_good: false,
					last_success_at: null,
					message: "Source-health summary is unavailable; inspect source_health.",
				},
			],
		},
		semantics: CONTEXT_SEMANTICS,
		schoology,
		source_context: sourceContext,
		source_document_context: sourceDocumentContext,
		source_health: sourceHealth,
		source_system: context.source_system ?? {},
		school_work: normalizeArray((context as unknown as Record<string, unknown>).school_work),
		manual_done: normalizeArray(context.manual_done),
		completion_provenance: normalizeArray(
			(context as unknown as Record<string, unknown>).completion_provenance,
		),
		completion_aliases: normalizeArray(
			(context as unknown as Record<string, unknown>).completion_aliases,
		),
		college: context.college ?? {
			courses: [],
			sources: [],
			work_items: [],
			reconciliation: [],
		},
		upstream_errors: {} as Record<string, string>,
		timing_ms: {
			apps_script_round_trip: 0,
			apps_script_backend: null,
			course_config_round_trip: 0,
			course_config_backend: null,
			course_config_source: "sqlite",
			schoology_speculative_reused: false,
			worker_merge_filter: 0,
			worker_serialization: null,
			sqlite_backend: sqlite.backendTiming,
			sqlite_reads: sqlite.readMetrics,
			sqlite_round_trip: sqlite.roundTripMs,
			total_worker: Date.now() - started,
		},
	};
	result.timing_ms.worker_merge_filter = Date.now() - mergeStarted;
	result.timing_ms.total_worker = Date.now() - started;
	console.log("Phase 8A get_context authority", {
		authority: "SQLITE",
		sqlite_generation: sqlite.generation,
		sqlite_ms: sqlite.roundTripMs,
		total_worker_ms: Date.now() - started,
	});
	return planningContext(result, includeHistory);
}

export function safeErrorMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : "unknown error";
	return message
		.replace(/https?:\/\/\S+/gi, "[URL]")
		.replace(/[\r\n\t]+/g, " ")
		.slice(0, 240);
}

function oauthOrigin(request: Request): string {
	return new URL(request.url).origin;
}

function resourceUrl(request: Request, env: SccEnv): string {
	return env.SCC_MCP_RESOURCE_URL || `${oauthOrigin(request)}/mcp`;
}

function jsonResponse(
	value: unknown,
	status = 200,
	extraHeaders: Record<string, string> = {},
): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			...extraHeaders,
		},
	});
}

function authChallenge(request: Request): Response {
	const metadata = `${oauthOrigin(request)}/.well-known/oauth-protected-resource`;
	return jsonResponse(
		{ error: "unauthorized", error_description: "OAuth access token required" },
		401,
		{
			"www-authenticate": `Bearer resource_metadata="${metadata}", scope="${READ_SCOPE} ${WRITE_SCOPE}"`,
		},
	);
}

function protectedResourceMetadata(request: Request, env: SccEnv): Response {
	return jsonResponse({
		resource: resourceUrl(request, env),
		authorization_servers: [oauthOrigin(request)],
		scopes_supported: [READ_SCOPE, WRITE_SCOPE],
		resource_documentation: `${oauthOrigin(request)}/mcp`,
	});
}

function authorizationServerMetadata(request: Request): Response {
	const origin = oauthOrigin(request);
	return jsonResponse({
		issuer: origin,
		authorization_endpoint: `${origin}/oauth/authorize`,
		token_endpoint: `${origin}/oauth/token`,
		response_types_supported: ["code"],
		grant_types_supported: ["authorization_code", "refresh_token"],
		code_challenge_methods_supported: ["S256"],
		token_endpoint_auth_methods_supported: ["none"],
		client_id_metadata_document_supported: true,
		scopes_supported: [READ_SCOPE, WRITE_SCOPE],
	});
}

function isAllowedClientId(clientId: string): boolean {
	try {
		const url = new URL(clientId);
		return (
			url.protocol === "https:" &&
			(url.hostname === "chatgpt.com" ||
				url.hostname.endsWith(".chatgpt.com") ||
				url.hostname === "chat.openai.com")
		);
	} catch (_error) {
		return false;
	}
}

function isAllowedRedirectUri(redirectUri: string): boolean {
	try {
		const url = new URL(redirectUri);
		if (url.protocol !== "https:") return false;
		const chatHost =
			url.hostname === "chatgpt.com" ||
			url.hostname.endsWith(".chatgpt.com") ||
			url.hostname === "chat.openai.com";
		if (!chatHost) return false;
		return (
			url.pathname === "/connector_platform_oauth_redirect" ||
			url.pathname.startsWith("/connector/oauth/")
		);
	} catch (_error) {
		return false;
	}
}

function htmlEscape(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function renderAuthorizationForm(parameters: URLSearchParams, agent = false): Response {
	const hidden = [
		"client_id",
		"redirect_uri",
		"response_type",
		"state",
		"scope",
		"resource",
		"code_challenge",
		"code_challenge_method",
	]
		.map(
			(key) =>
				`<input type="hidden" name="${key}" value="${htmlEscape(parameters.get(key) || "")}">`,
		)
		.join("");
	return new Response(
		`<!doctype html><html><head><meta charset="utf-8"><title>SCC Lite sign in</title></head><body><main><h1>SCC Lite</h1><p>${agent ? "Authorize read-only access to your SCC planning context." : "Authorize ChatGPT to read your school context and update your completion overlay."}</p><form method="post" action="${agent ? "/agent/oauth/authorize" : "/oauth/authorize"}">${hidden}<label>Sign-in secret <input type="password" name="login_secret" autocomplete="current-password" required></label><button type="submit">Authorize</button></form></main></body></html>`,
		{ headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
	);
}

function badOAuthRequest(message: string): Response {
	return jsonResponse({ error: "invalid_request", error_description: message }, 400);
}

export function validateAuthorizeParameters(
	parameters: URLSearchParams,
	resource: string,
): string | null {
	const clientId = parameters.get("client_id") || "";
	const redirectUri = parameters.get("redirect_uri") || "";
	if (!isAllowedClientId(clientId)) return "Unsupported OAuth client.";
	if (!isAllowedRedirectUri(redirectUri)) return "Unsupported redirect URI.";
	if (parameters.get("response_type") !== "code") return "response_type=code is required.";
	if (parameters.get("code_challenge_method") !== "S256" || !parameters.get("code_challenge"))
		return "PKCE S256 is required.";
	if (parameters.get("resource") !== resource)
		return "The resource parameter must match this MCP server.";
	return null;
}

export async function signOAuthPayload(
	payload: Record<string, unknown>,
	secret: string,
): Promise<string> {
	const encoded = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
	const signature = await hmacBase64Url(secret, encoded);
	return `${encoded}.${signature}`;
}

export async function verifyOAuthPayload(
	token: string,
	secret: string,
): Promise<Record<string, any> | null> {
	const parts = token.split(".");
	if (parts.length !== 2) return null;
	const expected = await hmacBase64Url(secret, parts[0]);
	if (!(await constantTimeStringEqual(expected, parts[1]))) return null;
	try {
		return JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
	} catch (_error) {
		return null;
	}
}

async function constantTimeStringEqual(left: string, right: string): Promise<boolean> {
	const [leftDigest, rightDigest] = await Promise.all([
		crypto.subtle.digest("SHA-256", new TextEncoder().encode(left)),
		crypto.subtle.digest("SHA-256", new TextEncoder().encode(right)),
	]);
	const leftBytes = new Uint8Array(leftDigest);
	const rightBytes = new Uint8Array(rightDigest);
	let difference = 0;
	for (let index = 0; index < leftBytes.length; index += 1)
		difference |= leftBytes[index] ^ rightBytes[index];
	return difference === 0 && left === right;
}

async function consumeAuthorizationCode(env: SccEnv, code: string): Promise<boolean> {
	const id = env.SCC_AUTH_STATE.idFromName("scc-oauth");
	const stub = env.SCC_AUTH_STATE.get(id);
	const response = await stub.fetch("https://scc-auth/consume", {
		method: "POST",
		body: JSON.stringify({ code }),
		headers: { "content-type": "application/json" },
	});
	return response.ok;
}

async function handleAuthorize(request: Request, env: SccEnv, agent = false): Promise<Response> {
	const url = new URL(request.url);
	const parameters =
		request.method === "POST" ? new URLSearchParams(await request.text()) : url.searchParams;
	if (agent) {
		if (parameters.get("scope") && parameters.get("scope") !== READ_SCOPE)
			return badOAuthRequest("Read-only scope required.");
		parameters.set("scope", READ_SCOPE);
	}
	const error = validateAuthorizeParameters(parameters, resourceUrl(request, env));
	if (error) return badOAuthRequest(error);
	if (request.method === "GET") return renderAuthorizationForm(parameters, agent);

	if (
		!(await constantTimeStringEqual(
			parameters.get("login_secret") || "",
			env.SCC_MCP_LOGIN_SECRET,
		))
	) {
		return new Response("SCC Lite authorization failed.", {
			status: 401,
			headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
		});
	}

	const now = Math.floor(Date.now() / 1000);
	const code = await signOAuthPayload(
		{
			typ: "code",
			client_id: parameters.get("client_id"),
			redirect_uri: parameters.get("redirect_uri"),
			resource: resourceUrl(request, env),
			code_challenge: parameters.get("code_challenge"),
			scope: parameters.get("scope") || `${READ_SCOPE} ${WRITE_SCOPE}`,
			exp: now + CODE_SECONDS,
			jti: crypto.randomUUID(),
		},
		env.SCC_OAUTH_SIGNING_SECRET,
	);
	const redirect = new URL(parameters.get("redirect_uri") || "");
	redirect.searchParams.set("code", code);
	if (parameters.get("state")) redirect.searchParams.set("state", parameters.get("state") || "");
	return new Response(null, {
		status: 302,
		headers: { location: redirect.toString(), "cache-control": "no-store" },
	});
}

async function handleToken(request: Request, env: SccEnv): Promise<Response> {
	if (request.method !== "POST") return badOAuthRequest("POST required.");
	const parameters = new URLSearchParams(await request.text());
	const grantType = parameters.get("grant_type") || "";
	const resource = resourceUrl(request, env);
	if (parameters.get("resource") && parameters.get("resource") !== resource) {
		return jsonResponse({ error: "invalid_target" }, 400);
	}
	if (grantType === "refresh_token") {
		const payload = await verifyOAuthPayload(
			parameters.get("refresh_token") || "",
			env.SCC_OAUTH_SIGNING_SECRET,
		);
		if (
			!payload ||
			payload.typ !== "refresh" ||
			Number(payload.exp) <= Math.floor(Date.now() / 1000) ||
			payload.aud !== resource
		) {
			return jsonResponse({ error: "invalid_grant" }, 400);
		}
		return issueTokens(env, resource, String(payload.scope || `${READ_SCOPE} ${WRITE_SCOPE}`));
	}

	if (grantType !== "authorization_code") return badOAuthRequest("Unsupported grant_type.");
	const code = parameters.get("code") || "";
	const payload = await verifyOAuthPayload(code, env.SCC_OAUTH_SIGNING_SECRET);
	if (!payload || payload.typ !== "code" || Number(payload.exp) <= Math.floor(Date.now() / 1000))
		return jsonResponse({ error: "invalid_grant" }, 400);
	if (
		payload.client_id !== parameters.get("client_id") ||
		payload.redirect_uri !== parameters.get("redirect_uri") ||
		payload.resource !== resource
	)
		return jsonResponse({ error: "invalid_grant" }, 400);
	const verifier = parameters.get("code_verifier") || "";
	const challenge = await sha256Base64Url(verifier);
	if (!(await constantTimeStringEqual(challenge, String(payload.code_challenge || ""))))
		return jsonResponse({ error: "invalid_grant" }, 400);
	if (!(await consumeAuthorizationCode(env, code)))
		return jsonResponse({ error: "invalid_grant" }, 400);
	return issueTokens(env, resource, String(payload.scope || `${READ_SCOPE} ${WRITE_SCOPE}`));
}

async function issueTokens(env: SccEnv, resource: string, scope: string): Promise<Response> {
	const now = Math.floor(Date.now() / 1000);
	const accessToken = await signOAuthPayload(
		{
			typ: "access",
			sub: "scc-user",
			aud: resource,
			scope,
			exp: now + ACCESS_TOKEN_SECONDS,
			jti: crypto.randomUUID(),
		},
		env.SCC_OAUTH_SIGNING_SECRET,
	);
	const refreshToken = await signOAuthPayload(
		{
			typ: "refresh",
			sub: "scc-user",
			aud: resource,
			scope,
			exp: now + REFRESH_TOKEN_SECONDS,
			jti: crypto.randomUUID(),
		},
		env.SCC_OAUTH_SIGNING_SECRET,
	);
	return jsonResponse({
		access_token: accessToken,
		token_type: "Bearer",
		expires_in: ACCESS_TOKEN_SECONDS,
		refresh_token: refreshToken,
		scope,
	});
}

export async function authenticateRequest(
	request: Request,
	env: SccEnv,
): Promise<SccPrincipal | null> {
	const authorization = request.headers.get("authorization") || "";
	if (!authorization.startsWith("Bearer ")) return null;
	const token = authorization.slice("Bearer ".length).trim();
	const payload = await verifyOAuthPayload(token, env.SCC_OAUTH_SIGNING_SECRET);
	if (
		!payload ||
		payload.typ !== "access" ||
		Number(payload.exp) <= Math.floor(Date.now() / 1000) ||
		payload.aud !== resourceUrl(request, env)
	)
		return null;
	return { sub: String(payload.sub || ""), scope: String(payload.scope || "") };
}

function hasScope(principal: SccPrincipal, scope: string): boolean {
	return principal.scope.split(/\s+/).includes(scope);
}

async function safeHomeAuthDiagnostic(env: SccEnv): Promise<SafeAuthDiagnostic> {
	try {
		const response = await authStateStub(env).fetch("https://scc-auth.internal/diagnostics");
		if (!response.ok) throw new Error("auth_diagnostic_unavailable");
		return response.json<SafeAuthDiagnostic>();
	} catch (error) {
		return {
			available: false,
			grant_present: null,
			encrypted_credential_healthy: null,
			expected_scopes_valid: null,
			grant_updated_at: null,
			error: safeErrorMessage(error),
		};
	}
}

export function workerBuildCommit(env: SccEnv): string | null {
	// Immutable version tag outranks a legacy variable preserved by --keep-vars.
	const tag = String(env.CF_VERSION_METADATA?.tag || "");
	if (/^[0-9a-f]{40}$/.test(tag)) return tag;
	return String(env.SCC_BUILD_COMMIT || "") || null;
}

export async function getSystemDiagnostic(env: SccEnv, now = new Date()) {
	const started = Date.now();
	let sqlite: SqliteDiagnosticSnapshot | null = null;
	let sqliteError: string | null = null;
	try {
		const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/diagnostics");
		if (!response.ok) {
			const failure = await response.json<Record<string, unknown>>().catch(() => ({}));
			throw new Error(
				String(
					(failure as Record<string, unknown>).error ||
						"canonical_diagnostic_unavailable",
				),
			);
		}
		sqlite = await response.json<SqliteDiagnosticSnapshot>();
	} catch (error) {
		sqliteError = safeErrorMessage(error);
	}
	const sqliteRoundTripMs = Date.now() - started;
	const auth = await safeHomeAuthDiagnostic(env);
	const runtime: RuntimeDiagnosticConfig = {
		worker_version: SCC_WORKER_VERSION,
		build_commit: workerBuildCommit(env),
		cron: SCC_ROUTINE_CRON,
		placement: SCC_WORKER_PLACEMENT,
		write_budget_profile: String(env.WRITE_BUDGET_PROFILE || "UNKNOWN"),
		cold_recovery_enabled: false,
		recovery_endpoint_configured: Boolean(env.SCC_WRITE_BUDGET_RECOVERY_SECRET),
		school_bridge_configured: Boolean(env.SCHOOL_BRIDGE_URL),
		school_bridge_authenticated_relay_configured: Boolean(
			env.SCHOOL_BRIDGE_URL && env.SCHOOL_BRIDGE_SECRET,
		),
		apps_script_configured: Boolean(
			env.SCC_APPS_SCRIPT_URL && env.SCC_APPS_SCRIPT_SHARED_SECRET,
		),
		blackboard_configured: Boolean(env.COLLEGE_BLACKBOARD_ICS_URL),
		schoology_configured: Boolean(env.SCHOOLOGY_CONSUMER_KEY && env.SCHOOLOGY_CONSUMER_SECRET),
		home_google_client_configured: Boolean(
			env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET,
		),
		home_google_encryption_configured: Boolean(env.GOOGLE_TOKEN_ENCRYPTION_KEY),
	};
	const report = buildSystemDiagnostic({
		now,
		sqlite,
		sqlite_error: sqliteError,
		sqlite_round_trip_ms: sqliteRoundTripMs,
		auth,
		runtime,
	});
	return {
		...report,
		deployment: {
			...(report.deployment as Record<string, unknown>),
			worker_git_commit: workerBuildCommit(env),
			worker_version_id: env.CF_VERSION_METADATA?.id || null,
			version_created_at: env.CF_VERSION_METADATA?.timestamp || null,
			version_identity_state: env.CF_VERSION_METADATA?.id ? "AVAILABLE" : "UNKNOWN",
			worker_deployment_id: null,
			deployed_at: null,
			deployment_identity_state: "UNAVAILABLE",
			configured_apps_script_deployment_id:
				/\/s\/([^/]+)\//.exec(String(env.SCHOOL_BRIDGE_URL || ""))?.[1] || null,
			apps_script_version_state: "UNAVAILABLE",
		},
	};
}

const toolAuthRead = {
	_meta: { securitySchemes: [{ type: "oauth2", scopes: [READ_SCOPE] }] },
};

const toolAuthWrite = {
	_meta: { securitySchemes: [{ type: "oauth2", scopes: [WRITE_SCOPE] }] },
};

export function createServer(
	env: SccEnv,
	principal: SccPrincipal,
	scheduleMirror?: (promise: Promise<void>) => void,
) {
	const server = new McpServer({ name: "SCC Lite MCP", version: "2.0.0" });
	const manualTaskToolHandler =
		(operation: ManualTaskMutationOperation) => async (input: Record<string, unknown>) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				const result = await runManualTaskMutation(env, operation, input, principal.sub);
				return domainResult(result);
			} catch (error) {
				return domainFailure(`SCC Lite ${operation} failed: ${safeErrorMessage(error)}`);
			}
		};

	registerSccTool(
		server,
		SCC_TOOL_NAMES.DIAGNOSE_SYSTEM,
		{
			description: DIAGNOSE_SYSTEM_TOOL_DESCRIPTION,
			inputSchema: z.object({ view: z.enum(["summary", "detailed"]).default("summary") }),
			annotations: {
				title: "Diagnose SCC Lite System",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthRead,
		},
		async ({ view }) => {
			if (!hasScope(principal, READ_SCOPE))
				return domainFailure("SCC Lite read permission is missing.");
			try {
				const report = await getSystemDiagnostic(env);
				return domainResult(view === "detailed" ? report : fastDiagnostic(report));
			} catch (error) {
				return domainFailure(`SCC Lite diagnose_system failed: ${safeErrorMessage(error)}`);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.GET_CONTEXT,
		{
			description: GET_CONTEXT_TOOL_DESCRIPTION,
			inputSchema: z.object({
				view: z
					.enum(["planning", "detailed"])
					.default("planning")
					.describe(
						"Planning is one-call current evidence. Detailed includes full provider cache, structure, provenance and forensic branches; include_history expands retained overlays.",
					),
				include_history: z
					.boolean()
					.default(false)
					.describe(
						"Include the full completion overlay and retired operational metadata. Full source snapshots remain available through read-only SQL.",
					),
				from: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/)
					.optional()
					.describe("Optional YYYY-MM-DD start of the nearby source-anchor window."),
				to: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/)
					.optional()
					.describe("Optional YYYY-MM-DD end of the nearby source-anchor window."),
			}),
			annotations: {
				title: "SCC Lite Context",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			...toolAuthRead,
		},
		async ({ from, to, include_history, view }) => {
			if (!hasScope(principal, READ_SCOPE))
				return domainFailure("SCC Lite read permission is missing.");
			try {
				const context = await getProductionContext(
					env,
					from,
					to,
					scheduleMirror,
					include_history,
				);
				return domainResult(
					view === "detailed" || include_history
						? { ...context, view: "detailed" }
						: buildPlanningResponse(context),
				);
			} catch (error) {
				return domainFailure(`SCC Lite context failed: ${safeErrorMessage(error)}`);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.QUERY_DATABASE_READONLY,
		{
			description: QUERY_DATABASE_READONLY_TOOL_DESCRIPTION,
			inputSchema: z.object({
				sql: z.string().trim().min(1).max(20_000),
				max_rows: z.number().int().min(1).max(1_000).optional(),
			}),
			annotations: {
				title: "Query SCC SQLite Read Only",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthRead,
		},
		async ({ sql, max_rows }) => {
			if (!hasScope(principal, READ_SCOPE))
				return domainFailure("SCC Lite read permission is missing.");
			try {
				const result = await querySqliteDatabaseReadonly(env, sql, max_rows);
				return domainResult(result);
			} catch (error) {
				return domainFailure(
					`SCC Lite query_database_readonly failed: ${safeErrorMessage(error)}`,
				);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.MARK_DONE,
		{
			description:
				"Compatibility completion for item_key or a teacher fragment without a canonical work_id. When work_id is present use the canonical work status mutation for SCHOOL and college alike. After user confirmation, mark the item DONE inside SCC. Prefer the exact item_key from planning; include title/course_name for future completed_reference. linked_item_keys/linked_source_tasks record exact equivalents explicitly selected by ChatGPT from current same-course evidence; no extra confirmation or read is needed for obvious duplicates. If any new semantic equivalence is persisted, MUST immediately disclose each newly linked representation to the user using new_equivalence_links. Use source_task only for a model-defined task with no returned key; keep its title/date identity unchanged on retries. Never mark an entire multi-action row for one action. No external provider writes; genuine provider submission remains separate." +
				" " +
				COMPLETION_NOTE_CLEANUP_INSTRUCTIONS,
			inputSchema: z
				.object({
					mutation_id: z
						.string()
						.regex(/^[A-Za-z0-9_-]{8,160}$/)
						.optional()
						.describe("Reuse for identical retries; new request, new ID."),
					expected_version: z
						.number()
						.int()
						.nonnegative()
						.optional()
						.describe(
							"Entity version, not generation; reject mismatch except exact receipt replay.",
						),
					item_key: z
						.string()
						.min(1)
						.max(240)
						.optional()
						.describe(
							"For a Schoology item, the exact item_key returned by the planning read.",
						),
					linked_item_keys: z
						.array(z.string().min(1).max(240))
						.max(20)
						.optional()
						.describe(
							"Exact equivalent item keys selected by ChatGPT from same-course evidence. The backend never matches titles. Linked keys share completion and undo; conflicting independent state rejects the mutation.",
						),
					source_task: sourceTaskInput.optional(),
					linked_source_tasks: z
						.array(sourceTaskInput)
						.max(20)
						.optional()
						.describe(
							"Equivalent individual raw teacher fragments selected by ChatGPT; converted to stable keys with linked_item_keys. Combined limit 20.",
						),
					course_name: z.string().max(240).optional(),
					title: z.string().max(500).optional(),
					note: z.string().max(1000).optional(),
				})
				.refine((input) => Boolean(input.item_key) !== Boolean(input.source_task), {
					message: "pass exactly one of item_key or source_task",
				}),
			annotations: {
				title: "Mark SCC Item Done",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				const workerStartedAtMs = Date.now();
				const request = await prepareManualDoneRequest(input);
				const result = await runAuthoritativeManualMutation(
					env,
					"mark_done",
					request,
					principal.sub,
					workerStartedAtMs,
					scheduleMirror,
				);
				return domainResult(result);
			} catch (error) {
				return domainFailure(`SCC Lite mark_done failed: ${safeErrorMessage(error)}`);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.UNMARK_DONE,
		{
			description:
				"Undo SCC Lite manual completion by setting ManualDone false. With clear_equivalence, remove the mistaken equivalence and inherited completion while preserving direct completion; done may remain true. Use only for explicit user undo or equivalence correction. This does not undo a Schoology submission.",
			inputSchema: z.object({
				clear_equivalence: z
					.boolean()
					.optional()
					.describe(
						"Dissolve the mistaken equivalence set, preserving direct completion and removing inherited completion; ordinary undo retains links.",
					),
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
				expected_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe(
						"Entity version, not generation; reject mismatch except exact receipt replay.",
					),
				restore_marked_at: z
					.string()
					.datetime()
					.optional()
					.describe(
						"Advanced rollback compatibility: restore the prior overlay timestamp. Omit for ordinary undo.",
					),
				item_key: z
					.string()
					.min(1)
					.max(240)
					.describe("The exact item_key returned by the planning read."),
				course_name: z.string().max(240).optional(),
				title: z.string().max(500).optional(),
				note: z.string().max(1000).optional(),
			}),
			annotations: {
				title: "Unmark SCC Item Done",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				const result = await runAuthoritativeManualMutation(
					env,
					"unmark_done",
					input,
					principal.sub,
					Date.now(),
					scheduleMirror,
				);
				return domainResult(result);
			} catch (error) {
				return domainFailure(`SCC Lite unmark_done failed: ${safeErrorMessage(error)}`);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.SET_MANUAL_NOTE,
		{
			description: SET_MANUAL_NOTE_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
				expected_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe(
						"Entity version, not generation; reject mismatch except exact receipt replay.",
					),
				source_ref: z
					.string()
					.min(1)
					.max(200)
					.describe(
						"Copy source_ref exactly from the intended row; never rewrite its version.",
					),
				note: z
					.string()
					.trim()
					.min(1)
					.max(1000)
					.nullable()
					.describe(
						"The complete current user-provided/user-confirmed note; replaces, never appends. null clears.",
					),
			}),
			annotations: {
				title: "Set SCC Manual Note",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				const result = await runAuthoritativeManualMutation(
					env,
					"set_manual_note",
					input,
					principal.sub,
					Date.now(),
					scheduleMirror,
				);
				return domainResult(result);
			} catch (error) {
				return domainFailure(`SCC Lite set_manual_note failed: ${safeErrorMessage(error)}`);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.CREATE_MANUAL_TASK,
		{
			description: CREATE_MANUAL_TASK_TOOL_DESCRIPTION,
			inputSchema: z.object({
				section_id: z.string().trim().min(1).max(80),
				title: z.string().trim().min(1).max(500),
				due_at: z.string().datetime({ offset: true }).max(40).nullable().optional(),
				note: z.string().max(2000).nullable().optional(),
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
			}),
			annotations: {
				title: "Create Manual School Task",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		manualTaskToolHandler("create_manual_task"),
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.CREATE_TODO,
		{
			description: CREATE_TODO_TOOL_DESCRIPTION,
			inputSchema: z.object({
				activate_at: z.string().datetime({ offset: true }).max(40).nullable().optional(),
				status: z.enum(["ACTIVE", "PENDING"]).optional(),
				title: z.string().trim().min(1).max(500),
				due_at: z.string().datetime({ offset: true }).max(40).nullable().optional(),
				note: z.string().max(2000).nullable().optional(),
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
			}),
			annotations: {
				title: "Create General Todo",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		manualTaskToolHandler("create_todo"),
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.UPDATE_MANUAL_TASK,
		{
			description: UPDATE_MANUAL_TASK_TOOL_DESCRIPTION,
			inputSchema: z
				.object({
					activate_at: z
						.string()
						.datetime({ offset: true })
						.max(40)
						.nullable()
						.optional(),
					task_id: z.string().trim().min(1).max(200),
					expected_version: z
						.number()
						.int()
						.nonnegative()
						.optional()
						.describe(
							"Task entity_version; reject mismatch except exact receipt replay.",
						),
					title: z.string().trim().min(1).max(500).optional(),
					due_at: z.string().datetime({ offset: true }).max(40).nullable().optional(),
					note: z.string().max(2000).nullable().optional(),
					section_id: z.string().trim().min(1).max(80).optional(),
					mutation_id: z
						.string()
						.regex(/^[A-Za-z0-9_-]{8,160}$/)
						.optional()
						.describe("Reuse for identical retries; new request, new ID."),
				})
				.refine(
					(input) =>
						["title", "due_at", "note", "section_id", "activate_at"].some((field) =>
							Object.prototype.hasOwnProperty.call(input, field),
						),
					{ message: "Supply at least one manual task field to update." },
				),
			annotations: {
				title: "Update Manual School Task",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		manualTaskToolHandler("update_manual_task"),
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.SET_MANUAL_TASK_STATUS,
		{
			description: SET_MANUAL_TASK_STATUS_TOOL_DESCRIPTION,
			inputSchema: z.object({
				activate_at: z.string().datetime({ offset: true }).max(40).nullable().optional(),
				task_id: z.string().trim().min(1).max(200),
				expected_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe("Task entity_version; reject mismatch except exact receipt replay."),
				status: z.enum(["ACTIVE", "PENDING", "DONE"]),
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
			}),
			annotations: {
				title: "Set Manual School Task Status",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		manualTaskToolHandler("set_manual_task_status"),
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.DELETE_MANUAL_TASK,
		{
			description: DELETE_MANUAL_TASK_TOOL_DESCRIPTION,
			inputSchema: z.object({
				task_id: z.string().trim().min(1).max(200),
				expected_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe("Task entity_version; reject mismatch except exact receipt replay."),
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
			}),
			annotations: {
				title: "Delete Manual School Task",
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		manualTaskToolHandler("delete_manual_task"),
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.IMPORT_COURSE_PLAN,
		{
			description: IMPORT_COURSE_PLAN_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mode: z.enum(["preview", "commit"]),
				preview_token: z.string().max(160).optional(),
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
				expected_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe(
						"Entity version, not generation; reject mismatch except exact receipt replay.",
					),
				proposal: z.object({
					course: z.object({
						course_id: z.string().min(3).max(180),
						institution: z.string().min(1).max(240),
						course_code: z.string().min(1).max(120),
						course_name: z.string().min(1).max(240),
						term: z.string().min(1).max(80),
						lms: z.string().min(1).max(100),
						timezone: z.string().min(1).max(80),
					}),
					source: z.object({
						logical_source_key: z.string().min(1).max(180),
						source_type: z.literal("COURSE_PLAN_PDF"),
						source_title: z.string().min(1).max(300),
						version: z.string().max(120).optional(),
						revision: z.string().max(120).optional(),
						source_locator: z.string().max(500).optional(),
					}),
					items: z
						.array(
							z.object({
								source_item_key: z.string().min(1).max(200),
								title: z.string().min(1).max(500),
								work_type: z.enum([
									"ASSIGNMENT",
									"READING",
									"LAB",
									"DISCUSSION",
									"QUIZ",
									"TEST",
									"MIDTERM",
									"EXAM",
									"FINAL_EXAM",
									"REFLECTION",
									"SUPPORT",
									"OPTIONAL",
									"CATCH_UP",
									"OTHER",
								]),
								requirement: z.enum([
									"REQUIRED",
									"OPTIONAL",
									"CONDITIONAL",
									"CATCH_UP",
								]),
								due_at: z.string().max(40).optional(),
								assessment_date: z.string().max(10).optional(),
								available_from: z.string().max(40).optional(),
								available_until: z.string().max(40).optional(),
								late_until: z.string().max(40).optional(),
								source_anchor: z.string().max(500).optional(),
								provenance_text: z.string().max(4000).optional(),
								notes: z.string().max(1200).optional(),
							}),
						)
						.min(1)
						.max(2500),
					conflict_resolutions: z
						.array(
							z.object({
								source_item_key: z.string().min(1).max(200),
								work_id: z.string().min(1).max(240).optional(),
								preserve_due_precedence: z.boolean().optional(),
							}),
						)
						.max(2500)
						.optional(),
				}),
			}),
			annotations: {
				title: "Import College Course Plan",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				return domainResult(
					await runCoursePlanImport(
						env,
						input.mode,
						input.proposal,
						input.preview_token,
						input.mutation_id,
						input.expected_version,
						principal.sub,
						scheduleMirror,
					),
				);
			} catch (error) {
				return domainFailure(
					`SCC Lite import_course_plan failed: ${safeErrorMessage(error)}`,
				);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.LINK_EQUIVALENCE,
		{
			description:
				"Persist exact assignment equivalence independently of completion. After reading planning evidence, ChatGPT selects high-confidence equivalent representations; the backend never infers meaning. Supports canonical work_id, provider item_key, teacher source_task, and first-class manual task_id (including raw GENERAL captures). Does not rewrite captures. If any new semantic equivalence is persisted, the assistant MUST immediately disclose each newly linked representation to the user using new_equivalence_links. Existing direct DONE propagates inherited completion. To correct a link use the undo-completion mutation with the returned identity_key and clear_equivalence=true; direct completion survives. Never call this for merely similar or ambiguous assignments. The planning read remains read-only.",
			inputSchema: z.object({
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional(),
				members: z
					.array(
						z.union([
							z.object({ work_id: z.string().min(1).max(235) }).strict(),
							z.object({ task_id: z.string().min(1).max(233) }).strict(),
							z
								.object({
									item_key: z.string().min(1).max(240),
									title: z.string().max(500).optional(),
								})
								.strict(),
							z.object({ source_task: sourceTaskInput }).strict(),
						]),
					)
					.min(2)
					.max(20),
			}),
			annotations: {
				title: "Link Equivalent Assignments",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				const members = await Promise.all(
					input.members.map(async (member) => {
						if ("work_id" in member) return { item_key: `work:${member.work_id}` };
						if ("task_id" in member) return { item_key: `manual:${member.task_id}` };
						return prepareManualDoneRequest(member);
					}),
				);
				return domainResult(
					await runAuthoritativeManualMutation(
						env,
						"link_equivalence",
						{
							mutation_id: input.mutation_id,
							item_keys: members.map((member) => member.item_key),
							titles: Object.fromEntries(
								members
									.filter((member) => "title" in member && member.title)
									.map((member) => [
										member.item_key,
										"title" in member ? member.title : "",
									]),
							),
						},
						principal.sub,
					),
				);
			} catch (error) {
				return domainFailure(
					`SCC Lite link_equivalence failed: ${safeErrorMessage(error)}`,
				);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.SET_WORK_STATUS,
		{
			description: SET_WORK_STATUS_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
				expected_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe(
						"Entity version, not generation; reject mismatch except exact receipt replay.",
					),
				linked_item_keys: z.array(z.string().min(1).max(240)).max(20).optional(),
				linked_work_ids: z.array(z.string().min(1).max(240)).max(20).optional(),
				linked_source_tasks: z.array(sourceTaskInput).max(20).optional(),
				clear_equivalence: z
					.boolean()
					.optional()
					.describe(
						"With NOT_DONE, dissolve the mistaken equivalence set, preserving direct completion and removing inherited completion.",
					),
				work_id: z.string().min(1).max(240),
				status: z.enum(["DONE", "NOT_DONE"]),
				due_override_at: z.string().max(40).nullable().optional(),
				requirement_override: z
					.enum(["REQUIRED", "OPTIONAL", "CONDITIONAL", "CATCH_UP"])
					.nullable()
					.optional(),
				title_override: z.string().max(500).nullable().optional(),
				manual_note_append: z.string().max(1000).optional(),
				updated_by: z
					.string()
					.max(120)
					.optional()
					.describe("Ignored; authenticated principal is the author."),
			}),
			annotations: {
				title: "Set Canonical Work Status",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				const { item_key: _completionKey, ...request } = await prepareManualDoneRequest({
					...input,
					item_key: `work:${input.work_id}`,
				});
				return domainResult(
					await runAuthoritativeManualMutation(
						env,
						"set_work_status",
						request,
						principal.sub,
						Date.now(),
						scheduleMirror,
					),
				);
			} catch (error) {
				return domainFailure(`SCC Lite set_work_status failed: ${safeErrorMessage(error)}`);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.RESOLVE_BLACKBOARD_DUE_CONFLICT,
		{
			description: RESOLVE_BLACKBOARD_DUE_CONFLICT_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mutation_id: z
					.string()
					.regex(/^[A-Za-z0-9_-]{8,160}$/)
					.optional()
					.describe("Reuse for identical retries; new request, new ID."),
				expected_version: z
					.number()
					.int()
					.nonnegative()
					.optional()
					.describe(
						"Entity version, not generation; reject mismatch except exact receipt replay.",
					),
				course_id: z.string().min(1).max(180),
				title: z.string().min(1).max(500),
				expected_pdf_due_at: z.string().min(1).max(40),
				expected_blackboard_due_at: z.string().min(1).max(40),
			}),
			annotations: {
				title: "Resolve Blackboard Due-Date Conflict",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				return domainResult(
					await runAuthoritativeManualMutation(
						env,
						"resolve_blackboard_due_conflict",
						input,
						principal.sub,
						Date.now(),
						scheduleMirror,
					),
				);
			} catch (error) {
				return domainFailure(
					`SCC Lite resolve_blackboard_due_conflict failed: ${safeErrorMessage(error)}`,
				);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.CHECK_INTEGRITY,
		{
			description: CHECK_INTEGRITY_TOOL_DESCRIPTION,
			inputSchema: z.object({
				course_id: z
					.string()
					.max(180)
					.optional()
					.describe("Request context only; audit_scope always DATABASE."),
			}),
			annotations: {
				title: "Check College LMS Integrity",
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthRead,
		},
		async ({ course_id }) => {
			if (!hasScope(principal, READ_SCOPE))
				return domainFailure("SCC Lite read permission is missing.");
			try {
				const integrity = await getSqliteIntegrity(env, course_id || "");
				return domainResult(integrity);
			} catch (error) {
				return domainFailure(`SCC Lite check_integrity failed: ${safeErrorMessage(error)}`);
			}
		},
	);

	registerSccTool(
		server,
		SCC_TOOL_NAMES.REFRESH_BLACKBOARD_ICS,
		{
			description:
				"Run the configured Blackboard ICS background collector through canonical SQLite ingestion. The secret feed is parsed into structured evidence and never returned as a raw URL or raw feed. Provider TTL is respected unless force is true; failed refreshes preserve last-known-good evidence and record health.",
			inputSchema: z.object({ force: z.boolean().optional() }),
			annotations: {
				title: "Refresh Blackboard ICS",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: true,
			},
			...toolAuthWrite,
		},
		async ({ force }) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return domainFailure("SCC Lite write permission is missing.");
			try {
				return domainResult(await refreshBlackboardIcs(env, force));
			} catch (error) {
				return domainFailure(
					`SCC Lite refresh_blackboard_ics failed: ${safeErrorMessage(error)}`,
				);
			}
		},
	);

	return server;
}

async function sha256Base64Url(value: string): Promise<string> {
	return bytesToBase64Url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
	);
}

function authStateStub(env: Pick<SccEnv, "SCC_AUTH_STATE">): DurableObjectStub {
	return env.SCC_AUTH_STATE.getByName("scc-oauth");
}

function homeGrantStore(env: Pick<SccEnv, "SCC_AUTH_STATE">): GoogleGrantStore {
	const stub = authStateStub(env);
	return {
		async loadHomeGrant() {
			const response = await stub.fetch("https://scc-auth.internal/collector/home-grant");
			if (!response.ok) throw new Error("home_grant_store_unavailable");
			return response.json<EncryptedGoogleGrant | null>();
		},
		async saveHomeGrant(grant) {
			const response = await stub.fetch("https://scc-auth.internal/collector/home-grant", {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(grant),
			});
			if (!response.ok) throw new Error("home_grant_store_unavailable");
		},
	};
}

type CollectorConfiguration = {
	sources: Array<Record<string, unknown>>;
	courses: Array<Record<string, unknown>>;
	state: Array<Record<string, unknown>>;
	health: Array<Record<string, unknown>>;
	write_budget: {
		profile: "PAID_MIGRATION" | "FREE";
		period: string;
		used_rows: number;
		mode: "NORMAL" | "WARNING" | "DEGRADED" | "HARD_STOP";
	};
};

async function collectorConfiguration(
	env: Pick<SccEnv, "SCC_SQLITE">,
): Promise<CollectorConfiguration> {
	const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/collectors/config");
	if (!response.ok) throw new Error("collector_configuration_unavailable");
	return response.json<CollectorConfiguration>();
}

async function ingestCollectorResult(
	env: Pick<SccEnv, "SCC_SQLITE">,
	result: CollectorResult,
): Promise<Record<string, unknown>> {
	const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/collectors/ingest", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ result }),
	});
	const body = await response.json<Record<string, unknown>>();
	if (!response.ok || body.ok !== true)
		throw new Error(String(body.error || "collector_ingestion_failed"));
	return body;
}

function configurationJson(value: unknown): Record<string, unknown> {
	try {
		const parsed = JSON.parse(String(value || "{}"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

function googleFileId(value: unknown): string | null {
	const candidate = String(value || "");
	const match = /\/(?:document|spreadsheets)\/d\/([A-Za-z0-9_-]{5,200})/.exec(candidate);
	if (match) return match[1];
	return /^[A-Za-z0-9_-]{5,200}$/.test(candidate) ? candidate : null;
}

function sourceSectionId(
	configuration: CollectorConfiguration,
	source: Record<string, unknown>,
	metadata: Record<string, unknown>,
): string {
	const explicit = String(metadata.collector_scope_id || metadata.section_id || "");
	if (explicit) return explicit;
	const course = configuration.courses.find(
		(candidate) => String(candidate.course_id || "") === String(source.course_id || ""),
	);
	return String(configurationJson(course?.metadata_json).section_id || source.course_id || "");
}

export const ENABLED_COLLECTOR_SLOT_SECONDS = 10 * 60;

export function routineSchoologyEventWindow(now: Date): { from: string; to: string } {
	const today = dateInNewYork(now);
	return {
		from: addDays(today, -7),
		to: addDays(today, MAX_CONTEXT_WINDOW_DAYS),
	};
}

function googleSourceType(value: unknown): "DOC" | "SHEET" | null {
	const normalized = String(value || "")
		.trim()
		.toUpperCase();
	if (normalized === "DOC" || normalized === "GOOGLE_DOC") return "DOC";
	if (normalized === "SHEET" || normalized === "GOOGLE_SHEET") return "SHEET";
	return null;
}

function configuredSchoolBridgeTargets(configuration: CollectorConfiguration): {
	targets: SchoolBridgeTarget[];
	invalid: boolean;
} {
	const seen = new Set<string>();
	let invalid = false;
	const targets = configuration.sources.flatMap((source) => {
		if (source.active === false || source.active === 0 || source.active === "0") return [];
		if (String(source.owner || "").toUpperCase() !== "SCHOOL") return [];
		const sourceType = googleSourceType(source.source_type);
		const metadata = configurationJson(source.metadata_json);
		const fileId = configuredGoogleFileId(metadata.file_id);
		const sourceId = String(source.source_id || "");
		const sectionId = sourceSectionId(configuration, source, metadata);
		if (!sourceType) return [];
		if (!sourceId || seen.has(sourceId) || !fileId || !sectionId) {
			invalid = true;
			return [];
		}
		seen.add(sourceId);
		return [
			{
				source_id: sourceId,
				section_id: sectionId,
				file_id: fileId,
				source_type: sourceType,
				...(sourceType === "SHEET"
					? { sheet_range: String(metadata.sheet_range || "A:ZZ") }
					: {}),
			},
		];
	});
	return { targets, invalid };
}

function schoolCollectorAuthorized(request: Request, env: Pick<SccEnv, "SCHOOL_BRIDGE_SECRET">) {
	const secret = String(env.SCHOOL_BRIDGE_SECRET || "");
	const authorization = request.headers.get("authorization") || "";
	return secret && authorization.startsWith("Bearer ")
		? constantTimeStringEqual(authorization.slice(7), secret)
		: Promise.resolve(false);
}

export async function invokeSchoolCollectorRelay(
	env: Pick<SccEnv, "SCHOOL_BRIDGE_RELAY_URL" | "SCHOOL_BRIDGE_SECRET">,
	fetchImpl: typeof fetch = fetch,
): Promise<Response> {
	const response = await fetchImpl(env.SCHOOL_BRIDGE_RELAY_URL, {
		method: "POST",
		headers: { authorization: `Bearer ${env.SCHOOL_BRIDGE_SECRET}` },
		signal: AbortSignal.timeout(60_000),
	});
	if (!response.ok) throw new Error(`SCHOOL collector relay returned HTTP ${response.status}`);
	return response;
}

export async function handleSchoolCollectorRelay(
	request: Request,
	env: SccEnv,
	collectorRunner: typeof runConfiguredCollectors = runConfiguredCollectors,
): Promise<Response> {
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	if (!(await schoolCollectorAuthorized(request, env)))
		return new Response("Unauthorized", { status: 401 });
	try {
		const result = await collectorRunner(
			env,
			new Set<CollectorProvider>(["SCHOOL_GOOGLE_BRIDGE"]),
			false,
		);
		return Response.json(result, { status: result.ok ? 200 : 503 });
	} catch (error) {
		console.error("SCHOOL collector relay failed", { error: safeErrorMessage(error) });
		return Response.json({ ok: false, code: "SCHOOL_COLLECTOR_RELAY_FAILED" }, { status: 503 });
	}
}

async function selectedSchoolCollectorTargets(
	configuration: CollectorConfiguration,
	env: Pick<SccEnv, "SCHOOLOGY_CONSUMER_KEY" | "SCHOOLOGY_CONSUMER_SECRET">,
	now: Date,
	fetchImpl: typeof fetch,
): Promise<SchoolBridgeTarget[]> {
	const configured = configuredSchoolBridgeTargets(configuration);
	if (configured.invalid) throw new Error("school_collector_configuration_invalid");
	const targets: SchoolBridgeTarget[] = [];
	for (const target of configured.targets) {
		if (
			!collectorDue(
				{
					provider: "SCHOOL_GOOGLE_BRIDGE",
					source_id: target.source_id,
					minimum_interval_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
					freshness_target_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
					enabled: true,
				},
				collectorRunState(configuration, target.source_id),
				now,
			).due
		)
			continue;
		const source = configuration.sources.find(
			(candidate) => String(candidate.source_id || "") === target.source_id,
		);
		const discovery = await discoverRotatingSource({
			source: source!,
			course: configuration.courses.find((c) => c.course_id === source?.course_id),
			fileId: target.file_id,
			sectionId: target.section_id,
			now,
			key: env.SCHOOLOGY_CONSUMER_KEY,
			secret: env.SCHOOLOGY_CONSUMER_SECRET,
			fetch_impl: fetchImpl,
		});
		const rotated = discovery.candidate;
		const selected = rotated
			? {
					...target,
					file_id: rotated.fileId,
					source_type: rotated.sourceType,
					sheet_range:
						rotated.sourceType === "SHEET" ? target.sheet_range || "A:ZZ" : undefined,
				}
			: target;
		targets.push(selected);
	}
	return targets;
}

export async function handleSchoolSourceCollector(
	request: Request,
	env: SccEnv,
	fetchImpl: typeof fetch = fetch,
	now = new Date(),
): Promise<Response> {
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	if (!(await schoolCollectorAuthorized(request, env)))
		return new Response("Unauthorized", { status: 401 });
	const raw = await request.text();
	if (raw.length > 2_000_000)
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_REQUEST_TOO_LARGE" }, 413);
	let body: Record<string, unknown>;
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
		body = parsed as Record<string, unknown>;
	} catch {
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_REQUEST_INVALID" }, 400);
	}
	if (Number(body.contract_version) !== 1)
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_VERSION_UNSUPPORTED" }, 400);
	let configuration: CollectorConfiguration;
	try {
		configuration = await collectorConfiguration(env);
	} catch {
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_CONFIGURATION_UNAVAILABLE" }, 503);
	}
	if (body.action === "targets") {
		if (
			!configuration.write_budget ||
			!new Set(["NORMAL", "WARNING"]).has(String(configuration.write_budget.mode))
		)
			return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_WRITE_BUDGET_BLOCKED" }, 503);
		try {
			const targets = await selectedSchoolCollectorTargets(
				configuration,
				env,
				now,
				fetchImpl,
			);
			return jsonResponse({ ok: true, contract_version: 1, targets });
		} catch (error) {
			console.warn("SCHOOL_PUSH_TARGET_SELECTION_FAILED", { code: safeErrorMessage(error) });
			return jsonResponse(
				{ ok: false, code: "SCHOOL_COLLECTOR_TARGET_SELECTION_FAILED" },
				503,
			);
		}
	}
	if (body.action !== "ingest")
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_ACTION_UNSUPPORTED" }, 400);
	const target = body.target as SchoolBridgeTarget;
	const configured = configuredSchoolBridgeTargets(configuration);
	const configuredTarget = configured.targets.find(
		(candidate) =>
			candidate.source_id === target?.source_id &&
			candidate.section_id === target?.section_id,
	);
	if (
		!configuredTarget ||
		!target ||
		!googleFileId(target.file_id) ||
		googleFileId(target.file_id) !== target.file_id ||
		!googleSourceType(target.source_type)
	)
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_TARGET_INVALID" }, 400);
	const payload = body.payload as Record<string, unknown>;
	const payloadMetadata = payload?.provider_metadata;
	if (
		!payload ||
		payload.ok !== true ||
		Number(payload.contract_version) !== 1 ||
		!payloadMetadata ||
		typeof payloadMetadata !== "object" ||
		Array.isArray(payloadMetadata) ||
		(payloadMetadata as Record<string, unknown>).file_id !== target.file_id
	)
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_PAYLOAD_INVALID" }, 400);
	try {
		const prior = previousCollectorState(configuration, target.source_id);
		const collected = await parseSchoolBridgePayload(payload, {
			target: { ...target, source_type: googleSourceType(target.source_type)! },
			observed_at: now.toISOString(),
			previous_fingerprint: prior.fingerprint,
			previous_item_count: prior.itemCount,
			freshness_target_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
		});
		const source = configuration.sources.find((row) => row.source_id === target.source_id)!;
		const discovery = await discoverRotatingSource({
			source,
			course: configuration.courses.find((row) => row.course_id === source.course_id),
			fileId: configuredTarget.file_id,
			sectionId: target.section_id,
			now,
			key: env.SCHOOLOGY_CONSUMER_KEY,
			secret: env.SCHOOLOGY_CONSUMER_SECRET,
			fetch_impl: fetchImpl,
		});
		if (target.file_id !== (discovery.candidate?.fileId || configuredTarget.file_id))
			return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_TARGET_INVALID" }, 400);
		collected.provider_metadata.rotation = discovery.state;
		return jsonResponse({
			ok: true,
			contract_version: 1,
			source_id: target.source_id,
			...(await ingestCollectorResult(env, collected)),
		});
	} catch (error) {
		console.warn("SCHOOL_PUSH_INGEST_FAILED", {
			source_id: String(target.source_id || ""),
			code: safeErrorMessage(error),
		});
		return jsonResponse({ ok: false, code: "SCHOOL_COLLECTOR_INGEST_FAILED" }, 503);
	}
}

function collectorRunState(
	configuration: CollectorConfiguration,
	sourceId: string,
): {
	last_attempt_at: string | null;
	last_success_at: string | null;
	retry_after_at: string | null;
} {
	const state = configuration.state.find((row) => String(row.source_id || "") === sourceId);
	return {
		last_attempt_at: state ? String(state.last_observed_at || "") || null : null,
		last_success_at: state ? String(state.last_complete_at || "") || null : null,
		// Only an explicit provider Retry-After may suppress the next natural slot.
		// source_health.refresh_after_at also carries ordinary freshness TTLs.
		retry_after_at: String(state?.retry_after_at || "") || null,
	};
}

function previousCollectorState(configuration: CollectorConfiguration, sourceId: string) {
	const state = configuration.state.find((row) => String(row.source_id || "") === sourceId);
	return {
		fingerprint: state ? String(state.semantic_fingerprint || "") || null : null,
		itemCount: Number(state?.item_count || 0),
		etag: state ? String(state.etag || "") || null : null,
		lastModified: state ? String(state.last_modified || "") || null : null,
	};
}

export async function runConfiguredCollectors(
	env: SccEnv,
	providers = new Set<CollectorProvider>([
		"HOME_GOOGLE",
		"SCHOOLOGY",
		"SCHOOL_GOOGLE_BRIDGE",
		"BLACKBOARD_ICS",
	]),
	force = false,
	now = new Date(),
): Promise<{
	ok: boolean;
	results: Array<Record<string, unknown>>;
	selection?: Array<Record<string, unknown>>;
}> {
	const configuration = await collectorConfiguration(env);
	const results: Array<Record<string, unknown>> = [];
	const selection = providers.has("BLACKBOARD_ICS")
		? configuration.sources
				.filter((source) => String(source.source_type).toUpperCase() === "BLACKBOARD_ICS")
				.map((source) => {
					const source_id = String(source.source_id);
					const state = collectorRunState(configuration, source_id);
					const decision = collectorDue(
						{
							provider: "BLACKBOARD_ICS",
							source_id,
							minimum_interval_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
							freshness_target_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
							enabled: true,
						},
						state,
						now,
					);
					return {
						source_id,
						configured: Boolean(env.COLLEGE_BLACKBOARD_ICS_URL),
						last_success_at: state.last_success_at,
						next_eligible_refresh_at: decision.next_at,
						selection_reason: force ? "FORCED" : decision.reason,
					};
				})
		: [];
	if (
		!configuration.write_budget ||
		!new Set(["NORMAL", "WARNING"]).has(String(configuration.write_budget.mode))
	) {
		const mode = String(configuration.write_budget?.mode || "INVALID");
		console.warn(mode === "HARD_STOP" ? "WRITE_BUDGET_EXHAUSTED" : "WRITE_BUDGET_DEGRADED", {
			...configuration.write_budget,
			operation_category: "scheduled_collector_orchestration",
		});
		return {
			ok: false,
			results: [
				{
					ok: false,
					status: "SKIPPED_WRITE_BUDGET",
					code: mode === "HARD_STOP" ? "WRITE_BUDGET_EXHAUSTED" : "WRITE_BUDGET_DEGRADED",
					write_budget: configuration.write_budget ?? null,
				},
			],
		};
	}
	const shouldRun = (provider: CollectorProvider, sourceId: string, interval: number) =>
		providers.has(provider) &&
		(force ||
			collectorDue(
				{
					provider,
					source_id: sourceId,
					minimum_interval_seconds: Math.max(60, interval),
					freshness_target_seconds: Math.max(60, interval),
					enabled: provider !== "CANVAS",
				},
				collectorRunState(configuration, sourceId),
				now,
			).due);

	for (const source of configuration.sources) {
		const sourceId = String(source.source_id || "");
		try {
			const owner = String(source.owner || "").toUpperCase();
			const sourceType = String(source.source_type || "").toUpperCase();
			const workspaceType = googleSourceType(sourceType);
			const metadata = configurationJson(source.metadata_json);
			const prior = previousCollectorState(configuration, sourceId);
			if ((owner === "HOME" || owner === "SCHOOL") && workspaceType) {
				const provider: CollectorProvider =
					owner === "HOME" ? "HOME_GOOGLE" : "SCHOOL_GOOGLE_BRIDGE";
				if (!shouldRun(provider, sourceId, ENABLED_COLLECTOR_SLOT_SECONDS)) continue;
				const fileId =
					owner === "HOME"
						? googleFileId(metadata.file_id || metadata.source_url)
						: configuredGoogleFileId(metadata.file_id);
				if (!fileId) continue;
				const sectionId = sourceSectionId(configuration, source, metadata);
				if (!sectionId) continue;
				let selectedFileId = fileId;
				let selectedWorkspaceType = workspaceType;
				const discovery =
					provider === "SCHOOL_GOOGLE_BRIDGE"
						? await discoverRotatingSource({
								source,
								course: configuration.courses.find(
									(c) => c.course_id === source.course_id,
								),
								fileId,
								sectionId,
								now,
								key: env.SCHOOLOGY_CONSUMER_KEY,
								secret: env.SCHOOLOGY_CONSUMER_SECRET,
							})
						: null;
				if (discovery?.candidate) {
					selectedFileId = discovery.candidate.fileId;
					selectedWorkspaceType = discovery.candidate.sourceType;
				}
				let collected: CollectorResult;
				if (provider === "HOME_GOOGLE") {
					collected = await collectHomeGoogle({
						target: {
							source_id: sourceId,
							section_id: sectionId,
							file_id: selectedFileId,
							source_type: selectedWorkspaceType,
							...(selectedWorkspaceType === "SHEET"
								? { sheet_range: String(metadata.sheet_range || "A:ZZ") }
								: {}),
						},
						grant_store: homeGrantStore(env),
						client_id: String(env.GOOGLE_OAUTH_CLIENT_ID || ""),
						client_secret: String(env.GOOGLE_OAUTH_CLIENT_SECRET || ""),
						token_encryption_key: String(env.GOOGLE_TOKEN_ENCRYPTION_KEY || ""),
						previous_fingerprint: prior.fingerprint,
						previous_item_count: prior.itemCount,
						freshness_target_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
					});
				} else {
					collected = await collectSchoolGoogleBridge({
						observed_at: now.toISOString(),
						bridge_url: env.SCHOOL_BRIDGE_URL,
						bridge_secret: env.SCHOOL_BRIDGE_SECRET,
						target: {
							source_id: sourceId,
							section_id: sectionId,
							file_id: selectedFileId,
							source_type: selectedWorkspaceType,
							...(selectedWorkspaceType === "SHEET"
								? { sheet_range: String(metadata.sheet_range || "A:ZZ") }
								: {}),
						},
						previous_fingerprint: prior.fingerprint,
						previous_item_count: prior.itemCount,
						freshness_target_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
					});
				}
				if (discovery) collected.provider_metadata.rotation = discovery.state;

				results.push({
					provider,
					source_id: sourceId,
					...(await ingestCollectorResult(env, collected)),
				});
			}
			if (sourceType === "BLACKBOARD_ICS" && env.COLLEGE_BLACKBOARD_ICS_URL) {
				if (!shouldRun("BLACKBOARD_ICS", sourceId, ENABLED_COLLECTOR_SLOT_SECONDS))
					continue;
				const collected = await collectBlackboardIcs({
					source_id: sourceId,
					course_id: String(source.course_id || ""),
					feed_url: env.COLLEGE_BLACKBOARD_ICS_URL,
					previous_fingerprint: prior.fingerprint,
					previous_item_count: prior.itemCount,
					previous_etag: prior.etag,
					previous_last_modified: prior.lastModified,
				});
				const selected = selection.find((row) => row.source_id === sourceId);
				if (selected) {
					const observed = Date.parse(collected.observed_at),
						slot = ENABLED_COLLECTOR_SLOT_SECONDS * 1000;
					selected.next_eligible_refresh_at = new Date(
						Math.max(
							Math.floor(observed / slot) * slot + slot,
							observed + (collected.health.retry_after_seconds ?? 0) * 1000,
						),
					).toISOString();
				}
				results.push({
					provider: "BLACKBOARD_ICS",
					collection_complete: collected.complete,
					collection_health: collected.health.status,
					last_attempt_at: collected.observed_at,
					source_id: sourceId,
					...(await ingestCollectorResult(env, collected)),
				});
				if (selected && collected.complete)
					selected.last_success_at = collected.observed_at;
			}
		} catch (error) {
			// Budget failures affect the whole run; avoid fetching sources we cannot ingest.
			if (/WRITE_BUDGET_/.test(error instanceof Error ? error.message : String(error)))
				throw error;
			console.error("Configured source collection failed", {
				source_id: sourceId,
				error: safeErrorMessage(error),
			});
			results.push({
				ok: false,
				source_id: sourceId,
				status: "FAILED",
				code: "COLLECTOR_SOURCE_FAILED",
			});
		}
	}

	// SCHOOL bridge reads stay inside the authenticated fetch-context self-relay.
	if (providers.has("SCHOOL_GOOGLE_BRIDGE"))
		results.push(
			...(await discoverInitialSchoolSources(
				{
					courses: configuration.courses,
					sources: configuration.sources,
					now,
					consumer_key: env.SCHOOLOGY_CONSUMER_KEY,
					consumer_secret: env.SCHOOLOGY_CONSUMER_SECRET,
					bridge_url: env.SCHOOL_BRIDGE_URL,
					bridge_secret: env.SCHOOL_BRIDGE_SECRET,
				},
				{ ingest: (result) => ingestCollectorResult(env, result) },
			)),
		);
	const schoologySourceId = "collector:schoology";
	if (shouldRun("SCHOOLOGY", schoologySourceId, ENABLED_COLLECTOR_SLOT_SECONDS)) {
		const schoologyCourses = configuration.courses
			.filter((course) => String(course.lms || "").toUpperCase() === "SCHOOLOGY")
			.map((course) => configurationJson(course.metadata_json))
			.map((metadata) => String(metadata.section_id || ""))
			.filter(Boolean);
		const prior = previousCollectorState(configuration, schoologySourceId);
		const eventWindow = routineSchoologyEventWindow(now);
		const collected = await collectSchoology({
			source_id: schoologySourceId,
			scope_id: "all-active-sections",
			consumer_key: env.SCHOOLOGY_CONSUMER_KEY,
			consumer_secret: env.SCHOOLOGY_CONSUMER_SECRET,
			section_ids: schoologyCourses,
			events_from: eventWindow.from,
			events_to: eventWindow.to,
			previous_fingerprint: prior.fingerprint,
			freshness_target_seconds: ENABLED_COLLECTOR_SLOT_SECONDS,
		});
		results.push({
			provider: "SCHOOLOGY",
			source_id: schoologySourceId,
			...(await ingestCollectorResult(env, collected)),
		});
	}
	return { ok: results.every((result) => result.ok === true), results, selection };
}

function randomBase64Url(length: number): string {
	return bytesToBase64Url(crypto.getRandomValues(new Uint8Array(length)));
}

async function handleHomeGoogleAuthorizationStart(
	request: Request,
	env: SccEnv,
): Promise<Response> {
	if (request.method !== "POST" || !env.SCC_SQLITE_MIGRATION_SECRET)
		return new Response("Not found", { status: 404 });
	const authorization = request.headers.get("authorization") || "";
	if (
		!authorization.startsWith("Bearer ") ||
		!(await constantTimeStringEqual(authorization.slice(7), env.SCC_SQLITE_MIGRATION_SECRET))
	)
		return new Response("Unauthorized", { status: 401 });
	if (
		!env.GOOGLE_OAUTH_CLIENT_ID ||
		!env.GOOGLE_OAUTH_CLIENT_SECRET ||
		!env.GOOGLE_TOKEN_ENCRYPTION_KEY
	)
		return Response.json({ ok: false, error: "google_oauth_not_configured" }, { status: 503 });
	const state = randomBase64Url(32);
	const verifier = randomBase64Url(64);
	const redirectUri = `${new URL(request.url).origin}/collector/google/callback`;
	await authStateStub(env).fetch("https://scc-auth.internal/collector/google-flow", {
		method: "PUT",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			state_hash: await sha256Base64Url(state),
			verifier,
			redirect_uri: redirectUri,
			created_at: Date.now(),
		}),
	});
	const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
	url.searchParams.set("client_id", env.GOOGLE_OAUTH_CLIENT_ID);
	url.searchParams.set("redirect_uri", redirectUri);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("scope", HOME_GOOGLE_SCOPES.join(" "));
	url.searchParams.set("access_type", "offline");
	url.searchParams.set("prompt", "consent");
	url.searchParams.set("state", state);
	url.searchParams.set("code_challenge", await sha256Base64Url(verifier));
	url.searchParams.set("code_challenge_method", "S256");
	return Response.json({
		ok: true,
		authorization_url: url.toString(),
		redirect_uri: redirectUri,
	});
}

async function handleHomeGoogleAuthorizationCallback(
	request: Request,
	env: SccEnv,
): Promise<Response> {
	const url = new URL(request.url);
	const state = url.searchParams.get("state") || "";
	const code = url.searchParams.get("code") || "";
	if (
		!state ||
		!code ||
		!env.GOOGLE_OAUTH_CLIENT_ID ||
		!env.GOOGLE_OAUTH_CLIENT_SECRET ||
		!env.GOOGLE_TOKEN_ENCRYPTION_KEY
	)
		return new Response("Invalid authorization callback", { status: 400 });
	const flowResponse = await authStateStub(env).fetch(
		"https://scc-auth.internal/collector/google-flow/consume",
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ state_hash: await sha256Base64Url(state) }),
		},
	);
	if (!flowResponse.ok)
		return new Response("Invalid or replayed authorization state", { status: 400 });
	const flow = await flowResponse.json<{
		verifier: string;
		redirect_uri: string;
		created_at: number;
	}>();
	if (Date.now() - Number(flow.created_at) > 600_000)
		return new Response("Authorization state expired", { status: 400 });
	const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			accept: "application/json",
		},
		body: new URLSearchParams({
			client_id: env.GOOGLE_OAUTH_CLIENT_ID,
			client_secret: env.GOOGLE_OAUTH_CLIENT_SECRET,
			code,
			code_verifier: flow.verifier,
			redirect_uri: flow.redirect_uri,
			grant_type: "authorization_code",
		}).toString(),
	});
	const token = await tokenResponse.json<Record<string, unknown>>();
	if (
		!tokenResponse.ok ||
		typeof token.refresh_token !== "string" ||
		typeof token.access_token !== "string"
	)
		return new Response("Google did not issue the required offline grant", { status: 502 });
	const grantedScopes = String(token.scope || "")
		.split(/\s+/)
		.filter(Boolean)
		.map((scope) =>
			scope === "https://www.googleapis.com/auth/userinfo.email" ? "email" : scope,
		);
	const grantedScopeSet = new Set(grantedScopes);
	if (
		grantedScopeSet.size !== HOME_GOOGLE_SCOPES.length ||
		!HOME_GOOGLE_SCOPES.every((scope) => grantedScopeSet.has(scope))
	)
		return new Response("Google did not grant the complete bounded read-only scope set", {
			status: 403,
		});
	const identityResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
		headers: { authorization: `Bearer ${token.access_token}`, accept: "application/json" },
	});
	const identity = await identityResponse.json<Record<string, unknown>>();
	if (!identityResponse.ok || typeof identity.email !== "string" || !identity.email)
		return new Response("Google account identity could not be verified", { status: 502 });
	await homeGrantStore(env).saveHomeGrant({
		encrypted_refresh_token: await encryptCredential(
			token.refresh_token,
			env.GOOGLE_TOKEN_ENCRYPTION_KEY,
		),
		account_email: identity.email,
		granted_scopes: grantedScopes,
		updated_at: new Date().toISOString(),
	});
	return new Response(
		"SCC Lite HOME Google read-only authorization is complete. You may close this window.",
		{
			headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
		},
	);
}

async function accountAuthStateWrites(
	env: Pick<SccEnv, "SCC_SQLITE">,
	category: string,
	knownRows: number,
	importance: "ESSENTIAL" | "BACKGROUND",
): Promise<void> {
	const response = await sqliteStub(env).fetch(
		"https://scc-sqlite.internal/write-budget/account-known",
		{
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ category, known_rows: knownRows, importance }),
		},
	);
	if (!response.ok) {
		const body = await response.json<Record<string, unknown>>().catch(() => ({}));
		throw new Error(String("error" in body ? body.error : "WRITE_BUDGET_AUTH_STATE_BLOCKED"));
	}
}

export class SccAuthState {
	private dictation?: DictationService;
	private readonly state: DurableObjectState;
	private readonly env: SccEnv;

	constructor(state: DurableObjectState, env: SccEnv) {
		this.state = state;
		this.env = env;
	}

	async fetch(request: Request): Promise<Response> {
		const path = new URL(request.url).pathname;
		if (path.startsWith("/dictation/")) {
			this.dictation ??= new DictationService(
				this.state.storage,
				this.env.AI as unknown as DictationAI,
			);
			return this.dictation.fetch(request);
		}
		if (path === "/diagnostics" && request.method === "GET") {
			const grant =
				(await this.state.storage.get<EncryptedGoogleGrant>("collector:home-grant")) ??
				null;
			const grantedScopes = new Set(grant?.granted_scopes ?? []);
			return Response.json({
				available: true,
				grant_present: Boolean(grant),
				encrypted_credential_healthy: grant
					? /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(grant.encrypted_refresh_token)
					: null,
				expected_scopes_valid: grant
					? grantedScopes.size === HOME_GOOGLE_SCOPES.length &&
						HOME_GOOGLE_SCOPES.every((scope) => grantedScopes.has(scope))
					: null,
				grant_updated_at:
					grant?.updated_at && Number.isFinite(Date.parse(grant.updated_at))
						? grant.updated_at
						: null,
				error: null,
			});
		}
		if (path === "/collector/home-grant" && request.method === "GET") {
			return Response.json(
				(await this.state.storage.get<EncryptedGoogleGrant>("collector:home-grant")) ??
					null,
			);
		}
		if (path === "/collector/home-grant" && request.method === "PUT") {
			const grant = await request.json<EncryptedGoogleGrant>();
			if (
				!grant.encrypted_refresh_token ||
				!grant.account_email ||
				!Array.isArray(grant.granted_scopes)
			)
				return new Response("Bad request", { status: 400 });
			await accountAuthStateWrites(this.env, "auth_state_home_grant", 2, "ESSENTIAL");
			await this.state.storage.put("collector:home-grant", grant);
			return new Response(null, { status: 204 });
		}
		if (path === "/collector/google-flow" && request.method === "PUT") {
			const body = await request.json<{
				state_hash?: string;
				verifier?: string;
				redirect_uri?: string;
				created_at?: number;
			}>();
			if (!body.state_hash || !body.verifier || !body.redirect_uri || !body.created_at)
				return new Response("Bad request", { status: 400 });
			await accountAuthStateWrites(this.env, "auth_state_google_flow", 4, "ESSENTIAL");
			await this.state.storage.put(`collector:google-flow:${body.state_hash}`, body);
			await this.state.storage.setAlarm(Date.now() + 600_000);
			return new Response(null, { status: 204 });
		}
		if (path === "/collector/google-flow/consume" && request.method === "POST") {
			const body = await request.json<{ state_hash?: string }>();
			const key = `collector:google-flow:${String(body.state_hash || "")}`;
			const flow = await this.state.storage.get<Record<string, unknown>>(key);
			if (!flow) return new Response("Not found", { status: 404 });
			await accountAuthStateWrites(
				this.env,
				"auth_state_google_flow_consume",
				2,
				"ESSENTIAL",
			);
			const consumed = await this.state.storage.transaction(async (txn) => {
				const current = await txn.get<Record<string, unknown>>(key);
				if (!current) return null;
				await txn.delete(key);
				return current;
			});
			return consumed ? Response.json(consumed) : new Response("Not found", { status: 404 });
		}
		if (path !== "/consume" || request.method !== "POST")
			return new Response("Not found", { status: 404 });
		const body = await request.json<{ code?: string }>();
		const code = String(body.code || "");
		if (!code) return new Response("Bad request", { status: 400 });
		const key = `used:${await sha256Base64Url(code)}`;
		const alreadyUsed = await this.state.storage.get<boolean>(key);
		if (alreadyUsed) return new Response("Already used", { status: 409 });
		await accountAuthStateWrites(this.env, "auth_state_oauth_code", 4, "ESSENTIAL");
		// External budget accounting yields to other requests. Recheck and consume atomically.
		const consumed = await this.state.storage.transaction(async (txn) => {
			if (await txn.get(key)) return false;
			await txn.put(key, Date.now());
			return true;
		});
		if (!consumed) return new Response("Already used", { status: 409 });
		await this.state.storage.setAlarm(Date.now() + CODE_SECONDS * 1000);
		return new Response(null, { status: 204 });
	}

	async alarm(): Promise<void> {
		const cutoff = Date.now() - CODE_SECONDS * 1000;
		const entries = await this.state.storage.list<number>({ prefix: "used:" });
		let nextAlarm: number | null = null;
		const expiredUsed = [...entries].filter(([, usedAt]) => usedAt <= cutoff);
		for (const [, usedAt] of entries) {
			if (usedAt <= cutoff) continue;
			else
				nextAlarm =
					nextAlarm === null
						? usedAt + CODE_SECONDS * 1000
						: Math.min(nextAlarm, usedAt + CODE_SECONDS * 1000);
		}
		const flows = await this.state.storage.list<{ created_at?: number }>({
			prefix: "collector:google-flow:",
		});
		const expiredFlows = [...flows].filter(
			([, flow]) => Number(flow.created_at || 0) <= Date.now() - 600_000,
		);
		for (const [, flow] of flows) {
			if (Number(flow.created_at || 0) <= Date.now() - 600_000) continue;
			else
				nextAlarm =
					nextAlarm === null
						? Number(flow.created_at) + 600_000
						: Math.min(nextAlarm, Number(flow.created_at) + 600_000);
		}
		const knownRows =
			(expiredUsed.length + expiredFlows.length) * 2 + Number(nextAlarm !== null);
		if (knownRows) {
			await accountAuthStateWrites(
				this.env,
				"auth_state_alarm_cleanup",
				knownRows,
				"BACKGROUND",
			);
			for (const [key] of expiredUsed) await this.state.storage.delete(key);
			for (const [key] of expiredFlows) await this.state.storage.delete(key);
			if (nextAlarm !== null) await this.state.storage.setAlarm(nextAlarm);
		}
	}
}

export async function scheduled(
	_controller: ScheduledController,
	env: SccEnv,
	_ctx: ExecutionContext,
	fetchImpl: typeof fetch = fetch,
) {
	// Direct Cloudflare scheduled-event egress to Apps Script reproducibly receives Google's
	// HTML 403 before doPost(), while normal Worker fetch-context egress succeeds. Keep this
	// authenticated self-relay unless that distinction is revalidated in production.
	try {
		await invokeSchoolCollectorRelay(env, fetchImpl);
	} catch (error) {
		console.error("SCHOOL collector relay request failed", {
			error: safeErrorMessage(error),
		});
	}
	try {
		await runConfiguredCollectors(
			env,
			new Set<CollectorProvider>(["HOME_GOOGLE", "SCHOOLOGY", "BLACKBOARD_ICS"]),
		);
	} catch (error) {
		console.error("Direct collector run failed", {
			error: safeErrorMessage(error),
		});
	}
	try {
		await drainGoogleManualOutbox(env, 4);
	} catch (error) {
		console.error("Phase 6 scheduled Google manual outbox drain failed", {
			error: safeErrorMessage(error),
		});
	}
}

export default {
	async fetch(request: Request, env: SccEnv, ctx: ExecutionContext) {
		const path = new URL(request.url).pathname;
		if (
			path.startsWith("/agent/") ||
			path === "/.well-known/oauth-protected-resource/agent/mcp" ||
			path === "/.well-known/oauth-authorization-server/agent"
		) {
			if (!env.SCC_AGENT_READ_TOKEN || env.SCC_AGENT_READ_TOKEN.length < 43)
				return new Response("Not found", { status: 404 });
			const origin = new URL(request.url).origin;
			const agentEnv = { ...env, SCC_MCP_RESOURCE_URL: `${origin}/agent/mcp` };
			if (path === "/.well-known/oauth-protected-resource/agent/mcp")
				return jsonResponse({
					resource: agentEnv.SCC_MCP_RESOURCE_URL,
					authorization_servers: [`${origin}/agent`],
					scopes_supported: [READ_SCOPE],
				});
			if (path === "/.well-known/oauth-authorization-server/agent")
				return jsonResponse({
					issuer: `${origin}/agent`,
					authorization_endpoint: `${origin}/agent/oauth/authorize`,
					token_endpoint: `${origin}/agent/oauth/token`,
					response_types_supported: ["code"],
					grant_types_supported: ["authorization_code", "refresh_token"],
					code_challenge_methods_supported: ["S256"],
					token_endpoint_auth_methods_supported: ["none"],
					client_id_metadata_document_supported: true,
					scopes_supported: [READ_SCOPE],
				});
			if (path.startsWith("/agent/oauth/")) {
				if (new URL(request.url).protocol !== "https:")
					return jsonResponse({ error: "https_required" }, 400);
				if (
					!env.SCC_AGENT_RATE_LIMIT ||
					!(
						await env.SCC_AGENT_RATE_LIMIT.limit({
							key: `agent-oauth:${request.headers.get("cf-connecting-ip") || "unknown"}`,
						})
					).success
				)
					return jsonResponse({ error: "rate_limited" }, 429, { "retry-after": "60" });
				if (request.method === "POST") {
					try {
						request = new Request(request.url, {
							method: "POST",
							headers: request.headers,
							body: await readBoundedText(new Response(request.body), 16000),
						});
					} catch {
						return jsonResponse({ error: "invalid_body" }, 400);
					}
				}
				if (path === "/agent/oauth/authorize" && ["GET", "POST"].includes(request.method))
					return handleAuthorize(request, agentEnv, true);
				if (path === "/agent/oauth/token" && request.method === "POST")
					return handleToken(request, agentEnv);
				return new Response("Not found", { status: 404 });
			}
			return handleAgentRequest(
				request,
				env,
				ctx,
				async (from, to, view) => {
					const context = await getProductionContext(env, from, to);
					if (view === "detailed") return { ...context, view: "detailed" };
					return {
						...buildPlanningResponse(context),
						today_assessment_acknowledgement_scope: await assessmentScope(
							context,
							env.SCC_OAUTH_SIGNING_SECRET,
						),
					};
				},
				async () => {
					const principal = await authenticateRequest(request, agentEnv);
					return Boolean(
						principal &&
						hasScope(principal, READ_SCOPE) &&
						!hasScope(principal, WRITE_SCOPE),
					);
				},
				`${GET_CONTEXT_TOOL_DESCRIPTION.replace("Do not call again or escalate to diagnostics or SQL unless required evidence is genuinely absent or the user is explicitly debugging SCC.", "Use agent diagnostics when get_context shows degraded/incomplete coverage, suspicious warnings, a request behaves unexpectedly, or the user is debugging SCC; optional health is not required before get_context. Never use SQL on this bridge.")} This endpoint permits only the narrow assessment acknowledgement described here; all other mutation and SQL tools remain unavailable. ${ASSESSMENT_ACK_INSTRUCTIONS}`,
				() => getSystemDiagnostic(env),
				async ({ action, token }) => {
					const claim = await readAssessmentToken(token, env.SCC_OAUTH_SIGNING_SECRET);
					if (
						(action === "ACKNOWLEDGE" && claim.kind !== "today") ||
						(action === "UNDO" && claim.kind !== "undo")
					)
						throw Error("ASSESSMENT_TOKEN_KIND");
					const ack_id =
						action === "ACKNOWLEDGE"
							? `muse_assessment_${await assessmentDigest([claim.day, claim.item_key])}`
							: String(claim.ack_id);
					const response = await sqliteStub(env).fetch(
						"https://scc-sqlite.internal/agent/assessment-acknowledgement",
						{
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ ...claim, action, ack_id }),
						},
					);
					if (!response.ok) throw Error("ASSESSMENT_REJECTED");
					const { result } = await response.json<{ result: Record<string, unknown> }>();
					return {
						...result,
						...(action === "ACKNOWLEDGE"
							? {
									undo_token: await signAssessmentToken(
										{ kind: "undo", ack_id, item_key: claim.item_key },
										env.SCC_OAUTH_SIGNING_SECRET,
									),
								}
							: {}),
					};
				},
			);
		}
		if (path.startsWith("/dictation/")) {
			const authorization = request.headers.get("authorization") || "";
			if (
				!env.SCC_INBOX_CAPTURE_SECRET ||
				!authorization.startsWith("Bearer ") ||
				!(await constantTimeStringEqual(
					authorization.slice(7).trim(),
					env.SCC_INBOX_CAPTURE_SECRET,
				))
			)
				return Response.json({ error: "Unauthorized" }, { status: 401 });
			// Dedicated instance: no capture DB/auth records or auth alarms are touched.
			return env.SCC_AUTH_STATE.getByName("watch-dictation-v1").fetch(request);
		}
		if (path === "/internal/school-collector-relay")
			return handleSchoolCollectorRelay(request, env);
		if (path === "/internal/school-source-collector")
			return handleSchoolSourceCollector(request, env);
		if (path === "/capture" || path === "/inbox/capture")
			return handleQuickCapture(request, env);
		if (path === "/collector/google/start")
			return handleHomeGoogleAuthorizationStart(request, env);
		if (path === "/collector/google/callback" && request.method === "GET")
			return handleHomeGoogleAuthorizationCallback(request, env);
		if (path === "/internal/write-budget") return handleWriteBudgetOperator(request, env);
		if (path === "/internal/import-fidelity-repair")
			return handleImportFidelityRepairOperator(request, env);
		if (path === "/internal/collectors/run" && request.method === "POST") {
			if (!env.SCC_SQLITE_MIGRATION_SECRET) return new Response("Not found", { status: 404 });
			const authorization = request.headers.get("authorization") || "";
			if (
				!authorization.startsWith("Bearer ") ||
				!(await constantTimeStringEqual(
					authorization.slice(7),
					env.SCC_SQLITE_MIGRATION_SECRET,
				))
			)
				return new Response("Unauthorized", { status: 401 });
			const body: { providers?: CollectorProvider[]; force?: boolean } = await request
				.json<{ providers?: CollectorProvider[]; force?: boolean }>()
				.catch(() => ({}));
			const allowed = new Set<CollectorProvider>([
				"HOME_GOOGLE",
				"SCHOOLOGY",
				"BLACKBOARD_ICS",
			]);
			const requested = Array.isArray(body.providers)
				? new Set(body.providers.filter((provider) => allowed.has(provider)))
				: allowed;
			return Response.json(
				await runConfiguredCollectors(env, requested, body.force === true),
			);
		}
		if (path === "/internal/school-bridge-auth-probe")
			return handleSchoolBridgeAuthProbe(request, env);
		if (path === "/internal/school-bridge-source-probe")
			return handleSchoolBridgeSourceProbe(request, env);
		if (path === "/internal/school-push-readiness-probe")
			return handleSchoolPushReadinessProbe(request, env);
		if (
			path === "/.well-known/oauth-protected-resource" ||
			path === "/mcp/.well-known/oauth-protected-resource"
		)
			return protectedResourceMetadata(request, env);
		if (
			path === "/.well-known/oauth-authorization-server" ||
			path === "/mcp/.well-known/oauth-authorization-server"
		)
			return authorizationServerMetadata(request);
		if (path === "/oauth/authorize" && (request.method === "GET" || request.method === "POST"))
			return handleAuthorize(request, env);
		if (path === "/oauth/token" && request.method === "POST") return handleToken(request, env);
		if (path !== "/mcp") return new Response("Not found", { status: 404 });

		const principal = await authenticateRequest(request, env);
		if (!principal) return authChallenge(request);
		const handler = createMcpHandler(() =>
			createServer(env, principal, (promise) => ctx.waitUntil(promise)),
		);
		return handler(request, env, ctx);
	},
	scheduled,
} satisfies ExportedHandler<SccEnv>;
