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
export function fastPlanningContext(input: Row) {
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
