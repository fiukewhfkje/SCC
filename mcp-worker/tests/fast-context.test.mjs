import test from "node:test";
import assert from "node:assert/strict";
import { fastPlanningContext, compactStructure, fastDiagnostic } from "../src/fast-context.ts";
import { planningContext } from "../src/planning-context.ts";
import { sourceTaskItemKey } from "../src/manual-done.ts";

test("compact planning preserves independent manual authority and exact partial completion", async () => {
	const title = "Read chapter 2";
	const item_key = await sourceTaskItemKey({ title, section_id: "stats" });
	const input = {
		target: { today: "2026-09-07", requested_range: { from: "2026-09-01", to: "2026-09-14" } },
		manual_tasks: [
			{
				task_id: "manual",
				task_scope: "SCHOOL",
				status: "ACTIVE",
				title,
				section_id: "stats",
				entity_version: 3,
				possible_duplicates: [{ item_key: "assignment" }],
			},
			{ task_id: "done", status: "DONE" },
		],
		todos: [
			{ task_id: "todo", task_scope: "GENERAL", status: "ACTIVE", title: "Groceries" },
			{ task_id: "deleted", status: "DELETED" },
		],
		manual_done: [{ item_key, title, done: true }],
		source_context: [
			{
				source_ref: "opaque",
				section_id: "stats",
				source_authority: "CURRENT",
				date: "2026-09-07",
				text: `${title}; Submit chapter 2`,
				manual_note: "Bring calculator",
				structure: {
					kind: "TABLE_ROW",
					cells: [{ header: "Homework", text: `${title}; Submit chapter 2` }],
				},
			},
		],
		source_document_context: [
			{
				source_document_context_id: "doc",
				section_id: "stats",
				text: "Office hours Tuesday",
				structure: { paragraphs: [{ text: "Office hours Tuesday" }] },
			},
		],
		source_health_summary: {
			status: "DEGRADED",
			warnings: [{ warning_code: "UNAVAILABLE", section_id: "stats" }],
		},
		schoology: {
			courses: [
				{
					section_id: "stats",
					events: [
						{
							event_id: "book",
							title: "Book HW",
							description: "Problems 1–9",
							start: "2026-09-04",
							end: "2026-09-11",
							type: "event",
						},
						{
							event_id: "info",
							title: "Assembly",
							description: "Everyone welcome",
							start: "2026-09-07",
							end: "",
							type: "",
						},
					],
				},
			],
		},
	};
	const detailed = await planningContext(input, true);
	const before = JSON.stringify(detailed);
	const result = fastPlanningContext(detailed);
	const group = result.planning_evidence.courses.find((c) => c.section_id === "stats");
	const e = {
		manual_school_tasks: group.manual_tasks,
		general_todos: result.planning_evidence.general_todos,
		teacher_rows: group.teacher_sources[0].rows,
		teacher_document_context: group.teacher_sources[0].document_context,
		schoology_events: group.events,
	};
	assert.equal(e.manual_school_tasks[0].task_id, "manual");
	assert.equal(e.manual_school_tasks[0].entity_version, 3);
	assert.equal(e.manual_school_tasks[0].actionability, "ACTIONABLE");
	assert.deepEqual(e.manual_school_tasks[0].possible_duplicates, [{ item_key: "assignment" }]);
	assert.deepEqual(
		e.general_todos.map((t) => t.task_id),
		["todo"],
	);
	assert.equal(e.manual_school_tasks.length, 1);
	assert.equal(e.teacher_rows[0].text, input.source_context[0].text);
	assert.equal(e.teacher_rows[0].manual_note, "Bring calculator");
	assert.equal(e.teacher_rows[0].source_ref, "opaque");
	assert.equal(e.teacher_rows[0].structure.cells[0].header, "Homework");
	assert.deepEqual(
		e.teacher_rows[0].completion_effects.map((t) => [t.item_key, t.title, t.completion_state]),
		[[item_key, title, "DONE"]],
	);
	assert.equal(e.teacher_document_context[0].text, "Office hours Tuesday");
	assert.equal(e.schoology_events.length, 2);
	for (const original of input.schoology.courses[0].events) {
		const actual = e.schoology_events.find(
			(x) => x.item_key === (original.item_key ?? `schoology:event:${original.event_id}`),
		);
		for (const field of ["title", "description", "start", "end", "type"])
			assert.equal(actual[field] ?? (field === "type" ? "event" : ""), original[field]);
		assert.equal(actual.interpretation, undefined);
	}
	assert.equal(result.coverage_warnings[0].warning_code, "UNAVAILABLE");
	assert.equal(result.source_context, undefined);
	assert.deepEqual(result.detail_access.arguments, {
		view: "detailed",
		include_history: true,
		from: "2026-09-01",
		to: "2026-09-14",
	});
	assert.equal(JSON.stringify(detailed), before, "projection must not mutate retained detail");
});
test("structure compaction removes only exact redundant text and retains useful headers and links", () => {
	const structure = {
		kind: "TABLE_ROW",
		cells: [{ index: 0, text: "Read", header: "Classwork", url: "https://example.test" }],
	};
	assert.deepEqual(compactStructure(structure, "Read"), {
		kind: "TABLE_ROW",
		cells: [{ header: "Classwork", url: "https://example.test" }],
	});
	assert.deepEqual(compactStructure(structure, "Read more"), structure);
	assert.equal(
		compactStructure({ kind: "PARAGRAPH", paragraphs: [{ text: "Read" }] }, "Read"),
		undefined,
	);
});
test("college completion and mutation identities survive without duplicating forensic evidence", () => {
	const output = fastPlanningContext({
		college: {
			work_items: [
				{
					work_id: "next",
					title: "Next",
					completion_state: "UNKNOWN",
					actionability: "ACTIONABLE",
					selection_mode: "NEAREST_UPCOMING",
					evidence: [{ raw: "provenance" }],
				},
				{
					work_id: "done",
					title: "Done",
					completion_state: "DONE",
					actionability: "COMPLETED",
					evidence: [{ raw: "provenance" }],
				},
			],
		},
	});
	assert.equal(output.planning_evidence.courses[0].college_work[0].work_id, "next");
	assert.equal(
		output.planning_evidence.courses[0].college_work[0].selection_mode,
		"NEAREST_UPCOMING",
	);
	assert.equal(output.planning_evidence.courses[0].college_work[0].evidence, undefined);
	assert.deepEqual(output.planning_evidence.courses[0].completed_reference, [
		{ work_id: "done", title: "Done" },
	]);
});
test("quick diagnostics retain actual authority and failed-source recovery facts", () => {
	const result = fastDiagnostic({
		authority: { reachable: true, canonical_read_authority: "SQLITE" },
		integrity: { ok: false, orphaned_evidence: ["orphan"] },
		collectors: {
			school: {
				status: "FAILED",
				sources: [
					{
						source_id: "calc",
						status: "FAILED",
						last_error: "Timeout",
						last_known_good_available: true,
					},
					{ source_id: "healthy", status: "HEALTHY" },
				],
			},
		},
		warnings: ["stale"],
	});
	assert.equal(result.authority.reachable, true);
	assert.deepEqual(result.integrity.orphaned_evidence, ["orphan"]);
	assert.deepEqual(result.collectors.school.failures, [
		{
			source_id: "calc",
			status: "FAILED",
			last_error: "Timeout",
			last_known_good_available: true,
		},
	]);
	assert.deepEqual(result.warnings, ["stale"]);
});

test("readable column compaction preserves exact flattened text, headers and ambiguous topology", async () => {
	for (const cells of [
		[
			{ index: 0, header: "Classwork", text: "Read" },
			{ index: 1, header: "Homework", text: "Write" },
		],
		[
			{ index: 0, header: "Work", text: "Read" },
			{ index: 1, header: "Work", text: "Write" },
		],
	]) {
		const input = {
			target: {
				today: "2026-09-08",
				requested_range: { from: "2026-09-08", to: "2026-09-08" },
			},
			source_context: [
				{
					source_ref: "ref",
					section_id: "csa",
					text: "Read | Write",
					structure: { kind: "TABLE_ROW", cells },
					manual_note: "Bring calculator",
				},
			],
		};
		const detail = await planningContext(input);
		const before = JSON.stringify(detail);
		const row =
			fastPlanningContext(detail).planning_evidence.courses[0].teacher_sources[0].rows[0];
		assert.equal(
			row.text ?? Object.values(row.columns).filter(Boolean).join(" | "),
			"Read | Write",
		);
		if (cells[0].header !== cells[1].header)
			assert.deepEqual(row.columns, { Classwork: "Read", Homework: "Write" });
		else
			assert.deepEqual(
				row.structure.cells.map((c) => c.header),
				["Work", "Work"],
			);
		assert.equal(row.manual_note, "Bring calculator");
		assert.equal(row.source_ref, "ref");
		assert.equal(JSON.stringify(detail), before);
	}
});
