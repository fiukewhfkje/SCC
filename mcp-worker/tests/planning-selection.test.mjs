import { GET_CONTEXT_TOOL_DESCRIPTION } from "../src/index.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { selectPlanningInput, buildPlanningResponse } from "../src/planning-selection.ts";
import {
	blackboardScope,
	trustedBlackboardWorks,
	trustedBlackboardUids,
	blackboardWorkScope,
} from "../src/blackboard-scope.ts";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { expandPlanningPayload } from "../src/planning-payload.ts";
const course = {
	course_id: "psych",
	course_code: "PSY 1100",
	course_name: "Introduction to Psychology",
};
const sources = [
	{ source_id: "bb", source_type: "BLACKBOARD_ICS" },
	{ source_id: "pdf", source_type: "COURSE_PLAN_PDF" },
];
const work = {
	work_id: "psych1",
	course_id: "psych",
	primary_source_id: "pdf",
	title: "Chapter 1 SmartBook",
	due_at: "2026-09-07T03:59:00Z",
};
const homework =
	"Chapter 2.1: Limit Definition of Derivatives\nHomework: Pg 132 11-53 odd, 61-69 odd, 79, 81, 87-89";
const base = () => ({
	target: { today: "2026-09-13", requested_range: { from: "2026-09-09", to: "2026-09-13" } },
	source_context: [],
	historical_source_context: [],
	planning_evidence: {},
	college: { courses: [course], work_items: [] },
	source_health_summary: { status: "HEALTHY" },
});
const teacher = (date, text = homework) => ({
	source_id: "calc",
	source_ref: `calc:${date}`,
	anchor_date: date,
	section_id: "calc-section",
	course_name: "AP Calculus BC",
	source_authority: "HISTORICAL",
	text,
});
test("one planning response contains the exact Calc homework, with nearby teacher history and provenance", async () => {
	const input = base();
	input.historical_source_context = [teacher("2026-09-09"), teacher("2026-08-01", "old")];
	const detail = await planningContext(input, true);
	const before = structuredClone(detail);
	const result = buildPlanningResponse(detail);
	assert.match(JSON.stringify(result), /11-53 odd, 61-69 odd, 79, 81, 87-89/);
	assert.match(JSON.stringify(result), /calc:2026-09-09/);
	assert.ok(!JSON.stringify(result).includes("calc:2026-08-01"));
	assert.deepEqual(detail, before, "detailed/history is not mutated or truncated");
});
test("latest teacher revision wins, CURRENT outranks history, notes preserve manual authority", () => {
	const input = base();
	input.historical_source_context = [
		{ ...teacher("2026-09-09", "incomplete"), row_observed_at: "2026-09-09T12:00Z" },
		{ ...teacher("2026-09-09"), row_observed_at: "2026-09-09T14:00Z" },
		{ ...teacher("2026-06-01"), manual_note: "Still relevant" },
	];
	let selected = selectPlanningInput(input).input;
	assert.equal(selected.historical_source_context.length, 2);
	assert.equal(selected.historical_source_context[0].text, homework);
	input.source_context = [{ ...teacher("2026-09-09", "current"), source_authority: "CURRENT" }];
	selected = selectPlanningInput(input).input;
	assert.equal(selected.source_context[0].text, "current");
	assert.equal(selected.historical_source_context.length, 1);
});
test("overdue policy preserves recent, open late windows and explicit manual authority; bounds ancient conflicts", () => {
	const input = base();
	input.college.work_items = [
		{ ...work, work_id: "recent" },
		{ ...work, work_id: "ancient", due_at: "2026-06-01", has_conflict: true },
		{ ...work, work_id: "late", due_at: "2026-06-01", late_until: "2026-12-13" },
		{ ...work, work_id: "manual", due_at: "2026-06-01", manual_completion_state: "NOT_DONE" },
		{ ...work, work_id: "unknown", blackboard_scope: "UNVERIFIED" },
		{ ...work, work_id: "future-conflict", due_at: "2026-12-01", has_conflict: true },
		{ ...work, work_id: "upcoming", due_at: "2026-10-01", selection_mode: "NEAREST_UPCOMING" },
	];
	assert.deepEqual(
		selectPlanningInput(input).input.college.work_items.map((w) => w.work_id),
		["recent", "late", "manual", "upcoming"],
	);
});
test("past events are not overdue assignments; manual tasks and completion references survive", () => {
	const input = base();
	input.planning_evidence = {
		schoology_events: [{ start: "2026-06-01" }, { start: "2026-09-10" }],
		schoology_assignments: [{ due_date: "2026-09-01" }, { due_date: "2026-06-01" }],
		manual_school_tasks: [{ task_id: "old-manual", due_at: "2026-06-01" }],
		general_todos: [{ task_id: "todo" }],
	};
	input.completed_reference = [{ item_key: "done", title: "Done" }];
	const out = selectPlanningInput(input).input;
	assert.equal(out.planning_evidence.schoology_events.length, 1);
	assert.equal(out.planning_evidence.schoology_assignments.length, 1);
	assert.deepEqual(out.completed_reference, input.completed_reference);
	assert.deepEqual(
		out.planning_evidence.manual_school_tasks,
		input.planning_evidence.manual_school_tasks,
	);
	assert.deepEqual(out.planning_evidence.general_todos, input.planning_evidence.general_todos);
});
test("account events need structural course metadata or independent course membership", () => {
	assert.equal(
		blackboardScope(course, { title: "POLS essay", course_hints: ["X-COURSE-ID=other"] }, [
			work,
		]),
		"OTHER_COURSE",
	);
	assert.equal(
		blackboardScope(course, { title: "New task", course_hints: ["X-COURSE-ID=psych"] }, []),
		"VERIFIED",
	);
	assert.equal(
		blackboardScope(course, { title: "Ch 1 SmartBook", due_at: "2026-09-07" }, [work]),
		"VERIFIED",
	);
	assert.equal(
		blackboardScope(course, { title: "Ch 1 SmartBook", due_at: "2026-06-07" }, [work]),
		"UNVERIFIED",
	);
	assert.equal(
		blackboardScope(course, { title: "PSY 1100 task", uid: "gradebook:123" }, []),
		"UNVERIFIED",
	);
	assert.equal(
		blackboardScope(course, { course_hints: ["X-COURSE-ID=psych", "X-COURSE-ID=other"] }, []),
		"OTHER_COURSE",
	);
});
test("contaminated collector work cannot bootstrap its own membership; independently linked stable UIDs can", () => {
	const contaminated = { ...work, work_id: "bad", primary_source_id: "bb" };
	const evidence = [
		{ evidence_id: "pdf1", work_id: work.work_id, source_id: "pdf", active: 1 },
		{
			evidence_id: "legacy1",
			work_id: work.work_id,
			source_id: "bb",
			source_item_id: "known",
			active: 0,
		},
		{
			evidence_id: "evidence:collector:bad",
			work_id: "bad",
			source_id: "bb",
			source_item_id: "bad",
			active: 1,
		},
	];
	const trusted = trustedBlackboardWorks([work, contaminated], evidence, sources);
	assert.deepEqual(trusted, [work]);
	const known = trustedBlackboardUids(trusted, evidence, "bb");
	assert.deepEqual([...known], ["known"]);
	assert.equal(blackboardScope(course, { uid: "known" }, trusted, known), "VERIFIED");
	assert.equal(
		blackboardWorkScope(
			course,
			{ ...contaminated, title: "Old unrelated" },
			evidence,
			sources,
			trusted,
		),
		"UNVERIFIED",
	);
});
test("planning payload stays bounded as account history grows and makes no provider calls", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = () => {
		throw Error("provider call forbidden");
	};
	try {
		const sizes = [];
		for (const count of [100, 1000, 5000]) {
			const input = base();
			input.historical_source_context = [teacher("2026-09-09")];
			input.college.work_items = [
				work,
				...Array.from({ length: count }, (_, i) => ({
					...work,
					work_id: `old-${i}`,
					due_at: "2026-06-01",
					blackboard_scope: "UNVERIFIED",
					has_conflict: true,
					source_evidence: [{ source_text: "old ".repeat(100) }],
				})),
			];
			const output = buildPlanningResponse(await planningContext(input, true));
			sizes.push(Buffer.byteLength(JSON.stringify(output)));
			assert.equal(
				expandPlanningPayload(output).planning_evidence.courses.find(
					(c) => c.course_id === "psych",
				).college_work.length,
				1,
			);
			assert.ok(sizes.at(-1) < 12000);
		}
		assert.ok(sizes[2] - sizes[0] < 50);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

import { needles } from "./fixtures/reliability/generate.mjs";
import fs from "node:fs";
import { sourceTaskItemKey } from "../src/manual-done.ts";
test("new planning entry point preserves every original structural needle and raw cell", async () => {
	let count = 0;
	for (const scenario of needles()) {
		const input = structuredClone(scenario.input);
		if (scenario.authority === "REOPENED")
			input.manual_done = [
				{
					item_key: await sourceTaskItemKey({
						section_id: "stats",
						title: scenario.needle,
					}),
					title: scenario.needle,
					done: false,
				},
			];
		const output = expandPlanningPayload(buildPlanningResponse(await planningContext(input)));
		const projected = output.planning_evidence.courses.flatMap((c) =>
			(c.teacher_sources ?? []).flatMap((s) => s.rows ?? []),
		);
		assert.equal(projected.length, 31, scenario.id);
		for (const original of input.source_context) {
			const r = projected.find((r) => r.source_ref === original.source_ref);
			assert.ok(r, scenario.id);
			const cells = r.columns
				? Object.values(r.columns)
				: r.structure.cells.map((c) => c.text);
			assert.deepEqual(
				cells,
				original.structure.cells.map((c) => c.text),
				scenario.id,
			);
			assert.equal(r.source_authority, original.source_authority);
		}
		assert.ok(JSON.stringify(projected).includes(scenario.needle), scenario.id);
		count++;
	}
	assert.equal(count, 1080);
});
test("new planning entry point preserves all curated reliability v4 expectations", async () => {
	const scenarios = JSON.parse(
		fs.readFileSync(new URL("./fixtures/reliability/curated.json", import.meta.url)),
	);
	for (const scenario of scenarios) {
		const output = expandPlanningPayload(
			buildPlanningResponse(await planningContext(scenario.input)),
		);
		const items = [
			...output.planning_evidence.general_todos,
			...output.planning_evidence.courses.flatMap((c) =>
				["assignments", "events", "school_work", "manual_tasks", "college_work"].flatMap(
					(k) => c[k] ?? [],
				),
			),
		];
		const ids = items.map((i) => i.task_id ?? i.work_id ?? i.item_key);
		for (const id of scenario.expected.must_include)
			assert.ok(ids.includes(id), `${scenario.id}: missing ${id}`);
		for (const id of scenario.expected.must_exclude)
			assert.ok(!ids.includes(id), `${scenario.id}: unexpected ${id}`);
		for (const fact of scenario.expected.must_preserve)
			assert.ok(JSON.stringify(output).includes(fact), `${scenario.id}: lost ${fact}`);
		for (const id of scenario.expected.must_mark_ambiguous) {
			const item = items.find((i) => (i.task_id ?? i.work_id ?? i.item_key) === id);
			assert.ok(item, scenario.id);
			assert.ok(
				item.actionability === undefined || item.actionability === "AMBIGUOUS",
				scenario.id,
			);
		}
		for (const id of scenario.expected.must_mark_actionable ?? []) {
			const item = items.find((i) => (i.task_id ?? i.work_id ?? i.item_key) === id);
			assert.equal(item?.actionability, "ACTIONABLE");
			assert.equal(item.completion_state, "NOT_DONE");
		}
		assert.equal(new Set(ids).size, ids.length, scenario.id);
	}
});
test("all saved semantic and holdout required evidence survives the new planning entry point", async () => {
	const failures = [];
	let count = 0;
	for (const name of [
		"semantic",
		"holdout",
		"final-holdout",
		"document-holdout",
		"release-holdout",
		"payload-holdout",
	]) {
		const corpus = JSON.parse(
			fs.readFileSync(new URL(`./fixtures/reliability/${name}.json`, import.meta.url)),
		);
		for (const scenario of corpus) {
			let detail = await planningContext(scenario.input);
			for (let n = 1; n < (scenario.projection_passes ?? 1); n++)
				detail = await planningContext(detail);
			const output = expandPlanningPayload(buildPlanningResponse(detail));
			for (const key of [
				"planning_selection",
				"assessment_questions",
				"assessment_question_policy",
				"forensic_access",
				"document_review_required",
			])
				delete output[key];
			try {
				assert.deepEqual(output, fastPlanningContext(selectPlanningInput(detail).input));
			} catch {
				failures.push(`${name}/${scenario.id}: projected evidence changed`);
			}
			count++;
		}
	}
	assert.equal(count, 100);
	assert.deepEqual(failures, []);
});

test("tool contracts explicitly reserve diagnostics and SQL for debugging", () => {
	const source = fs.readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	const description = (name) =>
		source.match(new RegExp(`export const ${name} =\\s*"([^"]+)"`))[1];
	const primary = GET_CONTEXT_TOOL_DESCRIPTION;
	assert.match(primary, /PRIMARY READ/);
	assert.match(primary, /One get_context call is normally sufficient/);
	assert.match(primary, /raw teacher rows/);
	assert.match(primary, /required evidence is genuinely absent/);
	assert.match(description("DIAGNOSE_SYSTEM_TOOL_DESCRIPTION"), /DEBUGGING ONLY/);
	assert.match(
		description("QUERY_DATABASE_READONLY_TOOL_DESCRIPTION"),
		/FORENSIC\/DEBUGGING ACCESS/,
	);
});
import { parseBlackboardIcs } from "../src/lms.ts";
test("ICS preserves explicit URL course identity without copying a bearer URL into its anchor", () => {
	const parsed = parseBlackboardIcs(
		"BEGIN:VCALENDAR\nVERSION:2.0\nBEGIN:VEVENT\nUID:gradebook:12\nDTSTART:20260910T120000Z\nSUMMARY:New work\nURL:https://lms.example/launch?course_id=_12_1&token=PRIVATE\nEND:VEVENT\nEND:VCALENDAR",
	);
	assert.deepEqual(parsed.events[0].course_hints, ["URL_COURSE_ID=_12_1"]);
	assert.ok(parsed.events[0].source_anchor.includes("URL_COURSE_ID=_12_1"));
	assert.ok(!parsed.events[0].source_anchor.includes("PRIVATE"));
});

test("unknown current account events remain visible as unscoped evidence and incomplete coverage", async () => {
	const input = base();
	input.college.unverified_account_events = [
		{
			uid: "new-unknown",
			title: "Unidentified course task",
			due_at: "2026-09-10",
			course_scope: "UNVERIFIED",
		},
	];
	const response = buildPlanningResponse(await planningContext(input));
	assert.equal(response.coverage_state, "INCOMPLETE");
	assert.equal(response.planning_selection.unverified_account_events[0].uid, "new-unknown");
	assert.ok(
		response.coverage_warnings.some(
			(w) => w.warning_code === "BLACKBOARD_COURSE_SCOPE_UNVERIFIED",
		),
	);
});
test("multi-day events retain requested date overlap", () => {
	const input = base();
	input.planning_evidence.schoology_events = [
		{ start: "2026-09-01", end: "2026-09-12", selection_mode: "REQUESTED_RANGE" },
	];
	assert.equal(selectPlanningInput(input).input.planning_evidence.schoology_events.length, 1);
});

test("six-course accumulated planning has a realistic 60 KB budget", async () => {
	const input = base();
	input.source_context = Array.from({ length: 5 }, (_, course) =>
		Array.from({ length: 20 }, (_, day) => ({
			...teacher(
				`2026-09-${String(day + 1).padStart(2, "0")}`,
				`Teacher instructions ${course}/${day}: read the chapter, complete the practice problems, and bring your notes.`,
			),
			source_id: `teacher-${course}`,
			source_ref: `teacher-${course}-${day}`,
			section_id: `school-${course}`,
			course_name: `School course ${course}`,
			source_authority: "CURRENT",
		})),
	).flat();
	input.college.work_items = [
		work,
		...Array.from({ length: 5000 }, (_, i) => ({
			...work,
			work_id: `account-${i}`,
			blackboard_scope: "UNVERIFIED",
			due_at: "2026-06-01",
			has_conflict: true,
			source_evidence: [{ source_text: "Historical account evidence ".repeat(30) }],
		})),
	];
	const response = buildPlanningResponse(await planningContext(input, true));
	assert.equal(response.planning_evidence.courses.length, 6);
	assert.ok(Buffer.byteLength(JSON.stringify(response)) < 60000);
});
