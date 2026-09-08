import { sourceTaskItemKey, canonicalCompletionKey } from "./manual-done.ts";
type Row = Record<string, unknown>;
const record = (value: unknown): Row =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(record) : []);
const text = (value: unknown) => (typeof value === "string" ? value : "");
export function instant(value: unknown): string | null {
	const raw = text(value);
	if (!raw || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return null;
	const ms = Date.parse(raw);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
// Explicit instants use the planning timezone; date-only/naive provider values
// retain their supplied calendar date without inventing an offset.
export function planningCalendarDate(value: unknown): string | null {
	const at = instant(value);
	if (at) {
		const parts = Object.fromEntries(
			new Intl.DateTimeFormat("en-US", {
				timeZone: "America/New_York",
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
			})
				.formatToParts(new Date(at))
				.map((part) => [part.type, part.value]),
		);
		return `${parts.year}-${parts.month}-${parts.day}`;
	}
	const candidate = text(value).slice(0, 10);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate)) return null;
	const ms = Date.parse(`${candidate}T12:00:00Z`);
	return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === candidate
		? candidate
		: null;
}
export function resolvedAssignment(assignment: Row, overlay: Row | undefined) {
	const submitted =
		assignment.submission_state === "SUBMITTED" ||
		assignment.submitted === true ||
		instant(assignment.submitted_at) !== null;
	const done = submitted || overlay?.done === true;
	return {
		...assignment,
		manual_completion_state: overlay
			? overlay.done === true
				? "DONE"
				: "NOT_DONE"
			: "UNKNOWN",
		completion_state: done ? "DONE" : overlay ? "NOT_DONE" : "UNKNOWN",
		actionability: done ? "COMPLETED" : overlay ? "ACTIONABLE" : "AMBIGUOUS",
		resolution_basis: submitted
			? "PROVIDER_SUBMISSION"
			: overlay
				? "MANUAL_DONE"
				: "SOURCE_EVIDENCE",
	};
}

// Deliberately narrow mechanical segmentation. Raw evidence is never rewritten. A completion
// applies only to a recomputed source-task key, not a substring or fuzzy title match.
export async function resolveSourceTasks(row: Row, done: Map<string, Row>) {
	const fragments = text(row.text)
		.split(/\r?\n|;/)
		.map((s) => s.trim().replace(/^[•*-]\s+/, ""))
		.filter(Boolean);
	return Promise.all(
		fragments.map(async (evidence) => {
			const title = evidence;
			const section_id = text(row.section_id);
			const source_task = { section_id, title };
			if (
				!section_id ||
				section_id.length > 80 ||
				title.length > 500 ||
				!/[\p{L}\p{N}]/u.test(title)
			)
				return {
					item_key: null,
					source_task: null,
					title: evidence,
					evidence_text: evidence,
					completion_state: "UNKNOWN",
					actionability:
						row.source_authority === "HISTORICAL" ? "INFORMATIONAL" : "AMBIGUOUS",
					resolution_basis: "SOURCE_EVIDENCE",
				};
			const item_key = await sourceTaskItemKey(source_task);
			const overlay = done.get(canonicalCompletionKey(item_key));
			const historical = row.source_authority === "HISTORICAL";
			const completed = overlay?.done === true;
			return {
				item_key: overlay ? text(overlay.item_key) : item_key,
				source_task,
				title,
				evidence_text: evidence,
				completion_state: completed ? "DONE" : overlay ? "NOT_DONE" : "UNKNOWN",
				actionability: completed
					? "COMPLETED"
					: historical
						? "INFORMATIONAL"
						: overlay
							? "ACTIONABLE"
							: "AMBIGUOUS",
				resolution_basis: overlay
					? "MANUAL_DONE"
					: historical
						? "HISTORICAL_EVIDENCE"
						: "SOURCE_EVIDENCE",
			};
		}),
	);
}

export async function planningContext<T extends Row>(input: T, includeHistory = false) {
	// A zero-traffic Worker may read a Durable Object still running the previous
	// version. Explicit ACTIVE lifecycle is sufficient authority across that boundary.
	const activeManualTasks = (value: unknown) =>
		rows(value)
			.filter((task) => task.status === "ACTIVE")
			.map((task) => ({
				...task,
				completion_state: "NOT_DONE",
				actionability: "ACTIONABLE",
				resolution_basis: "MANUAL_TASK_STATE",
			}));
	const manualTasks = activeManualTasks(input.manual_tasks);
	const todos = activeManualTasks(input.todos);

	const done = new Map<string, Row>();
	// Latest explicit transition wins across provider key versions. Stable sorting makes
	// equal/missing timestamps deterministic while retaining the original ledger in detail.
	for (const row of rows(input.manual_done).sort(
		(a, b) =>
			text(a.marked_at).localeCompare(text(b.marked_at)) ||
			text(a.item_key).localeCompare(text(b.item_key)),
	)) {
		const key = canonicalCompletionKey(text(row.item_key));
		done.set(key, { ...row, item_key: key });
	}
	// Relationships are explicit persisted identities; no title matching is used.
	const canonicalDone = new Map(done);
	for (const link of rows(input.completion_aliases)) {
		const completion = canonicalDone.get(canonicalCompletionKey(text(link.item_key)));
		if (completion)
			done.set(canonicalCompletionKey(text(link.alias_key)), {
				...completion,
				item_key: link.alias_key,
				canonical_item_key: link.item_key,
			});
	}
	const relevantKeys = new Set<string>();
	const freshness = new Map(
		rows(input.source_health)
			.filter((row) => row.health_role === "CURRENT_COLLECTOR")
			.map((row) => [text(row.source_id), row]),
	);
	const sourceRows = await Promise.all(
		rows(input.source_context).map(async (original) => {
			const { date, source_url, last_success_at, ...rest } = original;
			const locator = text(original.source_locator) || text(source_url) || null;
			const row = {
				...rest,
				anchor_date: text(original.anchor_date) || text(date) || null,
				source_id: text(original.source_id) || null,
				source_ref: text(original.source_ref),
				section_id: text(original.section_id),
				text: text(original.text),
				manual_note: text(original.manual_note),
				structure: record(original.structure),
				source_authority:
					original.source_authority === "HISTORICAL" ? "HISTORICAL" : "CURRENT",
				source_locator: locator,
				source_url: locator && /^https?:\/\//.test(locator) ? locator : null,
				row_last_changed_at: instant(original.row_last_changed_at),
				row_observed_at: instant(original.row_observed_at),
				collector_last_success_at: instant(
					freshness.get(text(original.source_id))?.last_success_at,
				),
				row_last_success_at: instant(last_success_at),
				superseded_at: instant(original.superseded_at),
			};
			const planning_tasks = await resolveSourceTasks(row, done);
			for (const task of planning_tasks) if (task.item_key) relevantKeys.add(task.item_key);
			return { ...row, planning_tasks };
		}),
	);
	const schoology = record(input.schoology);
	const secondary = [
		"grading_category",
		"grading_period",
		"grading_scale",
		"max_points",
		"factor",
		"is_final",
		"count_in_grade",
		"allow_dropbox",
		"dropbox_locked",
	];
	const courses = rows(schoology.courses).map((course) => ({
		...course,
		section_id: text(course.section_id),
		course_name: text(course.course_name),
		events: rows(course.events).map((event) => {
			const item_key =
				text(event.item_key) || (event.event_id ? `schoology:event:${event.event_id}` : "");
			relevantKeys.add(canonicalCompletionKey(item_key));
			return resolvedAssignment(
				{ ...event, item_key },
				done.get(canonicalCompletionKey(item_key)),
			);
		}),
		assignments: rows(course.assignments).map((assignment) => {
			const item_key = text(assignment.item_key);
			relevantKeys.add(canonicalCompletionKey(item_key));
			const result: Row = resolvedAssignment(
				assignment,
				done.get(canonicalCompletionKey(item_key)),
			);
			const provider_metadata: Row = { ...record(assignment.provider_metadata) };
			for (const key of secondary) {
				if (key in result) {
					provider_metadata[key] = result[key];
					delete result[key];
				}
			}
			provider_metadata.source_due = assignment.due ?? null;
			delete result.due;
			return {
				...result,
				due_at: instant(assignment.due),
				due_date: planningCalendarDate(assignment.due),
				due_timezone_state: instant(assignment.due) ? "EXPLICIT" : "UNKNOWN",
				provider_metadata,
				selection_mode: "COLLECTOR_CACHE",
				selection_reason:
					"Provider cache may include assignments outside the requested teacher-anchor window; inspect due before scheduling.",
			};
		}),
	}));
	const health = rows(input.source_health);
	const source_health = health
		.filter((row) => row.health_role === "CURRENT_COLLECTOR")
		.map(({ status, ...row }) => ({ ...row, health_state: status }));
	const historical_source_health = health
		.filter((row) => row.health_role !== "CURRENT_COLLECTOR")
		.map(({ status, ...row }) => ({ ...row, health_state: status }));
	const { semantics: _semantics, source_system, ...preserved } = input;
	const result = {
		...preserved,
		manual_tasks: manualTasks,
		todos,
		course_coverage: rows(input.course_coverage),
		source_context: sourceRows.filter((row) => row.source_authority === "CURRENT"),
		historical_source_context: sourceRows.filter(
			(row) => row.source_authority === "HISTORICAL",
		),
		source_document_context: rows(input.source_document_context).map(
			({ source_url, last_success_at, ...row }) => {
				const locator = text(row.source_locator) || text(source_url) || null;
				return {
					...row,
					source_locator: locator,
					source_url: locator && /^https?:\/\//.test(locator) ? locator : null,
					collector_last_success_at: instant(
						freshness.get(text(row.source_id))?.last_success_at,
					),
					row_last_success_at: instant(last_success_at),
				};
			},
		),
		source_health,
		historical_source_health,
		system_health: "HEALTHY" as const,
		coverage_state:
			record(input.source_health_summary).status === "HEALTHY"
				? ("COMPLETE" as const)
				: ("INCOMPLETE" as const),
		schoology: { ...schoology, courses },
		college: {
			...record(input.college),
			work_items: rows(record(input.college).work_items).map(
				({ status, canonical_status, ...row }) => ({
					...row,
					record_state: canonical_status,
					completion_state: status === "DONE" ? "DONE" : "NOT_DONE",
					actionability:
						status === "DONE"
							? "COMPLETED"
							: row.has_conflict
								? "AMBIGUOUS"
								: row.requirement === "OPTIONAL"
									? "INFORMATIONAL"
									: "ACTIONABLE",
					resolution_basis: status === "DONE" ? "MANUAL_STATE" : "SOURCE_EVIDENCE",
				}),
			),
		},
		manual_done: rows(input.manual_done).filter(
			(row) =>
				includeHistory ||
				relevantKeys.has(text(row.item_key)) ||
				relevantKeys.has(canonicalCompletionKey(text(row.item_key))),
		),
		...(includeHistory ? { historical_operational_state: source_system } : {}),
		history_access: {
			include_history: includeHistory,
			full_snapshots_tool: "query_database_readonly",
			tables: [
				"source_context_history",
				"source_document_context_history",
				"legacy_manual_done",
				"source_context_history_certifications",
			],
		},
	};
	const range = record(record(input.target).requested_range);
	const date = planningCalendarDate;
	const selection = (start: unknown, end: unknown) => {
		const a = date(start),
			b = date(end) ?? a;
		if (!a || !b || b < a) return "UNKNOWN_DATE";
		if (!range.from || !range.to) return "COLLECTOR_CACHE";
		return a <= text(range.to) && b >= text(range.from) ? "REQUESTED_RANGE" : null;
	};
	const events = courses.flatMap((course) =>
		rows(course.events).flatMap((event) => {
			const mode = selection(event.start, event.end);
			return mode
				? [
						{
							...event,
							section_id: course.section_id,
							course_name: course.course_name,
							selection_mode: mode,
							interpretation: "MODEL_OWNED",
						},
					]
				: [];
		}),
	);
	const assignments = courses.flatMap((course) =>
		course.assignments.flatMap((assignment) => {
			const mode = selection(assignment.due_date, assignment.due_date);
			return mode
				? [
						{
							...assignment,
							section_id: course.section_id,
							course_name: course.course_name,
							selection_mode: mode,
						},
					]
				: [];
		}),
	);
	const from = planningCalendarDate(range.from),
		to = planningCalendarDate(range.to);
	const cutoff = from
		? new Date(Date.parse(`${from}T12:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10)
		: null;
	const identityMetadata = new Map<string, Row>();
	for (const course of courses)
		for (const item of rows([...course.assignments, ...course.events]))
			identityMetadata.set(canonicalCompletionKey(text(item.item_key)), {
				...item,
				section_id: course.section_id,
				course_name: course.course_name,
			});
	const completed_reference = [...canonicalDone.values()]
		.filter((row) => {
			if (row.done !== true) return false;
			const day = planningCalendarDate(row.marked_at);
			return (
				relevantKeys.has(text(row.item_key)) ||
				(!!day && !!cutoff && day >= cutoff && (!to || day <= to))
			);
		})
		.map((row) => {
			const meta = identityMetadata.get(text(row.item_key)) ?? {};
			const keySection =
				text(row.item_key).match(/^(?:source|section):([^:]+):/)?.[1] ||
				text(row.item_key).match(/^schoology:(?:assignment|event):([^:]+):/)?.[1];
			const section =
				text(meta.section_id) ||
				keySection ||
				courses.find((course) => course.course_name === row.course_name)?.section_id;
			return {
				item_key: row.item_key,
				title: row.title || meta.title || row.item_key,
				section_id: section || null,
				course_name: row.course_name || meta.course_name || null,
				completion_state: "DONE",
			};
		});
	return {
		completed_reference,
		planning_evidence: {
			manual_school_tasks: manualTasks,
			general_todos: todos,
			schoology_assignments: assignments.map(
				({
					provider_metadata: _providerMetadata,
					selection_reason: _selectionReason,
					...assignment
				}) => assignment,
			),
			schoology_events: events,
			teacher_rows: result.source_context.map((row) => ({
				source_ref: row.source_ref,
				section_id: row.section_id,
				anchor_date: row.anchor_date,
				text: row.text,
				manual_note: row.manual_note ?? "",
				planning_tasks: row.planning_tasks.map((task) => ({
					item_key: task.item_key,
					source_task: task.source_task,
					completion_state: task.completion_state,
					actionability: task.actionability,
					resolution_basis: task.resolution_basis,
				})),
				details_path: "source_context",
			})),
			teacher_document_context: result.source_document_context,
			college_work: result.college.work_items.map(
				({
					evidence: _evidence,
					manual_overrides: _manualOverrides,
					notes: _notes,
					...work
				}: Row) => ({
					...work,
					details_path: "college.work_items",
				}),
			),
		},
		...result,
		schoology: {
			...result.schoology,
			courses: courses.map((course) => ({
				...course,
				events: events.filter((event) => event.section_id === course.section_id),
			})),
		},
	};
}
