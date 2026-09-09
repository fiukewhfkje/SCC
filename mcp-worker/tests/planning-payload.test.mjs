import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { compactPlanningPayload, expandPlanningPayload } from "../src/planning-payload.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { planningContext } from "../src/planning-context.ts";
import { needles } from "./fixtures/reliability/generate.mjs";
const verify = (input) => {
	const original = structuredClone(input),
		compact = compactPlanningPayload(input);
	assert.deepEqual(input, original, "input must remain unchanged");
	assert.deepEqual(
		expandPlanningPayload(compact),
		original,
		"every reference fact must round-trip exactly",
	);
	return compact;
};
test("payload compaction is exactly reversible across 1080 generated contexts", async () => {
	let count = 0;
	for (const { input } of needles()) {
		verify(fastPlanningContext(await planningContext(input)));
		count++;
	}
	assert.equal(count, 1080);
});
test("all permanent curated and semantic contexts retain every golden projected field", async () => {
	let count = 0;
	for (const file of [
		"curated",
		"semantic",
		"holdout",
		"final-holdout",
		"document-holdout",
		"release-holdout",
		"payload-holdout",
	]) {
		const corpus = JSON.parse(
			fs.readFileSync(new URL(`./fixtures/reliability/${file}.json`, import.meta.url)),
		);
		const scenarios = Array.isArray(corpus) ? corpus : corpus.cases;
		for (const scenario of scenarios) {
			const input = scenario.input ?? corpus.input;
			assert.ok(input, `${file} has input`);
			let detail = await planningContext(input);
			for (let n = 1; n < (scenario.projection_passes ?? 1); n++)
				detail = await planningContext(detail);
			verify(fastPlanningContext(detail));
			count++;
		}
	}
	assert.ok(count >= 100);
});
test("factoring preserves unusual IDs, nulls, false flags, missing fields and conflicting evidence", () => {
	const evidence = Array.from({ length: 24 }, (_, n) => ({
		evidence_id: `evidence:long:🧠:prefix:${n}`,
		source_item_id: `provider:long:prefix:${n}`,
		source_id: "source",
		source_type: "TYPE",
		active: n !== 3,
		observed_title: n === 4 ? null : "Task",
		...(n === 6 ? {} : { source_text: "independent instruction" }),
	}));
	const input = {
		planning_evidence: {
			courses: [
				{
					college_work: [
						{
							work_id: "literal-mutation-id",
							title: "Task",
							source_evidence: evidence,
						},
					],
				},
			],
		},
	};
	const compact = verify(input);
	assert.ok(JSON.stringify(compact).length < JSON.stringify(input).length);
	assert.equal(
		compact.planning_evidence.courses[0].college_work[0].work_id,
		"literal-mutation-id",
	);
});

test("factored anchors and parent fields preserve conflicts, sparse values and ordering", () => {
	const work = Array.from({ length: 12 }, (_, i) => ({
		work_id: `work:${i}`,
		title: `Task ${i}`,
		due_at: `2026-09-${10 + i}T23:59:00-04:00`,
		completion_state: "UNKNOWN",
		work_type: i === 2 ? "EXAM" : "HW",
		source_evidence: [
			{
				source_id: "shared-source",
				source_type: "PROVIDER",
				evidence_id: `evidence:long-prefix:${i}`,
				source_item_id: `source:long-prefix:${i}`,
				observed_title: i === 2 ? "Independent instruction" : `Task ${i}`,
				observed_due_at: `2026-09-${10 + i}T23:59:00-04:00`,
				active: true,
				source_anchor: JSON.stringify({
					timezone: "America/New_York",
					all_day: false,
					end_at: `2026-09-${10 + i}T23:59:00-04:00`,
				}),
				...(i === 4 ? { source_text: "Bring the separate signed permission form" } : {}),
			},
		],
	}));
	const input = { planning_evidence: { courses: [{ college_work: work }] } };
	const compact = verify(input),
		course = compact.planning_evidence.courses[0];
	assert.ok(course.college_work_defaults);
	assert.ok(course.college_evidence_sources);
	assert.ok(course.college_evidence_table);
	assert.ok(JSON.stringify(compact).includes("Bring the separate signed permission form"));
	assert.deepEqual(compactPlanningPayload(compact), compact, "serialization is idempotent");
	const reordered = structuredClone(input);
	reordered.planning_evidence.courses[0].college_work[2].source_evidence[0].source_anchor =
		'{"all_day":false,"timezone":"America/New_York","end_at":"different"}';
	verify(reordered);
});
