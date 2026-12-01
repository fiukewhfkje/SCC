import { normalizedGoogleText } from "./collectors/google-structure.ts";
import { planningTime } from "./planning-context.ts";
type Row = Record<string, unknown>;
const record = (value: unknown): Row =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(record) : []);
const pick = (row: Row, keys: string[]) =>
	Object.fromEntries(keys.filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));

const completionEffects = (row: Row) =>
	rows(row.planning_tasks)
		.filter(
			(task) =>
				task.resolution_basis === "MANUAL_DONE" || task.completion_state === "NOT_DONE",
		)
		.map((task) => ({
			...pick(task, [
				"item_key",
				"completion_state",
				"actionability",
				"equivalent_to",
				"equivalence_group_id",
				"resolution_basis",
			]),
			title: record(task.source_task).title ?? task.title,
		}));
// Only exact redundant text is removed; headers, links and other structure survive.
export function compactStructure(value: unknown, rawText: unknown): Row | undefined {
	const structure = record(value),
		out = { ...structure };
	for (const key of ["cells", "paragraphs"]) {
		const parts = rows(structure[key]);
		if (parts.length === 1 && parts[0].text === rawText) {
			const { text: _, index: __, ...meaning } = parts[0];
			if (Object.keys(meaning).length) out[key] = [meaning];
			else delete out[key];
		}
	}
	return Object.keys(out).some((key) => key !== "kind") ? out : undefined;
}
export function flatPlanningContext(input: Row) {
	const evidence = record(input.planning_evidence);
	const manual = (value: unknown) =>
		rows(value).map((task) =>
			pick(task, [
				"task_id",
				"entity_version",
				"task_scope",
				"section_id",
				"course_name",
				"title",
				"due_at",
				"activate_at",
				"status",
				"note",
				"selection_mode",
				"completion_state",
				"actionability",
				"equivalent_to",
				"equivalence_group_id",
				"resolution_basis",
				"possible_duplicates",
				"capture",
			]),
		);
	const college = rows(record(input.college).work_items);
	const completedCollege = college.filter((work) => work.completion_state === "DONE");
	return {
		view: "planning",
		target: input.target,
		planning_evidence: {
			manual_school_tasks: manual(evidence.manual_school_tasks),
			general_todos: manual(evidence.general_todos),
			schoology_assignments: rows(evidence.schoology_assignments).map((item) =>
				pick(
					{
						...item,
						published: item.published ?? null,
						available: item.available ?? null,
					},
					[
						"item_key",
						"assignment_id",
						"type",
						"grade_item_id",
						"assessment_kind",
						"assessment_basis",
						"assessment_classification",
						"assessment_candidate",
						"assessment_date",
						"planning_status",
						"work_id",
						"section_id",
						"course_name",
						"title",
						"description",
						"due_at",
						"due_date",
						"due_timezone_state",
						"due_local",
						"published",
						"available",
						"submission_state",
						"manual_note",
						"manual_completion_state",
						"completion_state",
						"actionability",
						"equivalent_to",
						"equivalence_group_id",
						"resolution_basis",
						"selection_mode",
					],
				),
			),
			teacher_rows: [
				...rows(input.source_context),
				...rows(input.historical_source_context),
			].map((row) => ({
				...pick(row, [
					"source_ref",
					"source_id",
					"section_id",
					"course_name",
					"anchor_date",
					"source_authority",
					"text",
					"manual_note",
				]),
				...(compactStructure(row.structure, row.text)
					? { structure: compactStructure(row.structure, row.text) }
					: {}),
				completion_effects: completionEffects(row),
			})),
			teacher_document_context: rows(input.source_document_context).map((row) => ({
				completion_effects: completionEffects(row),
				...pick(row, [
					"source_document_context_id",
					"source_id",
					"section_id",
					"course_name",
					"excerpt",
					"omitted_lines",
					"review_required",
					"detail_access",
					"text",
				]),
				...(compactStructure(row.structure, row.text)
					? { structure: compactStructure(row.structure, row.text) }
					: {}),
			})),
			college_work: college
				.filter((work) => work.completion_state !== "DONE")
				.map((work) =>
					pick(work, [
						"work_id",
						"course_id",
						"course_name",
						"title",
						"work_type",
						"notes",
						"source_evidence",
						"due_source",
						"requirement",
						"due_mode",
						"due_at",
						"assessment_date",
						"assessment_kind",
						"assessment_basis",
						"available_from",
						"available_until",
						"late_until",
						"has_conflict",
						"manual_note",
						"selection_mode",
						"record_state",
						"completion_state",
						"actionability",
						"planning_status",
						"equivalent_to",
						"equivalence_group_id",
						"resolution_basis",
					]),
				),
			completed_college_work: completedCollege.map((work) =>
				pick(work, ["work_id", "course_id", "title", "completion_state", "actionability"]),
			),
		},
		courses: rows(input.course_coverage).map((course) =>
			pick(course, [
				"course_id",
				"section_id",
				"course_name",
				"source_policy",
				"coverage_state",
				"schoology",
				"teacher_source",
				"discovery",
			]),
		),
		coverage_state: input.coverage_state,
		system_health: input.system_health,
		coverage_warnings: record(input.source_health_summary).warnings ?? [],
	};
}
export function fastDiagnostic(input: Row) {
	const collectors = record(input.collectors);
	return {
		view: "summary",
		overall: input.overall,
		authority: pick(record(input.authority), [
			"reachable",
			"canonical_read_authority",
			"canonical_write_authority",
			"schema_version",
		]),
		integrity: pick(record(input.integrity), [
			"ok",
			"unresolved_reconciliation",
			"duplicate_candidates",
			"orphaned_manual_state",
			"orphaned_evidence",
			"invalid_course_references",
			"manual_tasks",
			"source_history",
			"source_structure",
			"inbox",
		]),
		collectors: Object.fromEntries(
			Object.entries(collectors).map(([name, value]) => {
				const source = record(value);
				return [
					name,
					{
						...pick(source, ["status", "enabled", "configured"]),
						failures: rows(source.sources)
							.filter(
								(row) =>
									!["HEALTHY", "EXPECTED_DISABLED"].includes(String(row.status)),
							)
							.map((row) =>
								pick(row, [
									"source_id",
									"status",
									"last_error",
									"last_success_at",
									"last_known_good_available",
									"next_eligible_refresh_at",
								]),
							),
					},
				];
			}),
		),
		deployment: pick(record(input.deployment), [
			"worker_git_commit",
			"worker_version_id",
			"version_identity_state",
			"deployment_identity_state",
		]),
		warnings: input.warnings,
		errors: input.errors,
		detail_access: { tool: "diagnose_system", arguments: { view: "detailed" } },
	};
}

// Defaults are defined once in the output contract. No semantic classification occurs here.
export function fastPlanningContext(input: Row) {
	const flat = flatPlanningContext(input);
	const evidence = flat.planning_evidence;
	const omit = (row: Row, keys: string[]) =>
		Object.fromEntries(
			Object.entries(row).filter(
				([key, value]) =>
					!keys.includes(key) && value !== null && value !== "" && value !== undefined,
			),
		);
	const cleanItem = (row: Row) => {
		const item = omit(row, [
			"section_id",
			"course_name",
			"course_id",
			"source_id",
			"task_scope",
			"interpretation",
			"details_path",
			"provider_metadata",
			"completed",
			"completion_status",
			"submitted",
			"submitted_at",
			"grading_category",
		]);
		for (const key of ["title", "text", "type"]) if (row[key] === "") item[key] = "";
		if (item.selection_mode === "REQUESTED_RANGE") delete item.selection_mode;
		for (const key of ["manual_completion_state", "submission_state"])
			if (item[key] === "UNKNOWN") delete item[key];
		if (item.interpretation === "MODEL_OWNED") delete item.interpretation;
		if (item.item_key) {
			delete item.assignment_id;
			delete item.event_id;
			delete item.id;
		}
		if (item.has_end === Boolean(item.end) || item.has_end === Number(Boolean(item.end)))
			delete item.has_end;
		for (const field of [
			"due_at",
			"start",
			"end",
			"assessment_date",
			"available_from",
			"available_until",
			"late_until",
		])
			if (typeof item[field] === "string") item[field] = planningTime(item[field]);
		for (const [field, value] of Object.entries({
			published: 1,
			available: 1,
			has_conflict: false,
			record_state: "ACTIVE",
			due_mode: "DUE",
		}))
			if (item[field] === value) delete item[field];
		for (const field of ["published", "available", "has_conflict", "record_state", "due_mode"])
			if (row[field] === null) item[field] = null;

		if (item.work_id || item.item_key) {
			item.planning_status ??=
				item.completion_state === "DONE"
					? "COMPLETED"
					: item.actionability === "ACTIONABLE"
						? "ACTION_REQUIRED"
						: item.actionability === "INFORMATIONAL"
							? "INFORMATIONAL"
							: "AMBIGUOUS";
		}
		return item;
	};
	const groups = new Map<string, Row>();
	const course = (row: Row, college = false) => {
		const key = String(row.section_id || row.course_id || row.course_name || "UNSCOPED");
		let group = groups.get(key);
		if (!group) {
			// Only metadata belongs on the grouping node.
			group = {
				...pick(row, [
					"course_id",
					"section_id",
					"course_name",
					"source_policy",
					"coverage_state",
					"schoology",
					"teacher_source",
					"discovery",
				]),
				kind: college ? "COLLEGE" : "SCHOOL",
				manual_tasks: [],
				school_work: [],
				assignments: [],
				events: [],
				teacher_sources: [],
				completed_reference: [],
				college_work: [],
			};
			for (const field of ["course_id", "section_id", "course_name"])
				if (!group[field]) delete group[field];
			groups.set(key, group);
		}
		return group;
	};
	for (const metadata of flat.courses) course(metadata);
	for (const metadata of rows(record(input.college).courses)) course(metadata, true);
	const add = (name: string, value: unknown, college = false) => {
		for (const row of rows(value)) (course(row, college)[name] as Row[]).push(cleanItem(row));
	};
	add("manual_tasks", evidence.manual_school_tasks);
	add("school_work", record(input.planning_evidence).school_work);
	add("assignments", evidence.schoology_assignments);
	// Include explicit overlay state on events, which was absent in the old flat projection.
	add(
		"events",
		rows(record(input.planning_evidence).schoology_events).map((row) => {
			const event = cleanItem(row);
			if (event.type === "event") delete event.type;
			return {
				...event,
				...(row.type === "assignment" && row.event_id
					? { provider_event_id: row.event_id }
					: {}),
				section_id: row.section_id,
				course_name: row.course_name,
			};
		}),
	);
	for (const group of groups.values()) {
		const assignments = new Map(rows(group.assignments).map((item) => [item.item_key, item]));
		group.events = rows(group.events).filter((event) => {
			const assignment = assignments.get(event.item_key);
			if (!assignment || event.type !== "assignment") return true;
			// Preserve unique timing/metadata, without repeating identity/title/default completion.
			const extra = Object.fromEntries(
				Object.entries(event).filter(
					([key, value]) =>
						![
							"item_key",
							"type",
							"assignment_id",
							"manual_completion_state",
							"completion_state",
							"actionability",
							"equivalent_to",
							"equivalence_group_id",
							"resolution_basis",
						].includes(key) &&
						JSON.stringify(assignment[key]) !== JSON.stringify(value),
				),
			);
			if (Object.keys(extra).length) {
				if (!assignment.event) assignment.event = extra;
				else if (
					![assignment.event, ...rows(assignment.additional_events)].some(
						(value) => JSON.stringify(value) === JSON.stringify(extra),
					)
				) {
					assignment.additional_events = [...rows(assignment.additional_events), extra];
				}
			}
			return false;
		});
	}
	add("college_work", evidence.college_work, true);
	const represented = new Set<unknown>(
		[
			...rows(evidence.schoology_assignments),
			...rows(evidence.completed_college_work).map<Row>((row) => ({
				...row,
				item_key: `work:${row.work_id}`,
			})),
			...rows(record(input.planning_evidence).schoology_events),
			...[...rows(evidence.teacher_rows), ...rows(evidence.teacher_document_context)].flatMap(
				(row) => rows(row.completion_effects),
			),
		]
			.filter((item) => item.completion_state === "DONE")
			.map((item) => item.item_key),
	);
	// Persisted exact aliases can make a legacy completion a shadow of a fact
	// already present in this payload. Keep the ledger in detail, not a fake course.
	const links = rows(input.completion_aliases);
	let changed = true;
	while (changed) {
		changed = false;
		for (const link of links) {
			if (represented.has(link.alias_key) || represented.has(link.item_key)) {
				for (const key of [link.alias_key, link.item_key]) {
					if (!represented.has(key)) {
						represented.add(key);
						changed = true;
					}
				}
			}
		}
	}
	const generalCompleted: Row[] = [];

	add("completed_reference", evidence.completed_college_work, true);
	const sources = new Map<string, Row>();
	for (const row of [
		...rows(evidence.teacher_rows),
		...rows(evidence.teacher_document_context),
	]) {
		const group = course(row);
		const key = JSON.stringify([group.section_id || group.course_id, row.source_id]);
		let source = sources.get(key);
		if (!source) {
			source = { ...omit(pick(row, ["source_id"]), []), rows: [], document_excerpts: [] };
			sources.set(key, source);
			(group.teacher_sources as Row[]).push(source);
		}
		const item = cleanItem(row);
		const structure = record(item.structure);
		if (Array.isArray(structure.cells))
			item.structure = {
				...structure,
				cells: rows(structure.cells).map((cell, index) =>
					cell.index === index
						? Object.fromEntries(
								Object.entries(cell).filter(([key]) => key !== "index"),
							)
						: cell,
				),
			};
		if (Array.isArray(item.completion_effects))
			item.completion_effects = [
				...new Map(
					rows(item.completion_effects)
						.map(cleanItem)
						.map((effect) => [JSON.stringify(effect), effect]),
				).values(),
			];
		if (Array.isArray(item.completion_effects) && !item.completion_effects.length)
			delete item.completion_effects;
		// Multi-action prose stays whole; known exact completion effects carry their stable keys.
		const cells = rows(record(item.structure).cells);
		if (
			cells.length &&
			cells.every((cell) => typeof cell.text === "string") &&
			cells
				.map((cell) => normalizedGoogleText(cell.text))
				.filter(Boolean)
				.join(" | ") === item.text
		)
			delete item.text;
		if (
			cells.length > 1 &&
			cells.every(
				(cell) =>
					typeof cell.header === "string" &&
					cell.header &&
					!/^\d+$/.test(cell.header) &&
					typeof cell.text === "string" &&
					Object.keys(cell).every((key) => ["header", "text"].includes(key)),
			) &&
			new Set(cells.map((cell) => cell.header)).size === cells.length &&
			Object.keys(record(item.structure)).every((key) => ["kind", "cells"].includes(key))
		) {
			item.columns = Object.fromEntries(
				cells.map((cell) => [String(cell.header), cell.text]),
			);
			if (
				cells
					.map((cell) => cell.text)
					.filter(Boolean)
					.join(" | ") === item.text
			)
				delete item.text;
			delete item.structure;
		}
		const destination = row.source_ref ? "rows" : "document_excerpts";
		(source[destination] as Row[]).push(item);
	}
	for (const item of rows(input.completed_reference)) {
		if (represented.has(item.item_key)) continue;
		// Only explicit IDs or exact existing course metadata can group a legacy fact.
		const group =
			groups.get(String(item.section_id || item.course_id || "")) ??
			[...groups.values()].find(
				(group) => item.course_name && group.course_name === item.course_name,
			);
		if (group) (group.completed_reference as Row[]).push(cleanItem(item));
		else generalCompleted.push(cleanItem(item));
	}
	for (const group of groups.values()) {
		for (const field of ["assignments", "events"]) {
			group[field] = rows(group[field]).filter((item) => {
				if (item.completion_state !== "DONE" || item.has_conflict) return true;
				(group.completed_reference as Row[]).push(
					pick(item, ["work_id", "item_key", "title"]),
				);
				return false;
			});
		}
		group.completed_reference = [
			...new Map(
				rows(group.completed_reference).map((item) => [
					String(item.work_id || item.item_key),
					item,
				]),
			).values(),
		];
		for (const done of rows(group.completed_reference)) {
			delete done.completion_state;
			delete done.actionability;
			delete done.planning_status;
		}
		const policy = record(group.source_policy);
		if (group.discovery === policy.discovery) delete group.discovery;
		for (const [field, policyField] of [
			["schoology", "schoology"],
			["teacher_source", "teacher_document"],
		]) {
			const state = record(group[field]);
			if (state.expectation === policy[policyField]) {
				const { expectation: _, ...rest } = state;
				group[field] = rest;
			}
		}

		for (const key of [
			"manual_tasks",
			"school_work",
			"assignments",
			"events",
			"teacher_sources",
			"completed_reference",
			"college_work",
		])
			if (!(group[key] as Row[]).length) delete group[key];
		for (const source of rows(group.teacher_sources))
			for (const key of ["rows", "document_excerpts"])
				if (!(source[key] as Row[]).length) delete source[key];
	}
	return {
		view: "planning",
		timezone: "America/New_York",
		planning_contract_version: "4.0",
		target: flat.target,
		planning_evidence: {
			courses: [...groups.values()],
			general_todos: rows(evidence.general_todos).map(cleanItem),
			...(generalCompleted.length ? { general_completed_reference: generalCompleted } : {}),
		},
		coverage_state: flat.coverage_state,
		system_health: flat.system_health,
		coverage_warnings: flat.coverage_warnings,
	};
}
