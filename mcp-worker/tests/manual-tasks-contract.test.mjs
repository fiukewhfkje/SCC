import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	CONTEXT_SEMANTICS,
	CREATE_MANUAL_TASK_TOOL_DESCRIPTION,
	CREATE_TODO_TOOL_DESCRIPTION,
	DELETE_MANUAL_TASK_TOOL_DESCRIPTION,
	dateInNewYork,
	getProductionContext,
	GET_CONTEXT_TOOL_DESCRIPTION,
	SCC_TOOL_NAMES,
	SET_MANUAL_TASK_STATUS_TOOL_DESCRIPTION,
	UPDATE_MANUAL_TASK_TOOL_DESCRIPTION,
	runManualTaskMutation,
} from "../src/index.ts";

test("the first-class ManualTask MCP tools expose the intended contract", () => {
	assert.deepEqual(
		[
			SCC_TOOL_NAMES.CREATE_MANUAL_TASK,
			SCC_TOOL_NAMES.CREATE_TODO,
			SCC_TOOL_NAMES.UPDATE_MANUAL_TASK,
			SCC_TOOL_NAMES.SET_MANUAL_TASK_STATUS,
			SCC_TOOL_NAMES.DELETE_MANUAL_TASK,
		],
		[
			"create_manual_task",
			"create_todo",
			"update_manual_task",
			"set_manual_task_status",
			"delete_manual_task",
		],
	);
	for (const description of [
		CREATE_MANUAL_TASK_TOOL_DESCRIPTION,
		CREATE_TODO_TOOL_DESCRIPTION,
		UPDATE_MANUAL_TASK_TOOL_DESCRIPTION,
		SET_MANUAL_TASK_STATUS_TOOL_DESCRIPTION,
		DELETE_MANUAL_TASK_TOOL_DESCRIPTION,
	]) {
		assert.match(description, /mutation_id/i);
		assert.match(description, /idempoten|retry/i);
	}
	assert.match(CREATE_MANUAL_TASK_TOOL_DESCRIPTION, /exact ISO/i);
	assert.match(CREATE_MANUAL_TASK_TOOL_DESCRIPTION, /11:59 PM America\/New_York/i);
	assert.match(CREATE_MANUAL_TASK_TOOL_DESCRIPTION, /ChatGPT|caller/i);
	assert.match(CREATE_MANUAL_TASK_TOOL_DESCRIPTION, /does not parse natural-language/i);
	assert.match(CREATE_TODO_TOOL_DESCRIPTION, /GENERAL personal todo/i);
	assert.match(CREATE_TODO_TOOL_DESCRIPTION, /not reminders/i);
	assert.match(UPDATE_MANUAL_TASK_TOOL_DESCRIPTION, /null/i);
	assert.match(UPDATE_MANUAL_TASK_TOOL_DESCRIPTION, /only supplied fields/i);
	assert.match(SET_MANUAL_TASK_STATUS_TOOL_DESCRIPTION, /ACTIVE.*DONE/i);
	assert.match(DELETE_MANUAL_TASK_TOOL_DESCRIPTION, /soft-delete/i);
	assert.match(GET_CONTEXT_TOOL_DESCRIPTION, /SCHOOL manual tasks/i);
	assert.match(GET_CONTEXT_TOOL_DESCRIPTION, /GENERAL todos stay separate/i);
	assert.match(
		GET_CONTEXT_TOOL_DESCRIPTION,
		/regardless of source availability or similar imported titles/i,
	);
	assert.equal(CONTEXT_SEMANTICS.manual_tasks_are_first_class_work, true);
	assert.equal(CONTEXT_SEMANTICS.manual_tasks_are_user_authority, true);
	assert.equal(CONTEXT_SEMANTICS.general_todos_are_first_class_manual_tasks, true);
	assert.equal(CONTEXT_SEMANTICS.general_todos_are_separate_from_manual_school_tasks, true);
	assert.equal(CONTEXT_SEMANTICS.general_todos_are_not_reminders, true);
	assert.equal(CONTEXT_SEMANTICS.manual_task_semantic_deduplication_is_model_owned, true);
});

test("ManualTask registration uses write annotations and explicit nullable patch fields", () => {
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	for (const name of [
		"CREATE_MANUAL_TASK",
		"CREATE_TODO",
		"UPDATE_MANUAL_TASK",
		"SET_MANUAL_TASK_STATUS",
		"DELETE_MANUAL_TASK",
	]) {
		assert.match(source, new RegExp(`SCC_TOOL_NAMES\\.${name}`));
	}
	assert.match(source, /due_at:[\s\S]*?\.nullable\(\)\.optional\(\)/);
	assert.match(source, /note:[\s\S]*?\.nullable\(\)\.optional\(\)/);
	assert.match(source, /title: "Create Manual School Task"[\s\S]*?readOnlyHint: false/);
	assert.match(source, /title: "Delete Manual School Task"[\s\S]*?destructiveHint: true/);
});

test("the ManualTask fast path makes one local Durable Object call and no downstream request", async () => {
	const calls = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () => {
		throw new Error("ManualTask CRUD must not call a provider or Google");
	};
	try {
		const result = await runManualTaskMutation(
			{
				SCC_SQLITE: {
					getByName() {
						return {
							async fetch(url, init) {
								calls.push({
									url: String(url),
									body: JSON.parse(String(init.body)),
								});
								return Response.json({
									ok: true,
									result: {
										authority: "SQLITE",
										changed: true,
										replay: false,
										task: { task_id: "manual-task:test" },
									},
								});
							},
						};
					},
				},
			},
			"create_manual_task",
			{ section_id: "section:stats", title: "Task", mutation_id: "manual_fast_path" },
			"test-user",
		);
		assert.equal(calls.length, 1);
		assert.match(calls[0].url, /\/manual-tasks\/mutate-v2$/);
		assert.equal(calls[0].body.input.title, "Task");
		assert.equal(result.downstream_mirror.status, "NOT_CONFIGURED_NOT_REQUIRED");
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("the repository create path has no imported-work, provider, source-scan, or fuzzy dedupe call", () => {
	const source = readFileSync(new URL("../src/scc-sqlite.ts", import.meta.url), "utf8");
	const start = source.indexOf("private applyManualTaskMutation(");
	const end = source.indexOf("\n\tprivate entityVersion(", start);
	assert.ok(start > 0 && end > start);
	const implementation = source.slice(start, end);
	for (const forbidden of [
		"work_items",
		"work_evidence",
		"reconciliation",
		"sources",
		"collector",
		"Schoology",
		"Blackboard",
		"Google",
		"fuzzy",
		"embedding",
	]) {
		assert.doesNotMatch(implementation, new RegExp(forbidden, "i"), forbidden);
	}
	assert.match(implementation, /resolveHighSchoolSection/);
	assert.match(implementation, /INSERT INTO manual_tasks/);
});

test("normal get_context preserves the dedicated manual_tasks branch", async () => {
	const today = dateInNewYork();
	const task = {
		task_id: "manual-task:context",
		section_id: "section:stats",
		course_name: "AP Statistics",
		title: "Outlines 1.0–1.4",
		due_at: null,
		status: "ACTIVE",
		note: null,
		origin: "USER",
	};
	const structuredSource = {
		source_ref: "SCCSRC2|HOME|section:stats|2026-08-31",
		section_id: "section:stats",
		date: today,
		text: "Review | Problems 1–10",
		structure: {
			kind: "TABLE_ROW",
			cells: [
				{ index: 0, header: "Classwork", text: "Review" },
				{ index: 1, header: "Homework", text: "Problems 1–10" },
			],
		},
	};
	const unstructuredSource = {
		source_ref: "SCCSRC2|HOME|section:stats|2026-09-01",
		section_id: "section:stats",
		date: today,
		text: "Ordinary teacher text",
		structure: {},
	};
	const response = await getProductionContext(
		{
			SCC_SQLITE: {
				getByName() {
					return {
						async fetch() {
							return Response.json({
								context: {
									target: { today, requested_range: { from: today, to: today } },
									source_context: [structuredSource, unstructuredSource],
									source_health: [],
									source_system: {},
									manual_done: [],
									manual_tasks: [task],
									todos: [],
									configured_courses: [
										{
											course_name: "AP Statistics",
											section_id: "section:stats",
										},
									],
									schoology: { courses: [] },
									college: {
										courses: [],
										sources: [],
										work_items: [],
										reconciliation: [],
										integrity: { ok: true },
									},
								},
								snapshot: {},
							});
						},
					};
				},
			},
		},
		today,
		today,
	);
	assert.deepEqual(response.manual_tasks, [
		{
			...task,
			completion_state: "NOT_DONE",
			actionability: "ACTIONABLE",
			resolution_basis: "MANUAL_TASK_STATE",
		},
	]);
	assert.deepEqual(
		response.source_context.map((row) => ({
			text: row.text,
			structure: row.structure,
			source_ref: row.source_ref,
		})),
		[structuredSource, unstructuredSource].map((row) => ({
			text: row.text,
			structure: row.structure,
			source_ref: row.source_ref,
		})),
	);
	assert.equal(response.source_context[0].anchor_date, today);
});
