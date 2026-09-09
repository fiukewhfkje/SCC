import assert from "node:assert/strict";
import test from "node:test";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { sourceTaskItemKey } from "../src/manual-done.ts";
const target = { today: "2026-09-09", requested_range: { from: "2026-09-09", to: "2026-09-09" } };

test("explicitly reopened historical evidence survives compact planning with authority", async () => {
	const title = "Finish the old independent project";
	const item_key = await sourceTaskItemKey({ section_id: "stats", title });
	const detail = await planningContext({
		target,
		source_context: [
			{ source_ref: "old", section_id: "stats", text: title, source_authority: "HISTORICAL" },
		],
		manual_done: [{ item_key, title, done: false, marked_at: "2026-09-09T10:00:00Z" }],
	});
	const compact = fastPlanningContext(detail);
	const row = compact.planning_evidence.courses[0]?.teacher_sources?.[0]?.rows?.[0];
	assert.ok(row, "Historical reopen must not vanish at the compact boundary");
	assert.equal(row.source_authority, "HISTORICAL");
	assert.equal(row.completion_effects[0].completion_state, "NOT_DONE");
	assert.equal(row.completion_effects[0].actionability, "ACTIONABLE");
});

import { needles } from "./fixtures/reliability/generate.mjs";
import { readFileSync } from "node:fs";

test("1080 structural needles survive both projections, with exact cell facts and identities", async () => {
	let count = 0,
		historical = 0;
	const failures = [];
	for (const scenario of needles()) {
		const { input, needle, authority } = scenario;
		input.manual_done = [
			{
				item_key: await sourceTaskItemKey({
					section_id: "stats",
					title: "Completed review",
				}),
				title: "Completed review",
				done: true,
			},
		];
		if (authority === "REOPENED")
			input.manual_done.push({
				item_key: await sourceTaskItemKey({ section_id: "stats", title: needle }),
				title: needle,
				done: false,
			});
		const detail = await planningContext(input),
			compact = fastPlanningContext(detail);
		const detailedRows = [...detail.source_context, ...detail.historical_source_context];
		const projected = compact.planning_evidence.courses.flatMap((c) =>
			(c.teacher_sources ?? []).flatMap((s) => s.rows ?? []),
		);
		try {
			assert.equal(projected.length, 31);
			for (const original of input.source_context) {
				const row = projected.find((r) => r.source_ref === original.source_ref);
				assert.ok(row, original.source_ref);
				const cells = row.columns
					? Object.values(row.columns)
					: row.structure.cells.map((c) => c.text);
				assert.deepEqual(
					cells,
					original.structure.cells.map((c) => c.text),
				);
				assert.equal(row.source_authority, original.source_authority);
			}
			assert.ok(JSON.stringify(detailedRows).includes(needle));
			assert.ok(JSON.stringify(projected).includes(needle));
			assert.ok(
				!projected
					.flatMap((r) => r.completion_effects ?? [])
					.some((e) => e.title === needle && e.completion_state === "DONE"),
			);
		} catch (error) {
			failures.push({ id: scenario.id, error: error.message });
		}
		count++;
		if (authority !== "CURRENT") historical++;
	}
	assert.equal(count, 1080);
	assert.equal(historical, 720);
	assert.deepEqual(failures, []);
	console.log(
		JSON.stringify({
			campaign: "structural-projection",
			cases: count,
			historical,
			preserved: count - failures.length,
			failed: failures.length,
		}),
	);
});

const scenarios = JSON.parse(
	readFileSync(new URL("./fixtures/reliability/curated.json", import.meta.url)),
);
for (const scenario of scenarios)
	test(`reliability: ${scenario.id}`, async () => {
		const detail = await planningContext(scenario.input),
			compact = fastPlanningContext(detail);
		const courses = compact.planning_evidence.courses;
		const items = [
			...compact.planning_evidence.general_todos,
			...courses.flatMap((c) => [
				...(c.assignments ?? []),
				...(c.events ?? []),
				...(c.school_work ?? []),
				...(c.manual_tasks ?? []),
				...(c.college_work ?? []),
			]),
		];
		const ids = items.map((i) => i.task_id ?? i.work_id ?? i.item_key);
		for (const id of scenario.expected.must_include)
			assert.ok(ids.includes(id), `missing ${id}`);
		for (const id of scenario.expected.must_exclude)
			assert.ok(!ids.includes(id), `unexpected ${id}`);
		for (const fact of scenario.expected.must_preserve)
			assert.ok(JSON.stringify(compact).includes(fact), `lost fact ${fact}`);
		for (const id of scenario.expected.must_mark_ambiguous) {
			const item = items.find((i) => (i.task_id ?? i.work_id ?? i.item_key) === id);
			assert.ok(item);
			assert.ok(item.actionability === undefined || item.actionability === "AMBIGUOUS");
		}
		assert.equal(new Set(ids).size, ids.length, "distinct identity count");
	});

test("semantic scorer rejects omitted and resurrected selections rather than certifying empty answers", async () => {
	const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
	const { tmpdir } = await import("node:os");
	const { join } = await import("node:path");
	const { spawnSync } = await import("node:child_process");
	const dir = mkdtempSync(join(tmpdir(), "scc-score-"));
	try {
		const original = JSON.parse(
			readFileSync(new URL("./fixtures/reliability/astra-session-dev.json", import.meta.url)),
		);
		const script = new URL("../scripts/score-semantic-reliability.mjs", import.meta.url);
		for (const corruption of ["omit", "resurrect", "health"]) {
			const response = structuredClone(original);
			if (corruption === "omit") response.cases[0].selected = [];
			if (corruption === "resurrect")
				response.cases[0].selected.push("schoology:assignment:physics:review");
			if (corruption === "health") response.cases[0].coverage_incomplete = false;
			const path = join(dir, "response.json");
			writeFileSync(path, JSON.stringify(response));
			const result = spawnSync(process.execPath, [script.pathname, path], {
				encoding: "utf8",
			});
			assert.equal(result.status, 1, result.stderr);
			const score = JSON.parse(result.stdout);
			assert.equal(score.status, "FAIL");
			if (corruption === "resurrect") assert.equal(score.completion_resurrection, 1);
			if (corruption === "health") assert.equal(score.source_policy_violations, 1);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("reprojection retains historical evidence and its explicit completion state", async () => {
	const title = "Old lab conclusion";
	const item_key = await sourceTaskItemKey({ section_id: "stats", title });
	const first = await planningContext({
		target,
		source_context: [
			{
				source_ref: "historic-reprojection",
				section_id: "stats",
				text: title,
				source_authority: "HISTORICAL",
			},
		],
		manual_done: [{ item_key, title, done: false }],
	});
	const second = await planningContext(first);
	assert.equal(second.historical_source_context.length, 1);
	assert.equal(
		second.historical_source_context[0].planning_tasks[0].completion_state,
		"NOT_DONE",
	);
});

test("an undated document remention retains old authoritative completion and unrelated work", async () => {
	const title = "Completed experimental report";
	const result = fastPlanningContext(
		await planningContext({
			target,
			source_document_context: [
				{
					source_document_context_id: "old-doc",
					source_id: "teacher",
					section_id: "stats",
					text: `${title}; Finish a separate analysis`,
				},
			],
			manual_done: [
				{
					item_key: "schoology:assignment:stats:old-report",
					title,
					done: true,
					marked_at: "2020-01-01T00:00:00Z",
				},
			],
		}),
	);
	const course = result.planning_evidence.courses.find((course) => course.section_id === "stats");
	assert.ok(course.completed_reference?.some((item) => item.title === title));
	assert.ok(JSON.stringify(course.teacher_sources).includes("Finish a separate analysis"));
});
