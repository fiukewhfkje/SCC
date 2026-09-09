import test from "node:test";
import assert from "node:assert/strict";
import {
	resolveSourceTasks,
	resolvedAssignment,
	planningContext,
} from "../src/planning-context.ts";
import { sourceTaskItemKey } from "../src/manual-done.ts";
async function completion(title, section_id = "csa", due_date) {
	const item_key = await sourceTaskItemKey({
		title,
		section_id,
		...(due_date ? { due_date } : {}),
	});
	return new Map([[item_key, { item_key, title, done: true }]]);
}
test("completed AP Classroom reminder resolves by task key, preserving raw evidence", async () => {
	const row = {
		section_id: "csa",
		text: "Finish AP Classroom 1.0-1.8",
		source_authority: "CURRENT",
	};
	const tasks = await resolveSourceTasks(row, await completion("Finish AP Classroom 1.0-1.8"));
	assert.equal(tasks[0].actionability, "COMPLETED");
	assert.equal(tasks[0].completion_state, "DONE");
	assert.equal(tasks[0].evidence_text, row.text);
	assert.equal(row.text, "Finish AP Classroom 1.0-1.8");
});
test("one completed action never suppresses another task in the row", async () => {
	const tasks = await resolveSourceTasks(
		{ section_id: "csa", text: "Finish AP Classroom 1.0-1.8; Read chapter 2" },
		await completion("Finish AP Classroom 1.0-1.8"),
	);
	assert.equal(tasks.length, 2);
	assert.equal(tasks[0].actionability, "COMPLETED");
	assert.notEqual(tasks[1].actionability, "COMPLETED");
	assert.notEqual(tasks[0].item_key, tasks[1].item_key);
});
test("similar titles and different due identities are never silently completed", async () => {
	for (const done of [
		await completion("AP Classroom 1.0-1.9"),
		await completion("AP Classroom 1.0-1.8", "csa", "2026-09-03"),
	]) {
		const [task] = await resolveSourceTasks(
			{ section_id: "csa", text: "Finish AP Classroom 1.0-1.8" },
			done,
		);
		assert.equal(task.actionability, "AMBIGUOUS");
		assert.equal(task.completion_state, "UNKNOWN");
	}
});
test("provider submission outranks a not-done manual overlay", () => {
	const resolved = resolvedAssignment(
		{
			item_key: "provider:1",
			submission_state: "SUBMITTED",
			submitted_at: "2026-09-03T10:00:00Z",
		},
		{ done: false },
	);
	assert.equal(resolved.actionability, "COMPLETED");
	assert.equal(resolved.manual_completion_state, "NOT_DONE");
	assert.equal(resolved.submission_state, "SUBMITTED");
	assert.equal(resolved.resolution_basis, "PROVIDER_SUBMISSION");
});
test("historical reminders cannot resurrect completed or unknown work", async () => {
	const tasks = await resolveSourceTasks(
		{
			section_id: "csa",
			text: "Finish AP Classroom 1.0-1.8; Read chapter 2",
			source_authority: "HISTORICAL",
		},
		await completion("Finish AP Classroom 1.0-1.8"),
	);
	assert.deepEqual(
		tasks.map((t) => t.actionability),
		["COMPLETED", "INFORMATIONAL"],
	);
});
test("history and current evidence are separated without changing teacher cells or manual authority", async () => {
	const done = await completion("Finish AP Classroom 1.0-1.8");
	const manual = {
		task_id: "manual:1",
		task_scope: "SCHOOL",
		status: "ACTIVE",
		actionability: "ACTIONABLE",
	};
	const structure = {
		kind: "TABLE_ROW",
		cells: [{ text: "Finish AP Classroom 1.0-1.8", index: 0 }],
	};
	const input = {
		manual_tasks: [manual],
		todos: [],
		manual_done: [...done.values(), { item_key: "unrelated", done: true }],
		source_context: [
			{
				source_ref: "opaque",
				section_id: "csa",
				date: "2026-09-03",
				text: "Finish AP Classroom 1.0-1.8",
				structure,
				source_url: "document-id",
				source_authority: "CURRENT",
			},
			{
				source_ref: "old",
				section_id: "csa",
				date: "2026-09-02",
				text: "Read chapter 2",
				source_authority: "HISTORICAL",
			},
		],
		source_health: [
			{ source_id: "live", health_role: "CURRENT_COLLECTOR", status: "HEALTHY" },
			{ source_id: "old", status: "REFRESH_FAILED" },
		],
		source_health_summary: { status: "DEGRADED" },
		semantics: { static: true },
		source_system: { retired: "value" },
	};
	const result = await planningContext(input);
	assert.equal(result.source_context.length, 1);
	assert.equal(result.historical_source_context.length, 1);
	assert.deepEqual(result.source_context[0].structure, structure);
	assert.equal(result.source_context[0].source_locator, "document-id");
	assert.equal(result.source_context[0].source_url, null);
	assert.equal(result.source_context[0].anchor_date, "2026-09-03");
	assert.equal(result.source_context[0].date, undefined);
	assert.deepEqual(result.manual_tasks, [
		{ ...manual, completion_state: "NOT_DONE", resolution_basis: "MANUAL_TASK_STATE" },
	]);
	assert.equal(result.manual_done.length, 1);
	assert.equal(result.system_health, "HEALTHY");
	assert.equal(result.coverage_state, "INCOMPLETE");
	assert.equal(result.source_health[0].health_state, "HEALTHY");
	assert.equal(result.historical_source_health[0].health_state, "REFRESH_FAILED");
	assert.equal(result.semantics, undefined);
	assert.equal(result.historical_operational_state, undefined);
	const detailed = await planningContext(input, true);
	assert.equal(detailed.manual_done.length, 2);
	assert.deepEqual(detailed.historical_operational_state, input.source_system);
});

test("reading and submitting the same named artifact are distinct tasks", async () => {
	const tasks = await resolveSourceTasks(
		{ section_id: "csa", text: "Read chapter 2; Submit chapter 2" },
		await completion("Read chapter 2"),
	);
	assert.equal(tasks[0].actionability, "COMPLETED");
	assert.notEqual(tasks[1].actionability, "COMPLETED");
	assert.notEqual(tasks[0].item_key, tasks[1].item_key);
});
test("an exact raw-title completion returns a source_task that regenerates its item_key", async () => {
	const [task] = await resolveSourceTasks(
		{ section_id: "csa", text: "Finish AP Classroom 1.0-1.8" },
		await completion("Finish AP Classroom 1.0-1.8"),
	);
	assert.equal(await sourceTaskItemKey(task.source_task), task.item_key);
});

test("unmatched English never implies actionability and oversized evidence never emits an unusable write target", async () => {
	const tasks = await resolveSourceTasks(
		{ section_id: "csa", text: "Finish chapter 2; Welcome to school; " + "x".repeat(501) },
		new Map(),
	);
	assert.equal(tasks[0].actionability, "AMBIGUOUS");
	assert.equal(tasks[1].actionability, "AMBIGUOUS");
	assert.equal(tasks[2].source_task, null);
	assert.equal(tasks[2].evidence_text.length, 501);
});
test("planning evidence keeps active SCHOOL and GENERAL authority separate and excludes terminal lifecycle states", async () => {
	const result = await planningContext({
		manual_tasks: [
			{ task_id: "s", status: "ACTIVE" },
			{ task_id: "done", status: "DONE" },
		],
		todos: [
			{ task_id: "g", status: "ACTIVE" },
			{ task_id: "deleted", status: "DELETED" },
		],
	});
	assert.deepEqual(
		result.planning_evidence.manual_school_tasks.map((x) => x.task_id),
		["s"],
	);
	assert.deepEqual(
		result.planning_evidence.general_todos.map((x) => x.task_id),
		["g"],
	);
});

test("window overlap uses New York for explicit event instants and preserves raw provider dates", async () => {
	const event = {
		event_id: "late",
		title: "Evening gathering",
		description: "Raw",
		start: "2026-09-08T02:00:00Z",
		end: "2026-09-08T03:00:00Z",
		type: "event",
	};
	const result = await planningContext({
		target: { requested_range: { from: "2026-09-07", to: "2026-09-07" } },
		schoology: { courses: [{ section_id: "csa", events: [event] }] },
	});
	assert.equal(result.planning_evidence.schoology_events.length, 1);
	assert.equal(result.planning_evidence.schoology_events[0].start, event.start);
});

test("unknown submission timestamps cannot complete work and exact not-done overlays resolve it", () => {
	const item = { submission_state: "UNKNOWN", submitted_at: "not available" };
	assert.equal(resolvedAssignment(item).completion_state, "UNKNOWN");
	const reopened = resolvedAssignment(item, { done: false });
	assert.equal(reopened.completion_state, "NOT_DONE");
	assert.equal(reopened.actionability, "ACTIONABLE");
});

test("rolling deployment resolves old internal ACTIVE tasks without relying on new presentation fields", async () => {
	const result = await planningContext({
		manual_tasks: [{ task_id: "s", status: "ACTIVE" }],
		todos: [{ task_id: "g", status: "ACTIVE" }],
	});
	for (const task of [...result.manual_tasks, ...result.todos]) {
		assert.equal(task.actionability, "ACTIONABLE");
		assert.equal(task.completion_state, "NOT_DONE");
		assert.equal(task.resolution_basis, "MANUAL_TASK_STATE");
	}
});

test("compact planning evidence preserves raw text and completion while retaining full structural detail once", async () => {
	const source = {
		source_ref: "row",
		section_id: "csa",
		text: "Read chapter 2",
		structure: { cells: [{ text: "Read chapter 2", link: "https://example.invalid" }] },
		manual_note: "Bring notebook",
	};
	const done = await completion("Read chapter 2");
	const result = await planningContext({
		source_context: [source],
		manual_done: [...done.values()],
	});
	const card = result.planning_evidence.teacher_rows[0];
	assert.equal(card.text, source.text);
	assert.equal(card.manual_note, source.manual_note);
	assert.equal(card.planning_tasks[0].actionability, "COMPLETED");
	assert.equal(card.details_path, "source_context");
	assert.equal(card.structure, undefined);
	assert.deepEqual(result.source_context[0].structure, source.structure);
});

test("planning clocks preserve instants across midnight, DST overlap/gap, and naive source times", async () => {
	const { planningTime } = await import("../src/planning-context.ts");
	for (const [input, expected] of [
		["2026-09-14T03:59:00.000Z", "2026-09-13T23:59:00-04:00"],
		["2026-03-08T06:59:00Z", "2026-03-08T01:59:00-05:00"],
		["2026-03-08T07:00:00Z", "2026-03-08T03:00:00-04:00"],
		["2026-11-01T05:30:00Z", "2026-11-01T01:30:00-04:00"],
		["2026-11-01T06:30:00Z", "2026-11-01T01:30:00-05:00"],
		["2026-09-08T04:00:00.123Z", "2026-09-08T00:00:00.123-04:00"],
	]) {
		assert.equal(planningTime(input), expected);
		assert.equal(Date.parse(planningTime(input)), Date.parse(input));
	}
	assert.equal(planningTime("2026-09-08"), "2026-09-08");
	assert.equal(planningTime("2026-11-01 01:30:00"), "2026-11-01T01:30:00");
});
