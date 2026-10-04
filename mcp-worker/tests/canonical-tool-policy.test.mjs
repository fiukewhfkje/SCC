import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createServer } from "../src/index.ts";
import { agentOpenApi } from "../src/agent-bridge.ts";
import { contextInstructions } from "../src/context-instructions.ts";
import {
	canonicalTools,
	outputSchemas,
	toolPolicySchema,
	invokeCanonicalTool,
	registerSccTool,
	setToolExecutionPolicy,
	domainFailure,
} from "../src/mcp-contract.ts";

const authorization = { confirmed: true, request: "Explicit fixture user instruction" };
// Valid inputs exercise guards rather than failing schema validation first.
const writeInputs = {
	mark_done: { item_key: "fixture:item" },
	unmark_done: { item_key: "fixture:item" },
	set_manual_note: { work_id: "fixture:work", note: "Fixture note" },
	create_manual_task: { section_id: "fixture", title: "Fixture task" },
	create_todo: { title: "Fixture todo" },
	update_manual_task: { task_id: "fixture:task", title: "Updated fixture" },
	set_manual_task_status: { task_id: "fixture:task", status: "DONE" },
	delete_manual_task: { task_id: "fixture:task" },
	import_course_plan: {
		mode: "preview",
		proposal: {
			course: {
				course_id: "fixture:course",
				institution: "Fixture",
				course_code: "F1",
				course_name: "Fixture",
				term: "2026",
				lms: "BLACKBOARD",
				timezone: "America/New_York",
			},
			source: {
				logical_source_key: "fixture",
				source_type: "COURSE_PLAN_PDF",
				source_title: "Fixture",
			},
			items: [
				{
					source_item_key: "fixture:item",
					title: "Fixture",
					work_type: "READING",
					requirement: "REQUIRED",
				},
			],
		},
	},
	link_equivalence: { members: [{ work_id: "fixture:a" }, { work_id: "fixture:b" }] },
	set_work_status: { work_id: "fixture:work", status: "DONE" },
	resolve_blackboard_due_conflict: {
		course_id: "fixture:course",
		title: "Fixture",
		expected_pdf_due_at: "2026-10-04T12:00:00Z",
		expected_blackboard_due_at: "2026-10-05T12:00:00Z",
	},
	refresh_blackboard_ics: {},
	set_assessment_classification: { work_id: "fixture:work", classification: "NOT_ASSESSMENT" },
};

async function listing(server) {
	const client = new Client({ name: "policy-test", version: "1" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	await server.connect(a);
	await client.connect(b);
	try {
		return (await client.listTools()).tools;
	} finally {
		await client.close();
	}
}

test("every canonical policy is valid and exhaustively shared by MCP, OpenAPI and both consumers", async () => {
	const chat = createServer({}, { sub: "CHATGPT", scope: "scc:read scc:write" });
	const muse = createServer({}, { sub: "MUSE", scope: "scc:read scc:write" });
	try {
		const registry = canonicalTools(chat);
		assert.deepEqual(
			registry.map((tool) => tool.name).sort(),
			Object.keys(outputSchemas).sort(),
		);
		const spec = agentOpenApi("https://scc.test", contextInstructions(), chat);
		assert.match(spec.info.description, /one canonical tool registry\/contract/);
		assert.match(spec.info.description, /not separate generations or competing APIs/);
		const tools = await listing(chat);
		assert.deepEqual(await listing(muse), tools);
		assert.equal(Object.keys(spec.paths).length, registry.length);
		assert.equal(tools.length, registry.length);
		for (const tool of registry) {
			assert.ok(toolPolicySchema.safeParse(tool.policy).success, tool.name);
			assert.deepEqual(Object.keys(tool.policy).sort(), ["kind", "scheduled_allowed"]);
			const wire = tools.find((t) => t.name === tool.name);
			const operation = spec.paths[`/agent/tools/${tool.name}`].post;
			assert.deepEqual(wire._meta["scc/policy"], tool.policy, tool.name);
			assert.equal(wire.annotations.readOnlyHint, tool.policy.kind === "read", tool.name);
			assert.deepEqual(
				{
					kind: operation["x-scc-kind"],
					scheduled_allowed: operation["x-scc-scheduled-allowed"],
				},
				tool.policy,
			);
			assert.deepEqual(
				operation.requestBody.content["application/json"].schema,
				z.toJSONSchema(tool.inputSchema, { io: "input" }),
			);
			assert.equal(
				Boolean(wire.inputSchema.properties.user_authorization),
				tool.policy.kind === "user_write",
				tool.name,
			);
			assert.deepEqual(wire._meta.securitySchemes[0].scopes, [
				tool.policy.kind === "read" ? "scc:read" : "scc:write",
			]);
		}
		assert.deepEqual(
			registry.filter((t) => t.policy.kind === "system_write").map((t) => [t.name, t.policy]),
			[["claim_assessment_prompt", { kind: "system_write", scheduled_allowed: true }]],
		);
	} finally {
		await chat.close();
		await muse.close();
	}
});

test("all actual user_write registrations reject unauthorized and scheduled calls before storage", async () => {
	let accesses = 0;
	const env = {
		SCC_SQLITE: {
			getByName: () => {
				accesses++;
				throw Error("Unexpected storage access");
			},
		},
	};
	for (const sub of ["CHATGPT", "MUSE"]) {
		const interactive = createServer(env, { sub, scope: "scc:read scc:write" });
		const scheduled = createServer(env, { sub, scope: "scc:read scc:write", scheduled: true });
		try {
			const writes = canonicalTools(interactive).filter(
				(t) => t.policy.kind === "user_write",
			);
			assert.deepEqual(writes.map((t) => t.name).sort(), Object.keys(writeInputs).sort());
			for (const tool of writes) {
				assert.equal(tool.policy.scheduled_allowed, false, tool.name);
				const inputs = [writeInputs[tool.name]];
				if (tool.name === "import_course_plan")
					inputs.push({ ...inputs[0], mode: "commit", preview_token: "fixture-token" });
				for (const input of inputs) {
					assert.ok(tool.inputSchema.safeParse(input).success, tool.name);
					const denied = await invokeCanonicalTool(interactive, tool.name, input);
					assert.equal(denied.isError, true);
					assert.match(
						denied.structuredContent.issues[0].message,
						/Explicit user_authorization is required/,
					);
					for (const invalid of [
						{ confirmed: false, request: "No" },
						{ confirmed: true, request: " " },
					]) {
						const result = await invokeCanonicalTool(interactive, tool.name, {
							...input,
							user_authorization: invalid,
						});
						assert.equal(result.isError, true);
					}
					const blocked = await invokeCanonicalTool(scheduled, tool.name, {
						...input,
						user_authorization: authorization,
					});
					assert.equal(blocked.isError, true);
					assert.match(
						blocked.structuredContent.issues[0].message,
						/Scheduled execution cannot/,
					);
				}
			}
			assert.equal(accesses, 0);
		} finally {
			await interactive.close();
			await scheduled.close();
		}
	}
});

test("every scheduled_allowed value agrees with shared invocation enforcement", async () => {
	const actual = createServer({}, { sub: "SCHEMA", scope: "scc:read scc:write" });
	const scheduled = new McpServer({ name: "scheduled-policy-fixture", version: "1" });
	setToolExecutionPolicy(scheduled, { caller: "MUSE", scheduled: true });
	let reached = 0;
	try {
		for (const tool of canonicalTools(actual)) {
			registerSccTool(
				scheduled,
				tool.name,
				{ inputSchema: z.object({}), policy: tool.policy },
				async () => {
					reached++;
					return domainFailure("Fixture handler reached");
				},
			);
			const before = reached;
			const result = await invokeCanonicalTool(
				scheduled,
				tool.name,
				tool.policy.kind === "user_write" ? { user_authorization: authorization } : {},
			);
			assert.equal(reached - before, tool.policy.scheduled_allowed ? 1 : 0, tool.name);
			assert.match(
				result.structuredContent.issues[0].message,
				tool.policy.scheduled_allowed
					? /Fixture handler reached/
					: /Scheduled execution cannot/,
			);
		}
	} finally {
		await actual.close();
		await scheduled.close();
	}
});
