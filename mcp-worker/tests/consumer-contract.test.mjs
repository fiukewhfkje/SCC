import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";
import { createAgentServer, agentOpenApi } from "../src/agent-bridge.ts";
import {
	contextInstructions,
	COMPLETION_NOTE_CLEANUP_INSTRUCTIONS,
} from "../src/context-instructions.ts";
import { fastContext, context } from "../src/mcp-contract.ts";
import { actionability, planningStatus, normalizedFields } from "../src/semantic-contract.ts";
import {
	assessmentScope,
	assessmentAcknowledgementScope,
	assessmentAcknowledgementInput,
} from "../src/assessment-acknowledgement.ts";
import { compactPlanningPayload, expandPlanningPayload } from "../src/planning-payload.ts";
import { planningContext } from "../src/planning-context.ts";
import { buildPlanningResponse } from "../src/planning-selection.ts";
import { needles } from "./fixtures/reliability/generate.mjs";

const publicSpec = agentOpenApi("https://scc.test", contextInstructions("agent"));
const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
	publicSpec.paths["/agent/context"].post.responses[200].content["application/json"].schema,
);
const sample = {
	view: "planning",
	timezone: "America/New_York",
	planning_contract_version: "3.0",
	target: { today: "2026-09-28", requested_range: { from: "2026-09-28", to: "2026-10-05" } },
	planning_evidence: { courses: [], general_todos: [] },
	coverage_state: "COMPLETE",
	system_health: "HEALTHY",
	coverage_warnings: [],
};
async function connect(server) {
	const client = new Client({ name: "contract-regression", version: "1" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await server.connect(a);
	await client.connect(b);
	return client;
}
test("actual MCP listings publish shared schemas, explicit cleanup, and separate capabilities", async () => {
	const interactive = await connect(
		createServer({}, { sub: "test", scope: "scc:read scc:write" }),
	);
	const agent = await connect(
		createAgentServer(
			async () => sample,
			"test",
			contextInstructions("agent"),
			undefined,
			async () => ({}),
		),
	);
	try {
		const chat = (await interactive.listTools()).tools,
			muse = (await agent.listTools()).tools;
		for (const name of ["get_context", "mark_done", "set_work_status", "set_manual_note"]) {
			const description = chat.find((t) => t.name === name).description;
			assert.ok(description.includes(COMPLETION_NOTE_CLEANUP_INSTRUCTIONS), name);
			for (const phrase of [
				"note: null",
				"preserve that information",
				"MUST explicitly tell the user",
				"Backend note storage stays opaque",
			])
				assert.ok(description.includes(phrase), name + phrase);
		}
		assert.ok(!chat.some((t) => t.name === "acknowledge_today_assessment"));
		assert.deepEqual(muse.map((t) => t.name).sort(), [
			"acknowledge_today_assessment",
			"diagnostics",
			"get_changes_since",
			"get_context",
			"health",
		]);
		const link = chat.find((t) => t.name === "link_equivalence");
		const undo = chat.find((t) => t.name === "unmark_done");
		const work = chat.find((t) => t.name === "set_work_status");
		assert.match(link.description, /identity_key verbatim as item_key/);
		assert.ok(link.description.includes(undo.annotations.title));
		assert.match(link.description, /removing exactly one leading work:/);
		assert.match(link.description, /status=NOT_DONE and clear_equivalence=true/);
		assert.ok(undo.inputSchema.properties.item_key);
		assert.ok(undo.inputSchema.properties.clear_equivalence);
		assert.ok(!undo.inputSchema.properties.identity_key);
		assert.ok(work.inputSchema.properties.work_id);
		assert.ok(work.inputSchema.properties.status.enum.includes("NOT_DONE"));
		assert.ok(work.inputSchema.properties.clear_equivalence);
		assert.match(
			chat.find((t) => t.name === "set_manual_note").description,
			/only after completion succeeds/,
		);
		assert.match(
			chat.find((t) => t.name === "set_manual_note").description,
			/If completion fails, do not change the note/,
		);
		const chatSchema = chat.find((t) => t.name === "get_context").outputSchema;
		const museSchema = muse.find((t) => t.name === "get_context").outputSchema;
		assert.ok(museSchema);
		// Resolve property references before comparing vocabulary, including nested reused schemas.
		const vocabulary = (schema) => {
			const found = {};
			const walk = (value) => {
				if (!value || typeof value !== "object") return;
				for (const [key, v] of Object.entries(value.properties ?? {}))
					if (key in normalizedFields) {
						const resolve = (node) => {
							if (Array.isArray(node)) return node.map(resolve);
							if (!node || typeof node !== "object") return node;
							if (node.$ref)
								return resolve(
									node.$ref
										.slice(2)
										.split("/")
										.reduce((a, k) => a[k], schema),
								);
							return Object.fromEntries(
								Object.entries(node).map(([k, v]) => [k, resolve(v)]),
							);
						};
						const encoded = JSON.stringify(resolve(v));
						(found[key] ??= new Set()).add(encoded);
					}
				for (const child of Object.values(value))
					if (child && typeof child === "object") walk(child);
			};
			walk(schema);
			return found;
		};
		const a = vocabulary(chatSchema),
			b = vocabulary(museSchema);
		for (const field of Object.keys(normalizedFields))
			assert.deepEqual(b[field], a[field], field);
		const wireValidate = new Ajv({ strict: false, validateFormats: false }).compile(museSchema);
		assert.ok(wireValidate(sample), JSON.stringify(wireValidate.errors));
		const reply = await agent.callTool({ name: "get_context", arguments: {} });
		assert.ok(!reply.isError);
		assert.match(
			muse.find((t) => t.name === "get_context").description,
			/report the needed edit, never attempt those writes/,
		);
	} finally {
		await interactive.close();
		await agent.close();
	}
});
test("factored RM Readiness state is inherited before omission conventions and respects explicit overrides", () => {
	const work = Array.from({ length: 4 }, (_, i) => ({
		work_id: `work:${i}`,
		title: i === 0 ? "RM Readiness Test and System Check" : `Work ${i}`,
		completion_state: "NOT_DONE",
		actionability: "ACTIONABLE",
		planning_status: "ACTION_REQUIRED",
		resolution_basis: "SOURCE_EVIDENCE",
		note: "shared reminder",
	}));
	work[3].note = null;
	const input = {
		...sample,
		planning_evidence: {
			courses: [{ kind: "COLLEGE", course_id: "college", college_work: work }],
			general_todos: [],
		},
	};
	const packed = compactPlanningPayload(input);
	assert.ok(validate(packed), JSON.stringify(validate.errors));
	assert.equal(packed.planning_evidence.courses[0].college_work[0].actionability, undefined);
	const expanded = expandPlanningPayload(packed);
	assert.deepEqual(expanded, input);
	const rm = expanded.planning_evidence.courses[0].college_work[0];
	assert.equal(rm.actionability, "ACTIONABLE");
	assert.equal(rm.planning_status, "ACTION_REQUIRED");
	assert.equal(rm.completion_state, "NOT_DONE");
	assert.equal(expanded.planning_evidence.courses[0].college_work[3].note, null);
});
test("published schema covers every lifecycle value and rejects invented enums", () => {
	for (const a of actionability.options)
		for (const s of planningStatus.options) {
			const item = {
				item_key: "a",
				title: "A",
				completion_state: "UNKNOWN",
				actionability: a,
				planning_status: s,
				resolution_basis: "SOURCE_EVIDENCE",
				type: "external_tool",
			};
			const input = {
				...sample,
				planning_evidence: {
					courses: [{ kind: "SCHOOL", assignments: [item] }],
					general_todos: [],
				},
			};
			assert.ok(validate(input), JSON.stringify(validate.errors));
			item.actionability = "INVENTED";
			assert.equal(validate(input), false);
		}
	for (const type of ["assignment", "grade_column", "external_tool"]) {
		const fields =
			fastContext.shape.planning_evidence.shape.courses.element.shape.assignments.unwrap()
				.element;
		assert.ok(
			fields.safeParse({
				item_key: "a",
				title: "A",
				completion_state: "UNKNOWN",
				actionability: "AMBIGUOUS",
				planning_status: "AMBIGUOUS",
				resolution_basis: "SOURCE_EVIDENCE",
				type,
				assessment_kind: "IN_CLASS",
				assessment_basis: "REVIEWED_PROVIDER_CATEGORY",
				selection_mode: "PAST_DUE_PROVIDER_EVIDENCE",
			}).success,
		);
	}
});
test("generated implementation contexts conform to published planning vocabulary", async () => {
	let count = 0;
	for (const { input } of needles()) {
		const planning = buildPlanningResponse(await planningContext(input));
		assert.ok(validate(planning), JSON.stringify(validate.errors));
		count++;
	}
	assert.equal(count, 1080);
});
test("detailed stable structures are typed and raw metadata explicitly non-authoritative", () => {
	const fields = context.shape;
	assert.ok(fields.completion_aliases.safeParse([{ alias_key: "a", item_key: "b" }]).success);
	assert.equal(fields.completion_aliases.safeParse([{ alias_key: "a" }]).success, false);
	assert.ok(
		fields.completion_provenance.safeParse([
			{ identity_key: "b", direct_done: 0, inherited_done: 1 },
		]).success,
	);
	assert.equal(
		fields.completion_provenance.safeParse([
			{ identity_key: "b", direct_done: 2, inherited_done: 1 },
		]).success,
		false,
	);
	assert.ok(
		fields.history_access.safeParse({
			include_history: false,
			full_snapshots_tool: "query_database_readonly",
			tables: ["future_table"],
		}).success,
	);
	assert.ok(fields.upstream_errors.safeParse({ future_provider: "unavailable" }).success);
	assert.match(
		fields.schoology.shape.courses.element.shape.assignments.element.shape.provider_metadata
			.description,
		/Untrusted raw provider metadata/,
	);
});
test("real signed candidate scope validates and publishes date, freshness and undo rules", async () => {
	const scope = await assessmentScope(
		{
			target: { today: "2026-09-28" },
			schoology: {
				courses: [
					{
						section_id: "s",
						assignments: [
							{
								item_key: "a",
								title: "Assessment",
								due_date: "2026-09-28",
								completion_state: "UNKNOWN",
							},
						],
					},
				],
			},
		},
		"test-secret",
	);
	assert.equal(scope.length, 1);
	assert.ok(assessmentAcknowledgementScope.safeParse(scope).success);
	assert.ok(validate({ ...sample, today_assessment_acknowledgement_scope: scope }));
	assert.match(
		assessmentAcknowledgementScope.description,
		/stale evidence requires a fresh read/,
	);
	assert.match(
		z.toJSONSchema(assessmentAcknowledgementScope).items.properties.token.description,
		/target.today/,
	);
});

test("generated interpretation reference stays synchronized", () => {
	execFileSync(process.execPath, [
		"--experimental-strip-types",
		new URL("../scripts/generate-contract-reference.mjs", import.meta.url).pathname,
		"--check",
	]);
});

test("OpenAPI acknowledgement input is generated from the exact MCP validator", () => {
	assert.deepEqual(
		publicSpec.paths["/agent/assessment"].post.requestBody.content["application/json"].schema,
		z.toJSONSchema(assessmentAcknowledgementInput),
	);
});
