import { execFileSync } from "node:child_process";
import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";
import { agentOpenApi } from "../src/agent-bridge.ts";
import {
	contextInstructions,
	COMPLETION_NOTE_CLEANUP_INSTRUCTIONS,
} from "../src/context-instructions.ts";
import { fastContext, context, formatToolResult, canonicalTools } from "../src/mcp-contract.ts";
import { actionability, planningStatus, normalizedFields } from "../src/semantic-contract.ts";
import { compactPlanningPayload, expandPlanningPayload } from "../src/planning-payload.ts";
import { planningContext } from "../src/planning-context.ts";
import { buildPlanningResponse } from "../src/planning-selection.ts";
import { needles } from "./fixtures/reliability/generate.mjs";

const publicSpec = agentOpenApi(
	"https://scc.test",
	contextInstructions(),
	createServer({}, { sub: "SCHEMA", scope: "scc:read scc:write" }),
);
const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
	publicSpec.paths["/agent/tools/get_context"].post.responses[200].content["application/json"]
		.schema.properties.data.anyOf[0],
);
const sample = {
	view: "planning",
	timezone: "America/New_York",
	planning_contract_version: "4.0",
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
test("actual MCP listings publish shared schemas, explicit cleanup, and identical capabilities", async () => {
	const interactive = await connect(
		createServer({}, { sub: "test", scope: "scc:read scc:write" }),
	);
	const agent = await connect(createServer({}, { sub: "MUSE", scope: "scc:read scc:write" }));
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
		assert.deepEqual(muse, chat);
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
		for (const description of [
			chat.find((t) => t.name === "get_context").description,
			publicSpec.paths["/agent/tools/get_context"].post.description,
		]) {
			assert.match(
				description,
				/inspect the full row\.text of every relevant teacher agenda row/,
			);
			assert.match(description, /regardless of its structured cells/);
			assert.match(description, /Homework may be embedded in general class descriptions/);
			assert.match(
				description,
				/Never interpret empty structured cells or an empty Homework column as evidence that no homework exists/,
			);
			assert.match(
				description,
				/If row\.text is compacted away, reconstruct and inspect the complete row from columns or all cells/,
			);
		}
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
		assert.ok(
			wireValidate(formatToolResult("get_context", { data: sample }, {}).structuredContent),
			JSON.stringify(wireValidate.errors),
		);
	} finally {
		await interactive.close();
		await agent.close();
	}
});
test("October 22 Calc homework survives empty cells and general class descriptions", async () => {
	// Synthetic reproduction of the reported evidence shape, not a teacher-document capture.
	const text = "Discuss Chapter 3.5; homework on page 253.";
	for (const cells of [
		[],
		[
			{ header: "Classwork", text: "" },
			{ header: "Homework", text: "" },
		],
		[
			{ header: "Classwork", text },
			{ header: "Homework", text: "" },
		],
	]) {
		const detail = await planningContext({
			target: {
				today: "2026-10-22",
				requested_range: { from: "2026-10-22", to: "2026-10-22" },
			},
			source_context: [
				{
					source_ref: "synthetic-calc-oct-22",
					source_id: "calc-agenda",
					section_id: "calc",
					course_name: "Calc",
					anchor_date: "2026-10-22",
					text,
					structure: { kind: "TABLE_ROW", cells },
				},
			],
		});
		const result = expandPlanningPayload(buildPlanningResponse(detail));
		const course = result.planning_evidence.courses.find((c) => c.section_id === "calc");
		const row = course.teacher_sources[0].rows[0];
		const fullText = row.text ?? Object.values(row.columns).filter(Boolean).join(" | ");
		assert.equal(fullText, text);
		assert.match(fullText, /Chapter 3\.5; homework on page 253/);
		assert.equal(row.source_ref, "synthetic-calc-oct-22");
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
test("generated interpretation reference stays synchronized", () => {
	execFileSync(process.execPath, [
		"--experimental-strip-types",
		new URL("../scripts/generate-contract-reference.mjs", import.meta.url).pathname,
		"--check",
	]);
});

test("OpenAPI mutations use the canonical input validators", () => {
	const server = createServer({}, { sub: "SCHEMA", scope: "scc:read scc:write" });
	for (const tool of canonicalTools(server))
		assert.deepEqual(
			publicSpec.paths[`/agent/tools/${tool.name}`].post.requestBody.content[
				"application/json"
			].schema,
			z.toJSONSchema(tool.inputSchema, { io: "input" }),
		);
});
