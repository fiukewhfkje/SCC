import { excerptLineLabel, sourceTaskFragments } from "./document-excerpts.ts";
import { provisionalAssessment } from "./assessment-workflow.ts";
import { assessmentLifecycle, trustedCourseAssessment } from "./assessment-policy.ts";
import {
	sourceTaskItemKey,
	canonicalCompletionKey,
	schoologyCompletionIdentities,
} from "./manual-done.ts";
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
const planningCalendar = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/New_York",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
});
export function planningCalendarDate(value: unknown): string | null {
	const at = instant(value);
	if (at) {
		const parts = Object.fromEntries(
			planningCalendar.formatToParts(new Date(at)).map((part) => [part.type, part.value]),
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
// Explicit instants are rendered in Eastern time. Naive provider clocks stay
// offset-free ISO local values: the source supplied no timezone to convert.
const planningClock = new Intl.DateTimeFormat("en-US", {
	timeZone: "America/New_York",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
	timeZoneName: "longOffset",
});
export function planningTime(value: string): string {
	const at = instant(value);
	if (!at) return value.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, "$1T$2");
	const parts = Object.fromEntries(
		planningClock.formatToParts(new Date(at)).map((p) => [p.type, p.value]),
	);
	const fraction = at.slice(19, 23) === ".000" ? "" : at.slice(19, 23);
	return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${fraction}${parts.timeZoneName.replace("GMT", "") || "+00:00"}`;
}
export function resolvedAssignment(assignment: Row, overlay?: Row) {
	const submitted =
		assignment.submission_state === "SUBMITTED" ||
		assignment.submitted === true ||
		instant(assignment.submitted_at) !== null;
	const done = overlay ? overlay.done === true : submitted;
	const conflict = assignment.has_conflict || assignment.requirement === "CONDITIONAL";
	const optional = assignment.requirement === "OPTIONAL" && !conflict;
	const historical = !overlay && assignment.pre_cutover_history;
	const informational = historical || assignment.informational_event || optional;
	const actionability = done
		? "COMPLETED"
		: optional
			? "INFORMATIONAL"
			: overlay
				? "ACTIONABLE"
				: conflict
					? "AMBIGUOUS"
					: informational
						? "INFORMATIONAL"
						: "ACTIONABLE";
	return {
		...assignment,
		manual_completion_state: overlay
			? overlay.done === true
				? "DONE"
				: "NOT_DONE"
			: "UNKNOWN",
		completion_state: done
			? "DONE"
			: !overlay && (historical || assignment.informational_event)
				? "UNKNOWN"
				: "NOT_DONE",
		actionability,
		planning_status: done
			? "COMPLETED"
			: historical
				? "HISTORICAL"
				: actionability === "INFORMATIONAL"
					? "INFORMATIONAL"
					: actionability === "AMBIGUOUS"
						? "AMBIGUOUS"
						: "ACTION_REQUIRED",
		resolution_basis: overlay
			? "MANUAL_DONE"
			: submitted
				? "PROVIDER_SUBMISSION"
				: historical
					? "PRE_CUTOVER_HISTORY"
					: "SOURCE_EVIDENCE",
	};
}

// Deliberately narrow mechanical segmentation. Raw evidence is never rewritten. A completion
// applies only to a recomputed source-task key, not a substring or fuzzy title match.
export async function resolveSourceTasks(row: Row, done: Map<string, Row>, document = false) {
	const parsed = text(row.text)
		.split(/\r?\n/)
		.flatMap((line, index) => {
			const label = document && row.excerpt === true ? line.match(excerptLineLabel) : null;
			const lineNumber = label ? Number(label[1]) : index + 1;
			if (label && lineNumber === row.truncated_line) return [];
			const original = label ? line.slice(label[0].length) : line;
			return sourceTaskFragments(original).flatMap((evidence, fragmentIndex) =>
				evidence ? [{ lineNumber, original, evidence, fragmentIndex }] : [],
			);
		});
	const repeated = new Set(
		document && Array.isArray(row.repeated_fragments)
			? row.repeated_fragments.filter((v): v is string => typeof v === "string")
			: [],
	);
	if (document) {
		const counts = new Map<string, number>();
		for (const entry of parsed)
			counts.set(entry.evidence, (counts.get(entry.evidence) ?? 0) + 1);
		for (const [evidence, count] of counts) if (count > 1) repeated.add(evidence);
	}
	return Promise.all(
		parsed.map(async ({ lineNumber, original, evidence, fragmentIndex }) => {
			const isRepeated = document && repeated.has(evidence);
			const title = isRepeated ? `Line ${lineNumber}: ${evidence}` : evidence;
			const legacy =
				document && !isRepeated && fragmentIndex === 0
					? `Line ${lineNumber}: ${original.split(";", 1)[0]}`.trim()
					: null;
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
					title,
					evidence_text: title,
					completion_state: "UNKNOWN",
					actionability:
						row.source_authority === "HISTORICAL" ? "INFORMATIONAL" : "AMBIGUOUS",
					resolution_basis: "SOURCE_EVIDENCE",
				};
			const item_key = await sourceTaskItemKey(source_task);
			let overlay = done.get(canonicalCompletionKey(item_key));
			if (done.size && legacy && legacy.length <= 500) {
				const legacyKey = await sourceTaskItemKey({ section_id, title: legacy });
				const prior = done.get(canonicalCompletionKey(legacyKey));
				if (
					prior &&
					(!overlay ||
						text(prior.marked_at) > text(overlay.marked_at) ||
						(text(prior.marked_at) === text(overlay.marked_at) && prior.done === false))
				)
					overlay = prior;
			}
			const historical = row.source_authority === "HISTORICAL";
			const completed = overlay?.done === true;
			return {
				item_key: overlay ? text(overlay.item_key) : item_key,
				source_task,
				title,
				evidence_text: title,
				completion_state: completed ? "DONE" : overlay ? "NOT_DONE" : "UNKNOWN",
				actionability: completed
					? "COMPLETED"
					: overlay
						? "ACTIONABLE"
						: historical
							? "INFORMATIONAL"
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

export async function planningContext<T extends Row>(
	input: T,
	includeHistory = false,
	now = new Date(),
) {
	const cutover = text(input.planning_v4_cutover_date);
	const classifications = new Map(
		rows(input.assessment_classifications).map((row) => [text(row.work_id), row]),
	);
	const prompts = new Set(
		rows(input.assessment_prompts).map((row) =>
			JSON.stringify([row.work_id, row.assessment_date]),
		),
	);
	const promptedDates = new Map<string, string>();
	for (const prompt of rows(input.assessment_prompts))
		if (text(prompt.assessment_date) > (promptedDates.get(text(prompt.work_id)) ?? ""))
			promptedDates.set(text(prompt.work_id), text(prompt.assessment_date));
	const normalizeLifecycle = (item: Row, section: string, today: string, date: string): Row => {
		const decision = classifications.get(text(item.work_id));
		const classification = text(decision?.classification) || "UNCLASSIFIED";
		const assessmentDate =
			classification === "ASSESSMENT" ? text(decision?.assessment_date) || date : date;
		// Keep the unanswered question anchored to the date that was actually asked;
		// provider rescheduling/renaming must not restart its cutoff or erase it.
		const questionDate =
			classification === "UNCLASSIFIED"
				? promptedDates.get(text(item.work_id)) || assessmentDate
				: assessmentDate;
		const resolved = assessmentLifecycle(
			{ ...item, assessment_classification: classification },
			section,
			today,
			assessmentDate,
		);
		if (
			item.resolution_basis === "PRE_CUTOVER_HISTORY" &&
			classification === "UNCLASSIFIED" &&
			!promptedDates.has(text(item.work_id)) &&
			!resolved.assessment_kind
		)
			return resolved;
		return provisionalAssessment(
			resolved,
			questionDate,
			today,
			now,
			prompts.has(JSON.stringify([item.work_id, questionDate])),
		);
	};
	const preCutover = (date: unknown, work?: Row) => {
		const key =
			planningCalendarDate(date) ||
			(work?.provider_only === true ? planningCalendarDate(work?.created_at) : null);
		return Boolean(cutover && key && key < cutover && work?.provider_only !== false);
	};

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

	const canonicalWorks = rows(input.school_work);
	const identity = schoologyCompletionIdentities([
		...canonicalWorks.flatMap((work) => rows(work.provider_events)),
		...rows(record(input.schoology).courses).flatMap((course) =>
			rows(course.events).map((event) => ({ ...event, section_id: course.section_id })),
		),
	]);
	const workByKey = new Map<string, Row>();
	for (const work of canonicalWorks)
		for (const key of Array.isArray(work.provider_keys) ? work.provider_keys : []) {
			const canonical = identity.canonical(String(key));
			const previous = workByKey.get(canonical);
			const at = text(record(work.manual_state).status_set_at);
			if (
				!previous ||
				at > text(record(previous.manual_state).status_set_at) ||
				(at === text(record(previous.manual_state).status_set_at) &&
					text(work.work_id) < text(previous.work_id))
			)
				workByKey.set(canonical, work);
		}
	const done = new Map<string, Row>();
	// Latest explicit transition wins across provider key versions. Stable sorting makes
	// equal/missing timestamps deterministic while retaining the original ledger in detail.
	for (const row of [
		...rows(input.completed_reference).map<Row>((row) => ({ ...row, done: true })),
		...rows(input.manual_done),
	].sort(
		(a, b) =>
			text(a.marked_at).localeCompare(text(b.marked_at)) ||
			text(a.item_key).localeCompare(text(b.item_key)),
	)) {
		const key = identity.canonical(text(row.item_key));
		done.set(key, { ...row, item_key: key });
	}
	// Canonical WorkItem user state is projected for SCHOOL too. During compatibility,
	// the latest explicit user transition wins; provider observations never participate.
	const legacyTransitions = new Map(done);
	for (const [key, work] of workByKey) {
		const linkedTransitions = (Array.isArray(work.provider_keys) ? work.provider_keys : [])
			.map((providerKey) => legacyTransitions.get(identity.canonical(String(providerKey))))
			.filter(Boolean) as Row[];
		linkedTransitions.sort((a, b) => text(b.marked_at).localeCompare(text(a.marked_at)));
		const legacy = linkedTransitions[0] ?? done.get(key);
		if (legacy) done.set(key, { ...legacy, item_key: key, work_id: work.work_id });
		const state = record(work.manual_state);
		if (state.status && (!legacy || text(state.status_set_at) >= text(legacy.marked_at)))
			done.set(key, {
				item_key: key,
				work_id: work.work_id,
				title: work.title,
				course_name: work.course_name,
				done: state.status === "DONE",
				marked_at: state.status_set_at,
			});
	}
	const referenceKeys = new Set(done.keys());
	// Resolve the entire persisted equivalence component, in both directions. The
	// newest explicit transition wins; a tied reopen fails safe to NOT_DONE.
	// Provider observations and title similarities never create identity edges.
	const parents = new Map<string, string>();
	const root = (key: string): string => {
		const parent = parents.get(key);
		if (!parent || parent === key) return key;
		const resolved = root(parent);
		parents.set(key, resolved);
		return resolved;
	};
	const join = (left: string, right: string) => {
		const a = root(identity.canonical(left)),
			b = root(identity.canonical(right));
		if (a && b && a !== b) parents.set(a, b);
	};
	for (const link of rows(input.completion_aliases))
		join(text(link.alias_key), text(link.item_key));
	for (const work of canonicalWorks) {
		for (const key of Array.isArray(work.provider_keys) ? work.provider_keys : [])
			join(String(key), `work:${work.work_id}`);
	}
	const winners = new Map<string, Row>();
	for (const [key, transition] of done) {
		const group = root(key),
			prior = winners.get(group);
		if (
			!prior ||
			text(transition.marked_at) > text(prior.marked_at) ||
			(text(transition.marked_at) === text(prior.marked_at) && transition.done === false)
		)
			winners.set(group, transition);
	}
	for (const key of new Set([...done.keys(), ...parents.keys(), ...parents.values()])) {
		const transition = winners.get(root(key));
		if (transition)
			done.set(key, {
				...transition,
				item_key: key,
				...(key !== transition.item_key ? { canonical_item_key: transition.item_key } : {}),
			});
	}
	const canonicalDone = new Map([...done].filter(([key]) => referenceKeys.has(key)));
	for (const task of [...manualTasks, ...todos]) {
		const transition = done.get(`manual:${record(task).task_id}`);
		if (transition?.done === true)
			Object.assign(task, {
				completion_state: "DONE",
				actionability: "COMPLETED",
				resolution_basis: "MANUAL_DONE",
			});
	}
	const relevantKeys = new Set<string>();
	const freshness = new Map(
		rows(input.source_health)
			.filter((row) => row.health_role === "CURRENT_COLLECTOR")
			.map((row) => [text(row.source_id), row]),
	);
	const sourceRows = await Promise.all(
		[...rows(input.source_context), ...rows(input.historical_source_context)].map(
			async (original) => {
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
				for (const task of planning_tasks)
					if (task.item_key) relevantKeys.add(task.item_key);
				return { ...row, planning_tasks };
			},
		),
	);
	const sourceDocumentRows: (Row & {
		planning_tasks: Awaited<ReturnType<typeof resolveSourceTasks>>;
	})[] = await Promise.all(
		rows(input.source_document_context).map(async (row) => {
			const planning_tasks = await resolveSourceTasks(row, done, true);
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
	const courses = rows(schoology.courses).map((course) => {
		const assignments = rows(course.assignments);
		const assignmentByKey = new Map<string, Row>();
		for (const assignment of assignments) {
			const key = identity.canonical(text(assignment.item_key));
			if (!assignmentByKey.has(key)) assignmentByKey.set(key, assignment);
		}
		return {
			...course,
			section_id: text(course.section_id),
			course_name: text(course.course_name),
			events: rows(course.events).map((event) => {
				const item_key = identity.canonical(
					text(event.item_key) ||
						(event.event_id ? `schoology:event:${event.event_id}` : ""),
				);
				relevantKeys.add(identity.canonical(item_key));
				const providerAssignment = assignmentByKey.get(item_key);
				return normalizeLifecycle(
					resolvedAssignment(
						{
							...event,
							grading_category: providerAssignment?.grading_category,
							informational_event: !providerAssignment && event.type !== "assignment",
							pre_cutover_history: preCutover(
								providerAssignment?.due ?? event.start,
								workByKey.get(item_key),
							),
							requirement:
								record(workByKey.get(item_key)?.manual_state)
									.requirement_override || workByKey.get(item_key)?.requirement,
							has_conflict: workByKey.get(item_key)?.has_conflict,
							manual_note: record(workByKey.get(item_key)?.manual_state).manual_note,
							item_key,
							...(workByKey.get(item_key)
								? { work_id: workByKey.get(item_key)!.work_id }
								: {}),
							...(providerAssignment
								? {
										submission_state: providerAssignment.submission_state,
										submitted: providerAssignment.submitted,
										submitted_at: providerAssignment.submitted_at,
									}
								: {}),
						},
						done.get(identity.canonical(item_key)),
					),
					text(course.section_id),
					text(record(input.target).today),
					planningCalendarDate(providerAssignment?.due ?? event.start) ?? "",
				);
			}),
			assignments: assignments.map((assignment) => {
				const sourceDue =
					"due" in assignment
						? assignment.due
						: (record(assignment.provider_metadata).source_due ??
							assignment.due_at ??
							assignment.due_local ??
							assignment.due_date);
				const item_key = identity.canonical(text(assignment.item_key));
				relevantKeys.add(identity.canonical(item_key));
				const work = workByKey.get(item_key);
				const manual = record(work?.manual_state);
				const titleOverride = text(manual.title_override).trim();
				const dueOverride = text(manual.due_override_at).trim();
				const due = dueOverride || sourceDue;
				const dueAt = instant(due);
				const dueDate = planningCalendarDate(due);
				const result: Row = normalizeLifecycle(
					resolvedAssignment(
						{
							...assignment,
							...(titleOverride ? { title: titleOverride } : {}),
							pre_cutover_history: preCutover(due, work),
							requirement:
								manual.requirement_override ||
								work?.requirement ||
								assignment.requirement,
							has_conflict: work?.has_conflict,
							manual_note: manual.manual_note,
							item_key,
							...(work ? { work_id: work.work_id } : {}),
						},
						done.get(identity.canonical(item_key)),
					),
					text(course.section_id),
					text(record(input.target).today),
					dueDate ?? "",
				);
				const provider_metadata: Row = { ...record(assignment.provider_metadata) };
				for (const key of secondary) {
					if (key in result) {
						provider_metadata[key] = result[key];
						delete result[key];
					}
				}
				provider_metadata.source_due = sourceDue ?? null;
				if (titleOverride && !("source_title" in provider_metadata))
					provider_metadata.source_title = assignment.title ?? null;
				delete result.due;
				if (dueOverride) delete result.due_local;
				return {
					...result,
					due_at: dueAt,
					...(!dueAt && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text(due))
						? { due_local: planningTime(text(due)) }
						: {}),
					due_date: dueDate,
					due_timezone_state: dueAt ? "EXPLICIT" : "UNKNOWN",
					provider_metadata,
					selection_mode: "COLLECTOR_CACHE",
					selection_reason:
						"Provider cache may include assignments outside the requested teacher-anchor window; inspect due before scheduling.",
				};
			}),
		};
	});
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
		pending_todos: [
			...rows(input.pending_todos),
			...rows(input.todos).filter((task) => task.status === "PENDING"),
		],
		course_coverage: rows(input.course_coverage),
		source_context: sourceRows.filter((row) => row.source_authority === "CURRENT"),
		historical_source_context: sourceRows.filter(
			(row) => row.source_authority === "HISTORICAL",
		),
		source_document_context: sourceDocumentRows.map(
			({
				source_url,
				last_success_at,
				truncated_line: _truncatedLine,
				repeated_fragments: _repeatedFragments,
				...row
			}) => {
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
				({ status, canonical_status, ...row }) => {
					const completed =
						status === undefined ? row.completion_state === "DONE" : status === "DONE";
					return normalizeLifecycle(
						{
							...row,
							trusted_assessment: trustedCourseAssessment(row),
							source_evidence: rows(row.evidence ?? row.source_evidence)
								.map((evidence) =>
									Object.fromEntries(
										[
											"evidence_id",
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
											"source_text_excerpt",
											"source_text_truncated",
											"active",
										]
											.filter(
												(key) =>
													evidence[key] !== undefined &&
													evidence[key] !== "",
											)
											.map((key) => [key, evidence[key]]),
									),
								)
								.filter((evidence) => Object.keys(evidence).length),
							record_state: canonical_status ?? row.record_state,
							completion_state: completed ? "DONE" : "NOT_DONE",
							actionability: completed
								? "COMPLETED"
								: row.has_conflict
									? "AMBIGUOUS"
									: row.requirement === "OPTIONAL"
										? "INFORMATIONAL"
										: "ACTIONABLE",
							resolution_basis: completed ? "MANUAL_STATE" : "SOURCE_EVIDENCE",
						},
						text(row.section_id),
						text(record(input.target).today),
						text(row.assessment_date) || planningCalendarDate(row.due_at) || "",
					);
				},
			),
		},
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
			const mode =
				selection(event.start, event.end) ||
				(event.actionability === "ACTIONABLE" &&
				event.completion_state !== "DONE" &&
				date(event.start) &&
				date(event.start)! < text(range.from)
					? "PAST_DUE_PROVIDER_EVIDENCE"
					: null);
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
			const mode =
				(record(assignment).planning_status === "HISTORICAL" &&
				record(assignment).assessment_kind
					? "HISTORICAL_ASSESSMENT"
					: null) ||
				selection(assignment.due_date, assignment.due_date) ||
				(record(assignment).completion_state !== "DONE" &&
				record(assignment).actionability !== "INFORMATIONAL" &&
				assignment.due_date &&
				assignment.due_date < text(range.from)
					? "PAST_DUE_PROVIDER_EVIDENCE"
					: null);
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
	// Canonical SCHOOL work survives provider cache rotation. Only exact identities
	// already projected above suppress this fallback; unfinished work never ages out.
	const representedWorkIds = new Set(
		[...assignments, ...events].map((item) => text(record(item).work_id)),
	);
	const representedKeys = new Set(
		[...assignments, ...events].map((item) => identity.canonical(text(record(item).item_key))),
	);
	const school_work = canonicalWorks
		.filter(
			(work) =>
				(!Array.isArray(work.provider_keys) ||
					!work.provider_keys.length ||
					work.provider_keys.some(
						(key) =>
							workByKey.get(identity.canonical(String(key)))?.work_id ===
							work.work_id,
					)) &&
				!representedWorkIds.has(text(work.work_id)) &&
				!(
					Array.isArray(work.provider_keys) &&
					work.provider_keys.some((key) =>
						representedKeys.has(identity.canonical(String(key))),
					)
				),
		)
		.map((work) => {
			const keys = Array.isArray(work.provider_keys) ? work.provider_keys.map(String) : [];
			const state = record(work.manual_state);
			const transitions = keys
				.map((key) => done.get(identity.canonical(key)))
				.filter(Boolean) as Row[];
			transitions.sort((a, b) => text(b.marked_at).localeCompare(text(a.marked_at)));
			const completed = transitions[0]
				? transitions[0].done === true
				: state.status === "DONE";
			const provider = rows(work.provider_assignments)[0] ?? {};
			const dueOverride = text(state.due_override_at).trim();
			const due = dueOverride || work.due_at;
			return normalizeLifecycle(
				{
					provider_metadata: provider,
					manual_completion_state: transitions[0]
						? completed
							? "DONE"
							: "NOT_DONE"
						: (state.status ?? "UNKNOWN"),
					work_id: work.work_id,
					section_id: work.section_id,
					course_name: work.course_name,
					title: text(state.title_override).trim() || work.title,
					due_at: due,
					provider_keys: keys,
					completion_state: completed
						? "DONE"
						: state.status || transitions[0] || !preCutover(due, work)
							? "NOT_DONE"
							: "UNKNOWN",
					planning_status: completed
						? "COMPLETED"
						: state.status || transitions[0] || !preCutover(due, work)
							? undefined
							: "HISTORICAL",
					resolution_basis:
						state.status || transitions[0]
							? "MANUAL_STATE"
							: preCutover(due, work)
								? "PRE_CUTOVER_HISTORY"
								: "SOURCE_EVIDENCE",
					requirement: state.requirement_override || work.requirement,
					actionability: completed
						? "COMPLETED"
						: work.has_conflict ||
							  (state.requirement_override || work.requirement) === "CONDITIONAL"
							? "AMBIGUOUS"
							: (state.requirement_override || work.requirement) === "OPTIONAL" ||
								  (!state.status && !transitions[0] && preCutover(due, work)) ||
								  work.work_type === "EVENT"
								? "INFORMATIONAL"
								: "ACTIONABLE",
					has_conflict: work.has_conflict,
					...(completed
						? { completed_at: transitions[0]?.marked_at ?? state.status_set_at }
						: {}),
					record_state: work.canonical_status,
					manual_note: state.manual_note,
				},
				text(work.section_id),
				text(record(input.target).today),
				planningCalendarDate(dueOverride || (provider.due ?? work.due_at)) ?? "",
			);
		})
		.filter((work) => work.completion_state !== "DONE" || work.has_conflict);
	const from = planningCalendarDate(range.from),
		to = planningCalendarDate(range.to);
	const cutoff = from
		? new Date(Date.parse(`${from}T12:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10)
		: null;
	const identityMetadata = new Map<string, Row>();
	for (const course of courses)
		for (const item of rows([...course.assignments, ...course.events]))
			identityMetadata.set(identity.canonical(text(item.item_key)), {
				...item,
				section_id: course.section_id,
				course_name: course.course_name,
			});
	const sourceEvidence: Row[] = [...sourceRows, ...sourceDocumentRows];
	const normalizedMention = (value: unknown) =>
		text(value).normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
	// Normalize large literal documents once, not once per completion reference.
	const sourceMentions = sourceEvidence.map((source) => ({
		section_id: source.section_id,
		mentions: [source.text, source.manual_note].map(normalizedMention),
	}));
	const completionRelevant = (row: Row) => {
		const key = identity.canonical(text(row.item_key));
		if (relevantKeys.has(key)) return true;
		const section =
			text(workByKey.get(key)?.section_id) ||
			key.match(/^(?:source|section):([^:]+):/)?.[1] ||
			key.match(/^schoology:assignment:([^:]+):/)?.[1];
		const title = normalizedMention(row.title);
		return sourceMentions.some(
			(source) =>
				title &&
				(!section || source.section_id === section) &&
				source.mentions.some((value) => value.includes(title)),
		);
	};
	// A few older same-course exclusion references allow semantic repeats to be
	// recognized without shipping the entire ledger. This selects evidence only;
	// it does not establish equivalence or propagate completion.
	const oldReferences = new Set<Row>();
	const retainedBySection = new Map<string, number>();
	for (const row of [...canonicalDone.values()].sort((a, b) =>
		text(b.marked_at).localeCompare(text(a.marked_at)),
	)) {
		const section =
			text(workByKey.get(identity.canonical(text(row.item_key)))?.section_id) ||
			text(row.item_key).match(/^(?:source|section):([^:]+):/)?.[1] ||
			text(row.item_key).match(/^schoology:assignment:([^:]+):/)?.[1] ||
			text(row.course_name);
		if (
			row.done === true &&
			section &&
			sourceEvidence.some(
				(source) => source.section_id === section || source.course_name === section,
			) &&
			(retainedBySection.get(section) ?? 0) < 5
		) {
			oldReferences.add(row);
			retainedBySection.set(section, (retainedBySection.get(section) ?? 0) + 1);
		}
	}

	const completed_reference = [...canonicalDone.values()]
		.filter((row) => {
			if (row.done !== true) return false;
			const day = planningCalendarDate(row.marked_at);
			return (
				completionRelevant(row) ||
				oldReferences.has(row) ||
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
				...(row.marked_at ? { marked_at: row.marked_at } : {}),
				...(row.work_id ? { work_id: row.work_id } : {}),
				title: row.title || meta.title || row.item_key,
				section_id: section || null,
				course_name: row.course_name || meta.course_name || null,
				completion_state: "DONE",
			};
		});
	// Keep source evidence intact but expose each explicitly linked unfinished job
	// once. Additional representations are references, never independent actions.
	const equivalenceRoots = new Map<string, string>();
	for (const link of rows(input.completion_aliases)) {
		equivalenceRoots.set(identity.canonical(text(link.alias_key)), text(link.item_key));
		equivalenceRoots.set(identity.canonical(text(link.item_key)), text(link.item_key));
	}
	const representatives = new Map<string, string>();
	for (const item of [
		...assignments,
		...manualTasks,
		...todos,
		...events,
		...school_work,
		...rows(result.college.work_items),
		...sourceRows.flatMap((row) => row.planning_tasks),
		...sourceDocumentRows.flatMap((row) => row.planning_tasks),
	] as Row[]) {
		if (item.completion_state === "DONE") continue;
		const key =
			text(item.item_key) ||
			(item.work_id ? `work:${item.work_id}` : item.task_id ? `manual:${item.task_id}` : "");
		const root =
			equivalenceRoots.get(identity.canonical(key)) ??
			(item.work_id ? equivalenceRoots.get(`work:${item.work_id}`) : undefined);
		if (!root) continue;
		item.equivalence_group_id = root;
		const representative = representatives.get(root);
		if (representative) {
			item.actionability = "INFORMATIONAL";
			if (item.planning_status === "ACTION_REQUIRED") item.planning_status = "INFORMATIONAL";
			item.equivalent_to = representative;
		} else representatives.set(root, key);
	}

	const unresolved = [
		...new Map(
			[
				...courses.flatMap((course) => course.assignments),
				...school_work,
				...rows(result.college.work_items),
			]
				.filter((item) => record(item).assessment_candidate)
				.map((item) => [record(item).work_id, item]),
		).values(),
	].map((value) => {
		const item = record(value);
		return {
			work_id: item.work_id,
			item_key: item.item_key,
			title: item.title,
			section_id: item.section_id,
			course_name: item.course_name,
			...record(item.assessment_candidate),
		};
	});
	return {
		...result,
		assessment_questions: unresolved,
		completed_reference,
		manual_done: rows(input.manual_done).filter(
			(row) => includeHistory || completionRelevant(row),
		),
		planning_evidence: {
			manual_school_tasks: manualTasks,
			school_work,
			general_todos: todos,
			schoology_assignments: assignments.map(
				({ selection_reason: _selectionReason, ...assignment }) => assignment,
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
		schoology: {
			...result.schoology,
			courses: courses.map((course) => ({
				...course,
				events: events.filter((event) => event.section_id === course.section_id),
			})),
		},
	};
}
