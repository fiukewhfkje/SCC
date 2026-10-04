import { createServer } from "../src/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { agentOpenApi } from "../src/agent-bridge.ts";
import { GET_CONTEXT_TOOL_DESCRIPTION } from "../src/index.ts";

const base = () => ({
	target: { today: "2026-09-27", requested_range: { from: "2026-09-27", to: "2026-10-04" } },
	source_health_summary: { status: "HEALTHY" },
	schoology: {
		courses: [
			{
				section_id: "1000000005",
				course_name: "Biology",
				events: [],
				assignments: [
					{
						item_key: "future",
						title: "Future",
						due: "2026-09-28",
						completed: 1,
						completion_status: "",
						provider_metadata: { completed: 1 },
					},
					{ item_key: "past", title: "Unresolved past", due: "2026-09-01", completed: 1 },
					{
						item_key: "assessment",
						title: "Reviewed assessment",
						due: "2026-09-25",
						grading_category: "40000002",
						completed: 1,
					},
					{
						item_key: "reopened",
						title: "Reopened assessment",
						due: "2026-09-25",
						grading_category: "40000002",
						completed: 1,
					},
				],
			},
		],
	},
	manual_done: [
		{
			item_key: "reopened",
			title: "Reopened assessment",
			done: false,
			marked_at: "2026-09-26T12:00:00Z",
		},
	],
});
test("normalized provider state is explicit across selection paths and raw completion stays forensic", async () => {
	const detail = await planningContext(base());
	const planning = fastPlanningContext(detail);
	const items = planning.planning_evidence.courses[0].assignments;
	const byKey = Object.fromEntries(items.map((item) => [item.item_key, item]));
	assert.equal(byKey.future.completion_state, "NOT_DONE");
	assert.equal(byKey.future.actionability, "ACTIONABLE");
	assert.equal(byKey.future.planning_status, "ACTION_REQUIRED");
	assert.equal(byKey.past.selection_mode, "PAST_DUE_PROVIDER_EVIDENCE");
	assert.equal(byKey.past.actionability, "ACTIONABLE");
	assert.equal(byKey.assessment.selection_mode, "HISTORICAL_ASSESSMENT");
	assert.equal(byKey.assessment.actionability, "INFORMATIONAL");
	assert.equal(byKey.assessment.planning_status, "HISTORICAL");
	assert.equal(byKey.assessment.assessment_basis, "REVIEWED_PROVIDER_CATEGORY");
	assert.equal(byKey.reopened.completion_state, "NOT_DONE");
	assert.equal(byKey.reopened.actionability, "ACTIONABLE");
	assert.equal(byKey.reopened.planning_status, "ACTION_REQUIRED");
	for (const item of items) {
		for (const key of ["completion_state", "actionability", "planning_status"])
			assert.ok(item[key]);
		for (const key of ["provider_metadata", "completed", "completion_status"])
			assert.equal(item[key], undefined);
	}
	assert.equal(detail.schoology.courses[0].assignments[0].provider_metadata.completed, 1);
	assert.equal(planning.planning_contract_version, "4.0");
});

test("legacy alias shadows never create blank or duplicate college course groups; provenance survives", () => {
	const input = {
		course_coverage: [{ section_id: "bio", course_name: "Biology" }],
		college: {
			courses: [{ course_id: "psych", course_name: "Introduction to Psychology" }],
			work_items: [
				{
					work_id: "rm",
					course_id: "psych",
					title: "RM Approval",
					completion_state: "DONE",
					actionability: "COMPLETED",
				},
			],
		},
		completed_reference: [
			{ item_key: "manual:capture", title: "", completion_state: "DONE" },
			{
				item_key: "work:rm",
				title: "RM Approval",
				course_name: "Introduction to Psychology",
				completion_state: "DONE",
			},
			{
				item_key: "legacy:unscoped",
				title: "Unscoped finished job",
				completion_state: "DONE",
			},
		],
		completion_aliases: [{ alias_key: "source:bio:done", item_key: "manual:capture" }],
		source_context: [
			{
				section_id: "bio",
				source_ref: "source",
				text: "Completed source",
				planning_tasks: [
					{
						item_key: "source:bio:done",
						title: "Completed source",
						resolution_basis: "MANUAL_DONE",
						completion_state: "DONE",
						actionability: "COMPLETED",
					},
				],
			},
		],
	};
	const before = structuredClone(input);
	const result = fastPlanningContext(input);
	assert.deepEqual(
		result.planning_evidence.courses.map((c) => [c.kind, c.course_name]),
		[
			["SCHOOL", "Biology"],
			["COLLEGE", "Introduction to Psychology"],
		],
	);
	assert.equal(result.planning_evidence.courses[1].completed_reference.length, 1);
	assert.deepEqual(
		result.planning_evidence.general_completed_reference.map((r) => r.item_key),
		["legacy:unscoped"],
	);
	assert.deepEqual(input, before);
});

test("published Agent schema exposes views and the authoritative interpretation and stale-note contract", () => {
	const schema = agentOpenApi(
		"https://scc.test",
		GET_CONTEXT_TOOL_DESCRIPTION,
		createServer({}, { sub: "SCHEMA", scope: "scc:read scc:write" }),
	);
	const operation = schema.paths["/agent/tools/get_context"].post;
	assert.deepEqual(
		operation.requestBody.content["application/json"].schema.properties.view.enum,
		["planning", "detailed"],
	);
	assert.ok(
		operation.responses[200].content["application/json"].schema.properties.data.anyOf[0].anyOf
			.length === 2,
	);
	for (const phrase of [
		"must never silently override",
		"Lack of completion is not semantic ambiguity",
		"note: null",
		"preserve that information",
		"MUST explicitly tell the user",
		"never assign a course from capture time",
	])
		assert.ok(operation.description.includes(phrase), phrase);
});

test("DONE then reopened SCHOOL work has no current completed_at; stored state remains forensic", async () => {
	const input = base();
	input.school_work = [
		{
			work_id: "capstone",
			section_id: "csa",
			course_name: "CSA",
			title: "Capstone",
			provider_keys: ["capstone-provider"],
			has_conflict: true,
			manual_state: { status: "DONE", status_set_at: "2026-09-25T12:00:00Z" },
		},
	];
	const project = async () =>
		fastPlanningContext(await planningContext(input))
			.planning_evidence.courses.flatMap((c) => c.school_work ?? [])
			.find((w) => w.work_id === "capstone");
	assert.equal((await project()).completed_at, "2026-09-25T12:00:00Z");
	input.school_work[0].has_conflict = false;
	// A newer exact reopen outranks retained canonical completion metadata.
	input.manual_done.push({
		item_key: "capstone-provider",
		done: false,
		marked_at: "2026-09-26T12:00:00Z",
	});
	const reopened = await project();
	assert.equal(reopened.completion_state, "NOT_DONE");
	assert.equal(reopened.actionability, "ACTIONABLE");
	assert.equal(reopened.planning_status, "ACTION_REQUIRED");
	assert.ok(!("completed_at" in reopened));
	assert.equal(input.school_work[0].manual_state.status_set_at, "2026-09-25T12:00:00Z");
	input.manual_done = [];
	input.school_work[0].manual_state.status = "NOT_DONE";
	assert.ok(!("completed_at" in (await project())));
});
