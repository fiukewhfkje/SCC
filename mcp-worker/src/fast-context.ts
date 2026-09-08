type Row = Record<string, unknown>;
const record = (value: unknown): Row =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(record) : []);
const pick = (row: Row, keys: string[]) =>
	Object.fromEntries(keys.filter((key) => row[key] !== undefined).map((key) => [key, row[key]]));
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
				"status",
				"note",
				"selection_mode",
				"completion_state",
				"actionability",
				"resolution_basis",
				"possible_duplicates",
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
				pick(item, [
					"item_key",
					"assignment_id",
					"section_id",
					"course_name",
					"title",
					"description",
					"due_at",
					"due_date",
					"due_timezone_state",
					"published",
					"available",
					"submission_state",
					"manual_completion_state",
					"completion_state",
					"actionability",
					"resolution_basis",
					"selection_mode",
				]),
			),
			schoology_events: rows(evidence.schoology_events).map((item) =>
				pick(item, [
					"item_key",
					"event_id",
					"section_id",
					"course_name",
					"title",
					"description",
					"start",
					"end",
					"type",
					"all_day",
					"has_end",
					"selection_mode",
					"interpretation",
				]),
			),
			teacher_rows: rows(input.source_context).map((row) => ({
				...pick(row, [
					"source_ref",
					"source_id",
					"section_id",
					"course_name",
					"anchor_date",
					"text",
					"manual_note",
				]),
				...(compactStructure(row.structure, row.text)
					? { structure: compactStructure(row.structure, row.text) }
					: {}),
				completion_effects: rows(row.planning_tasks)
					.filter(
						(task) =>
							task.resolution_basis === "MANUAL_DONE" ||
							task.completion_state === "NOT_DONE",
					)
					.map((task) => ({
						...pick(task, [
							"item_key",
							"completion_state",
							"actionability",
							"resolution_basis",
						]),
						title: record(task.source_task).title ?? task.title,
					})),
			})),
			teacher_document_context: rows(input.source_document_context).map((row) => ({
				...pick(row, [
					"source_document_context_id",
					"source_id",
					"section_id",
					"course_name",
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
						"requirement",
						"due_mode",
						"due_at",
						"assessment_date",
						"available_from",
						"available_until",
						"late_until",
						"has_conflict",
						"manual_note",
						"selection_mode",
						"record_state",
						"completion_state",
						"actionability",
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
		detail_access: {
			tool: "get_context",
			arguments: {
				view: "detailed",
				include_history: true,
				...record(record(input.target).requested_range),
			},
			database_tool: "query_database_readonly",
		},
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
		]);
		for (const key of ["title", "text", "type"]) if (row[key] === "") item[key] = "";
		if (item.selection_mode === "REQUESTED_RANGE") delete item.selection_mode;
		for (const key of ["completion_state", "manual_completion_state", "submission_state"])
			if (item[key] === "UNKNOWN") delete item[key];
		if (item.actionability === "AMBIGUOUS") delete item.actionability;
		if (item.resolution_basis === "SOURCE_EVIDENCE") delete item.resolution_basis;
		if (item.interpretation === "MODEL_OWNED") delete item.interpretation;
		if (item.type === "event") delete item.type;
		if (item.completion_state === "DONE" && item.actionability === "COMPLETED")
			delete item.actionability;
		if (item.item_key) {
			delete item.assignment_id;
			delete item.event_id;
			delete item.id;
		}
		if (item.has_end === Boolean(item.end)) delete item.has_end;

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
	add("assignments", evidence.schoology_assignments);
	// Include explicit overlay state on events, which was absent in the old flat projection.
	add(
		"events",
		rows(record(input.planning_evidence).schoology_events).map((row) => ({
			...cleanItem(row),
			section_id: row.section_id,
			course_name: row.course_name,
		})),
	);
	add("college_work", evidence.college_work, true);
	const represented = new Set(
		[
			...rows(evidence.schoology_assignments),
			...rows(record(input.planning_evidence).schoology_events),
			...rows(evidence.teacher_rows).flatMap((row) => rows(row.completion_effects)),
		]
			.filter((item) => item.completion_state === "DONE")
			.map((item) => item.item_key),
	);
	add(
		"completed_reference",
		rows(input.completed_reference).filter((item) => !represented.has(item.item_key)),
	);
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
			source = { ...omit(pick(row, ["source_id"]), []), rows: [], document_context: [] };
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
			item.completion_effects = rows(item.completion_effects).map(cleanItem);
		if (Array.isArray(item.completion_effects) && !item.completion_effects.length)
			delete item.completion_effects;
		const original = rows(input.source_context).find(
			(original) => original.source_ref === row.source_ref,
		);
		const tasks = rows(original?.planning_tasks);
		if (tasks.length === 1 && tasks[0].title === row.text && tasks[0].item_key)
			item.item_key = tasks[0].item_key;
		// Multi-action prose stays whole; known exact completion effects carry their stable keys.
		const cells = rows(record(item.structure).cells);
		if (
			cells.length > 1 &&
			cells.every(
				(cell) =>
					typeof cell.header === "string" &&
					cell.header &&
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
		const destination = row.source_ref ? "rows" : "document_context";
		(source[destination] as Row[]).push(item);
	}
	for (const group of groups.values()) {
		for (const done of rows(group.completed_reference)) {
			delete done.completion_state;
			delete done.actionability;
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
			"assignments",
			"events",
			"teacher_sources",
			"completed_reference",
			"college_work",
		])
			if (!(group[key] as Row[]).length) delete group[key];
		for (const source of rows(group.teacher_sources))
			for (const key of ["rows", "document_context"])
				if (!(source[key] as Row[]).length) delete source[key];
	}
	return {
		view: "planning",
		target: flat.target,
		planning_evidence: {
			courses: [...groups.values()],
			general_todos: rows(evidence.general_todos).map(cleanItem),
		},
		coverage_state: flat.coverage_state,
		system_health: flat.system_health,
		coverage_warnings: flat.coverage_warnings,
		detail_access: flat.detail_access,
	};
}
