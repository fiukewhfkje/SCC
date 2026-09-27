import test from "node:test";
import assert from "node:assert/strict";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { sourceTaskItemKey } from "../src/manual-done.ts";
import { GET_CONTEXT_TOOL_DESCRIPTION } from "../src/index.ts";
const target = { today: "2026-09-08", requested_range: { from: "2026-09-01", to: "2026-09-15" } };
for (const [section, title, reminder, linked] of [
	["csa", "Turn and Talk #2", "Turn and Talk #2 is due at the BEGINNING of Class.", true],
	["physics", "1-D Kinematics Review", "1-D Kinematics Review", true],
	[
		"csa",
		"AP Classroom Quizzes 1.0-1.8",
		"Remember to work through 1.0-1.8 in AP Classroom",
		false,
	],
])
	test(`${title}: exact links resolve and semantic reminders retain authoritative completed reference`, async () => {
		const item_key = `section:${section}:assignment:done`;
		const fragment = await sourceTaskItemKey({ section_id: section, title: reminder });
		const input = {
			target,
			manual_done: [
				{
					item_key,
					title,
					done: true,
					course_name: section,
					marked_at: "2026-09-08T10:00:00Z",
				},
			],
			completion_aliases: linked ? [{ alias_key: fragment, item_key }] : [],
			source_context: [
				{
					source_ref: "ref",
					section_id: section,
					text: `${reminder}; Separate unfinished task`,
					source_authority: "CURRENT",
				},
			],
			schoology: {
				courses: [
					{
						section_id: section,
						course_name: section,
						assignments: [
							{ item_key, title, due: "2026-09-08", submission_state: "UNKNOWN" },
						],
					},
				],
			},
		};
		const detailed = await planningContext(input);
		assert.equal(
			detailed.source_context[0].planning_tasks[0].completion_state,
			linked ? "DONE" : "UNKNOWN",
		);
		assert.notEqual(detailed.source_context[0].planning_tasks[1].completion_state, "DONE");
		const fast = fastPlanningContext(detailed),
			course = fast.planning_evidence.courses.find((c) => c.section_id === section);
		const confirmed = [
			...(course.completed_reference ?? []),
			...(course.assignments ?? []).filter((item) => item.completion_state === "DONE"),
		].find((item) => item.title === title);
		assert.ok(confirmed);
		assert.equal(confirmed.completion_state ?? "DONE", "DONE");
		assert.equal(course.assignments, undefined);
		assert.match(course.teacher_sources[0].rows[0].text, /Separate unfinished task/);
		assert.match(
			GET_CONTEXT_TOOL_DESCRIPTION,
			/subtract explicit DONE\/COMPLETED work and clear semantic repeats/,
		);
	});
test("Stats outlines event has stable SCC completion without English classification", async () => {
	const event = {
		item_key: "schoology:event:outlines",
		event_id: "outlines",
		title: "Outlines DUE: Ch 1 intro-2.1",
		description: "Bring outlines",
		start: "2026-09-08",
		end: "2026-09-08",
		type: "event",
	};
	const input = {
		target,
		manual_done: [
			{
				item_key: event.item_key,
				done: true,
				title: "Outlines",
				course_name: "Stats",
				marked_at: "2026-09-08T10:00:00Z",
			},
		],
		schoology: {
			courses: [
				{
					section_id: "stats",
					course_name: "Stats",
					events: [
						event,
						{
							...event,
							item_key: "schoology:event:book",
							event_id: "book",
							title: "Book HW",
							description: "Problems 1–9",
							start: "2026-09-04",
							end: "2026-09-11",
						},
					],
				},
			],
		},
	};
	const detail = await planningContext(input),
		course = fastPlanningContext(detail).planning_evidence.courses[0];
	assert.ok(course.completed_reference.some((item) => item.item_key === event.item_key));
	assert.equal(course.events.length, 1);
	assert.equal(course.events[0].description, "Problems 1–9");
	assert.equal(course.events[0].completion_state ?? "UNKNOWN", "UNKNOWN");
});
test("completed reference is bounded by relevance and time, not a full ledger", async () => {
	const result = await planningContext({
		target,
		manual_done: [
			{ item_key: "old", done: true, title: "Old", marked_at: "2020-01-01T00:00:00Z" },
			{ item_key: "recent", done: true, title: "Recent", marked_at: "2026-09-07T00:00:00Z" },
			{ item_key: "undone", done: false, title: "Undone", marked_at: "2026-09-07T00:00:00Z" },
		],
	});
	assert.deepEqual(
		result.completed_reference.map((r) => r.item_key),
		["recent"],
	);
});

test("legacy and collector assignment keys are exact provider aliases; newest explicit transition wins", async () => {
	const old = "section:csa:assignment:42",
		current = "schoology:assignment:csa:42";
	const input = {
		target,
		manual_done: [
			{
				item_key: old,
				done: true,
				title: "Turn and Talk #2",
				marked_at: "2026-09-08T09:00:00Z",
			},
		],
		schoology: {
			courses: [
				{
					section_id: "csa",
					assignments: [
						{
							item_key: current,
							title: "Turn and Talk #2",
							due: "2026-09-08",
							submission_state: "UNKNOWN",
						},
					],
				},
			],
		},
	};
	assert.equal(
		(await planningContext(input)).planning_evidence.schoology_assignments[0].completion_state,
		"DONE",
	);
	input.manual_done.push({
		item_key: current,
		done: false,
		title: "Turn and Talk #2",
		marked_at: "2026-09-08T10:00:00Z",
	});
	const reopened = await planningContext(input);
	assert.equal(reopened.planning_evidence.schoology_assignments[0].completion_state, "NOT_DONE");
	assert.equal(reopened.completed_reference.length, 0);
});

test("provider assignment_id unifies AP Classroom event completion without matching titles or dates", async () => {
	const item_key = "schoology:assignment:csa:assignment",
		event_key = "schoology:event:event";
	const input = {
		target,
		manual_done: [
			{ item_key, title: "AP Classroom", done: true, marked_at: "2026-09-08T09:00:00Z" },
		],
		schoology: {
			courses: [
				{
					section_id: "csa",
					assignments: [{ item_key, title: "AP Classroom", due: "2026-09-08 23:00:00" }],
					events: [
						{
							item_key: event_key,
							event_id: "event",
							assignment_id: "assignment",
							title: "Provider changed title",
							type: "assignment",
							start: "2026-09-08 23:00:00",
							description: "Unique instructions",
						},
						{
							item_key: "schoology:event:unlinked",
							event_id: "unlinked",
							title: "AP Classroom",
							type: "event",
							start: "2026-09-08",
						},
					],
				},
			],
		},
	};
	let detail = await planningContext(input);
	assert.equal(detail.schoology.courses[0].events[0].completion_state, "DONE");
	let course = fastPlanningContext(detail).planning_evidence.courses[0];
	assert.equal(course.events.length, 1);
	assert.equal(course.assignments, undefined);
	assert.equal(detail.schoology.courses[0].events[0].description, "Unique instructions");
	assert.equal(course.completed_reference[0].item_key, item_key);
	assert.equal(course.events[0].completion_state, "UNKNOWN");
	input.manual_done.push({
		item_key: event_key,
		title: "AP Classroom",
		done: false,
		marked_at: "2026-09-08T10:00:00Z",
	});
	detail = await planningContext(input);
	course = fastPlanningContext(detail).planning_evidence.courses[0];
	assert.equal(course.assignments[0].completion_state, "NOT_DONE");
	assert.equal(course.assignments[0].event.description, "Unique instructions");
	assert.equal(course.assignments[0].due_local, "2026-09-08T23:00:00");
	assert.equal(detail.schoology.courses[0].events[0].completion_state, "NOT_DONE");
	assert.equal(course.completed_reference, undefined);
});

test("reprojection replaces stale derived evidence rather than shadowing fresh completion", async () => {
	const detailed = await planningContext({
		target,
		schoology: {
			courses: [
				{
					section_id: "csa",
					assignments: [{ item_key: "assignment", title: "Read", due: "2026-09-08" }],
				},
			],
		},
	});
	const replanned = await planningContext({
		...detailed,
		manual_done: [
			{
				item_key: "assignment",
				title: "Read",
				done: true,
				marked_at: "2026-09-08T10:00:00Z",
			},
		],
	});
	assert.equal(replanned.planning_evidence.schoology_assignments[0].completion_state, "DONE");
	assert.equal(replanned.completed_reference[0].title, "Read");
});

test("existing canonical WorkItem shares legacy completion across its retained provider keys", async () => {
	const result = await planningContext({
		target,
		school_work: [
			{
				work_id: "one",
				provider_keys: ["schoology:assignment:stats:one", "schoology:event:event"],
				manual_state: null,
			},
		],
		manual_done: [
			{
				item_key: "schoology:assignment:stats:one",
				done: true,
				marked_at: "2026-09-08T12:00:00Z",
			},
		],
		schoology: {
			courses: [
				{
					section_id: "stats",
					assignments: [],
					events: [
						{
							event_id: "event",
							item_key: "schoology:event:event",
							title: "Same canonical work",
							start: "2026-09-08",
							type: "assignment",
						},
					],
				},
			],
		},
	});
	assert.equal(result.planning_evidence.schoology_events[0].completion_state, "DONE");
});
