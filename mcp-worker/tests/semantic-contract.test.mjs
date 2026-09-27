import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	CONTEXT_SEMANTICS,
	COMPLETION_NOTE_CLEANUP_INSTRUCTIONS,
	SET_WORK_STATUS_TOOL_DESCRIPTION,
	SET_MANUAL_TASK_STATUS_TOOL_DESCRIPTION,
	workerBuildCommit,
	GET_CONTEXT_TOOL_DESCRIPTION,
	QUERY_DATABASE_READONLY_TOOL_DESCRIPTION,
	SCC_TOOL_NAMES,
	SET_MANUAL_NOTE_TOOL_DESCRIPTION,
	dateInNewYork,
	getProductionContext,
} from "../src/index.ts";

const fixture = JSON.parse(
	readFileSync(new URL("./fixtures/broad-schoolwork.json", import.meta.url), "utf8"),
);

const workerEnv = {
	SCHOOLOGY_CONSUMER_KEY: "consumer-key",
	SCHOOLOGY_CONSUMER_SECRET: "consumer-secret",
	SCC_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test/exec",
	SCC_APPS_SCRIPT_SHARED_SECRET: "shared-secret",
};

function json(value, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json" },
	});
}

async function withFetch(mock, callback) {
	const original = globalThis.fetch;
	globalThis.fetch = mock;
	try {
		return await callback();
	} finally {
		globalThis.fetch = original;
	}
}

const coverageFlags = [
	"schoology_is_not_the_only_source_of_work",
	"teacher_source_rows_are_first_class_evidence",
	"manual_note_is_first_class_evidence",
	"manual_note_is_opaque_unstructured_context",
	"manual_note_should_be_interpreted_by_model",
	"source_ref_is_stable_write_identity",
	"broad_current_work_requires_every_course_source_coverage",
	"plausibly_actionable_source_items_must_be_accounted_for",
	"ambiguous_plausible_actions_must_be_surfaced_with_uncertainty",
	"source_actions_do_not_require_due_dates_or_homework_labels",
	"multi_action_source_rows_must_be_split_into_distinct_actions",
	"repeated_source_mentions_should_be_semantically_deduplicated",
	"completed_items_must_not_hide_other_plausible_work",
	"missing_or_unhealthy_sources_mean_incomplete_coverage_not_no_work",
];

test("the exact get_context contract makes teacher-source coverage mandatory", () => {
	for (const phrase of [
		"raw teacher text",
		"manual_note as first-class evidence",
		"GENERAL todos",
		"ACTIVE manual work is authoritative",
		"natural-language interpretation is model-owned",
		"without formal assignments or homework labels",
		"genuinely uncertain equivalence is AMBIGUOUS",
		"One completed action never hides a separate unfinished action",
		"User-confirmed completion outranks stale reminders",
		"clear semantic repeats in completed_reference",
		"Missing required or stale configured sources means incomplete coverage",
		"Current source authority outranks history",
		"stable item_key/source_ref/task_id/work_id",
	]) {
		assert.match(GET_CONTEXT_TOOL_DESCRIPTION, new RegExp(phrase, "i"));
	}
	for (const flag of coverageFlags) assert.equal(CONTEXT_SEMANTICS[flag], true, flag);
});

test("native ManualNote writing is discoverable and needs no confirmation reread", () => {
	assert.equal(SCC_TOOL_NAMES.SET_MANUAL_NOTE, "set_manual_note");
	for (const phrase of [
		"source_ref",
		"fully replace",
		"never appends",
		"null clears",
		"explicit user approval",
		"exact retries",
		"no follow-up context read",
	]) {
		assert.match(SET_MANUAL_NOTE_TOOL_DESCRIPTION, new RegExp(phrase, "i"));
	}
	assert.match(GET_CONTEXT_TOOL_DESCRIPTION, /stable item_key\/source_ref/i);
});

test("one database-wide read-only SQL debugging tool is discoverable", () => {
	assert.equal(SCC_TOOL_NAMES.QUERY_DATABASE_READONLY, "query_database_readonly");
	for (const phrase of [
		"entire canonical SCC SQLite database",
		"every table or view",
		"sqlite_schema",
		"EXPLAIN QUERY PLAN",
		"writable PRAGMAs",
		"stacked statements",
		"compiled statement plan",
	]) {
		assert.match(QUERY_DATABASE_READONLY_TOOL_DESCRIPTION, new RegExp(phrase, "i"));
	}
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	assert.match(source, /SCC_TOOL_NAMES\.QUERY_DATABASE_READONLY/);
	assert.match(source, /title: "Query SCC SQLite Read Only"[\s\S]*?readOnlyHint: true/);
});

test("basic-English schoolwork intents all carry the same coverage invariant", () => {
	assert.equal(fixture.intents.length, 9);
	assert.equal(new Set(fixture.intents).size, fixture.intents.length);
	for (const prompt of fixture.intents) {
		assert.ok(prompt.split(/\s+/).length >= 3, prompt);
		for (const flag of coverageFlags)
			assert.equal(CONTEXT_SEMANTICS[flag], true, `${prompt}: ${flag}`);
	}
});

test("the Physics regression fixture reaches the exact response with coverage semantics and no extra I/O", async () => {
	const physics = fixture.physics_2026_08_25;
	const requests = [];
	await withFetch(
		async (value) => {
			requests.push(String(value));
			throw new Error("Healthy get_context must not perform provider I/O");
		},
		async () => {
			const response = await getProductionContext(
				{
					...workerEnv,
					SCC_SQLITE: {
						getByName() {
							return {
								fetch: async () =>
									json({
										context: {
											target: {
												today: dateInNewYork(),
												requested_range: {
													from: "2026-08-18",
													to: "2026-09-01",
												},
											},
											source_context: physics.source_context,
											source_health: physics.source_health,
											source_system: {},
											manual_done: physics.manual_done,
											configured_courses: [
												{
													course_name: "AP Physics 1",
													section_id: "physics",
												},
											],
											schoology: {
												courses: [
													{
														course_name: "AP Physics 1",
														section_id: "physics",
														assignments: physics.schoology_assignments,
														events: [],
													},
												],
											},
											college: {
												courses: [],
												sources: [],
												work_items: [],
												reconciliation: [],
												integrity: { ok: true },
											},
										},
										snapshot: {},
									}),
							};
						},
					},
				},
				"2026-08-18",
				"2026-09-01",
			);
			assert.equal(response.semantics, undefined);
			assert.equal(response.source_context.length, 1);
			assert.equal(
				response.source_context[0].source_ref,
				physics.source_context[0].source_ref,
			);
			assert.equal(
				response.source_context[0].text.match(/1-D Kinematics Practice 1/g)?.length,
				2,
				"raw repeated evidence remains available for semantic deduplication",
			);
			assert.equal(
				response.source_context[0].manual_note,
				physics.source_context[0].manual_note,
				"manual_note remains raw and multiline",
			);
			assert.deepEqual(
				response.schoology.courses[0].assignments.map((item) => item.title),
				["Student Survey", "Motion Man PhET"],
			);
			assert.ok(response.manual_done.every((row) => row.item_key));
			assert.equal(response.history_access.full_snapshots_tool, "query_database_readonly");
		},
	);
	assert.deepEqual(requests, [], "healthy aggregation performs no provider request");
});

test("the Physics golden coverage plan cannot omit Kinematics or duplicate it", () => {
	const coverage = fixture.physics_2026_08_25.expected_coverage;
	const byTitle = new Map(coverage.map((item) => [item.title, item]));
	assert.equal(byTitle.size, 4);
	assert.match(byTitle.get("1-D Kinematics Practice 1").classification, /unclear/i);
	assert.equal(byTitle.get("1-D Kinematics Practice 1").unique_mentions, 1);
	assert.match(byTitle.get("Constant Motion Lab").classification, /unclear/i);
	assert.equal(byTitle.get("Student Survey").classification, "complete");
	assert.match(byTitle.get("Motion Man PhET").classification, /due tomorrow/i);
});

test("coverage fixtures exercise multi-action, ambiguity, explicit work, preparation, timing, completion, and source health", () => {
	const names = new Set(fixture.scenarios.map((scenario) => scenario.name));
	for (const required of [
		"multiple actions in one teacher row",
		"ambiguous classwork or homework",
		"explicit homework",
		"bring or material task",
		"future deadline",
		"completed source work",
		"no authoritative teacher source",
		"stale refresh-failed source",
	]) {
		assert.ok(names.has(required), required);
	}
	const multiple = fixture.scenarios.find(
		(scenario) => scenario.name === "multiple actions in one teacher row",
	);
	assert.equal(multiple.expected.length, 3);
	for (const scenario of fixture.scenarios) assert.ok(scenario.expected.length, scenario.name);
});

test("teacher scheduling requires chronological reasoning and approval, then honors the override", () => {
	for (const phrase of [
		"not an automatic homework due date",
		"therefore due 9/15 night is INVALID",
		"surrounding chronological teacher rows",
		"differently worded work",
		"disappearing and reappearing",
		"proactively propose it and ask",
		"only then use the manual-note mutation",
		"No confirmation means no persistent scheduling mutation",
		"USER-CONFIRMED MANUAL NOTE > every provider/LMS due date > explicit teacher-source scheduling evidence > imported course-plan evidence > model inference > raw row/date appearance",
		"do not re-ask",
		"Revisit only on explicit user change/removal",
		"Thursday class -> Wednesday night",
		"never fabricate 11:59 PM",
		"preserve any exact time",
		"Clearing the note resumes ordinary source reasoning",
	])
		assert.ok(GET_CONTEXT_TOOL_DESCRIPTION.includes(phrase), phrase);
});

test("completion cleanup is model-owned, preserves unrelated notes and requires disclosure", () => {
	for (const description of [
		GET_CONTEXT_TOOL_DESCRIPTION,
		SET_WORK_STATUS_TOOL_DESCRIPTION,
		SET_MANUAL_TASK_STATUS_TOOL_DESCRIPTION,
		SET_MANUAL_NOTE_TOOL_DESCRIPTION,
	])
		assert.ok(description.includes(COMPLETION_NOTE_CLEANUP_INSTRUCTIONS));
	for (const phrase of [
		"explicit user completion",
		"SAME exact work",
		"note: null",
		"same interaction",
		"Never clear a note containing additional still-useful unrelated information",
		"MUST explicitly tell the user",
		"after the mutation succeeds",
		"no NLP or fuzzy parsing",
	])
		assert.ok(COMPLETION_NOTE_CLEANUP_INSTRUCTIONS.includes(phrase));
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	assert.match(
		source,
		/genuine provider submission remains separate\."\s*\+\s*" "\s*\+\s*COMPLETION_NOTE_CLEANUP_INSTRUCTIONS/,
	);
});

test("immutable deployment tag overrides a stale preserved build variable", () => {
	const commit = "a".repeat(40);
	assert.equal(
		workerBuildCommit({
			SCC_BUILD_COMMIT: "old",
			CF_VERSION_METADATA: { id: "version", tag: commit },
		}),
		commit,
	);
	assert.equal(
		workerBuildCommit({
			SCC_BUILD_COMMIT: "legacy",
			CF_VERSION_METADATA: { id: "version", tag: "named" },
		}),
		"legacy",
	);
	assert.equal(workerBuildCommit({}), null);
});
