import test from "node:test";
import assert from "node:assert/strict";
import { planningContext } from "../src/planning-context.ts";
import { buildPlanningResponse } from "../src/planning-selection.ts";
import { createServer } from "../src/index.ts";
import { canonicalTools, invokeCanonicalTool } from "../src/mcp-contract.ts";
import { agentOpenApi } from "../src/agent-bridge.ts";
import { contextInstructions } from "../src/context-instructions.ts";
const day = "2026-10-05",
	now = new Date(`${day}T12:00:00Z`),
	key = "schoology:assignment:physics:1";
const fixture = (title = "Lab report", due = day) => ({
	planning_v4_cutover_date: "2026-10-04",
	target: { today: day, requested_range: { from: day, to: day } },
	school_work: [
		{
			work_id: "w1",
			title,
			section_id: "physics",
			requirement: "REQUIRED",
			created_at: "2026-10-04T12:00:00Z",
			due_at: due,
			provider_keys: [key],
		},
	],
	schoology: {
		courses: [
			{
				section_id: "physics",
				course_name: "Physics",
				assignments: [
					{
						item_key: key,
						title,
						due,
						completed: 1,
						provider_metadata: { completed: 1 },
					},
				],
			},
		],
	},
});
const item = async (input) =>
	(await planningContext(input, false, now)).schoology.courses[0].assignments[0];
test("required default, historical cutover, explicit DONE and reopen, optional and conflict authority", async () => {
	let input = fixture();
	let work = await item(input);
	assert.equal(work.completion_state, "NOT_DONE");
	assert.equal(work.actionability, "ACTIONABLE");
	assert.equal(work.planning_status, "ACTION_REQUIRED");
	input = fixture("Old lab", "2026-08-25");
	work = await item(input);
	assert.equal(work.completion_state, "UNKNOWN");
	assert.equal(work.actionability, "INFORMATIONAL");
	assert.equal(work.planning_status, "HISTORICAL");
	input.manual_done = [{ item_key: key, done: false, marked_at: "2026-10-05T11:00:00Z" }];
	assert.equal((await item(input)).actionability, "ACTIONABLE");
	input.manual_done[0].done = true;
	assert.equal((await item(input)).completion_state, "DONE");
	input = fixture();
	input.school_work[0].requirement = "OPTIONAL";
	assert.equal((await item(input)).actionability, "INFORMATIONAL");
	input.school_work[0].manual_state = { status: "NOT_DONE", requirement_override: "OPTIONAL" };
	assert.equal((await item(input)).actionability, "INFORMATIONAL");
	delete input.school_work[0].manual_state;
	input.school_work[0].has_conflict = true;
	assert.equal((await item(input)).actionability, "AMBIGUOUS");
});
test("user classification outranks reviewed provider, removal restores reviewed classification", async () => {
	const input = fixture("Newton's Laws Quiz");
	input.schoology.courses[0].section_id = "1000000005";
	input.schoology.courses[0].assignments[0].grading_category = "40000002";
	input.assessment_classifications = [{ work_id: "w1", classification: "NOT_ASSESSMENT" }];
	let work = await item(input);
	assert.equal(work.assessment_kind, undefined);
	assert.equal(work.completion_state, "NOT_DONE");
	input.assessment_classifications = [];
	work = await item(input);
	assert.equal(work.assessment_kind, "IN_CLASS");
	assert.equal(work.planning_status, "TODAY");
	assert.equal(work.actionability, "INFORMATIONAL");
	input.assessment_classifications = [
		{ work_id: "w1", classification: "ASSESSMENT", assessment_date: "2026-10-04" },
	];
	work = await item(input);
	assert.equal(work.planning_status, "HISTORICAL");
	assert.equal(work.assessment_basis, "USER_CLASSIFICATION");
	assert.equal(work.actionability, "INFORMATIONAL");
});
test("candidate transitions at exact Eastern cutoff, remains unresolved on later reads, user NO resolves", async () => {
	const input = fixture("Newton's Laws Quiz");
	for (const [time, state] of [
		["2026-10-05T18:59:59Z", "AWAITING_CLASSIFICATION"],
		["2026-10-05T19:00:00Z", "UNRESOLVED"],
	]) {
		const output = await planningContext(input, false, new Date(time));
		const candidate = output.schoology.courses[0].assignments[0];
		assert.equal(candidate.actionability, "INFORMATIONAL");
		assert.equal(candidate.assessment_kind, undefined);
		assert.equal(candidate.assessment_candidate.state, state);
	}
	input.target.today = "2026-10-06";
	const later = await planningContext(input, false, new Date("2026-10-06T14:00:00Z"));
	assert.equal(later.assessment_questions[0].state, "UNRESOLVED");
	input.assessment_classifications = [{ work_id: "w1", classification: "NOT_ASSESSMENT" }];
	const resolved = await planningContext(input, false, new Date("2026-10-06T14:00:00Z"));
	assert.equal(resolved.assessment_questions.length, 0);
	assert.equal(resolved.schoology.courses[0].assignments[0].actionability, "ACTIONABLE");
});
test("planning selects literal document excerpts; detailed preserves whole source and structure", async () => {
	const input = fixture();
	input.source_document_context = [
		{
			source_id: "doc",
			section_id: "physics",
			source_document_context_id: "d1",
			text: "2026-08-01 Old instructions\n2026-10-05 Finish lab\nBring notebook\n2026-12-05 Unrelated final",
			structure: {
				kind: "PARAGRAPHS",
				paragraphs: [{ index: 0, text: "All forensic cells" }],
			},
		},
	];
	const detailed = await planningContext(input, false, now);
	const compact = buildPlanningResponse(detailed);
	const json = JSON.stringify(compact);
	assert.ok(json.includes("Finish lab"));
	assert.ok(json.includes("Bring notebook"));
	assert.ok(!json.includes("Old instructions"));
	assert.ok(!json.includes("Unrelated final"));
	assert.ok(!json.includes("All forensic cells"));
	assert.equal(detailed.source_document_context[0].text, input.source_document_context[0].text);
	assert.ok(JSON.stringify(detailed).includes("All forensic cells"));
});
test("both consumers publish one canonical contract, writes require user confirmation, scheduled inference is blocked", async () => {
	let writes = 0;
	const env = {
		SCC_SQLITE: {
			getByName: () => ({
				fetch: async (_url, init) => {
					writes++;
					const request = JSON.parse(init.body);
					return Response.json({
						ok: true,
						result: {
							changed: true,
							replay: false,
							mutation_id: request.mutation_id,
							entity_version: 1,
							work_id: "w1",
							previous_note: null,
							manual_note: request.input.note,
						},
					});
				},
			}),
		},
	};
	const chat = createServer(env, { sub: "CHATGPT", scope: "scc:read scc:write" }),
		muse = createServer(env, { sub: "MUSE", scope: "scc:read scc:write" }),
		scheduled = createServer(env, {
			sub: "MUSE",
			scope: "scc:read scc:write",
			scheduled: true,
		});
	try {
		assert.deepEqual(
			canonicalTools(chat).map((t) => [t.name, t.description]),
			canonicalTools(muse).map((t) => [t.name, t.description]),
		);
		const spec = agentOpenApi("https://scc.test", contextInstructions(), muse);
		assert.equal(spec.info.title, "SCC");
		assert.equal(spec.info.version, "4.0.8");
		assert.ok(spec.paths["/agent/tools/set_work_status"]);
		assert.ok(spec.paths["/agent/tools/query_database_readonly"]);
		assert.ok(!spec.paths["/agent/assessment"]);
		let result = await invokeCanonicalTool(muse, "set_manual_note", {
			work_id: "w1",
			note: "Confirmed",
		});
		assert.equal(result.isError, true);
		assert.equal(writes, 0);
		const authorization = { confirmed: true, request: "Replace the note with Confirmed" };
		result = await invokeCanonicalTool(scheduled, "set_manual_note", {
			work_id: "w1",
			note: "Confirmed",
			user_authorization: authorization,
		});
		assert.equal(result.isError, true);
		assert.equal(writes, 0);
		result = await invokeCanonicalTool(muse, "set_manual_note", {
			work_id: "w1",
			note: "Confirmed",
			user_authorization: authorization,
		});
		assert.equal(result.structuredContent.ok, true);
		assert.equal(writes, 1);
	} finally {
		await Promise.all([chat.close(), muse.close(), scheduled.close()]);
	}
});
