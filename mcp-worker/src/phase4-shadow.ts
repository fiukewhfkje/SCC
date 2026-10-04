import { planningDocumentExcerpts } from "./document-excerpts.ts";
import {
	createBlackboardScopeResolver,
	blackboardWorkScope,
	trustedBlackboardWorks,
	trustedBlackboardUids,
} from "./blackboard-scope.ts";
import { canonicalCompletionKey } from "./manual-done.ts";
import { planningCalendarDate } from "./planning-context.ts";
import {
	courseSourcePolicy,
	courseCoverage as evaluateCourseCoverage,
	planningSourceState,
	type CourseSourcePolicy,
} from "./course-source-policy.ts";
import type { SccSql } from "./scc-sqlite.ts";
import {
	emptySourceStructure,
	parseSourceDocumentStructureJson,
	parseSourceStructureJson,
} from "./source-structure.ts";
import {
	shouldAutomaticallySurfaceAssessment,
	type CoursePlanWorkType,
} from "./course-plan-import.ts";
import { mechanicalWorkTitleKey } from "./work-identity.ts";

type Json = Record<string, unknown>;
type SqlRow = Record<string, string | number | ArrayBuffer | null>;

export type ShadowSeverity = "CRITICAL" | "WARNING" | "BENIGN";
export type ShadowDomain =
	| "COURSES"
	| "SOURCES"
	| "SOURCE_CONTEXT"
	| "WORK_ITEMS"
	| "EVIDENCE"
	| "MANUAL_STATE"
	| "MANUAL_NOTES"
	| "LEGACY_MANUAL_DONE"
	| "RECONCILIATION"
	| "SOURCE_HEALTH"
	| "GET_CONTEXT_RESULT";

export type ShadowDiff = {
	domain: ShadowDomain;
	severity: ShadowSeverity;
	code: string;
	entity_id: string;
	work_id?: string;
	source_id?: string;
	field?: string;
	google?: unknown;
	sqlite?: unknown;
};

export type ShadowSnapshot = {
	hash?: string;
	captured_at?: string;
	generation?: string;
	in_sync?: boolean;
	last_attempt_status?: string;
};

export type ShadowComparison = {
	status: "PARITY" | "DIVERGED" | "MIRROR_NOT_CAUGHT_UP";
	parity: boolean;
	caught_up: boolean;
	diffs: ShadowDiff[];
	diagnostic: {
		compared_at: string;
		google_snapshot_hash: string;
		google_snapshot_generation: string;
		sqlite_mirror_hash: string;
		sqlite_mirror_generation: string;
		sqlite_mirror_in_sync: boolean | null;
		sqlite_mirror_last_attempt_status: string;
		caught_up: boolean;
		parity: boolean;
		critical_diff_count: number;
		warning_diff_count: number;
		benign_diff_count: number;
		affected_work_ids: string[];
		affected_source_ids: string[];
		diff_categories: ShadowDomain[];
		comparator_duration_ms: number;
		sqlite_context_duration_ms: number;
	};
};

export type SqliteContextResult = {
	context: Json;
	snapshot: ShadowSnapshot;
	read_metrics: {
		queries: number;
		rows_read: number | null;
		rows_written: number | null;
		rows_returned: number;
	};
	timing_ms: {
		sqlite_retrieval: number;
		normalization_assembly: number;
		evidence_selection: number;
		total_sqlite_shadow: number;
	};
};

export type SourceHealthSummary = {
	status: "HEALTHY" | "DEGRADED";
	warnings: Array<{
		course_name: string;
		section_id: string;
		status: string;
		warning_code: string;
		using_last_known_good: boolean;
		last_success_at: string | null;
		message: string;
	}>;
};

const SOURCE_PRECEDENCE = [
	"MANUAL_STATE",
	"BLACKBOARD_ICS",
	"COURSE_PLAN_PDF",
	"BLACKBOARD_REST",
	"WORK_ITEM",
];

function text(value: unknown): string {
	return value == null ? "" : String(value);
}

/** Keep relevant college instructions, not entire provider/source documents. */
function planningEvidenceExcerpt(value: unknown) {
	const literal = text(value);
	const parsed = json(literal);
	const facts = (parsed.provider_facts ?? parsed) as Json;
	const instruction = literal.trim().startsWith("{")
		? ["description", "instructions", "notes"]
				.map((key) => text(facts[key]))
				.filter(Boolean)
				.join("\n")
		: literal;
	return {
		source_text: instruction.slice(0, 2000),
		...(instruction.length > 2000 ? { source_text_truncated: true } : {}),
		source_text_excerpt: true,
	};
}

function truthy(value: unknown): boolean {
	return (
		value === true ||
		value === 1 ||
		["true", "1", "yes", "y", "enabled"].includes(text(value).toLowerCase())
	);
}

function json(value: unknown): Json {
	if (value && typeof value === "object" && !Array.isArray(value)) return value as Json;
	try {
		const parsed = JSON.parse(text(value) || "{}");
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

function healthEvidenceTime(row: Json): number {
	for (const value of [row.last_attempt_at, row.updated_at, row.last_success_at]) {
		const parsed = Date.parse(text(value));
		if (Number.isFinite(parsed)) return parsed;
	}
	return 0;
}

function healthySourceStatus(status: string): boolean {
	return ["FRESH", "HEALTHY", "OK", "UNCHANGED"].includes(status.toUpperCase());
}

/** Confirmed provider withdrawal is a read-time lifecycle, not completion or deletion.
 * Unknown/stale coverage and independent/manual authority always preserve the work.
 */
export function inactiveProviderWork(
	works: Json[],
	evidences: Json[],
	sources: Json[],
	healthRows: Json[],
	manuals: Json[],
	manualDone: Json[],
	now: Date,
) {
	const sourceById = new Map(sources.map((row) => [text(row.source_id), row]));
	const manualById = new Map(manuals.map((row) => [text(row.work_id), row]));
	const evidenceById = new Map<string, Json[]>();
	for (const evidence of evidences) {
		const id = text(evidence.work_id);
		evidenceById.set(id, [...(evidenceById.get(id) ?? []), evidence]);
	}
	const latestDone = new Map<string, Json>();
	for (const row of [...manualDone].sort((a, b) =>
		text(a.marked_at).localeCompare(text(b.marked_at)),
	))
		latestDone.set(canonicalCompletionKey(text(row.item_key)), row);
	const healthById = new Map<string, Json>();
	for (const health of [...healthRows].sort(
		(a, b) => healthEvidenceTime(a) - healthEvidenceTime(b),
	))
		healthById.set(text(health.source_id), health);
	return works.flatMap((work) => {
		if (text(work.canonical_status).toUpperCase() !== "ACTIVE") return [];
		const evidence = evidenceById.get(text(work.work_id)) ?? [];
		if (!evidence.length || evidence.some((row) => truthy(row.active))) return [];
		const manual = manualById.get(text(work.work_id));
		if (
			manual &&
			(manual.status === "NOT_DONE" ||
				["due_override_at", "requirement_override", "title_override", "manual_note"].some(
					(key) => text(manual[key]).trim(),
				))
		)
			return [];
		const keys = [
			`work:${text(work.work_id)}`,
			...evidence.map((row) => text(row.source_item_id)),
		];
		if (
			keys.some((key) => {
				const transition = latestDone.get(canonicalCompletionKey(key));
				return transition && !truthy(transition.done);
			})
		)
			return [];
		const sourceIds = [
			...new Set(
				[
					...evidence.map((row) => text(row.source_id)),
					text(work.primary_source_id),
				].filter(Boolean),
			),
		];
		if (
			!sourceIds.every((id) => {
				const source = sourceById.get(id),
					health = healthById.get(id);
				const success = Date.parse(text(health?.last_success_at));
				return (
					truthy(source?.active) &&
					health &&
					["SCHOOLOGY", "BLACKBOARD_ICS", "CANVAS"].includes(
						text(json(health.metadata_json).provider),
					) &&
					Number(health.ttl_seconds) > 0 &&
					Number.isFinite(success) &&
					success <= now.getTime() &&
					planningSourceState(health, now) === "HEALTHY" &&
					evidence
						.filter((row) => text(row.source_id) === id)
						.every((row) => {
							const observed = Date.parse(text(row.observed_at));
							return Number.isFinite(observed) && success >= observed;
						})
				);
			})
		)
			return [];
		return [
			{
				work_id: text(work.work_id),
				source_ids: sourceIds,
				canonical_status: "ACTIVE",
				reason: "NO_ACTIVE_PROVIDER_EVIDENCE",
				suppressed_from_planning: true,
			},
		];
	});
}

export function summarizeSourceHealth(
	sourceHealth: Json[],
	configuredCourses: Array<{
		course_name: string;
		section_id: string;
		source_policy?: CourseSourcePolicy;
	}>,
	now = new Date(),
): SourceHealthSummary {
	const warnings: SourceHealthSummary["warnings"] = [];
	for (const course of configuredCourses) {
		const candidates = sourceHealth
			.filter(
				(row) =>
					text(row.section_id) === course.section_id &&
					(course.source_policy?.teacher_document !== "OPTIONAL" ||
						row.health_role === "CURRENT_COLLECTOR"),
			)
			.sort((left, right) => {
				const collectorRank = (row: Json) =>
					text(row.health_role) === "CURRENT_COLLECTOR" ? 2 : row.provider ? 1 : 0;
				return (
					collectorRank(right) - collectorRank(left) ||
					healthEvidenceTime(right) - healthEvidenceTime(left)
				);
			});
		const selected = candidates[0];
		if (
			course.source_policy?.teacher_document === "OPTIONAL" &&
			(!selected || ["NO_SOURCE", "NOT_CONFIGURED"].includes(text(selected.status)))
		)
			continue;
		const lastSuccessAt = text(selected?.last_success_at) || null;
		const selectedStatus = text(selected?.status) || "NOT_CONFIGURED";
		const ttlSeconds = Number(selected?.ttl_seconds ?? 0);
		const lastSuccessMs = Date.parse(text(lastSuccessAt));
		const stale = Boolean(
			selected &&
			healthySourceStatus(selectedStatus) &&
			ttlSeconds > 0 &&
			(!Number.isFinite(lastSuccessMs) || now.getTime() - lastSuccessMs > ttlSeconds * 1_000),
		);
		if (selected && healthySourceStatus(selectedStatus) && !stale) continue;
		const status = stale && healthySourceStatus(selectedStatus) ? "STALE" : selectedStatus;
		const warningCode =
			text(selected?.warning_code) ||
			(stale
				? "source_refresh_stale"
				: selectedStatus.toUpperCase() === "NO_SOURCE"
					? "source_not_configured"
					: "source_health_unavailable");
		const usingLastKnownGood = Boolean(
			selected && (truthy(selected.has_last_known_good) || Number.isFinite(lastSuccessMs)),
		);
		const courseName = text(selected?.course_name) || course.course_name;
		warnings.push({
			course_name: courseName,
			section_id: course.section_id,
			status,
			warning_code: warningCode,
			using_last_known_good: usingLastKnownGood,
			last_success_at: lastSuccessAt,
			message: `${courseName} source refresh is currently ${status.toLowerCase()} (${warningCode}); ${
				usingLastKnownGood
					? `returned source data is last-known-good from ${text(lastSuccessAt)}`
					: "no last-known-good source data is available"
			}.`,
		});
	}
	return { status: warnings.length ? "DEGRADED" : "HEALTHY", warnings };
}

function apiValue(value: unknown): string {
	return text(value);
}

export function explicitlySyntheticEvidence(row: SqlRow): boolean {
	// Certification fixtures carry a reserved provider-item namespace. Ordinary
	// coursework may discuss synthetic data or test fixtures; prose is not identity.
	return text(row.source_item_id).startsWith("fixture:synthetic:");
}

function dateKey(value: unknown): string {
	return planningCalendarDate(value) ?? "";
}

function dateInNewYork(value: unknown): string {
	const date = new Date(text(value));
	if (!Number.isFinite(date.getTime())) return "";
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone: "America/New_York",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		})
			.formatToParts(date)
			.filter((part) => part.type !== "literal")
			.map((part) => [part.type, part.value]),
	);
	return `${parts.year}-${parts.month}-${parts.day}`;
}

function sourceRank(sourceType: unknown): number {
	return (
		{ BLACKBOARD_ICS: 3, COURSE_PLAN_PDF: 2, BLACKBOARD_REST: 1 }[
			text(sourceType).toUpperCase()
		] ?? 0
	);
}

function refreshSeconds(refreshMode: unknown): number {
	const value = text(refreshMode).toUpperCase();
	const hours = value.match(/^PT(\d+(?:\.\d+)?)H$/);
	if (hours) return Math.max(60, Number(hours[1]) * 3600);
	const minutes = value.match(/^PT(\d+(?:\.\d+)?)M$/);
	if (minutes) return Math.max(60, Number(minutes[1]) * 60);
	const days = value.match(/^P(\d+(?:\.\d+)?)D$/);
	if (days) return Math.max(60, Number(days[1]) * 86400);
	return 14400;
}

function stateMap(systemRows: SqlRow[]): Record<string, string> {
	return Object.fromEntries(
		systemRows.map((row) => [text(row.state_key), text(row.state_value)]),
	);
}

function dueFor(
	work: SqlRow,
	evidence: SqlRow[],
	manual: SqlRow | undefined,
	sources: Map<string, SqlRow>,
) {
	if (text(manual?.due_override_at).trim()) {
		return {
			due_at: text(manual?.due_override_at),
			due_source: "MANUAL_STATE",
			has_conflict: false,
			selected: [] as SqlRow[],
		};
	}
	const active = evidence
		.filter((row) => truthy(row.active) && text(row.observed_due_at))
		.map((row) => ({ row, source: sources.get(text(row.source_id)) }))
		.filter((entry) => entry.source && truthy(entry.source.active))
		.sort(
			(left, right) =>
				sourceRank(right.source?.source_type) - sourceRank(left.source?.source_type) ||
				text(right.row.observed_at).localeCompare(text(left.row.observed_at)),
		);
	const distinctDates = new Set(active.map((entry) => dateKey(entry.row.observed_due_at)));
	if (active.length) {
		return {
			due_at: text(active[0].row.observed_due_at),
			due_source: text(active[0].source?.source_type),
			has_conflict: distinctDates.size > 1,
			selected: active.map((entry) => entry.row),
		};
	}
	return {
		due_at: text(work.due_at),
		due_source: work.due_at ? "WORK_ITEM" : "",
		has_conflict: false,
		selected: [] as SqlRow[],
	};
}

function primarySource(work: SqlRow, evidence: SqlRow[], sources: Map<string, SqlRow>): string {
	if (text(work.primary_source_id)) return text(work.primary_source_id);
	let selected: { id: string; rank: number; observed: string } | undefined;
	for (const row of evidence) {
		const source = sources.get(text(row.source_id));
		if (
			!truthy(row.active) ||
			text(row.course_id) !== text(work.course_id) ||
			!source ||
			!truthy(source.active)
		)
			continue;
		const candidate = {
			id: text(source.source_id),
			rank: sourceRank(source.source_type),
			observed: text(row.observed_at),
		};
		if (
			!selected ||
			candidate.rank > selected.rank ||
			(candidate.rank === selected.rank && candidate.observed > selected.observed)
		)
			selected = candidate;
	}
	return selected?.id ?? "";
}

function integrity(
	courses: SqlRow[],
	sources: SqlRow[],
	healthRows: SqlRow[],
	works: SqlRow[],
	evidences: SqlRow[],
	manuals: SqlRow[],
	issues: SqlRow[],
	now: Date,
) {
	const courseIds = new Set(courses.map((row) => text(row.course_id)));
	const workIds = new Set(works.map((row) => text(row.work_id)));
	const duplicateWorkIds = works
		.map((row) => text(row.work_id))
		.filter((id, index, all) => all.indexOf(id) !== index);
	const duplicateEvidenceIds = evidences
		.map((row) => text(row.evidence_id))
		.filter((id, index, all) => all.indexOf(id) !== index);
	const orphanedManualState = manuals
		.filter((row) => !workIds.has(text(row.work_id)))
		.map((row) => text(row.work_id));
	const orphanedEvidence = evidences
		.filter((row) => text(row.work_id) && !workIds.has(text(row.work_id)))
		.map((row) => text(row.evidence_id));
	const invalidCourseReferences = [
		...works
			.filter((row) => !courseIds.has(text(row.course_id)))
			.map((row) => text(row.work_id)),
		...evidences
			.filter((row) => !courseIds.has(text(row.course_id)))
			.map((row) => text(row.evidence_id)),
	];
	const groups = new Map<string, string[]>();
	for (const work of works.filter(
		(row) => text(row.canonical_status).toUpperCase() !== "ARCHIVED",
	)) {
		const normalizedTitle = mechanicalWorkTitleKey(work.title);
		const key = `${text(work.course_id)}|${normalizedTitle}|${dateKey(work.due_at)}`;
		groups.set(key, [...(groups.get(key) ?? []), text(work.work_id)]);
	}
	const duplicateCandidateGroups = [...groups.entries()]
		.filter(([key, ids]) => Boolean(key.split("|")[1]) && ids.length > 1)
		.map(([, workIds]) => {
			const first = works.find((work) => text(work.work_id) === workIds[0]);
			return {
				course_id: text(first?.course_id),
				normalized_title: mechanicalWorkTitleKey(first?.title),
				due_date: dateKey(first?.due_at),
				work_ids: workIds,
			};
		});
	const syntheticEvidenceIds = evidences
		.filter((row) => truthy(row.active) && explicitlySyntheticEvidence(row))
		.map((row) => text(row.evidence_id));
	const syntheticWorkIds = [
		...new Set(
			evidences
				.filter((row) => truthy(row.active) && explicitlySyntheticEvidence(row))
				.map((row) => text(row.work_id))
				.filter(Boolean),
		),
	];
	const unresolved = issues.filter((row) => text(row.status).toUpperCase() !== "RESOLVED");
	const sourceById = new Map(sources.map((row) => [text(row.source_id), row]));
	let sourceConflicts = 0;
	let resolvedSourceConflicts = 0;
	for (const work of works) {
		const claims = evidences.filter(
			(row) =>
				text(row.work_id) === text(work.work_id) &&
				truthy(row.active) &&
				text(row.observed_due_at),
		);
		const datesBySource = new Map<string, Set<string>>();
		for (const claim of claims) {
			const sourceId = text(claim.source_id);
			const dates = datesBySource.get(sourceId) ?? new Set<string>();
			dates.add(dateKey(claim.observed_due_at));
			datesBySource.set(sourceId, dates);
		}
		if (
			datesBySource.size <= 1 ||
			new Set([...datesBySource.values()].flatMap((dates) => [...dates])).size <= 1
		)
			continue;
		const resolved = issues.some(
			(issue) =>
				text(issue.work_id) === text(work.work_id) &&
				text(issue.issue_type) === "CONFLICTING_DUE_DATE" &&
				text(issue.status).toUpperCase() === "RESOLVED",
		);
		if (resolved) resolvedSourceConflicts += 1;
		else sourceConflicts += 1;
	}
	const latestSuccessBySource = new Map<string, number>();
	for (const health of healthRows) {
		const sourceId = text(health.source_id);
		const lastSuccess = Date.parse(text(health.last_success_at));
		if (
			sourceId &&
			Number.isFinite(lastSuccess) &&
			lastSuccess > (latestSuccessBySource.get(sourceId) ?? Number.NEGATIVE_INFINITY)
		)
			latestSuccessBySource.set(sourceId, lastSuccess);
	}
	const staleIcsSources = sources
		.filter((source) => {
			if (
				!truthy(source.active) ||
				text(source.source_type).toUpperCase() !== "BLACKBOARD_ICS"
			)
				return false;
			const last =
				latestSuccessBySource.get(text(source.source_id)) ??
				Date.parse(text(source.last_checked_at));
			return (
				!Number.isFinite(last) ||
				now.getTime() - last > refreshSeconds(source.refresh_mode) * 1000
			);
		})
		.map((row) => text(row.source_id));
	const unlinkedIcs = evidences
		.filter(
			(row) =>
				truthy(row.active) &&
				!text(row.work_id) &&
				text(sourceById.get(text(row.source_id))?.source_type).toUpperCase() ===
					"BLACKBOARD_ICS",
		)
		.map((row) => text(row.evidence_id));
	return {
		ok:
			!duplicateWorkIds.length &&
			!duplicateEvidenceIds.length &&
			!orphanedManualState.length &&
			!orphanedEvidence.length &&
			!invalidCourseReferences.length &&
			!duplicateCandidateGroups.length &&
			!syntheticEvidenceIds.length &&
			!sourceConflicts &&
			!unresolved.length &&
			!unlinkedIcs.length,
		canonical_work_count: works.length,
		active_work_count: works.filter(
			(row) => text(row.canonical_status).toUpperCase() !== "ARCHIVED",
		).length,
		evidence_count: evidences.length,
		active_evidence_count: evidences.filter((row) => truthy(row.active)).length,
		manual_state_count: manuals.length,
		unresolved_reconciliation: unresolved.length,
		duplicate_candidates: duplicateCandidateGroups.length,
		duplicate_candidate_groups: duplicateCandidateGroups,
		synthetic_evidence_ids: syntheticEvidenceIds,
		synthetic_work_ids: syntheticWorkIds,
		duplicate_work_ids: duplicateWorkIds,
		duplicate_evidence_ids: duplicateEvidenceIds,
		orphaned_manual_state: orphanedManualState,
		orphaned_evidence: orphanedEvidence,
		invalid_course_references: invalidCourseReferences,
		unlinked_ics_events: unlinkedIcs,
		source_conflicts: sourceConflicts,
		resolved_source_conflicts: resolvedSourceConflicts,
		stale_ics_sources: staleIcsSources,
		course_plan_sources: sources.filter(
			(row) => text(row.source_type).toUpperCase() === "COURSE_PLAN_PDF",
		).length,
		blackboard_ics_sources: sources.filter(
			(row) => text(row.source_type).toUpperCase() === "BLACKBOARD_ICS",
		).length,
	};
}

export function buildSqliteGoogleContext(
	sql: SccSql,
	from: string,
	to: string,
	today: string,
	now = new Date(),
	planning = false,
): SqliteContextResult {
	const totalStarted = performance.now();
	let retrievalMs = 0;
	const readMetrics = {
		queries: 0,
		rows_read: 0 as number | null,
		rows_written: 0 as number | null,
		rows_returned: 0,
	};
	const readRows = (query: string, ...bindings: (string | number | null)[]): SqlRow[] => {
		const queryStarted = performance.now();
		const cursor = sql.exec<SqlRow>(query, ...bindings);
		const result = cursor.toArray();
		retrievalMs += performance.now() - queryStarted;
		readMetrics.queries++;
		readMetrics.rows_returned += result.length;
		readMetrics.rows_read =
			typeof cursor.rowsRead === "number" && readMetrics.rows_read !== null
				? readMetrics.rows_read + cursor.rowsRead
				: null;
		readMetrics.rows_written =
			typeof cursor.rowsWritten === "number" && readMetrics.rows_written !== null
				? readMetrics.rows_written + cursor.rowsWritten
				: null;
		return result;
	};
	const courses = readRows("SELECT * FROM courses ORDER BY course_id");
	const sources = readRows("SELECT * FROM sources ORDER BY source_id");
	// Row dates are evidence anchors, not deadlines. Keep older evidence; the model
	// resolves relevance and completion. Never silently truncate the canonical rows.
	const contextRows = readRows(
		`SELECT source_id, source_context_id, row_observed_at, row_last_changed_at, superseded_at, source_ref, section_id, course_name, context_date, source_title, source_locator,
			 context_text, structure_json, last_success_at, source_authority
		 FROM (
		  SELECT source_id, source_context_id, observed_at AS row_observed_at, updated_at AS row_last_changed_at, NULL AS superseded_at, source_ref, section_id, course_name, context_date, source_title, source_locator,
			   context_text, structure_json, last_success_at, 'CURRENT' AS source_authority
		  FROM source_context
		  WHERE active = 1 AND context_date <= ?
		  UNION ALL
		  SELECT history.source_id, history.source_context_id, history.observed_at, NULL, history.archived_at, history.source_ref, history.section_id, history.course_name, history.context_date,
			   history.source_title, history.source_locator, history.context_text, history.structure_json,
		   history.last_success_at, 'HISTORICAL' AS source_authority
		  FROM source_context_history history
		  WHERE history.context_date <= ? AND history.context_date < ?
		   AND NOT EXISTS (
		    SELECT 1 FROM source_context current
		    WHERE current.active = 1 AND current.owner = history.owner
		     AND current.section_id = history.section_id
		     AND current.context_date = history.context_date
		   )
		 )
		 ORDER BY context_date, course_name, source_authority`,
		to,
		to,
		today,
	);
	const documentContextRows = readRows(
		`SELECT source_document_context_id, source_id, section_id, course_name, source_title,
		 source_locator, context_text, structure_json, last_success_at
		 FROM source_document_context WHERE active = 1
		 ORDER BY course_name, source_title, source_id`,
	);
	const healthRows = readRows("SELECT * FROM source_health ORDER BY health_id");
	const manualDoneRows = readRows(
		"SELECT * FROM legacy_manual_done ORDER BY marked_at, item_key",
	).sort(
		(left, right) =>
			text(left.marked_at).localeCompare(text(right.marked_at)) ||
			text(left.item_key).localeCompare(text(right.item_key)),
	);
	const broadRangeStart = new Date(`${from}T00:00:00.000Z`).getTime() - 14 * 60 * 60 * 1000;
	const broadRangeEnd = new Date(`${to}T00:00:00.000Z`).getTime() + 38 * 60 * 60 * 1000;
	const includeRecentOverdue = today >= from && today <= to;
	const manualTaskLowerBound = new Date(
		Math.min(broadRangeStart, includeRecentOverdue ? 0 : broadRangeStart),
	).toISOString();
	const activeManualTaskQuery = `SELECT manual_tasks.*, COALESCE(versions.entity_version, 0) AS entity_version
 FROM manual_tasks LEFT JOIN manual_entity_versions versions ON versions.entity_key = 'manual_task:' || manual_tasks.task_id
 WHERE task_scope = ? AND status = 'ACTIVE'
		 AND (due_at IS NULL OR (due_at >= ? AND due_at < ?))
		 ORDER BY due_at IS NULL, due_at, course_name, title, task_id`;
	const manualTaskRows = readRows(
		activeManualTaskQuery,
		"SCHOOL",
		manualTaskLowerBound,
		new Date(broadRangeEnd).toISOString(),
	);
	const systemRows = readRows(
		"SELECT state_key, state_value FROM system_state ORDER BY state_key",
	);
	const todoRows = readRows(
		Number(systemRows.find((row) => row.state_key === "schema_version")?.state_value ?? 0) >= 16
			? activeManualTaskQuery.replace(
					"AND (due_at IS NULL",
					"AND (activate_at IS NOT NULL OR due_at IS NULL",
				)
			: activeManualTaskQuery,
		"GENERAL",
		manualTaskLowerBound,
		new Date(broadRangeEnd).toISOString(),
	);
	const works = readRows("SELECT * FROM work_items ORDER BY work_id");
	const evidences = readRows("SELECT * FROM work_evidence ORDER BY work_id, evidence_id");
	const manuals = readRows("SELECT * FROM manual_state ORDER BY work_id");
	const inactiveProviderWorks = inactiveProviderWork(
		works,
		evidences,
		sources,
		healthRows,
		manuals,
		manualDoneRows,
		now,
	);
	const inactiveProviderWorkIds = new Set(inactiveProviderWorks.map((row) => row.work_id));
	const issues = readRows("SELECT * FROM reconciliation ORDER BY created_at, issue_id");
	const noteRows = readRows("SELECT source_ref, note FROM manual_notes ORDER BY source_ref");
	const collectorRows = readRows(
		"SELECT source_id, provider, result_json FROM collector_state WHERE provider = 'SCHOOLOGY' ORDER BY source_id",
	);
	const completionAliases =
		Number(systemRows.find((row) => row.state_key === "schema_version")?.state_value ?? 0) >= 14
			? readRows("SELECT alias_key, item_key FROM completion_aliases ORDER BY alias_key")
			: [];
	const system = stateMap(systemRows);
	const v4 = Number(system.schema_version) >= 19;
	const workNotes = v4 ? readRows("SELECT * FROM work_notes ORDER BY work_id") : [];
	const assessmentClassifications = v4
		? readRows("SELECT * FROM assessment_classifications ORDER BY work_id")
		: [];
	const assessmentPrompts = v4
		? readRows("SELECT * FROM assessment_prompts ORDER BY work_id,assessment_date")
		: [];

	const assemblyStarted = performance.now();
	const sourceById = new Map(sources.map((row) => [text(row.source_id), row]));
	// Source disappearance never finishes post-cutover required work or discards
	// a user's note/classification/prompt. The old inactive-provider audit remains
	// forensic; only pre-cutover provider history may age out of planning.
	const explicitlyRelevant = new Set(
		[...workNotes, ...assessmentClassifications, ...assessmentPrompts].map((row) =>
			text(row.work_id),
		),
	);
	for (const work of works) {
		const day = planningCalendarDate(work.due_at) || planningCalendarDate(work.created_at);
		if (
			explicitlyRelevant.has(text(work.work_id)) ||
			(v4 &&
				day &&
				day >= system["planning:v4_cutover_date"] &&
				["REQUIRED", "CATCH_UP"].includes(text(work.requirement)) &&
				work.work_type !== "EVENT")
		)
			inactiveProviderWorkIds.delete(text(work.work_id));
	}
	const manualByWork = new Map(manuals.map((row) => [text(row.work_id), row]));
	for (const note of workNotes)
		manualByWork.set(text(note.work_id), {
			...(manualByWork.get(text(note.work_id)) ?? {}),
			manual_note: note.note,
		});
	const evidenceOwners = new Map<string, Set<string>>();
	for (const evidence of evidences) {
		if (!evidence.work_id || !evidence.source_item_id) continue;
		const key = text(evidence.source_item_id),
			owners = evidenceOwners.get(key) ?? new Set<string>();
		owners.add(text(evidence.work_id));
		evidenceOwners.set(key, owners);
	}

	const evidenceByWork = new Map<string, SqlRow[]>();
	for (const evidence of evidences.filter((row) => truthy(row.active) && text(row.work_id))) {
		const id = text(evidence.work_id);
		evidenceByWork.set(id, [...(evidenceByWork.get(id) ?? []), evidence]);
	}
	const legacyCourses = courses.filter(
		(row) => text(row.lms).toUpperCase() === "SCHOOLOGY" && truthy(row.active),
	);
	const allCollegeCourses = courses.filter((row) => text(row.lms).toUpperCase() !== "SCHOOLOGY");
	const allCollegeCourseIds = new Set(allCollegeCourses.map((row) => text(row.course_id)));
	const collegeCourses = allCollegeCourses.filter((row) => truthy(row.active));
	const configuredCourses = legacyCourses.map((course) => {
		const metadata = json(course.metadata_json);
		return {
			course_name: text(course.course_name),
			section_id: text(metadata.section_id),
			source_policy: courseSourcePolicy(text(metadata.section_id), metadata),
			course_id: text(metadata.section_id) ? text(course.course_id) : "",
		};
	});
	const enabledSections = new Set(configuredCourses.map((course) => course.section_id));
	const activeGoogleSourceIds = new Set(
		sources
			.filter(
				(row) =>
					truthy(row.active) &&
					["HOME", "SCHOOL"].includes(text(row.owner).toUpperCase()),
			)
			.map((row) => text(row.source_id)),
	);
	const sourceContext = contextRows
		.filter((row) => enabledSections.has(text(row.section_id)))
		.map((row) => ({
			source_ref: text(row.source_ref),
			source_id: text(row.source_id) || null,
			row_observed_at: apiValue(row.row_observed_at),
			row_last_changed_at: apiValue(row.row_last_changed_at),
			superseded_at: apiValue(row.superseded_at),
			section_id: text(row.section_id),
			course_name: text(row.course_name),
			date: text(row.context_date),
			source_title: text(row.source_title),
			source_url: text(row.source_locator),
			text: text(row.context_text),
			structure:
				parseSourceStructureJson(row.structure_json).structure ?? emptySourceStructure(),
			manual_note: "",
			last_success_at: apiValue(row.last_success_at),
			source_authority: text(row.source_authority),
		}));
	const notes = new Map(noteRows.map((row) => [text(row.source_ref), text(row.note)]));
	for (const row of sourceContext) row.manual_note = notes.get(row.source_ref) ?? "";
	const sourceDocumentContext = documentContextRows
		.filter((row) => enabledSections.has(text(row.section_id)))
		.map((row) => ({
			source_document_context_id: text(row.source_document_context_id),
			source_id: text(row.source_id),
			section_id: text(row.section_id),
			course_name: text(row.course_name),
			context_scope: "SOURCE",
			source_title: text(row.source_title),
			source_url: text(row.source_locator),
			text: text(row.context_text),
			structure: planning
				? undefined
				: parseSourceDocumentStructureJson(row.structure_json).structure,
			last_success_at: apiValue(row.last_success_at),
			source_authority: "CURRENT",
		}));
	const sourceHealthWithAuthority = healthRows
		.filter(
			(row) =>
				["HOME", "SCHOOL", "SYSTEM"].includes(text(row.owner)) &&
				enabledSections.has(text(row.section_id)),
		)
		.map((row) => {
			const metadata = json(row.metadata_json);
			const provider = text(metadata.provider);
			return {
				source_id: text(row.source_id),
				section_id: text(row.section_id),
				course_name:
					text(metadata.course_name) ||
					configuredCourses.find((course) => course.section_id === text(row.section_id))
						?.course_name ||
					"",
				status: text(row.status),
				warning_code: text(row.warning_code),
				warning_detail: text(row.last_error),
				provider,
				health_role:
					provider && activeGoogleSourceIds.has(text(row.source_id))
						? "CURRENT_COLLECTOR"
						: "HISTORICAL_OR_DISCOVERY",
				current_target: metadata.current_target ?? {},
				cached_source: metadata.cached_source ?? {},
				last_attempt_at: apiValue(row.last_attempt_at),
				last_success_at: apiValue(row.last_success_at),
				has_last_known_good: truthy(row.has_last_known_good),
				ttl_seconds: Number(row.ttl_seconds) || null,
			};
		});
	const sourceHealthSummary = summarizeSourceHealth(
		sourceHealthWithAuthority,
		configuredCourses,
		now,
	);
	const schoologyHealth = healthRows
		.filter((row) => json(row.metadata_json).provider === "SCHOOLOGY")
		.sort((a, b) => healthEvidenceTime(b) - healthEvidenceTime(a))[0];
	const schoologyState = planningSourceState(schoologyHealth, now);
	const courseCoverage = configuredCourses.map((course) => {
		const teacher = sourceHealthWithAuthority
			.filter(
				(row) =>
					row.section_id === course.section_id &&
					(course.source_policy.teacher_document !== "OPTIONAL" ||
						row.health_role === "CURRENT_COLLECTOR"),
			)
			.sort(
				(a, b) =>
					Number(b.health_role === "CURRENT_COLLECTOR") -
						Number(a.health_role === "CURRENT_COLLECTOR") ||
					healthEvidenceTime(b) - healthEvidenceTime(a),
			)[0];
		if (schoologyState !== "HEALTHY")
			sourceHealthSummary.warnings.push({
				course_name: course.course_name,
				section_id: course.section_id,
				status: schoologyState,
				warning_code: "schoology_coverage_unavailable",
				using_last_known_good: truthy(schoologyHealth?.has_last_known_good),
				last_success_at: text(schoologyHealth?.last_success_at) || null,
				message: `${course.course_name} required Schoology coverage is ${schoologyState.toLowerCase()}.`,
			});
		return evaluateCourseCoverage(course, teacher, schoologyHealth, now);
	});
	sourceHealthSummary.status = sourceHealthSummary.warnings.length ? "DEGRADED" : "HEALTHY";
	const sourceHealth = sourceHealthWithAuthority;
	const manualDone = manualDoneRows.map((row) => ({
		item_key: text(row.item_key),
		done: truthy(row.done),
		marked_at: apiValue(row.marked_at),
		note: text(row.note),
		course_name: text(row.course_name),
		title: text(row.title),
	}));
	const contextTask = (row: SqlRow) => {
		const pending =
			row.status === "ACTIVE" &&
			Boolean(row.activate_at) &&
			Date.parse(text(row.activate_at)) > now.getTime();
		const dueAt = row.due_at === null ? null : text(row.due_at);
		const dueDate = dueAt ? dateInNewYork(dueAt) : "";
		const recentlyOverdue =
			Boolean(dueAt) && includeRecentOverdue && Date.parse(dueAt || "") < now.getTime();
		if (!row.activate_at && dueAt && !(dueDate >= from && dueDate <= to) && !recentlyOverdue)
			return null;
		return {
			task_id: text(row.task_id),
			entity_version: Number(row.entity_version) || 0,
			task_scope: text(row.task_scope),
			section_id: row.section_id === null ? null : text(row.section_id),
			course_name: row.course_name === null ? null : text(row.course_name),
			title: text(row.title),
			due_at: dueAt,
			status: pending ? "PENDING" : text(row.status),
			...(row.activate_at ? { activate_at: row.activate_at, stored_status: row.status } : {}),
			completion_state: "NOT_DONE",
			actionability: pending ? "PENDING" : "ACTIONABLE",
			resolution_basis: "MANUAL_TASK_STATE",
			possible_duplicates: [] as Json[],
			note: row.note === null ? null : text(row.note),
			origin: text(row.origin),
			...(row.capture_json ? { capture: json(row.capture_json) } : {}),
			created_at: text(row.created_at),
			updated_at: text(row.updated_at),
			selection_mode: dueAt
				? recentlyOverdue && !(dueDate >= from && dueDate <= to)
					? "RECENTLY_OVERDUE"
					: "REQUESTED_RANGE"
				: "UNDATED_ACTIVE",
		};
	};
	const manualTasks = manualTaskRows
		.map(contextTask)
		.filter((row): row is NonNullable<typeof row> => row !== null);
	const todos = todoRows
		.map(contextTask)
		.filter((row): row is NonNullable<typeof row> => row !== null);
	const schoologyBySection = new Map<
		string,
		{
			course_name: string;
			section_id: string;
			error: null;
			warnings: string[];
			assignments: Json[];
			events: Json[];
		}
	>();
	for (const course of configuredCourses) {
		schoologyBySection.set(course.section_id, {
			course_name: course.course_name,
			section_id: course.section_id,
			error: null,
			warnings: [],
			assignments: [],
			events: [],
		});
	}
	for (const state of collectorRows.filter((row) => text(row.provider) === "SCHOOLOGY")) {
		const snapshot = json(state.result_json);
		const items = Array.isArray(snapshot.items) ? (snapshot.items as Json[]) : [];
		for (const item of items) {
			const metadata = json(item.provider_metadata);
			const content = json(item.content);
			const sectionId = text(metadata.section_id || content.section_id);
			const course = schoologyBySection.get(sectionId);
			if (!course) continue;
			if (text(item.kind) === "SCHOOLOGY_ASSIGNMENT") {
				course.assignments.push({
					item_key: text(item.item_id),
					assignment_id: text(metadata.provider_id),
					type: content.type ?? null,
					provider_metadata: {
						completed: content.completed ?? null,
						completion_status: content.completion_status ?? null,
						assignment_type: content.assignment_type ?? null,
						web_url: content.web_url ?? null,
					},
					grade_item_id: content.grade_item_id ?? null,
					title: text(content.title),
					description: text(content.description),
					due: text(content.due),
					published: content.published ?? null,
					available: content.available ?? null,
					grading_category: content.grading_category ?? null,
					grading_period: content.grading_period ?? null,
					grading_scale: content.grading_scale ?? null,
					max_points: content.max_points ?? null,
					factor: content.factor ?? null,
					is_final: content.is_final ?? null,
					count_in_grade: content.count_in_grade ?? null,
					allow_dropbox: content.allow_dropbox ?? null,
					dropbox_locked: content.dropbox_locked ?? null,
					submission_state: "UNKNOWN",
					submission_collected: false,
					submitted_at: null,
					late: null,
				});
			} else if (text(item.kind) === "SCHOOLOGY_EVENT") {
				course.events.push({
					item_key: text(item.item_id),
					...content,
					event_id: text(metadata.provider_id),
					title: text(content.title),
					description: text(content.description),
					start: text(content.start),
					end: text(content.end),
					type: text(content.type) || "event",
				});
			}
		}
	}
	for (const course of schoologyBySection.values()) {
		course.assignments.sort(
			(left, right) =>
				text(left.due).localeCompare(text(right.due)) ||
				text(left.title).localeCompare(text(right.title)),
		);
		course.events.sort(
			(left, right) =>
				text(left.start).localeCompare(text(right.start)) ||
				text(left.title).localeCompare(text(right.title)),
		);
	}
	// Equal titles are only a review hint, never shared identity or completion authority.
	const manualTitleKey = (sectionId: string, title: string) =>
		JSON.stringify([
			sectionId,
			title.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim(),
		]);
	const assignmentsByTitle = new Map<string, Json[]>();
	for (const course of schoologyBySection.values()) {
		for (const assignment of course.assignments) {
			const key = manualTitleKey(course.section_id, text(assignment.title));
			const candidates = assignmentsByTitle.get(key) ?? [];
			candidates.push({
				entity_type: "SCHOOLOGY_ASSIGNMENT",
				item_key: assignment.item_key,
				identity_state: "UNCONFIRMED",
			});
			assignmentsByTitle.set(key, candidates);
		}
	}
	for (const task of manualTasks) {
		task.possible_duplicates =
			assignmentsByTitle.get(manualTitleKey(task.section_id ?? "", task.title)) ?? [];
	}
	const collegeSources = sources
		.filter((row) => text(row.owner) === "COLLEGE")
		.map((row) => {
			const metadata = json(row.metadata_json);
			return {
				source_id: text(row.source_id),
				course_id: text(row.course_id),
				source_type: text(row.source_type),
				source_name: text(row.source_title),
				source_locator: text(metadata.source_locator),
				refresh_mode: text(row.refresh_mode),
				imported_at: apiValue(row.last_imported_at),
				last_checked_at: apiValue(row.last_checked_at),
				active: truthy(row.active),
				notes: text(metadata.notes),
			};
		});
	const trustedCollegeWorks = trustedBlackboardWorks(works, evidences, sources);
	const scopeResolvers = new Map(
		sources
			.filter((source) => source.source_type === "BLACKBOARD_ICS")
			.map((source) => {
				const course =
					collegeCourses.find((course) => course.course_id === source.course_id) ?? {};
				const trusted = trustedCollegeWorks.filter(
					(work) => work.course_id === course.course_id,
				);
				return [
					text(source.source_id),
					createBlackboardScopeResolver(
						course,
						trusted,
						trustedBlackboardUids(trusted, evidences, text(source.source_id)),
					),
				];
			}),
	);
	const unverifiedBlackboardEvents: Json[] = [];
	// Project only in-window event fields inside SQLite; do not materialize account caches.
	const accountEvents = readRows(
		`SELECT state.source_id,
	 json_extract(CASE WHEN event.type = 'object' THEN event.value ELSE '{}' END, '$.content') AS content_json,
	 json_extract(CASE WHEN event.type = 'object' THEN event.value ELSE '{}' END, '$.provider_metadata') AS metadata_json
	 FROM collector_state state,
	 json_each(CASE WHEN json_valid(state.result_json) THEN state.result_json ELSE '{}' END, '$.items') event
	 WHERE state.provider = 'BLACKBOARD_ICS'
	 AND substr(json_extract(CASE WHEN event.type = 'object' THEN event.value ELSE '{}' END, '$.content.due_at'), 1, 10) >= ?
	 AND substr(json_extract(CASE WHEN event.type = 'object' THEN event.value ELSE '{}' END, '$.content.due_at'), 1, 10) <= ?`,
		new Date(broadRangeStart).toISOString().slice(0, 10),
		new Date(broadRangeEnd).toISOString().slice(0, 10),
	);
	for (const event of accountEvents) {
		const source = sourceById.get(text(event.source_id));
		if (!truthy(source?.active)) continue;
		const resolveScope = scopeResolvers.get(text(event.source_id));
		const content = json(event.content_json),
			metadata = json(event.metadata_json);
		if (metadata.cancelled === true) continue;
		const date = dateKey(content.due_at);
		if (date < from || date > to || !resolveScope) continue;
		if (resolveScope({ ...content, ...metadata }) !== "UNVERIFIED") continue;
		unverifiedBlackboardEvents.push({
			uid: text(metadata.uid),
			title: text(content.title),
			due_at: text(content.due_at),
			source_id: text(event.source_id),
			course_scope: "UNVERIFIED",
			description: text(content.description),
		});
	}
	const workCandidates: { due_key: string; assessment_key: string; item: Json }[] = [];
	let evidenceSelectionMs = 0;
	for (const work of works) {
		const course = collegeCourses.find((row) => text(row.course_id) === text(work.course_id));
		if (
			!course ||
			text(work.canonical_status).toUpperCase() === "ARCHIVED" ||
			inactiveProviderWorkIds.has(text(work.work_id))
		)
			continue;
		const manual = manualByWork.get(text(work.work_id));
		const workEvidence = evidenceByWork.get(text(work.work_id)) ?? [];
		if (workEvidence.length && workEvidence.every(explicitlySyntheticEvidence)) continue;
		const evidenceStarted = performance.now();
		const due = dueFor(work, workEvidence, manual, sourceById);
		// Choosing the authoritative deadline does not make other source instructions redundant.
		evidenceSelectionMs += performance.now() - evidenceStarted;
		workCandidates.push({
			due_key: dateKey(due.due_at),
			assessment_key: text(work.assessment_date),
			item: {
				work_id: text(work.work_id),
				manual_completion_state: text(manual?.status) || "UNKNOWN",
				blackboard_scope: blackboardWorkScope(
					course,
					work,
					evidences,
					sources,
					trustedCollegeWorks.filter((w) => w.course_id === work.course_id),
					(observation, sourceId) =>
						scopeResolvers.get(sourceId)?.(observation) ?? "UNVERIFIED",
				),
				course_id: text(work.course_id),
				course_code: text(course.course_code),
				course_name: text(course.course_name),
				institution: text(course.institution),
				term: text(course.term),
				title: text(manual?.title_override).trim() || text(work.title),
				work_type: text(work.work_type) || "OTHER",
				requirement:
					text(manual?.requirement_override).trim() ||
					text(work.requirement) ||
					"REQUIRED",
				due_mode: text(work.due_mode) || (due.due_at ? "DUE" : "NONE"),
				due_at: due.due_at,
				late_until: text(work.late_until),
				assessment_date: text(work.assessment_date),
				available_from: text(work.available_from),
				available_until: text(work.available_until),
				status: text(manual?.status).toUpperCase() === "DONE" ? "DONE" : "NOT_DONE",
				canonical_status: text(work.canonical_status) || "ACTIVE",
				primary_source_id: primarySource(work, evidences, sourceById),
				due_source: due.due_source,
				has_conflict: due.has_conflict,
				manual_note: text(manual?.manual_note),
				manual_overrides: {
					due_override_at: text(manual?.due_override_at),
					requirement_override: text(manual?.requirement_override),
					title_override: text(manual?.title_override),
				},
				evidence: workEvidence.map((row) => ({
					evidence_id: text(row.evidence_id),
					source_id: text(row.source_id),
					source_type: text(sourceById.get(text(row.source_id))?.source_type),
					source_item_id: text(row.source_item_id),
					observed_title: text(row.observed_title),
					observed_due_at: text(row.observed_due_at),
					observed_assessment_date: text(row.observed_assessment_date),
					observed_available_from: text(row.observed_available_from),
					observed_available_until: text(row.observed_available_until),
					source_anchor: text(row.source_anchor),
					...(planning
						? planningEvidenceExcerpt(row.source_text)
						: { source_text: text(row.source_text) }),
					observed_at: apiValue(row.observed_at),
					active: true,
				})),
				notes: text(work.notes),
			},
		});
	}
	const workItems: Json[] = [];
	const returnedWorkIds = new Set<string>();
	const upcomingFallbacks: Json[] = [];
	for (const course of collegeCourses) {
		const courseId = text(course.course_id);
		const candidates = workCandidates.filter(
			(candidate) => text(candidate.item.course_id) === courseId,
		);
		let selected = candidates.filter(
			(candidate) =>
				(candidate.due_key && candidate.due_key >= from && candidate.due_key <= to) ||
				(candidate.assessment_key &&
					candidate.assessment_key >= from &&
					candidate.assessment_key <= to) ||
				(candidate.assessment_key &&
					shouldAutomaticallySurfaceAssessment(
						text(candidate.item.work_type) as CoursePlanWorkType,
						candidate.assessment_key,
						today,
					)),
		);
		const fallbackSelected = new Set<(typeof candidates)[number]>();
		if (!selected.some((candidate) => candidate.item.blackboard_scope === "VERIFIED")) {
			const orderedUpcoming = candidates
				.filter(
					(candidate) =>
						candidate.due_key &&
						candidate.due_key > to &&
						candidate.item.status !== "DONE",
				)
				.sort(
					(left, right) =>
						left.due_key.localeCompare(right.due_key) ||
						text(left.item.title).localeCompare(text(right.item.title)),
				);
			// Retain the original forensic fallback while ensuring unverified account
			// entries cannot crowd verified course work out of normal planning.
			const upcoming = [
				...new Set([
					...orderedUpcoming.slice(0, 3),
					...orderedUpcoming
						.filter((candidate) => candidate.item.blackboard_scope === "VERIFIED")
						.slice(0, 3),
				]),
			];
			for (const candidate of upcoming) fallbackSelected.add(candidate);
			selected = [...selected, ...upcoming];
			if (upcoming.length)
				upcomingFallbacks.push({
					course_id: courseId,
					item_count: upcoming.length,
					next_due_at: upcoming[0].item.due_at,
				});
		}
		const retained = candidates.filter(
			(candidate) =>
				!selected.includes(candidate) &&
				((includeRecentOverdue &&
					candidate.item.status !== "DONE" &&
					(!(candidate.due_key || candidate.assessment_key) ||
						(candidate.due_key || candidate.assessment_key) < from)) ||
					candidate.item.has_conflict === true),
		);
		for (const candidate of retained) {
			candidate.item.selection_mode = candidate.item.has_conflict
				? "UNRESOLVED_CONFLICT"
				: "OVERDUE_OR_UNDATED";
			workItems.push(candidate.item);
			returnedWorkIds.add(text(candidate.item.work_id));
		}
		for (const candidate of selected) {
			const selectionMode = fallbackSelected.has(candidate)
				? "NEAREST_UPCOMING"
				: "REQUESTED_RANGE";
			candidate.item.selection_mode =
				selectionMode === "REQUESTED_RANGE" &&
				candidate.assessment_key &&
				!(candidate.assessment_key >= from && candidate.assessment_key <= to) &&
				!(candidate.due_key && candidate.due_key >= from && candidate.due_key <= to)
					? "ASSESSMENT_WINDOW"
					: selectionMode;
			workItems.push(candidate.item);
			returnedWorkIds.add(text(candidate.item.work_id));
		}
	}
	workItems.sort(
		(left, right) =>
			text(left.due_at || left.assessment_date || "9999").localeCompare(
				text(right.due_at || right.assessment_date || "9999"),
			) ||
			text(left.course_name).localeCompare(text(right.course_name)) ||
			text(left.title).localeCompare(text(right.title)),
	);
	const unresolved = issues.filter(
		(issue) =>
			text(issue.status).toUpperCase() !== "RESOLVED" &&
			(!text(issue.course_id) ||
				collegeCourses.some((course) => text(course.course_id) === text(issue.course_id))),
	);
	const relevantIssues = unresolved.filter(
		(issue) => !text(issue.work_id) || returnedWorkIds.has(text(issue.work_id)),
	);
	const reconciliation = relevantIssues.slice(-100).map((issue) => ({
		issue_id: text(issue.issue_id),
		course_id: text(issue.course_id),
		work_id: text(issue.work_id),
		source_id: text(issue.source_id),
		source_item_id: text(issue.source_item_id),
		issue_type: text(issue.issue_type),
		severity: text(issue.severity),
		details: text(issue.details),
		status: text(issue.status),
		created_at: apiValue(issue.created_at),
	}));
	const icsHealth = healthRows
		.filter(
			(row) =>
				text(row.owner) === "COLLEGE" &&
				text(sourceById.get(text(row.source_id))?.source_type).toUpperCase() ===
					"BLACKBOARD_ICS",
		)
		.sort((left, right) =>
			text(right.last_attempt_at).localeCompare(text(left.last_attempt_at)),
		)[0];
	const context: Json = {
		target: { today, requested_range: { from, to } },
		manual_tasks: manualTasks,
		todos,
		source_health_summary: sourceHealthSummary,
		schoology: {
			window: { today, from, to },
			event_window: { from, to },
			courses: [...schoologyBySection.values()],
			timing_ms: { branch_total: 0, source: "SQLITE_COLLECTOR_CACHE" },
		},
		source_context: sourceContext,
		source_document_context: planning
			? sourceDocumentContext
					.map((doc) =>
						planningDocumentExcerpts(
							doc,
							new Date(Date.parse(`${from}T12:00:00Z`) - 7 * 86400000)
								.toISOString()
								.slice(0, 10),
							to,
						),
					)
					.filter((doc) => doc.text)
			: sourceDocumentContext,
		source_health: sourceHealth,
		source_system: Object.fromEntries(
			[
				"source_discovery_last_attempt",
				"source_discovery_status",
				"source_discovery_last_error",
				"home_cache_last_attempt",
				"home_cache_status",
				"home_cache_last_error",
				"school_cache_last_attempt",
				"school_cache_status",
				"school_cache_last_error",
			].map((key) => [key, system[`google:${key}`] ?? ""]),
		),
		manual_done: manualDone,
		completion_aliases: completionAliases,
		completion_provenance:
			Number(system.schema_version ?? 0) >= 17
				? readRows(
						"SELECT identity_key,direct_done,inherited_done FROM completion_provenance ORDER BY identity_key",
					)
				: [],
		school_work: works.flatMap((work) => {
			const course = legacyCourses.find((course) => course.course_id === work.course_id);
			if (!course || inactiveProviderWorkIds.has(text(work.work_id))) return [];
			const manual = manualByWork.get(text(work.work_id));
			return [
				{
					...work,
					provider_only: evidences
						.filter((e) => e.work_id === work.work_id)
						.every((e) =>
							["SCHOOLOGY_API", "BLACKBOARD_ICS"].includes(
								text(sourceById.get(text(e.source_id))?.source_type),
							),
						),
					section_id: text(json(course.metadata_json).section_id),
					course_name: text(course.course_name),
					provider_keys: evidences
						.filter(
							(evidence) =>
								evidence.work_id === work.work_id &&
								(evidenceOwners.get(text(evidence.source_item_id))?.size === 1 ||
									/^(?:schoology:(?:assignment|event):|section:[^:]+:assignment:)/.test(
										text(evidence.source_item_id),
									)),
						)
						.map((evidence) => text(evidence.source_item_id)),
					provider_assignments: evidences
						.filter(
							(e) =>
								e.work_id === work.work_id &&
								truthy(e.active) &&
								text(e.source_item_id).startsWith("schoology:assignment:"),
						)
						.map((e) => {
							const parsed = json(e.source_text);
							return parsed.provider_facts ?? parsed;
						}),
					provider_events: evidences
						.filter(
							(evidence) =>
								evidence.work_id === work.work_id &&
								text(evidence.source_item_id).startsWith("schoology:event:"),
						)
						.map((evidence) => {
							const parsed = json(evidence.source_text);
							return {
								...(parsed.provider_facts
									? json(JSON.stringify(parsed.provider_facts))
									: parsed),
								section_id: text(json(course.metadata_json).section_id),
								event_id: text(evidence.source_item_id).slice(
									"schoology:event:".length,
								),
							};
						}),
					manual_state: manual ?? null,
					has_conflict: issues.some(
						(issue) => issue.work_id === work.work_id && issue.status !== "RESOLVED",
					),
				},
			];
		}),
		planning_v4_cutover_date: system["planning:v4_cutover_date"] || "",
		assessment_classifications: assessmentClassifications,
		assessment_prompts: assessmentPrompts,
		configured_courses: configuredCourses,
		course_coverage: courseCoverage,
		configured_courses_error: "",
		college: {
			target: { today, requested_range: { from, to } },
			courses: collegeCourses.map((course) => ({
				course_id: text(course.course_id),
				institution: text(course.institution),
				course_code: text(course.course_code),
				course_name: text(course.course_name),
				term: text(course.term),
				lms: text(course.lms),
				timezone: text(course.timezone) || "America/New_York",
				active: true,
			})),
			sources: collegeSources,
			work_items: workItems,
			unverified_account_events: unverifiedBlackboardEvents,
			reconciliation,
			reconciliation_summary: {
				unresolved_count: unresolved.length,
				returned_count: reconciliation.length,
				omitted_count: Math.max(0, unresolved.length - reconciliation.length),
			},
			upcoming_fallbacks: upcomingFallbacks,
			selection_policy: {
				requested_range_items: true,
				assessment_windows: { quiz_test_days: 14, major_exam_days: 30 },
				nearest_upcoming_when_course_empty: 3,
				full_evidence_only_for_conflicts: true,
			},
			integrity: {
				inactive_provider_work: inactiveProviderWorks,
				...integrity(
					allCollegeCourses,
					sources.filter((row) => text(row.owner) === "COLLEGE"),
					healthRows.filter((row) => text(row.owner) === "COLLEGE"),
					works.filter((row) => allCollegeCourseIds.has(text(row.course_id))),
					evidences.filter((row) => allCollegeCourseIds.has(text(row.course_id))),
					manuals.filter((row) =>
						works.some(
							(work) =>
								text(work.work_id) === text(row.work_id) &&
								allCollegeCourseIds.has(text(work.course_id)),
						),
					),
					issues.filter(
						(row) =>
							!text(row.course_id) || allCollegeCourseIds.has(text(row.course_id)),
					),
					now,
				),
			},
			blackboard_ics: {
				status: text(
					icsHealth?.status || system["google:blackboard_ics_status"] || "NOT_RUN",
				),
				last_attempt_at: apiValue(
					icsHealth?.last_attempt_at || system["google:blackboard_ics_last_attempt_at"],
				),
				last_success_at: apiValue(
					icsHealth?.last_success_at || system["google:blackboard_ics_last_success_at"],
				),
				last_error: text(
					icsHealth?.last_error || system["google:blackboard_ics_last_error"],
				),
				ttl_seconds: Number(
					icsHealth?.ttl_seconds || system["google:blackboard_ics_ttl_seconds"] || 14400,
				),
			},
			source_precedence: SOURCE_PRECEDENCE,
		},
	};
	const assemblyMs = performance.now() - assemblyStarted;
	return {
		context,
		snapshot: {
			hash: system["mirror:last_success_hash"] || system["backfill:source_snapshot_hash"],
			captured_at:
				system["mirror:last_success_snapshot_at"] || system["backfill:source_snapshot_at"],
			generation:
				system["mirror:last_success_snapshot_at"] || system["backfill:source_snapshot_at"],
			in_sync:
				system["mirror:in_sync"] === "true"
					? true
					: system["mirror:in_sync"] === "false"
						? false
						: undefined,
			last_attempt_status: system["mirror:last_attempt_status"] || "",
		},
		read_metrics: readMetrics,
		timing_ms: {
			sqlite_retrieval: retrievalMs,
			normalization_assembly: Math.max(0, assemblyMs - evidenceSelectionMs),
			evidence_selection: evidenceSelectionMs,
			total_sqlite_shadow: performance.now() - totalStarted,
		},
	};
}

function equivalent(left: unknown, right: unknown): boolean {
	if (left === right) return true;
	if ((left == null || left === "") && (right == null || right === "")) return true;
	if (
		typeof left === "string" &&
		typeof right === "string" &&
		/^\d{4}-\d{2}-\d{2}T/.test(left) &&
		/^\d{4}-\d{2}-\d{2}T/.test(right)
	)
		return Date.parse(left) === Date.parse(right);
	const canonical = (value: unknown): unknown => {
		if (Array.isArray(value)) return value.map(canonical);
		if (value && typeof value === "object")
			return Object.fromEntries(
				Object.entries(value as Json)
					.sort(([leftKey], [rightKey]) => leftKey.localeCompare(rightKey))
					.map(([key, nested]) => [key, canonical(nested)]),
			);
		if (
			typeof value === "string" &&
			/^\d{4}-\d{2}-\d{2}T/.test(value) &&
			Number.isFinite(Date.parse(value))
		)
			return new Date(value).toISOString();
		return value;
	};
	return JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
}

function compareEntityArrays(
	diffs: ShadowDiff[],
	domain: ShadowDomain,
	googleValue: unknown,
	sqliteValue: unknown,
	key: string,
	criticalFields: string[],
	warningFields: string[] = [],
	compareOrder = false,
) {
	const google = Array.isArray(googleValue) ? (googleValue as Json[]) : [];
	const sqlite = Array.isArray(sqliteValue) ? (sqliteValue as Json[]) : [];
	const googleMap = new Map(google.map((row) => [text(row?.[key]), row]));
	const sqliteMap = new Map(sqlite.map((row) => [text(row?.[key]), row]));
	for (const id of new Set([...googleMap.keys(), ...sqliteMap.keys()])) {
		const left = googleMap.get(id);
		const right = sqliteMap.get(id);
		if (!left || !right) {
			diffs.push({
				domain,
				severity: "CRITICAL",
				code: left ? "MISSING_FROM_SQLITE" : "EXTRA_IN_SQLITE",
				entity_id: id,
			});
			continue;
		}
		for (const [fields, severity] of [
			[criticalFields, "CRITICAL"],
			[warningFields, "WARNING"],
		] as const)
			for (const field of fields) {
				if (!equivalent(left[field], right[field]))
					diffs.push({
						domain,
						severity,
						code: "FIELD_MISMATCH",
						entity_id: id,
						field,
						google: left[field],
						sqlite: right[field],
					});
				else if (
					left[field] !== right[field] &&
					(left[field] == null ||
						left[field] === "" ||
						right[field] == null ||
						right[field] === "" ||
						(typeof left[field] === "string" &&
							typeof right[field] === "string" &&
							/^\d{4}-\d{2}-\d{2}T/.test(left[field] as string)))
				)
					diffs.push({
						domain,
						severity: "BENIGN",
						code: "NORMALIZED_EQUIVALENT",
						entity_id: id,
						field,
					});
			}
	}
	const googleOrder = google.map((row) => text(row?.[key]));
	const sqliteOrder = sqlite.map((row) => text(row?.[key]));
	if (
		compareOrder &&
		googleOrder.length === sqliteOrder.length &&
		!equivalent(googleOrder, sqliteOrder)
	)
		diffs.push({
			domain,
			severity: "WARNING",
			code: "ORDER_MISMATCH",
			entity_id: "result-order",
		});
}

export function compareShadowContexts(
	google: Json,
	sqlite: Json,
	options: {
		google_snapshot?: ShadowSnapshot;
		sqlite_snapshot?: ShadowSnapshot;
		sqlite_context_duration_ms?: number;
		compared_at?: string;
	} = {},
): ShadowComparison {
	const started = performance.now();
	const diffs: ShadowDiff[] = [];
	compareEntityArrays(
		diffs,
		"COURSES",
		google.configured_courses,
		sqlite.configured_courses,
		"section_id",
		["course_name", "course_id"],
	);
	compareEntityArrays(
		diffs,
		"SOURCE_CONTEXT",
		google.source_context,
		sqlite.source_context,
		"source_ref",
		["section_id", "course_name", "date", "source_title", "source_url", "text"],
		["last_success_at"],
	);
	compareEntityArrays(
		diffs,
		"MANUAL_NOTES",
		google.source_context,
		sqlite.source_context,
		"source_ref",
		["manual_note"],
	);
	compareEntityArrays(
		diffs,
		"SOURCE_HEALTH",
		google.source_health,
		sqlite.source_health,
		"section_id",
		[
			"course_name",
			"status",
			"warning_code",
			"warning_detail",
			"current_target",
			"cached_source",
		],
		["last_attempt_at", "last_success_at"],
	);
	compareEntityArrays(
		diffs,
		"LEGACY_MANUAL_DONE",
		google.manual_done,
		sqlite.manual_done,
		"item_key",
		["done", "note", "course_name", "title"],
		["marked_at"],
	);
	const googleCollege = (google.college ?? {}) as Json;
	const sqliteCollege = (sqlite.college ?? {}) as Json;
	compareEntityArrays(
		diffs,
		"COURSES",
		googleCollege.courses,
		sqliteCollege.courses,
		"course_id",
		["institution", "course_code", "course_name", "term", "lms", "timezone", "active"],
	);
	compareEntityArrays(
		diffs,
		"SOURCES",
		googleCollege.sources,
		sqliteCollege.sources,
		"source_id",
		[
			"course_id",
			"source_type",
			"source_name",
			"source_locator",
			"refresh_mode",
			"active",
			"notes",
		],
		["imported_at", "last_checked_at"],
	);
	compareEntityArrays(
		diffs,
		"WORK_ITEMS",
		googleCollege.work_items,
		sqliteCollege.work_items,
		"work_id",
		[
			"course_id",
			"title",
			"work_type",
			"requirement",
			"due_mode",
			"due_at",
			"late_until",
			"assessment_date",
			"available_from",
			"available_until",
			"canonical_status",
			"primary_source_id",
			"due_source",
			"has_conflict",
			"selection_mode",
			"notes",
		],
		[],
		true,
	);
	compareEntityArrays(
		diffs,
		"MANUAL_STATE",
		googleCollege.work_items,
		sqliteCollege.work_items,
		"work_id",
		["status", "manual_note", "manual_overrides"],
	);
	const googleWorks = Array.isArray(googleCollege.work_items)
		? (googleCollege.work_items as Json[])
		: [];
	const sqliteWorks = new Map(
		(Array.isArray(sqliteCollege.work_items) ? (sqliteCollege.work_items as Json[]) : []).map(
			(work) => [text(work.work_id), work],
		),
	);
	for (const work of googleWorks) {
		const before = diffs.length;
		compareEntityArrays(
			diffs,
			"EVIDENCE",
			work.evidence,
			sqliteWorks.get(text(work.work_id))?.evidence,
			"evidence_id",
			[
				"source_id",
				"source_type",
				"source_item_id",
				"observed_title",
				"observed_due_at",
				"observed_assessment_date",
				"observed_available_from",
				"observed_available_until",
				"source_anchor",
				"source_text",
				"active",
			],
			["observed_at"],
		);
		for (const diff of diffs.slice(before)) diff.work_id = text(work.work_id);
	}
	const reconciliationBefore = diffs.length;
	compareEntityArrays(
		diffs,
		"RECONCILIATION",
		googleCollege.reconciliation,
		sqliteCollege.reconciliation,
		"issue_id",
		[
			"course_id",
			"work_id",
			"source_id",
			"source_item_id",
			"issue_type",
			"severity",
			"details",
			"status",
		],
		["created_at"],
	);
	const googleIssues = new Map(
		(Array.isArray(googleCollege.reconciliation)
			? (googleCollege.reconciliation as Json[])
			: []
		).map((issue) => [text(issue.issue_id), issue]),
	);
	const sqliteIssues = new Map(
		(Array.isArray(sqliteCollege.reconciliation)
			? (sqliteCollege.reconciliation as Json[])
			: []
		).map((issue) => [text(issue.issue_id), issue]),
	);
	for (const diff of diffs.slice(reconciliationBefore)) {
		const issue = googleIssues.get(diff.entity_id) ?? sqliteIssues.get(diff.entity_id);
		diff.work_id = text(issue?.work_id);
		diff.source_id = text(issue?.source_id);
	}
	if (!equivalent(google.source_system ?? {}, sqlite.source_system ?? {}))
		diffs.push({
			domain: "SOURCE_HEALTH",
			severity: "WARNING",
			code: "FIELD_MISMATCH",
			entity_id: "source-system",
			field: "source_system",
			google: google.source_system,
			sqlite: sqlite.source_system,
		});
	if (!equivalent(google.configured_courses_error ?? "", sqlite.configured_courses_error ?? ""))
		diffs.push({
			domain: "GET_CONTEXT_RESULT",
			severity: "WARNING",
			code: "PARTIAL_STATE_MISMATCH",
			entity_id: "configured-courses",
			field: "configured_courses_error",
			google: google.configured_courses_error,
			sqlite: sqlite.configured_courses_error,
		});
	for (const field of [
		"target",
		"reconciliation_summary",
		"upcoming_fallbacks",
		"selection_policy",
		"integrity",
		"blackboard_ics",
		"source_precedence",
	] as const)
		if (!equivalent(googleCollege[field], sqliteCollege[field]))
			diffs.push({
				domain:
					field === "blackboard_ics"
						? "SOURCE_HEALTH"
						: field === "reconciliation_summary"
							? "RECONCILIATION"
							: "GET_CONTEXT_RESULT",
				severity: field === "blackboard_ics" ? "WARNING" : "CRITICAL",
				code: "FIELD_MISMATCH",
				entity_id: "college",
				field,
				google: googleCollege[field],
				sqlite: sqliteCollege[field],
			});
	if (!equivalent(google.target, sqlite.target))
		diffs.push({
			domain: "GET_CONTEXT_RESULT",
			severity: "CRITICAL",
			code: "RANGE_MISMATCH",
			entity_id: "target",
		});
	const googleSnapshot = options.google_snapshot ?? {};
	const sqliteSnapshot = options.sqlite_snapshot ?? {};
	const hashKnown = Boolean(googleSnapshot.hash && sqliteSnapshot.hash);
	const snapshotMatches = hashKnown
		? googleSnapshot.hash === sqliteSnapshot.hash
		: Boolean(
				googleSnapshot.generation &&
				sqliteSnapshot.generation &&
				googleSnapshot.generation === sqliteSnapshot.generation,
			);
	const mirrorHealthy = sqliteSnapshot.in_sync !== false;
	const caughtUp = snapshotMatches && mirrorHealthy;
	const googleTime = Date.parse(googleSnapshot.captured_at || googleSnapshot.generation || "");
	const sqliteTime = Date.parse(sqliteSnapshot.captured_at || sqliteSnapshot.generation || "");
	const demonstrablyBehind =
		!caughtUp &&
		((Number.isFinite(googleTime) && Number.isFinite(sqliteTime) && googleTime > sqliteTime) ||
			(hashKnown && Boolean(googleSnapshot.captured_at) && !sqliteSnapshot.captured_at));
	const parity = diffs.every((diff) => diff.severity === "BENIGN");
	const status = !mirrorHealthy
		? "MIRROR_NOT_CAUGHT_UP"
		: parity
			? "PARITY"
			: demonstrablyBehind
				? "MIRROR_NOT_CAUGHT_UP"
				: "DIVERGED";
	const affectedWorkIds = [
		...new Set(
			diffs
				.filter(
					(diff) =>
						diff.domain === "WORK_ITEMS" ||
						diff.domain === "EVIDENCE" ||
						diff.domain === "MANUAL_STATE" ||
						diff.domain === "RECONCILIATION",
				)
				.map((diff) => diff.work_id || diff.entity_id)
				.filter(Boolean),
		),
	].slice(0, 50);
	const affectedSourceIds = [
		...new Set(
			diffs
				.filter(
					(diff) =>
						diff.domain === "SOURCES" ||
						diff.domain === "SOURCE_CONTEXT" ||
						diff.domain === "SOURCE_HEALTH" ||
						diff.domain === "MANUAL_NOTES",
				)
				.map((diff) => diff.source_id || diff.entity_id)
				.filter(Boolean),
		),
	].slice(0, 50);
	return {
		status,
		parity,
		caught_up: caughtUp,
		diffs,
		diagnostic: {
			compared_at: options.compared_at ?? new Date().toISOString(),
			google_snapshot_hash: googleSnapshot.hash ?? "",
			google_snapshot_generation:
				googleSnapshot.generation ?? googleSnapshot.captured_at ?? "",
			sqlite_mirror_hash: sqliteSnapshot.hash ?? "",
			sqlite_mirror_generation: sqliteSnapshot.generation ?? sqliteSnapshot.captured_at ?? "",
			sqlite_mirror_in_sync: sqliteSnapshot.in_sync ?? null,
			sqlite_mirror_last_attempt_status: sqliteSnapshot.last_attempt_status ?? "",
			caught_up: caughtUp,
			parity,
			critical_diff_count: diffs.filter((diff) => diff.severity === "CRITICAL").length,
			warning_diff_count: diffs.filter((diff) => diff.severity === "WARNING").length,
			benign_diff_count: diffs.filter((diff) => diff.severity === "BENIGN").length,
			affected_work_ids: affectedWorkIds,
			affected_source_ids: affectedSourceIds,
			diff_categories: [...new Set(diffs.map((diff) => diff.domain))],
			comparator_duration_ms: performance.now() - started,
			sqlite_context_duration_ms: options.sqlite_context_duration_ms ?? 0,
		},
	};
}
