import test from "node:test";
import assert from "node:assert/strict";
import { planningContext } from "../src/planning-context.ts";
const key = "schoology:assignment:physics:lab";
const source = "source:physics:task:undated:lab";
const target = { today: "2026-09-27", requested_range: { from: "2026-09-20", to: "2026-10-04" } };
const fixture = (title = "Sugar Packet Lab", linked = true) => ({
	target,
	manual_done: [
		{
			item_key: source,
			title: "Sugar Packets Lab",
			done: true,
			marked_at: "2026-09-10T12:00:00Z",
		},
	],
	completion_aliases: linked ? [{ item_key: key, alias_key: source }] : [],
	schoology: {
		courses: [
			{ section_id: "physics", assignments: [{ item_key: key, title, due: "2026-09-01" }] },
		],
	},
});
for (const title of ["Turn and Talk #3", "Sugar Packet Lab"])
	test(`${title}: reverse persisted links suppress overdue work`, async () => {
		const result = await planningContext(fixture(title));
		assert.equal(result.schoology.courses[0].assignments[0].completion_state, "DONE");
		assert.equal(result.planning_evidence.schoology_assignments.length, 0);
	});
test("overlap without persisted equivalence does not merge", async () => {
	const input = fixture("Progress Checks A and B", false);
	input.manual_done[0].title = "Progress Check B";
	const result = await planningContext(input);
	assert.equal(result.schoology.courses[0].assignments[0].completion_state, "NOT_DONE");
});
test("newer alias reopen wins over old root completion and completion references", async () => {
	const input = fixture();
	input.manual_done = [
		{ item_key: key, done: true, marked_at: "2026-09-10T12:00:00Z" },
		{ item_key: source, done: false, marked_at: "2026-09-11T12:00:00Z" },
	];
	const result = await planningContext(input);
	assert.equal(result.schoology.courses[0].assignments[0].completion_state, "NOT_DONE");
	assert.equal(result.completed_reference.length, 0);
});
test("provider selection is not authoritative overdue classification", async () => {
	const result = await planningContext(fixture("Unit 1 Test", false));
	assert.equal(
		result.planning_evidence.schoology_assignments[0].selection_mode,
		"PAST_DUE_PROVIDER_EVIDENCE",
	);
	assert.equal(result.planning_evidence.schoology_assignments[0].actionability, "ACTIONABLE");
});
for (const [section, category] of [
	["1000000003", "40000001"],
	["1000000005", "40000002"],
]) {
	test(`${section}: reviewed assessment category becomes historical, never fake DONE`, async () => {
		const input = fixture("Any title", false);
		input.schoology.courses[0].section_id = section;
		input.schoology.courses[0].assignments[0].grading_category = category;
		const r = await planningContext(input);
		const a = r.planning_evidence.schoology_assignments[0];
		assert.equal(a.planning_status, "HISTORICAL");
		assert.equal(a.actionability, "INFORMATIONAL");
		assert.equal(a.completion_state, "UNKNOWN");
	});
	test(`${section}: explicit reopen retains actionability`, async () => {
		const input = fixture("Any title", false);
		input.schoology.courses[0].section_id = section;
		input.schoology.courses[0].assignments[0].grading_category = category;
		input.manual_done.push({ item_key: key, done: false, marked_at: "2026-09-26T12:00:00Z" });
		const r = await planningContext(input);
		assert.equal(
			r.planning_evidence.schoology_assignments[0].planning_status,
			"ACTION_REQUIRED",
		);
	});
}
test("reliable metadata lifecycle preserves today and future study evidence", async () => {
	for (const [due, status] of [
		["2026-09-27", "TODAY"],
		["2026-09-30", "UPCOMING"],
	]) {
		const input = fixture("Ch 6", false);
		Object.assign(input.schoology.courses[0], { section_id: "1000000005" });
		Object.assign(input.schoology.courses[0].assignments[0], {
			due,
			grading_category: "40000002",
		});
		const r = await planningContext(input);
		assert.equal(r.schoology.courses[0].assignments[0].planning_status, status);
	}
});
test("assessment title alone and mixed categories never classify; makeup retains action", async () => {
	for (const category of ["40000005", "unknown"]) {
		const input = fixture("Unit 1 Quiz Test Assessment", false);
		input.schoology.courses[0].assignments[0].grading_category = category;
		const r = await planningContext(input);
		assert.equal(r.schoology.courses[0].assignments[0].assessment_kind, undefined);
	}
	const input = fixture("Any", false);
	input.schoology.courses[0].section_id = "1000000003";
	Object.assign(input.schoology.courses[0].assignments[0], {
		grading_category: "40000001",
		makeup_required: true,
	});
	const r = await planningContext(input);
	assert.equal(r.schoology.courses[0].assignments[0].planning_status, "ACTION_REQUIRED");
});
test("reviewed assessment survives cache rotation as historical evidence", async () => {
	const input = {
		target,
		school_work: [
			{
				work_id: "calc",
				section_id: "1000000003",
				title: "Unit 1",
				provider_keys: ["schoology:assignment:1000000003:1"],
				due_at: "2026-09-10T14:35:00Z",
				provider_assignments: [
					{ due: "2026-09-10 14:35:00", grading_category: "40000001" },
				],
			},
		],
	};
	const r = await planningContext(input);
	assert.equal(r.planning_evidence.school_work[0].planning_status, "HISTORICAL");
	assert.equal(r.planning_evidence.school_work[0].actionability, "INFORMATIONAL");
});
test("canonical work-only completion is projected through exact provider relationships", async () => {
	const input = fixture();
	input.manual_done = [
		{ item_key: "work:canonical", done: true, marked_at: "2026-09-26T12:00:00Z" },
	];
	input.school_work = [{ work_id: "canonical", provider_keys: [key], title: "Same work" }];
	const r = await planningContext(input);
	assert.equal(r.schoology.courses[0].assignments[0].completion_state, "DONE");
	assert.equal(r.planning_evidence.school_work.length, 0);
});
