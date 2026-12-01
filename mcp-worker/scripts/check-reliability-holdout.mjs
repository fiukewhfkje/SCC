// Deliberately separate from the development gate. Run a fresh holdout only after
// development passes. Once run, it is regression evidence, no longer untouched.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { planningContext } from "../src/planning-context.ts";
import { compactPlanningPayload, expandPlanningPayload } from "../src/planning-payload.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
const cases = JSON.parse(
	readFileSync(
		process.argv[2] ?? new URL("../tests/fixtures/reliability/holdout.json", import.meta.url),
	),
);
assert.ok(Array.isArray(cases) && cases.length > 0, "A nonempty holdout is required");
let obligations = 0;
for (const scenario of cases) {
	let detail = scenario.input;
	for (let pass = 0; pass < (scenario.projection_passes ?? 1); pass++)
		detail = await planningContext(detail);
	const reference = fastPlanningContext(detail);
	const compact = expandPlanningPayload(compactPlanningPayload(reference));
	assert.deepEqual(compact, reference, `${scenario.id}: payload changed a reference fact`);
	const courses = compact.planning_evidence.courses;
	const items = [
		...[
			...detail.source_context,
			...detail.historical_source_context,
			...detail.source_document_context,
		].flatMap((row) => row.planning_tasks ?? []),
		...compact.planning_evidence.general_todos,
		...courses.flatMap((c) => [
			...(c.assignments ?? []),
			...(c.events ?? []),
			...(c.manual_tasks ?? []),
			...(c.school_work ?? []),
			...(c.college_work ?? []),
			...(c.teacher_sources ?? []).flatMap((source) => [
				...(source.document_context ?? []),
				...(source.document_excerpts ?? []),
			]),
			...(c.teacher_sources ?? []).flatMap((source) =>
				(source.rows ?? []).flatMap((row) => [row, ...(row.completion_effects ?? [])]),
			),
		]),
	];
	for (const id of scenario.expected.must_include) {
		assert.ok(
			items.some(
				(i) =>
					(i.task_id ??
						i.work_id ??
						i.item_key ??
						i.source_document_context_id ??
						i.source_ref) === id,
			),
			`${scenario.id}: missing ${id}`,
		);
		obligations++;
	}
	for (const fact of scenario.expected.must_preserve) {
		assert.ok(JSON.stringify(compact).includes(fact), `${scenario.id}: lost ${fact}`);
		obligations++;
	}
}
assert.ok(obligations > 0, "The holdout has no preservation obligations");
console.log(
	JSON.stringify({
		status: "PASS",
		cases: cases.length,
		preservation_obligations: obligations,
		preservation_recall: 1,
	}),
);
