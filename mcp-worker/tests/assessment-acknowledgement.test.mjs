import test from "node:test";
import assert from "node:assert/strict";
import {
	assessmentClock,
	assessmentCandidates,
	assessmentScope,
	readAssessmentToken,
	assessmentDigest,
} from "../src/assessment-acknowledgement.ts";
const today = "2026-09-28";
const input = {
	target: { today },
	schoology: {
		courses: [
			{
				section_id: "x",
				assignments: [
					{
						item_key: "schoology:assignment:x:1",
						title: "Assessment candidate",
						due_date: today,
						completion_state: "UNKNOWN",
					},
				],
			},
		],
	},
	source_context: [],
	manual_done: [],
};
test("scope binds exact SCC-returned identity and evidence without paid inference", async () => {
	const scope = await assessmentScope(input, "server-only-secret");
	assert.equal(scope.length, 1);
	const claim = await readAssessmentToken(scope[0].token, "server-only-secret");
	assert.equal(claim.item_key, input.schoology.courses[0].assignments[0].item_key);
	assert.equal(claim.digest, await assessmentDigest(assessmentCandidates(input, today)[0]));
	await assert.rejects(readAssessmentToken(scope[0].token + "x", "server-only-secret"));
	await assert.rejects(readAssessmentToken(scope[0].token, "muse-read-credential"));
});
test("old work, reopened work, makeup and postponed flags are excluded", () => {
	for (const changes of [
		{ due_date: "2026-09-27" },
		{ completion_state: "NOT_DONE" },
		{ completion_state: "DONE" },
		{ makeup_required: true },
		{ postponed: true },
		{ manual_note: "Absent" },
	]) {
		const c = structuredClone(input);
		Object.assign(c.schoology.courses[0].assignments[0], changes);
		assert.equal(assessmentCandidates(c, today).length, 0);
	}
});
test("guard clock uses Eastern calendar, weekdays and 3 PM, not client clock", () => {
	assert.equal(assessmentClock(new Date("2026-09-28T18:59:59Z")).allowed, false);
	assert.equal(assessmentClock(new Date("2026-09-28T19:00:00Z")).allowed, true);
	assert.equal(assessmentClock(new Date("2026-09-27T19:00:00Z")).allowed, false);
	assert.equal(assessmentClock(new Date("2026-09-29T02:00:00Z")).day, today);
});
