import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";
import { bytesToBase64Url, hmacBase64Url, signedAppsScriptRequest } from "./apps-script-client.ts";
import { ICS_DEFAULT_TTL_SECONDS } from "./lms.ts";
import { prepareManualDoneRequest } from "./manual-done.ts";
import type { CoursePlanProposal } from "./course-plan-import.ts";
import { compareShadowContexts, type ShadowSnapshot } from "./phase4-shadow.ts";
import {
	collectBlackboardIcs,
	collectHomeGoogle,
	collectSchoolGoogleBridge,
	collectSchoology,
	collectorDue,
	encryptCredential,
	HOME_GOOGLE_SCOPES,
	type CollectorProvider,
	type CollectorResult,
	type EncryptedGoogleGrant,
	type GoogleGrantStore,
} from "./collectors/index.ts";
import type { SccManualMutationOperation, SccMirrorCategory } from "./scc-sqlite.ts";

export { SccDurableObject } from "./scc-sqlite.ts";

type SccEnv = Env & {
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
	SCC_SPECULATIVE_SCHOOLOGY?: string;
	SCC_PHASE4_SHADOW?: string;
	SCC_READ_AUTHORITY_MODE?: string;
	SCC_SQLITE_CUTOVER_MIN_GENERATION?: string;
	SCC_WRITE_AUTHORITY_MODE?: string;
	SCC_SQLITE_MIGRATION_SECRET?: string;
	SCC_WRITE_BUDGET_RECOVERY_SECRET?: string;
	WRITE_BUDGET_PROFILE?: string;
	GOOGLE_OAUTH_CLIENT_ID?: string;
	GOOGLE_OAUTH_CLIENT_SECRET?: string;
	GOOGLE_TOKEN_ENCRYPTION_KEY?: string;
	SCC_AUTH_STATE: DurableObjectNamespace;
	SCC_SQLITE: DurableObjectNamespace;
};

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
	target: {
		today: string;
		requested_range: { from: string; to: string };
	};
	source_context: unknown[];
	source_health: unknown[];
	source_system?: Record<string, unknown>;
	manual_done: unknown[];
	configured_courses?: unknown[];
	configured_courses_error?: string;
	schoology?: Record<string, unknown>;
	college?: Record<string, unknown>;
	timing_ms?: Record<string, unknown>;
};

type AppsScriptContextResult = {
	context: AppsScriptContext;
	validationError: string | null;
};

type ConfiguredCoursesResult = {
	courses: SccCourse[];
	timing: Record<string, unknown> | null;
};

export type SccReadAuthorityMode =
	| "GOOGLE_PRIMARY"
	| "SHADOW"
	| "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK";

export type SccWriteAuthorityMode = "GOOGLE_PRIMARY" | "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX";

type StorageContextBranch = {
	context: AppsScriptContext | null;
	error: string | null;
	roundTripMs: number;
	authority: "GOOGLE" | "SQLITE" | "GOOGLE_FALLBACK";
	fallbackReason: string | null;
	sqliteGeneration: string | null;
	sqliteRoundTripMs: number | null;
};

const FALLBACK_COURSES: SccCourse[] = [
	{ name: "AP Physics 1", sectionId: "1000000001", courseId: "2000000001" },
	{ name: "AP Computer Science A", sectionId: "1000000002", courseId: "2000000002" },
	{ name: "AP Calculus BC", sectionId: "1000000003", courseId: "2000000003" },
	{ name: "AP Statistics", sectionId: "1000000004", courseId: "2000000004" },
	{ name: "AP Biology", sectionId: "1000000005", courseId: "2000000005" },
];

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

function mirrorCategoryForOperation(operation: string): SccMirrorCategory {
	if (operation === "mark_done" || operation === "unmark_done") return "legacy_manual_done";
	if (operation === "set_manual_note") return "manual_note";
	if (operation === "set_work_status") return "manual_state";
	if (operation === "import_course_plan") return "course_plan_import";
	if (operation === "resolve_blackboard_due_conflict") return "reconciliation";
	if (operation === "sync_ics" || operation === "record_ics_health") return "blackboard_ics";
	throw new Error("Unsupported SQLite mirror category");
}

async function schoolBridgeResponseMetadata(response: Response) {
	let responseHost: string | null = null;
	let errorTitle: string | null = null;
	try {
		responseHost = response.url ? new URL(response.url).hostname : null;
	} catch {
		// A malformed response URL is diagnostic-only and must not mask the bridge result.
	}
	if (!response.ok && response.headers.get("content-type")?.includes("text/html")) {
		const html = await response.clone().text();
		const title = html.match(/<title[^>]*>([^<]{1,160})<\/title>/i)?.[1] ?? "";
		errorTitle = title.replace(/\s+/g, " ").trim().slice(0, 120) || null;
	}
	return {
		status: response.status,
		redirected: response.redirected,
		response_host: responseHost,
		content_type: response.headers.get("content-type")?.split(";", 1)[0] ?? null,
		content_length: response.headers.get("content-length"),
		server: response.headers.get("server"),
		error_title: errorTitle,
	};
}

export async function invokeSchoolBridge(
	env: Pick<SccEnv, "SCHOOL_BRIDGE_URL" | "SCHOOL_BRIDGE_SECRET">,
): Promise<Response> {
	const response = await fetch(env.SCHOOL_BRIDGE_URL, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ secret: env.SCHOOL_BRIDGE_SECRET }),
		redirect: "follow",
	});
	const metadata = await schoolBridgeResponseMetadata(response);
	if (response.ok) console.log("SCHOOL bridge refresh completed", metadata);
	else console.error("SCHOOL bridge refresh returned non-OK", metadata);
	return response;
}

export async function invokeSchoolBridgeRelay(
	env: Pick<SccEnv, "SCHOOL_BRIDGE_RELAY_URL" | "SCHOOL_BRIDGE_SECRET">,
): Promise<Response> {
	const response = await fetch(env.SCHOOL_BRIDGE_RELAY_URL, {
		method: "POST",
		headers: { authorization: `Bearer ${env.SCHOOL_BRIDGE_SECRET}` },
	});
	if (!response.ok) throw new Error(`SCHOOL bridge relay returned HTTP ${response.status}`);
	return response;
}

export async function handleSchoolBridgeRelay(request: Request, env: SccEnv): Promise<Response> {
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	const authorization = request.headers.get("authorization") || "";
	if (
		!authorization.startsWith("Bearer ") ||
		!(await constantTimeStringEqual(
			authorization.slice("Bearer ".length).trim(),
			env.SCHOOL_BRIDGE_SECRET,
		))
	)
		return new Response("Unauthorized", { status: 401 });
	return Response.json(
		await runConfiguredCollectors(env, new Set<CollectorProvider>(["SCHOOL_GOOGLE_BRIDGE"])),
	);
}

export const GET_CONTEXT_TOOL_DESCRIPTION =
	"Primary SCC Lite read tool for ordinary schoolwork questions such as what do I have to do tonight, what else do I still need to do, what homework do I have, what do I need to work on, am I done for tonight, what's due tomorrow, what should I work on next, or what's coming up. Returns live formal Schoology assignment facts, the additive college LMS work_items/evidence model when configured, Schoology section events as agenda evidence (not automatically homework), dated raw teacher-source rows, each row's stable source_ref and raw manual_note when present, machine-readable source health/warnings, and the legacy ManualDone overlay. College work uses one stable work_id, separate evidence, manual overrides, and source precedence manual override > live Blackboard ICS > course-plan PDF > optional REST. When a college course has no work in the requested ordinary window, college.work_items includes up to three nearest unfinished upcoming items marked selection_mode NEAREST_UPCOMING, so the course must not be treated as empty or omitted. Ordinary non-conflicting college items carry only the selected authoritative evidence; conflicting items retain their full evidence set. Do not infer that an absent source item was deleted; inspect reconciliation, reconciliation_summary, integrity, and source health. Pass source_ref directly to set_manual_note when the user supplies timing or other context for that legacy source row; no spreadsheet lookup is needed. Schoology is not the sole source of work: teacher-source rows are first-class evidence, and manual_note is first-class evidence alongside Schoology. The manual_note is opaque, unstructured natural-language context from the spreadsheet; ChatGPT interprets it itself. For every broad current-schoolwork answer, inspect the relevant teacher-source rows for every course, including courses with no Schoology assignment, and account for every distinct plausibly actionable item. Split rows containing multiple actions and semantically deduplicate repeated mentions. A source item does not need a due date, an HW/homework label, or a matching Schoology assignment. Surface ambiguous plausible work with a clear qualification instead of silently discarding it; explicitly classify genuinely non-actionable items. Distinguish facts from interpretation and tonight/tomorrow/upcoming timing. Reconcile ManualDone and confirmed Schoology submissions so completed items are not presented as unfinished, without letting one completed item hide other source work. Treat stale, failed, pending-rollover, unavailable, or missing teacher sources as incomplete evidence rather than proof that no work exists. The source row date is only an anchor date, not necessarily a due date; teacher text and manual_note must be interpreted by ChatGPT. For broad current-work questions, make one get_context call spanning 7 days before today through 7 days after today. Do not split that window across multiple calls unless the user specifically asks about a date outside it.";

export const IMPORT_COURSE_PLAN_TOOL_DESCRIPTION =
	"Preview or atomically commit a ChatGPT-interpreted course-plan proposal. ChatGPT, not TypeScript, reads the PDF and must resolve semantic ambiguity before preview. Always call mode=preview first. SCC deterministically validates course/source identity, stable WorkItem matching, assessment dates/windows, provenance, duplicates, and database/source conflicts without writing. If preview reports conflicts, ask the user and include explicit conflict_resolutions in a new preview. Commit requires the exact preview_token and revalidates the proposal against current SQLite state before differential transactional writes. Never send PDF bytes, secrets, bearer URLs, or unresolved guesses.";

export const SET_WORK_STATUS_TOOL_DESCRIPTION =
	"Set the explicit manual state for one canonical college LMS work_id to DONE or NOT_DONE. ManualState is user authority and is preserved separately from live source evidence. Optional due, requirement, title, and note fields are attached to that work_id; exact retries are idempotent. This never edits Blackboard or Schoology and never uses the legacy ManualDone table.";

export const CHECK_INTEGRITY_TOOL_DESCRIPTION =
	"Run a bounded read-only integrity audit of the additive college LMS model. It reports duplicate work/evidence IDs, duplicate candidates, orphaned manual state/evidence, invalid course references, unresolved reconciliation, unlinked ICS events, source conflicts, and stale Blackboard ICS sources. It never repairs or deletes rows.";

export const RESOLVE_BLACKBOARD_DUE_CONFLICT_TOOL_DESCRIPTION =
	"Resolve one explicitly audited college due-date conflict by selecting an exact active Blackboard ICS claim as the canonical planning date while preserving the conflicting course-plan PDF evidence and stable work_id. The operation requires the exact course, canonical title, and both expected dates, changes only WorkItems and the matching Reconciliation record, and leaves ManualState and legacy ManualDone untouched. A later change to either source claim reopens conflict detection.";

export const SET_MANUAL_NOTE_TOOL_DESCRIPTION =
	"Append a short user-provided fact to the ManualNote on one dated teacher-source row. Pass the exact stable source_ref returned by get_context. Existing notes are preserved, exact retries do not duplicate text, and the confirmed stored note is returned so no follow-up context read is needed. ChatGPT interprets user language before calling this tool; SCC Lite stores the note without parsing teacher English or changing source evidence.";

export const SCC_TOOL_NAMES = Object.freeze({
	GET_CONTEXT: "get_context",
	MARK_DONE: "mark_done",
	UNMARK_DONE: "unmark_done",
	SET_MANUAL_NOTE: "set_manual_note",
	IMPORT_COURSE_PLAN: "import_course_plan",
	SET_WORK_STATUS: "set_work_status",
	RESOLVE_BLACKBOARD_DUE_CONFLICT: "resolve_blackboard_due_conflict",
	CHECK_INTEGRITY: "check_integrity",
	REFRESH_BLACKBOARD_ICS: "refresh_blackboard_ics",
});

export const CONTEXT_SEMANTICS = Object.freeze({
	source_date_is_anchor_date: true,
	teacher_text_should_be_interpreted_by_model: true,
	manual_note_is_opaque_unstructured_context: true,
	manual_note_is_first_class_evidence: true,
	manual_note_should_be_interpreted_by_model: true,
	source_ref_is_stable_write_identity: true,
	source_health_is_machine_readable: true,
	schoology_is_not_the_only_source_of_work: true,
	teacher_source_rows_are_first_class_evidence: true,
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
	manual_false_never_overrides_schoology_submitted: true,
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

async function getSqliteBackfillSnapshot(env: SccEnv): Promise<Record<string, unknown>> {
	const response = await signedAppsScriptRequest(env, "sqlite_backfill_snapshot");
	if (
		!response.snapshot ||
		typeof response.snapshot !== "object" ||
		Array.isArray(response.snapshot)
	)
		throw new Error("Apps Script SQLite snapshot response was malformed");
	return response.snapshot as Record<string, unknown>;
}

async function getSqliteMirrorSnapshot(env: SccEnv): Promise<Record<string, unknown>> {
	const response = await signedAppsScriptRequest(env, "sqlite_mirror_snapshot");
	if (
		!response.snapshot ||
		typeof response.snapshot !== "object" ||
		Array.isArray(response.snapshot)
	)
		throw new Error("Apps Script SQLite mirror snapshot response was malformed");
	return response.snapshot as Record<string, unknown>;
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
	if (!response.ok || result.ok === false) {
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

async function recordMirrorDegradation(
	env: Pick<SccEnv, "SCC_SQLITE">,
	category: SccMirrorCategory,
	error: unknown,
): Promise<void> {
	const safeError = safeErrorMessage(error)
		.replace(/https?:\/\/\S+/gi, "[redacted-url]")
		.slice(0, 500);
	try {
		await sqliteStub(env).fetch("https://scc-sqlite.internal/phase3/degraded", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ category, error: safeError }),
		});
	} catch {
		console.error("SQLite mirror degradation could not be recorded", { category });
	}
}

async function mirrorSnapshot(
	env: Pick<SccEnv, "SCC_SQLITE">,
	category: SccMirrorCategory,
	snapshot: unknown,
): Promise<Record<string, unknown>> {
	if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
		throw new Error("Authoritative Google mirror snapshot was malformed");
	}
	const startedAt = performance.now();
	const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/phase3/mirror", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ category, snapshot }),
	});
	const result = await response.json<Record<string, unknown>>();
	const status = String(result.status || "");
	if (
		!response.ok ||
		result.ok !== true ||
		result.accepted !== true ||
		!new Set(["COMPLETED", "DUPLICATE_NOOP"]).has(status)
	) {
		throw new Error(String(result.error || "SQLite mirror rejected the snapshot"));
	}
	const mirrorResult = {
		status,
		in_sync: true,
		category,
		mirror_ms: Math.round((performance.now() - startedAt) * 1000) / 1000,
		source_hash: result.source_hash,
		changes: result.changes,
		estimated_rows_written: result.estimated_rows_written,
	};
	const applicationChanges = result.changes as
		| { inserted?: number; updated?: number; deleted?: number; unchanged?: number }
		| undefined;
	const changedRows =
		Number(applicationChanges?.inserted || 0) +
		Number(applicationChanges?.updated || 0) +
		Number(applicationChanges?.deleted || 0);
	console.log("SQLite mirror completed", {
		category,
		status: mirrorResult.status,
		mirror_ms: mirrorResult.mirror_ms,
		changes: applicationChanges ?? null,
		estimated_rows_written: result.estimated_rows_written ?? null,
	});
	if (category !== "repair" && changedRows > 500) {
		console.warn("SQLite routine differential mirror changed an unexpectedly large row set", {
			category,
			changed_rows: changedRows,
			source_hash: result.source_hash,
		});
	}
	return mirrorResult;
}

async function mirrorFromGoogle(
	env: SccEnv,
	category: SccMirrorCategory,
	lockedSnapshot = false,
): Promise<Record<string, unknown>> {
	try {
		const snapshot = lockedSnapshot
			? await getSqliteBackfillSnapshot(env)
			: await getSqliteMirrorSnapshot(env);
		return await mirrorSnapshot(env, category, snapshot);
	} catch (error) {
		await recordMirrorDegradation(env, category, error);
		throw error;
	}
}

export async function handleSqliteMirrorNotification(
	request: Request,
	_env: SccEnv,
): Promise<Response> {
	if (request.method !== "POST") return new Response("Not found", { status: 404 });
	return Response.json(
		{
			ok: false,
			code: "LEGACY_ROUTINE_MIRROR_DISABLED",
			canonical_ingestion_owner: "collector/read bridge -> canonical collector ingestion",
		},
		{ status: 410 },
	);
}

function snapshotGoogleCounts(snapshot: Record<string, any>) {
	const data = snapshot.data ?? {};
	const rows = (key: string) => (Array.isArray(data[key]) ? data[key] : []);
	return {
		courses: rows("courses").length + rows("lms_courses").length,
		source_targets: rows("source_targets").length,
		course_sources: rows("course_sources").length,
		source_context: rows("source_context").length,
		work_items: rows("work_items").length,
		active_work_items: rows("work_items").filter(
			(row: any) => String(row.canonical_status || "").toUpperCase() !== "ARCHIVED",
		).length,
		work_evidence: rows("work_evidence").length,
		active_work_evidence: rows("work_evidence").filter((row: any) =>
			[true, 1, "true", "TRUE", "1"].includes(row.active),
		).length,
		manual_state: rows("manual_state").length,
		manual_notes: rows("source_context").filter(
			(row: any) => String(row.manual_note || "") !== "",
		).length,
		legacy_manual_done: rows("manual_done").length,
		reconciliation: rows("reconciliation").length,
		open_reconciliation: rows("reconciliation").filter(
			(row: any) => String(row.status || "").toUpperCase() === "OPEN",
		).length,
		resolved_reconciliation: rows("reconciliation").filter(
			(row: any) => String(row.status || "").toUpperCase() === "RESOLVED",
		).length,
		source_health:
			rows("source_health").length +
			(rows("course_sources").some(
				(row: any) => String(row.source_type || "").toUpperCase() === "BLACKBOARD_ICS",
			)
				? 1
				: 0),
	};
}

export function sqliteSnapshotsMatch(
	left: Record<string, unknown>,
	right: Record<string, unknown>,
): boolean {
	return (
		typeof left.source_hash === "string" &&
		left.source_hash.length === 64 &&
		left.source_hash === right.source_hash
	);
}

function timingDistribution(values: number[]) {
	const sorted = [...values].sort((left, right) => left - right);
	const percentile = (fraction: number) => sorted[Math.ceil(fraction * sorted.length) - 1] ?? 0;
	const middle = Math.floor(sorted.length / 2);
	const median =
		sorted.length % 2
			? sorted[middle]
			: ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
	const round = (value: number) => Math.round(value * 1000) / 1000;
	return {
		median: round(median),
		p75: round(percentile(0.75)),
		p95: round(percentile(0.95)),
		min: round(sorted[0] ?? 0),
		max: round(sorted[sorted.length - 1] ?? 0),
	};
}

async function benchmarkSqlitePhase2(stub: DurableObjectStub, samples: number) {
	if (!Number.isInteger(samples) || samples < 5 || samples > 100)
		throw new Error("Benchmark samples must be 5 through 100");
	const roundTrips: number[] = [];
	let storageResult: Record<string, unknown> | null = null;
	for (let index = 0; index < samples; index++) {
		const startedAt = performance.now();
		const response = await stub.fetch("https://scc-sqlite.internal/phase2/benchmark", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: '{"samples":1}',
		});
		storageResult = await response.json<Record<string, unknown>>();
		if (!response.ok) throw new Error("Durable Object benchmark failed");
		roundTrips.push(performance.now() - startedAt);
	}
	return {
		n: samples,
		worker_to_durable_object_round_trip_ms: timingDistribution(roundTrips),
		storage_sample: storageResult,
		measurement:
			"remote Worker-to-Durable-Object operation; excludes client network, MCP, Schoology, and Apps Script",
	};
}

export async function handleSqlitePhase2(request: Request, env: SccEnv): Promise<Response> {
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
	if (request.method !== "POST" && request.method !== "GET")
		return new Response("Not found", { status: 404 });
	const url = new URL(request.url);
	const action = url.searchParams.get("action") || "status";
	const stub = env.SCC_SQLITE.getByName("authoritative-google-backfill-v1");
	try {
		if (action === "status") return stub.fetch("https://scc-sqlite.internal/phase2/status");
		if (action === "mirror-status")
			return stub.fetch("https://scc-sqlite.internal/phase3/status");
		if (action === "repair") return Response.json(await mirrorFromGoogle(env, "repair", true));
		if (action === "benchmark") {
			const samples = Number(url.searchParams.get("samples") || 25);
			return Response.json(await benchmarkSqlitePhase2(stub, samples));
		}
		if (action === "backfill") {
			for (let attempt = 1; attempt <= 3; attempt++) {
				const snapshot = await getSqliteBackfillSnapshot(env);
				const backfillResponse = await stub.fetch(
					"https://scc-sqlite.internal/phase2/backfill",
					{
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(snapshot),
					},
				);
				const backfill = await backfillResponse.json<Record<string, any>>();
				if (!backfillResponse.ok || backfill.ok !== true) {
					return Response.json(
						{
							ok: false,
							error: String(backfill.error || "SQLite backfill parity failed"),
							mismatches: backfill.mismatches ?? [],
						},
						{ status: 500 },
					);
				}
				const confirmation = await getSqliteBackfillSnapshot(env);
				if (!sqliteSnapshotsMatch(snapshot, confirmation)) {
					if (attempt < 3) continue;
					throw new Error(
						"Google source changed after backfill; no current parity claim can be made",
					);
				}
				const validateResponse = await stub.fetch(
					"https://scc-sqlite.internal/phase2/validate",
					{
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify(confirmation),
					},
				);
				const validation = await validateResponse.json<Record<string, any>>();
				if (!validateResponse.ok || validation.ok !== true)
					throw new Error(String(validation.error || "SQLite validation failed"));
				return Response.json({
					ok: true,
					attempt,
					consistency: "DOUBLE_READ_MATCH_AND_POST_BACKFILL_HASH_MATCH",
					google_counts: snapshotGoogleCounts(snapshot),
					sqlite: validation,
				});
			}
		}
		return new Response("Not found", { status: 404 });
	} catch (error) {
		return Response.json({ ok: false, error: safeErrorMessage(error) }, { status: 500 });
	}
}

export async function runAppsScriptMutation(
	env: SccEnv,
	operation:
		| "mark_done"
		| "unmark_done"
		| "set_manual_note"
		| "import_course_plan"
		| "set_work_status"
		| "resolve_blackboard_due_conflict"
		| "sync_ics"
		| "record_ics_health",
	body: unknown,
	workerStartedAtMs = Date.now(),
	scheduleMirror?: (promise: Promise<void>) => void,
): Promise<Record<string, unknown>> {
	const deferMirror =
		Boolean(scheduleMirror) &&
		readAuthorityMode(env.SCC_READ_AUTHORITY_MODE) !== "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK";
	const appsScriptStartedAtMs = Date.now();
	const response = await signedAppsScriptRequest(env, operation, {
		method: "POST",
		body,
		to: deferMirror ? "deferred_sqlite_mirror" : "",
	});
	const appsScriptRoundTrip = Date.now() - appsScriptStartedAtMs;
	if (!response.result || typeof response.result !== "object" || Array.isArray(response.result)) {
		throw new Error("Apps Script mutation response was malformed");
	}
	const { timing_ms: appsScriptBackend, ...saved } = response.result as Record<string, unknown>;
	const category = mirrorCategoryForOperation(operation);
	let mirror: Record<string, unknown>;
	if (deferMirror && scheduleMirror) {
		const mirrorJob = mirrorFromGoogle(env, category)
			.then((result) => {
				console.log("Deferred Google-authoritative mutation mirror completed", {
					category,
					status: result.status,
					mirror_ms: result.mirror_ms,
				});
			})
			.catch(() => {
				console.error("Deferred Google-authoritative mutation SQLite mirror failed", {
					category,
				});
			});
		scheduleMirror(mirrorJob);
		mirror = {
			status: "QUEUED",
			in_sync: null,
			category,
		};
	} else {
		try {
			mirror = await mirrorSnapshot(env, category, response.mirror_snapshot);
		} catch (error) {
			await recordMirrorDegradation(env, category, error);
			mirror = {
				status: "DEGRADED",
				in_sync: false,
				category,
				error: safeErrorMessage(error),
			};
			console.error("Google-authoritative mutation SQLite mirror failed", { category });
		}
	}
	const workerTotal = Date.now() - workerStartedAtMs;
	console.log("Google-authoritative mutation completed", {
		category,
		apps_script_round_trip_ms: appsScriptRoundTrip,
		sqlite_mirror_ms: mirror.mirror_ms ?? null,
		worker_total_ms: workerTotal,
		mirror_status: mirror.status,
	});
	return {
		...saved,
		mirror,
		timing_ms: {
			worker_total: workerTotal,
			apps_script_round_trip: appsScriptRoundTrip,
			sqlite_mirror: mirror.mirror_ms ?? null,
			apps_script_backend:
				appsScriptBackend &&
				typeof appsScriptBackend === "object" &&
				!Array.isArray(appsScriptBackend)
					? appsScriptBackend
					: null,
		},
	};
}

export function writeAuthorityMode(value: unknown): SccWriteAuthorityMode {
	return value === "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX"
		? "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX"
		: "GOOGLE_PRIMARY";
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
	if (writeAuthorityMode(env.SCC_WRITE_AUTHORITY_MODE) === "GOOGLE_PRIMARY")
		return runAppsScriptMutation(env, operation, input, workerStartedAtMs, scheduleMirror);
	const mutationId =
		typeof input.mutation_id === "string" && input.mutation_id
			? input.mutation_id
			: crypto.randomUUID();
	const sqliteInput = { ...input };
	delete sqliteInput.mutation_id;
	const started = performance.now();
	const response = await postSqlitePhase6(env, "/phase6/mutate", {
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

function parseRefreshSeconds(refreshMode: unknown): number {
	const value = String(refreshMode || "").toUpperCase();
	const hours = /^PT(\d+(?:\.\d+)?)H$/.exec(value);
	if (hours) return Math.max(60, Number(hours[1]) * 3600);
	const minutes = /^PT(\d+(?:\.\d+)?)M$/.exec(value);
	if (minutes) return Math.max(60, Number(minutes[1]) * 60);
	const days = /^P(\d+(?:\.\d+)?)D$/.exec(value);
	if (days) return Math.max(60, Number(days[1]) * 86400);
	return ICS_DEFAULT_TTL_SECONDS;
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
	return {
		status: run.results.length ? (run.ok ? "OK" : "ERROR") : "SKIPPED_TTL_OR_NO_SOURCE",
		...run,
		timing_ms: { worker_total: Date.now() - startedAt },
	};
}

async function getAppsScriptContext(
	env: SccEnv,
	from: string,
	to: string,
): Promise<AppsScriptContextResult> {
	const response = await signedAppsScriptRequest(env, "context", { from, to });
	if (
		!response.context ||
		typeof response.context !== "object" ||
		Array.isArray(response.context)
	) {
		throw new Error("Apps Script context response was malformed");
	}
	const malformed = [];
	if (!Array.isArray(response.context.source_context)) malformed.push("source_context");
	if (
		response.context.source_health !== undefined &&
		!Array.isArray(response.context.source_health)
	) {
		malformed.push("source_health");
	}
	if (!Array.isArray(response.context.manual_done)) malformed.push("manual_done");
	if (
		response.context.configured_courses !== undefined &&
		!Array.isArray(response.context.configured_courses)
	)
		malformed.push("configured_courses");
	if (
		response.context.college !== undefined &&
		(!response.context.college ||
			typeof response.context.college !== "object" ||
			Array.isArray(response.context.college))
	)
		malformed.push("college");
	return {
		context: {
			...response.context,
			source_context: Array.isArray(response.context.source_context)
				? response.context.source_context
				: [],
			source_health: Array.isArray(response.context.source_health)
				? response.context.source_health
				: [],
			source_system:
				response.context.source_system &&
				typeof response.context.source_system === "object" &&
				!Array.isArray(response.context.source_system)
					? response.context.source_system
					: {},
			manual_done: Array.isArray(response.context.manual_done)
				? response.context.manual_done
				: [],
			configured_courses: Array.isArray(response.context.configured_courses)
				? response.context.configured_courses
				: undefined,
			college:
				response.context.college &&
				typeof response.context.college === "object" &&
				!Array.isArray(response.context.college)
					? response.context.college
					: { courses: [], sources: [], work_items: [], reconciliation: [] },
		} as AppsScriptContext,
		validationError: malformed.length
			? `Apps Script context ${malformed.join(" and ")} array was malformed`
			: null,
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

async function getConfiguredCourses(env: SccEnv): Promise<ConfiguredCoursesResult> {
	const response = await signedAppsScriptRequest(env, "courses");
	const courses = normalizeConfiguredCourses(response.courses);
	if (!courses.length) throw new Error("Apps Script returned no configured courses");
	return {
		courses,
		timing:
			response.timing_ms &&
			typeof response.timing_ms === "object" &&
			!Array.isArray(response.timing_ms)
				? response.timing_ms
				: null,
	};
}

export function readAuthorityMode(value: unknown): SccReadAuthorityMode {
	if (value === "SHADOW") return "SHADOW";
	if (value === "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK")
		return "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK";
	return "GOOGLE_PRIMARY";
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
): Promise<{ context: AppsScriptContext; generation: string; roundTripMs: number }> {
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
	};
	try {
		result = await response.json();
	} catch {
		throw new SqliteReadIneligibleError("SQLITE_MALFORMED_RESPONSE");
	}
	const snapshot = result.snapshot;
	if (!snapshot || typeof snapshot !== "object")
		throw new SqliteReadIneligibleError("SQLITE_MALFORMED_SNAPSHOT");
	if (!/^[a-f0-9]{64}$/i.test(String(snapshot.hash || "")))
		throw new SqliteReadIneligibleError("SQLITE_MALFORMED_SNAPSHOT");
	if (snapshot.in_sync !== true) throw new SqliteReadIneligibleError("SQLITE_MIRROR_NOT_IN_SYNC");
	if (!new Set(["COMPLETED", "DUPLICATE_NOOP"]).has(String(snapshot.last_attempt_status || "")))
		throw new SqliteReadIneligibleError("SQLITE_MIRROR_UNHEALTHY");
	const generation = String(snapshot.generation || snapshot.captured_at || "");
	const minimumGeneration = String(env.SCC_SQLITE_CUTOVER_MIN_GENERATION || "");
	const generationMs = Date.parse(generation);
	const minimumGenerationMs = Date.parse(minimumGeneration);
	if (
		!minimumGeneration ||
		!Number.isFinite(generationMs) ||
		!Number.isFinite(minimumGenerationMs) ||
		generationMs < minimumGenerationMs
	) {
		throw new SqliteReadIneligibleError("SQLITE_GENERATION_NOT_CERTIFIED");
	}
	return {
		context: normalizeSqlitePrimaryContext(result.context, { from, to, today }),
		generation,
		roundTripMs: Date.now() - started,
	};
}

export async function getSqliteIntegrity(env: Pick<SccEnv, "SCC_SQLITE">, courseId = "") {
	const response = await sqliteStub(env).fetch("https://scc-sqlite.internal/phase4/integrity");
	if (!response.ok) throw new Error("SQLite integrity audit failed");
	const result = await response.json<unknown>();
	if (!result || typeof result !== "object" || Array.isArray(result))
		throw new Error("SQLite integrity audit was malformed");
	return courseId ? { ...result, course_id: courseId } : result;
}

async function getGoogleStorageContext(
	env: SccEnv,
	from: string,
	to: string,
	authority: "GOOGLE" | "GOOGLE_FALLBACK",
	fallbackReason: string | null,
	sqliteRoundTripMs: number | null,
): Promise<StorageContextBranch> {
	const started = Date.now();
	try {
		const result = await getAppsScriptContext(env, from, to);
		return {
			context: result.context,
			error: result.validationError,
			roundTripMs: Date.now() - started,
			authority,
			fallbackReason,
			sqliteGeneration: null,
			sqliteRoundTripMs,
		};
	} catch (error) {
		return {
			context: null,
			error: safeErrorMessage(error),
			roundTripMs: Date.now() - started,
			authority,
			fallbackReason,
			sqliteGeneration: null,
			sqliteRoundTripMs,
		};
	}
}

export async function getProductionContext(
	env: SccEnv,
	from?: string,
	to?: string,
	scheduleShadow?: (promise: Promise<void>) => void,
) {
	const started = Date.now();
	const authorityMode = readAuthorityMode(env.SCC_READ_AUTHORITY_MODE);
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
	const appsScriptPromise: Promise<StorageContextBranch> =
		authorityMode === "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK"
			? (async () => {
					const sqliteStarted = Date.now();
					try {
						const sqlite = await getSqlitePrimaryContext(
							env,
							requestedFrom,
							requestedTo,
							today,
						);
						return {
							context: sqlite.context,
							error: null,
							roundTripMs: sqlite.roundTripMs,
							authority: "SQLITE" as const,
							fallbackReason: null,
							sqliteGeneration: sqlite.generation,
							sqliteRoundTripMs: sqlite.roundTripMs,
						};
					} catch (error) {
						return getGoogleStorageContext(
							env,
							requestedFrom,
							requestedTo,
							"GOOGLE_FALLBACK",
							sqliteContextFallbackReason(error),
							Date.now() - sqliteStarted,
						);
					}
				})()
			: getGoogleStorageContext(env, requestedFrom, requestedTo, "GOOGLE", null, null);
	const shadowEnabled = authorityMode === "SHADOW" || env.SCC_PHASE4_SHADOW === "true";
	const googleShadowSnapshotPromise =
		shadowEnabled && authorityMode !== "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK"
			? getSqliteMirrorSnapshot(env).catch((error) => ({
					shadow_error: safeErrorMessage(error),
				}))
			: null;
	const coursesPromise = (async () => {
		const appsScript = await appsScriptPromise;
		if (appsScript.context?.configured_courses) {
			try {
				const courses = normalizeConfiguredCourses(appsScript.context.configured_courses);
				if (!courses.length) throw new Error("Apps Script returned no configured courses");
				return {
					courses,
					backendTiming: {
						courses_read:
							typeof appsScript.context.timing_ms?.configured_courses_read ===
							"number"
								? appsScript.context.timing_ms.configured_courses_read
								: 0,
					},
					error: null,
					roundTripMs: 0,
					source: appsScript.authority === "SQLITE" ? "sqlite" : "context",
				};
			} catch {
				// Compatibility fallback for malformed or partially deployed context responses.
			}
		}
		if (appsScript.authority === "GOOGLE_FALLBACK") {
			return {
				courses: FALLBACK_COURSES,
				backendTiming: null,
				error:
					appsScript.error ||
					"Google fallback context did not include valid configured courses",
				roundTripMs: 0,
				source: "fallback",
			};
		}
		const branchStarted = Date.now();
		try {
			const result = await getConfiguredCourses(env);
			return {
				courses: result.courses,
				backendTiming: result.timing,
				error: null,
				roundTripMs: Date.now() - branchStarted,
				source: "separate_request",
			};
		} catch (error) {
			return {
				courses: FALLBACK_COURSES,
				backendTiming: null,
				error: safeErrorMessage(error),
				roundTripMs: Date.now() - branchStarted,
				source: "fallback",
			};
		}
	})();
	const schoologyPromise = appsScriptPromise.then((storage) => ({
		context: storage.context?.schoology ?? {
			window: { today, from: requestedFrom, to: requestedTo },
			event_window: { from: requestedFrom, to: requestedTo },
			courses: [],
			timing_ms: { branch_total: 0, source: "SQLITE_COLLECTOR_CACHE" },
		},
		error: null,
		speculativeReused: false,
	}));
	const [appsScript, coursesResult, schoology] = await Promise.all([
		appsScriptPromise,
		coursesPromise,
		schoologyPromise,
	]);
	if (
		authorityMode === "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK" &&
		appsScript.authority === "GOOGLE_FALLBACK" &&
		!appsScript.context
	) {
		console.error("Phase 5 get_context authorities unavailable", {
			mode: authorityMode,
			fallback_reason: appsScript.fallbackReason,
			sqlite_ms: appsScript.sqliteRoundTripMs,
			google_ms: appsScript.roundTripMs,
		});
		throw new Error("SCC context authorities are temporarily unavailable");
	}
	const mergeStarted = Date.now();
	const upstreamErrors: Record<string, string> = {};
	if (appsScript.error) upstreamErrors.apps_script = appsScript.error;
	if (coursesResult.error) upstreamErrors.course_config = coursesResult.error;
	if (schoology.error) upstreamErrors.schoology = schoology.error;
	const cachedSourceContext = normalizeArray(appsScript.context?.source_context);
	const cachedSourceHealth = normalizeArray(appsScript.context?.source_health);
	const enabledSections = new Set(coursesResult.courses.map((course) => course.sectionId));
	const sourceContext = coursesResult.error
		? cachedSourceContext
		: cachedSourceContext.filter(
				(row) =>
					row &&
					typeof row === "object" &&
					!Array.isArray(row) &&
					enabledSections.has(primitiveId((row as Record<string, unknown>).section_id)),
			);
	const sourceHealth = coursesResult.error
		? cachedSourceHealth
		: cachedSourceHealth.filter(
				(row) =>
					row &&
					typeof row === "object" &&
					!Array.isArray(row) &&
					enabledSections.has(primitiveId((row as Record<string, unknown>).section_id)),
			);

	const result = {
		target: {
			today,
			requested_range: { from: requestedFrom, to: requestedTo },
		},
		semantics: CONTEXT_SEMANTICS,
		schoology: schoology.context,
		source_context: sourceContext,
		source_health: sourceHealth,
		source_system: appsScript.context?.source_system ?? {},
		manual_done: normalizeArray(appsScript.context?.manual_done),
		college: appsScript.context?.college ?? {
			courses: [],
			sources: [],
			work_items: [],
			reconciliation: [],
		},
		upstream_errors: upstreamErrors,
		timing_ms: {
			apps_script_round_trip: appsScript.roundTripMs,
			apps_script_backend: appsScript.context?.timing_ms ?? null,
			course_config_round_trip: coursesResult.roundTripMs,
			course_config_backend: coursesResult.backendTiming,
			course_config_source: coursesResult.source,
			schoology_speculative_reused: schoology.speculativeReused,
			worker_merge_filter: 0,
			worker_serialization: 0,
			total_worker: Date.now() - started,
		},
	};
	result.timing_ms.worker_merge_filter = Date.now() - mergeStarted;
	result.timing_ms.total_worker = Date.now() - started;
	console.log("Phase 5 get_context authority", {
		mode: authorityMode,
		authority: appsScript.authority,
		fallback_reason: appsScript.fallbackReason,
		sqlite_generation: appsScript.sqliteGeneration,
		sqlite_ms: appsScript.sqliteRoundTripMs,
		google_ms: appsScript.authority === "SQLITE" ? null : appsScript.roundTripMs,
		total_worker_ms: Date.now() - started,
	});
	if (
		shadowEnabled &&
		authorityMode !== "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK" &&
		appsScript.context
	) {
		const googleShadowContext = {
			target: result.target,
			source_context: result.source_context,
			source_health: result.source_health,
			source_system: result.source_system,
			manual_done: result.manual_done,
			configured_courses: appsScript.context.configured_courses ?? [],
			configured_courses_error: appsScript.context.configured_courses_error ?? "",
			college: result.college,
		};
		const shadow = (async () => {
			try {
				const response = await sqliteStub(env).fetch(
					"https://scc-sqlite.internal/phase4/context",
					{
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ from: requestedFrom, to: requestedTo, today }),
					},
				);
				if (!response.ok) throw new Error("SQLite Phase 4 context construction failed");
				const sqlite = (await response.json()) as {
					context: Record<string, unknown>;
					snapshot: ShadowSnapshot;
					timing_ms: { total_sqlite_shadow?: number };
				};
				const googleSnapshot = await googleShadowSnapshotPromise;
				if (googleSnapshot && "shadow_error" in googleSnapshot) {
					throw new Error(String(googleSnapshot.shadow_error));
				}
				const comparison = compareShadowContexts(googleShadowContext, sqlite.context, {
					google_snapshot: googleSnapshot
						? {
								hash: String(googleSnapshot.source_hash || ""),
								captured_at: String(googleSnapshot.captured_at || ""),
								generation: String(googleSnapshot.captured_at || ""),
							}
						: {},
					sqlite_snapshot: sqlite.snapshot,
					sqlite_context_duration_ms: Number(sqlite.timing_ms?.total_sqlite_shadow || 0),
				});
				console.log("Phase 4 SQLite get_context shadow", {
					status: comparison.status,
					...comparison.diagnostic,
				});
			} catch (error) {
				console.error("Phase 4 SQLite get_context shadow failed", {
					error: safeErrorMessage(error),
				});
			}
		})();
		if (scheduleShadow) scheduleShadow(shadow);
		else void shadow;
	}
	return result;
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

function renderAuthorizationForm(parameters: URLSearchParams): Response {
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
		`<!doctype html><html><head><meta charset="utf-8"><title>SCC Lite sign in</title></head><body><main><h1>SCC Lite</h1><p>Authorize ChatGPT to read your school context and update your completion overlay.</p><form method="post" action="/oauth/authorize">${hidden}<label>Sign-in secret <input type="password" name="login_secret" autocomplete="current-password" required></label><button type="submit">Authorize</button></form></main></body></html>`,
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

async function handleAuthorize(request: Request, env: SccEnv): Promise<Response> {
	const url = new URL(request.url);
	const parameters =
		request.method === "POST" ? new URLSearchParams(await request.text()) : url.searchParams;
	const error = validateAuthorizeParameters(parameters, resourceUrl(request, env));
	if (error) return badOAuthRequest(error);
	if (request.method === "GET") return renderAuthorizationForm(parameters);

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

const toolAuthRead = {
	_meta: { securitySchemes: [{ type: "oauth2", scopes: [READ_SCOPE] }] },
};

const toolAuthWrite = {
	_meta: { securitySchemes: [{ type: "oauth2", scopes: [WRITE_SCOPE] }] },
};

function createServer(
	env: SccEnv,
	principal: SccPrincipal,
	scheduleMirror?: (promise: Promise<void>) => void,
) {
	const server = new McpServer({ name: "SCC Lite MCP", version: "2.0.0" });

	server.registerTool(
		SCC_TOOL_NAMES.GET_CONTEXT,
		{
			description: GET_CONTEXT_TOOL_DESCRIPTION,
			inputSchema: z.object({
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
		async ({ from, to }) => {
			if (!hasScope(principal, READ_SCOPE))
				return {
					content: [{ type: "text", text: "SCC Lite read permission is missing." }],
					isError: true,
				};
			try {
				const context = await getProductionContext(env, from, to, scheduleMirror);
				const serializationStarted = Date.now();
				JSON.stringify(context);
				const serializationMs = Date.now() - serializationStarted;
				context.timing_ms.worker_serialization = serializationMs;
				context.timing_ms.total_worker += serializationMs;
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(context),
						},
					],
				};
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite context failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		SCC_TOOL_NAMES.MARK_DONE,
		{
			description:
				"Mark one explicitly identified school item complete in the authenticated ManualDone overlay. Use only after the user says they finished it. For a Schoology assignment, pass its exact item_key from get_context. For a task found only in source_context, omit item_key and pass source_task using the row's exact section_id, a concise task-specific title interpreted from the teacher text, and the ISO due_date when the teacher gives one. Do not use an entire source row as the title because one row may contain multiple tasks. This never writes to Schoology and cannot erase a real Schoology submission.",
			inputSchema: z
				.object({
					mutation_id: z.string().min(8).max(160).optional(),
					expected_version: z.number().int().nonnegative().optional(),
					item_key: z
						.string()
						.min(1)
						.max(240)
						.optional()
						.describe(
							"For a Schoology item, the exact item_key returned by get_context.",
						),
					source_task: z
						.object({
							section_id: z
								.string()
								.min(1)
								.max(80)
								.describe("The exact section_id on the source_context row."),
							title: z
								.string()
								.min(1)
								.max(500)
								.describe(
									"Only the individual task title interpreted from the teacher text, without other tasks or due-date wording.",
								),
							due_date: z
								.string()
								.regex(/^\d{4}-\d{2}-\d{2}$/)
								.optional()
								.describe(
									"The task's YYYY-MM-DD due date when the teacher text gives one.",
								),
						})
						.optional()
						.describe(
							"Use only when the task exists in source_context but has no Schoology item_key.",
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
				return {
					content: [{ type: "text", text: "SCC Lite write permission is missing." }],
					isError: true,
				};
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
				return { content: [{ type: "text", text: JSON.stringify(result) }] };
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite mark_done failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		SCC_TOOL_NAMES.UNMARK_DONE,
		{
			description:
				"Remove an SCC Lite manual completion overlay by setting ManualDone false. Use only when the user explicitly says the item should no longer be treated as manually complete. This does not undo a Schoology submission.",
			inputSchema: z.object({
				mutation_id: z.string().min(8).max(160).optional(),
				expected_version: z.number().int().nonnegative().optional(),
				restore_marked_at: z.string().datetime().optional(),
				item_key: z
					.string()
					.min(1)
					.max(240)
					.describe("The exact item_key returned by get_context."),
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
				return {
					content: [{ type: "text", text: "SCC Lite write permission is missing." }],
					isError: true,
				};
			try {
				const result = await runAuthoritativeManualMutation(
					env,
					"unmark_done",
					input,
					principal.sub,
					Date.now(),
					scheduleMirror,
				);
				return { content: [{ type: "text", text: JSON.stringify(result) }] };
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite unmark_done failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		SCC_TOOL_NAMES.SET_MANUAL_NOTE,
		{
			description: SET_MANUAL_NOTE_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mutation_id: z.string().min(8).max(160).optional(),
				expected_version: z.number().int().nonnegative().optional(),
				source_ref: z
					.string()
					.min(1)
					.max(200)
					.regex(/^SCCSRC1\|(HOME|SCHOOL)\|[^|]+\|\d{4}-\d{2}-\d{2}$/)
					.describe("The exact source_ref returned on the intended get_context row."),
				note: z
					.string()
					.trim()
					.min(1)
					.max(1000)
					.describe("A short natural-language fact to preserve on that source row."),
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
				return {
					content: [{ type: "text", text: "SCC Lite write permission is missing." }],
					isError: true,
				};
			try {
				const result = await runAuthoritativeManualMutation(
					env,
					"set_manual_note",
					input,
					principal.sub,
					Date.now(),
					scheduleMirror,
				);
				return { content: [{ type: "text", text: JSON.stringify(result) }] };
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite set_manual_note failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		SCC_TOOL_NAMES.IMPORT_COURSE_PLAN,
		{
			description: IMPORT_COURSE_PLAN_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mode: z.enum(["preview", "commit"]),
				preview_token: z.string().max(160).optional(),
				mutation_id: z.string().min(8).max(160).optional(),
				expected_version: z.number().int().nonnegative().optional(),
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
				return {
					content: [{ type: "text", text: "SCC Lite write permission is missing." }],
					isError: true,
				};
			try {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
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
							),
						},
					],
				};
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite import_course_plan failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		SCC_TOOL_NAMES.SET_WORK_STATUS,
		{
			description: SET_WORK_STATUS_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mutation_id: z.string().min(8).max(160).optional(),
				expected_version: z.number().int().nonnegative().optional(),
				work_id: z.string().min(1).max(240),
				status: z.enum(["DONE", "NOT_DONE"]),
				due_override_at: z.string().max(40).nullable().optional(),
				requirement_override: z
					.enum(["REQUIRED", "OPTIONAL", "CONDITIONAL", "CATCH_UP"])
					.nullable()
					.optional(),
				title_override: z.string().max(500).nullable().optional(),
				manual_note_append: z.string().max(1000).optional(),
				updated_by: z.string().max(120).optional(),
			}),
			annotations: {
				title: "Set College Work Status",
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
			...toolAuthWrite,
		},
		async (input) => {
			if (!hasScope(principal, WRITE_SCOPE))
				return {
					content: [{ type: "text", text: "SCC Lite write permission is missing." }],
					isError: true,
				};
			try {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								await runAuthoritativeManualMutation(
									env,
									"set_work_status",
									input,
									principal.sub,
									Date.now(),
									scheduleMirror,
								),
							),
						},
					],
				};
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite set_work_status failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		SCC_TOOL_NAMES.RESOLVE_BLACKBOARD_DUE_CONFLICT,
		{
			description: RESOLVE_BLACKBOARD_DUE_CONFLICT_TOOL_DESCRIPTION,
			inputSchema: z.object({
				mutation_id: z.string().min(8).max(160).optional(),
				expected_version: z.number().int().nonnegative().optional(),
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
				return {
					content: [{ type: "text", text: "SCC Lite write permission is missing." }],
					isError: true,
				};
			try {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								await runAuthoritativeManualMutation(
									env,
									"resolve_blackboard_due_conflict",
									input,
									principal.sub,
									Date.now(),
									scheduleMirror,
								),
							),
						},
					],
				};
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite resolve_blackboard_due_conflict failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		SCC_TOOL_NAMES.CHECK_INTEGRITY,
		{
			description: CHECK_INTEGRITY_TOOL_DESCRIPTION,
			inputSchema: z.object({ course_id: z.string().max(180).optional() }),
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
				return {
					content: [{ type: "text", text: "SCC Lite read permission is missing." }],
					isError: true,
				};
			try {
				const integrity = await getSqliteIntegrity(env, course_id || "");
				return { content: [{ type: "text", text: JSON.stringify(integrity) }] };
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite check_integrity failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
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
				return {
					content: [{ type: "text", text: "SCC Lite write permission is missing." }],
					isError: true,
				};
			try {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(await refreshBlackboardIcs(env, force)),
						},
					],
				};
			} catch (error) {
				return {
					content: [
						{
							type: "text",
							text: `SCC Lite refresh_blackboard_ics failed: ${safeErrorMessage(error)}`,
						},
					],
					isError: true,
				};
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

function refreshSeconds(source: Record<string, unknown>, fallback: number): number {
	if (!String(source.refresh_mode || "").trim()) return fallback;
	const configured = parseRefreshSeconds(source.refresh_mode);
	return Number.isFinite(configured) ? configured : fallback;
}

function googleSourceType(value: unknown): "DOC" | "SHEET" | null {
	const normalized = String(value || "")
		.trim()
		.toUpperCase();
	if (normalized === "DOC" || normalized === "GOOGLE_DOC") return "DOC";
	if (normalized === "SHEET" || normalized === "GOOGLE_SHEET") return "SHEET";
	return null;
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
	const health = configuration.health.find((row) => String(row.source_id || "") === sourceId);
	return {
		last_attempt_at: state ? String(state.last_observed_at || "") || null : null,
		last_success_at: state ? String(state.last_complete_at || "") || null : null,
		retry_after_at: String(state?.retry_after_at || health?.refresh_after_at || "") || null,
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
): Promise<{ ok: boolean; results: Array<Record<string, unknown>> }> {
	const configuration = await collectorConfiguration(env);
	const results: Array<Record<string, unknown>> = [];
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
	const now = new Date();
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
		const owner = String(source.owner || "").toUpperCase();
		const sourceType = String(source.source_type || "").toUpperCase();
		const workspaceType = googleSourceType(sourceType);
		const metadata = configurationJson(source.metadata_json);
		const prior = previousCollectorState(configuration, sourceId);
		if ((owner === "HOME" || owner === "SCHOOL") && workspaceType) {
			const provider: CollectorProvider =
				owner === "HOME" ? "HOME_GOOGLE" : "SCHOOL_GOOGLE_BRIDGE";
			if (!shouldRun(provider, sourceId, refreshSeconds(source, 3_600))) continue;
			const fileId = googleFileId(metadata.file_id || metadata.source_url);
			if (!fileId) continue;
			const sectionId = sourceSectionId(configuration, source, metadata);
			if (!sectionId) continue;
			let collected: CollectorResult;
			if (provider === "HOME_GOOGLE") {
				collected = await collectHomeGoogle({
					target: {
						source_id: sourceId,
						section_id: sectionId,
						file_id: fileId,
						source_type: workspaceType,
						...(workspaceType === "SHEET"
							? { sheet_range: String(metadata.sheet_range || "A:ZZ") }
							: {}),
					},
					grant_store: homeGrantStore(env),
					client_id: String(env.GOOGLE_OAUTH_CLIENT_ID || ""),
					client_secret: String(env.GOOGLE_OAUTH_CLIENT_SECRET || ""),
					token_encryption_key: String(env.GOOGLE_TOKEN_ENCRYPTION_KEY || ""),
					previous_fingerprint: prior.fingerprint,
					previous_item_count: prior.itemCount,
				});
			} else {
				collected = await collectSchoolGoogleBridge({
					bridge_url: env.SCHOOL_BRIDGE_URL,
					bridge_secret: env.SCHOOL_BRIDGE_SECRET,
					target: {
						source_id: sourceId,
						section_id: sectionId,
						file_id: fileId,
						source_type: workspaceType,
						...(workspaceType === "SHEET"
							? { sheet_range: String(metadata.sheet_range || "A:ZZ") }
							: {}),
					},
					previous_fingerprint: prior.fingerprint,
					previous_item_count: prior.itemCount,
				});
			}
			results.push({
				provider,
				source_id: sourceId,
				...(await ingestCollectorResult(env, collected)),
			});
		}
		if (sourceType === "BLACKBOARD_ICS" && env.COLLEGE_BLACKBOARD_ICS_URL) {
			if (
				!shouldRun(
					"BLACKBOARD_ICS",
					sourceId,
					refreshSeconds(source, ICS_DEFAULT_TTL_SECONDS),
				)
			)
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
			results.push({
				provider: "BLACKBOARD_ICS",
				source_id: sourceId,
				...(await ingestCollectorResult(env, collected)),
			});
		}
	}

	const schoologySourceId = "collector:schoology";
	if (shouldRun("SCHOOLOGY", schoologySourceId, 1_800)) {
		const schoologyCourses = configuration.courses
			.filter((course) => String(course.lms || "").toUpperCase() === "SCHOOLOGY")
			.map((course) => configurationJson(course.metadata_json))
			.map((metadata) => String(metadata.section_id || ""))
			.filter(Boolean);
		const prior = previousCollectorState(configuration, schoologySourceId);
		const today = dateInNewYork(now);
		const collected = await collectSchoology({
			source_id: schoologySourceId,
			scope_id: "all-active-sections",
			consumer_key: env.SCHOOLOGY_CONSUMER_KEY,
			consumer_secret: env.SCHOOLOGY_CONSUMER_SECRET,
			section_ids: schoologyCourses,
			events_from: addDays(today, -7),
			events_to: addDays(today, 30),
			previous_fingerprint: prior.fingerprint,
		});
		results.push({
			provider: "SCHOOLOGY",
			source_id: schoologySourceId,
			...(await ingestCollectorResult(env, collected)),
		});
	}
	return { ok: results.every((result) => result.ok === true), results };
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
	private readonly state: DurableObjectState;
	private readonly env: SccEnv;

	constructor(state: DurableObjectState, env: SccEnv) {
		this.state = state;
		this.env = env;
	}

	async fetch(request: Request): Promise<Response> {
		const path = new URL(request.url).pathname;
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
			await this.state.storage.delete(key);
			return Response.json(flow);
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
		await this.state.storage.put(key, Date.now());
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
) {
	// Preserve SCHOOL-first placement, then run the direct background collectors.
	try {
		await invokeSchoolBridgeRelay(env);
	} catch (error) {
		console.error("SCHOOL bridge refresh request failed", {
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
	if (writeAuthorityMode(env.SCC_WRITE_AUTHORITY_MODE) === "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX") {
		try {
			await drainGoogleManualOutbox(env, 4);
		} catch (error) {
			console.error("Phase 6 scheduled Google manual outbox drain failed", {
				error: safeErrorMessage(error),
			});
		}
	}
}

export default {
	async fetch(request: Request, env: SccEnv, ctx: ExecutionContext) {
		const path = new URL(request.url).pathname;
		if (path === "/collector/google/start")
			return handleHomeGoogleAuthorizationStart(request, env);
		if (path === "/collector/google/callback" && request.method === "GET")
			return handleHomeGoogleAuthorizationCallback(request, env);
		if (path === "/internal/write-budget") return handleWriteBudgetOperator(request, env);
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
				"SCHOOL_GOOGLE_BRIDGE",
				"BLACKBOARD_ICS",
			]);
			const requested = Array.isArray(body.providers)
				? new Set(body.providers.filter((provider) => allowed.has(provider)))
				: allowed;
			return Response.json(
				await runConfiguredCollectors(env, requested, body.force === true),
			);
		}
		if (path === "/internal/school-refresh") return handleSchoolBridgeRelay(request, env);
		if (path === "/internal/sqlite-mirror") return handleSqliteMirrorNotification(request, env);
		if (path === "/internal/sqlite-phase2") return handleSqlitePhase2(request, env);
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
