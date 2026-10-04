import test from "node:test";
import assert from "node:assert/strict";
import { auditPlanningReliability } from "../scripts/planning-reliability.mjs";
import { buildPlanningResponse } from "../src/planning-selection.ts";
import { planningContext } from "../src/planning-context.ts";
import { expandPlanningPayload } from "../src/planning-payload.ts";

const teacher = (date, extra = {}) => ({
	source_id: "teacher",
	source_ref: `row:${date}`,
	section_id: "school",
	course_name: "School",
	anchor_date: date,
	source_authority: "CURRENT",
	text: "Read the chapter | Solve problems 1–9",
	...extra,
});
const college = (id, extra = {}) => ({
	work_id: id,
	course_id: "college",
	title: id,
	due_at: "2026-09-10",
	completion_state: "NOT_DONE",
	...extra,
});
async function fixture() {
	return planningContext(
		{
			target: {
				today: "2026-09-14",
				requested_range: { from: "2026-09-07", to: "2026-09-21" },
			},
			source_context: [
				teacher("2026-09-10"),
				teacher("2026-06-01"),
				teacher("2026-05-01", { manual_note: "Finish the second action" }),
				teacher("2026-04-01", { section_id: "fallback", source_id: "fallback" }),
			],
			historical_source_context: [
				teacher("2026-09-10", {
					source_authority: "HISTORICAL",
					text: "Superseded instruction",
				}),
			],
			source_document_context: [
				{
					source_id: "teacher",
					section_id: "school",
					source_document_context_id: "doc",
					text: "Independent document action",
				},
			],
			manual_tasks: [
				{
					task_id: "manual",
					section_id: "school",
					task_scope: "SCHOOL",
					status: "ACTIVE",
					title: "Manual work",
				},
			],
			todos: [{ task_id: "todo", task_scope: "GENERAL", status: "ACTIVE", title: "Todo" }],
			college: {
				courses: [{ course_id: "college", course_name: "College" }],
				work_items: [
					college("recent"),
					college("ancient", { due_at: "2026-06-01" }),
					college("future", { due_at: "2026-12-01" }),
					college("unverified", { blackboard_scope: "UNVERIFIED" }),
					college("late", { due_at: "2026-06-01", late_until: "2026-10-01" }),
					college("manual-college", {
						due_at: "2026-06-01",
						manual_note: "Still required",
					}),
					college("upcoming", {
						due_at: "2026-12-01",
						selection_mode: "NEAREST_UPCOMING",
					}),
				],
			},
			source_health_summary: { status: "HEALTHY" },
		},
		true,
	);
}
const courseRows = (out) => out.planning_evidence.courses;
const teacherSources = (out) => courseRows(out).flatMap((c) => c.teacher_sources ?? []);
const clean = (detail) => expandPlanningPayload(buildPlanningResponse(detail));
test("live v4 audit accepts timing and bounded instructions but detects instruction loss", async () => {
	const detail = await fixture();
	const work = detail.college.work_items.find((item) => item.work_id === "recent");
	work.source_evidence = [
		{ evidence_id: "long", source_text: "Literal instruction. ".repeat(150) },
		{
			evidence_id: "json",
			source_text: JSON.stringify({
				provider_facts: {
					instructions: "Submit the lab report",
					description: "Use the rubric",
				},
			}),
		},
	];
	const output = clean(detail);
	const projected = output.planning_evidence.courses
		.flatMap((course) => course.college_work ?? [])
		.find((item) => item.work_id === "recent");
	projected.source_evidence = [
		{
			evidence_id: "long",
			source_text: work.source_evidence[0].source_text.slice(0, 2000),
			source_text_excerpt: true,
			source_text_truncated: true,
		},
		{
			evidence_id: "json",
			source_text: "Use the rubric\nSubmit the lab report",
			source_text_excerpt: true,
		},
	];
	output.timing_ms = { sqlite_round_trip: 105, total_worker: 106 };
	assert.deepEqual(auditPlanningReliability(detail, output).failures, []);
	projected.source_evidence[1].source_text = "Use the rubric";
	assert.ok(
		auditPlanningReliability(detail, output).failures.includes(
			"selected_projection_fact_mismatch",
		),
	);
});
test("checker explains bounded omissions and superseded evidence", async () => {
	const detail = await fixture(),
		before = structuredClone(detail);
	const result = auditPlanningReliability(detail, buildPlanningResponse(detail));
	assert.deepEqual(result.failures, []);
	assert.equal(result.selected_projection_fact_match, true);
	assert.deepEqual(result.intentional_omissions, {
		college_outside_overdue_window: 1,
		college_future_outside_selection: 1,
		college_unverified_membership: 1,
		teacher_outside_anchor_window: 1,
		teacher_superseded_revision: 1,
	});
	assert.equal(result.legacy_failure_count, 6);
	assert.deepEqual(detail, before);
});
for (const id of ["manual", "todo", "recent", "late", "manual-college", "upcoming"]) {
	test(`checker fails loudly when required action ${id} disappears`, async () => {
		const detail = await fixture(),
			output = clean(detail);
		output.planning_evidence.general_todos = output.planning_evidence.general_todos.filter(
			(r) => r.task_id !== id,
		);
		for (const c of courseRows(output))
			for (const field of ["manual_tasks", "college_work"])
				if (c[field]) c[field] = c[field].filter((r) => (r.task_id ?? r.work_id) !== id);
		const result = auditPlanningReliability(detail, output);
		assert.ok(result.failures.includes("active_item_preservation"));
		assert.ok(result.failures.includes("selected_projection_fact_mismatch"));
	});
}
for (const date of ["2026-09-10", "2026-05-01", "2026-04-01"]) {
	test(`checker rejects lost nearby/manual/latest teacher anchor ${date}`, async () => {
		const detail = await fixture(),
			output = clean(detail);
		for (const s of teacherSources(output))
			if (s.rows) s.rows = s.rows.filter((r) => r.source_ref !== `row:${date}`);
		assert.ok(
			auditPlanningReliability(detail, output).failures.includes(
				"teacher_evidence_preservation",
			),
		);
	});
}
for (const mutation of ["text", "manual_note", "document", "coverage", "completion"]) {
	test(`checker rejects ${mutation} fact loss even when identities survive`, async () => {
		const detail = await fixture(),
			output = clean(detail),
			sources = teacherSources(output);
		if (mutation === "text")
			sources.flatMap((s) => s.rows ?? []).find((r) => r.anchor_date === "2026-09-10").text =
				"Lost required problems";
		if (mutation === "manual_note")
			delete sources.flatMap((s) => s.rows ?? []).find((r) => r.manual_note).manual_note;
		if (mutation === "document") sources.flatMap((s) => s.document_excerpts ?? [])[0].text = "";
		if (mutation === "coverage") output.coverage_state = "INCORRECT";
		if (mutation === "completion")
			output.planning_evidence.general_todos[0].completion_state = "DONE";
		const result = auditPlanningReliability(detail, output);
		assert.ok(result.failures.includes("selected_projection_fact_mismatch"));
		if (["text", "manual_note"].includes(mutation))
			assert.ok(result.failures.includes("teacher_evidence_preservation"));
		if (mutation === "document")
			assert.ok(result.failures.includes("document_evidence_preservation"));
	});
}

test("equal-rank teacher revisions use the selected last row; losing that winner fails", async () => {
	const detail = await fixture();
	const row = detail.source_context.find((r) => r.anchor_date === "2026-09-10");
	detail.source_context.push({
		...row,
		text: "Last observed revision with independent homework",
	});
	const output = clean(detail);
	assert.deepEqual(auditPlanningReliability(detail, output).failures, []);
	for (const s of teacherSources(output))
		if (s.rows) s.rows = s.rows.filter((r) => r.source_ref !== row.source_ref);
	assert.ok(
		auditPlanningReliability(detail, output).failures.includes("teacher_evidence_preservation"),
	);
});
