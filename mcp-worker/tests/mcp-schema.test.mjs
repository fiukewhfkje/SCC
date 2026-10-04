import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { createServer, SCC_TOOL_NAMES } from "../src/index.ts";
import {
	outputSchemas,
	formatToolResult,
	registerSccTool,
	domainResult,
	canonicalTools,
} from "../src/mcp-contract.ts";
import { planningContext } from "../src/planning-context.ts";
const receipt = {
	mutation_id: "schema-receipt-01",
	changed: true,
	replay: false,
	entity_version: 1,
	generation: 1,
};
const task = {
	task_id: "manual-task:1",
	task_scope: "SCHOOL",
	title: "Read chapter",
	status: "ACTIVE",
	due_at: null,
	section_id: "csa",
	course_name: "CSA",
	note: null,
	origin: "USER",
	created_at: "2026-09-03T10:00:00Z",
	updated_at: "2026-09-03T10:00:00Z",
};
const fixtures = {
	get_changes_since: {},
	health: {},
	diagnostics: {},
	set_assessment_classification: {
		...receipt,
		work_id: "w",
		classification: "NOT_ASSESSMENT",
		assessment_date: null,
		previous_classification: "UNCLASSIFIED",
	},
	claim_assessment_prompt: {
		...receipt,
		work_id: "w",
		assessment_date: "2026-10-05",
		should_ask: true,
	},
	get_context: await planningContext({
		target: { today: "2026-09-03", requested_range: { from: "2026-09-03", to: "2026-09-03" } },
		manual_tasks: [
			{
				...task,
				actionability: "ACTIONABLE",
				completion_state: "NOT_DONE",
				resolution_basis: "MANUAL_TASK_STATE",
				selection_mode: "UNDATED_ACTIVE",
			},
		],
		todos: [],
		source_context: [],
		source_document_context: [],
		source_health: [],
		source_health_summary: { status: "HEALTHY" },
		schoology: { courses: [] },
		college: { courses: [], sources: [], work_items: [], reconciliation: [] },
		manual_done: [],
		timing_ms: {},
	}),
	diagnose_system: {
		overall: {
			status: "HEALTHY",
			generated_at: "2026-09-03T10:00:00Z",
			summary: "Healthy",
			reasons: [],
			action_required: false,
		},
		authority: {},
		integrity: {},
		collectors: {},
		deployment: {},
	},
	check_integrity: {
		ok: true,
		manual_tasks: { ok: true },
		source_history: { ok: true },
		source_structure: { ok: true },
		inbox: { ok: true },
	},
	query_database_readonly: {
		columns: ["column", "number", "null"],
		row_count: 1,
		truncated: false,
		max_rows: 100,
		rows_read: 1,
		timing_ms: 0,
		rows: [{ column: "literal value", number: 1, null: null }],
	},
	link_equivalence: {
		...receipt,
		equivalence_group_id: "a",
		equivalence_item_keys: ["a", "b"],
		new_equivalence_links: [],
		disclosure_required: false,
		equivalence_members: [],
	},
	get_inbox_entries: { entries: [], count: 0, has_more: false },
	resolve_inbox_entries: {
		...receipt,
		entries: [],
		resolved_count: 0,
		already_resolved_count: 0,
	},
	import_captured_items: {
		...receipt,
		entries: [],
		imported_count: 0,
		remaining_count: 0,
		canonical_writes_applied: false,
		handoff_state: "RETURNED_FOR_PROCESSING",
	},
	mark_done: {
		...receipt,
		item_key: "source:csa:task:1",
		done: true,
		marked_at: "2026-09-03T10:00:00Z",
		note: "",
		title: "Read chapter",
	},
	unmark_done: {
		...receipt,
		item_key: "source:csa:task:1",
		done: false,
		marked_at: "2026-09-03T10:00:00Z",
		note: "",
		title: "Read chapter",
	},
	set_manual_note: {
		...receipt,
		source_ref: "SCCSRC2|SCHOOL|csa|2026-09-03",
		previous_note: null,
		manual_note: "Calculator",
	},
	create_manual_task: { ...receipt, task },
	create_todo: {
		...receipt,
		task: { ...task, task_scope: "GENERAL", section_id: null, course_name: null },
	},
	update_manual_task: { ...receipt, task },
	set_manual_task_status: { ...receipt, task: { ...task, status: "DONE" } },
	delete_manual_task: { ...receipt, task: { ...task, status: "DELETED" } },
	import_course_plan: {
		ok: true,
		mode: "preview",
		proposal_hash: "hash",
		preview_token: "opaque",
		course_id: "college:1",
		source_id: "pdf:1",
		items: [],
		conflicts: [],
		changes: {},
	},
	set_work_status: {
		...receipt,
		work_id: "work:1",
		status: "DONE",
		manual_state: { status: "DONE" },
	},
	resolve_blackboard_due_conflict: {
		...receipt,
		work_id: "work:1",
		reconciliation_issue_id: "issue:1",
		reconciliation_status: "RESOLVED",
		preserved_evidence: [],
	},
	refresh_blackboard_ics: {
		refresh_result: "FAILED",
		ok: false,
		results: [{ status: "HEALTH_ONLY" }],
	},
};
const canonicalServer = createServer({}, { sub: "SCHEMA", scope: "scc:read scc:write" });
const toolPolicies = new Map(
	canonicalTools(canonicalServer).map((tool) => [tool.name, tool.policy]),
);
await canonicalServer.close();
for (const name of Object.values(SCC_TOOL_NAMES)) {
	test(`${name} advertises and validates structured success and failure`, async () => {
		assert.ok(fixtures[name]);
		const server = new McpServer({ name: "schema-test", version: "1" });
		registerSccTool(
			server,
			name,
			{ inputSchema: z.object({}), policy: toolPolicies.get(name) },
			async () => domainResult(fixtures[name]),
		);
		const client = new Client({ name: "schema-test", version: "1" });
		const [a, b] = InMemoryTransport.createLinkedPair();
		try {
			await server.connect(a);
			await client.connect(b);
			const listed = (await client.listTools()).tools[0];
			assert.equal(listed.outputSchema.type, "object");
			const result = await client.callTool({
				name,
				arguments: [
					"get_context",
					"get_changes_since",
					"health",
					"diagnostics",
					"diagnose_system",
					"query_database_readonly",
					"check_integrity",
					"claim_assessment_prompt",
				].includes(name)
					? {}
					: {
							user_authorization: {
								confirmed: true,
								request: "Fixture explicitly authorized write",
							},
						},
			});
			assert.notEqual(result.isError, true, JSON.stringify(result));
			assert.deepEqual(
				result.structuredContent.data,
				Object.fromEntries(
					Object.entries(fixtures[name]).filter(([key]) => key !== "generation"),
				),
			);
			assert.ok(outputSchemas[name].safeParse(result.structuredContent).success);
			assert.throws(() => JSON.parse(result.content[0].text));
			const failure = formatToolResult(name, {
				error: "SCC Lite write permission is missing.",
			});
			assert.equal(failure.structuredContent.issues[0].code, "PERMISSION_DENIED");
			assert.ok(outputSchemas[name].safeParse(failure.structuredContent).success);
		} finally {
			await client.close();
			await server.close();
		}
	});
}
test("actual server registers all canonical output schemas without retired capture staging tools", async () => {
	const server = createServer({}, { sub: "test", scope: "" });
	const client = new Client({ name: "inventory", version: "1" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	try {
		await server.connect(a);
		await client.connect(b);
		const { tools } = await client.listTools();
		assert.deepEqual(tools.map((t) => t.name).sort(), Object.values(SCC_TOOL_NAMES).sort());
		assert.equal(tools.filter((t) => t.outputSchema).length, Object.keys(outputSchemas).length);
	} finally {
		await client.close();
		await server.close();
	}
});
test("replay reports no new application and preserves original receipt", () => {
	const data = { ...fixtures.set_manual_note, replay: true };
	const result = formatToolResult("set_manual_note", { data });
	assert.equal(result.structuredContent.mutation.applied, false);
	assert.equal(result.structuredContent.mutation.idempotent_replay, true);
	assert.equal(result.structuredContent.data.changed, true);
});
test("malformed domain output cannot become a successful MCP response", () => {
	const result = formatToolResult(
		"create_manual_task",
		{ data: {} },
		{ mutation_id: "uncertain-001" },
	);
	assert.equal(result.isError, true);
	assert.equal(result.structuredContent.mutation.mutation_id, "uncertain-001");
	assert.equal(result.structuredContent.mutation.applied, null);
});

test("public discovery names are isolated and detailed/link inputs are advertised and callable", async () => {
	const server = createServer({}, { sub: "inventory", scope: "" });
	const client = new Client({ name: "contract", version: "1" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	try {
		await server.connect(a);
		await client.connect(b);
		const { tools } = await client.listTools();
		assert.equal(new Set(tools.map((t) => t.name)).size, tools.length);
		const context = tools.find((t) => t.name === "get_context").inputSchema.properties;
		assert.ok(context.view);
		assert.ok(context.include_history);
		const done = tools.find((t) => t.name === "mark_done").inputSchema.properties;
		assert.ok(done.linked_item_keys);
		assert.ok(done.linked_source_tasks);
		const work = tools.find((t) => t.name === "set_work_status").inputSchema.properties;
		for (const field of [
			"linked_work_ids",
			"linked_item_keys",
			"linked_source_tasks",
			"clear_equivalence",
		])
			assert.ok(work[field]);
		const todo = tools.find((t) => t.name === "create_todo").inputSchema.properties;
		assert.deepEqual(todo.status.enum, ["ACTIVE", "PENDING"]);
		assert.ok(todo.activate_at);
		// Valid inputs reach domain permission handling, rather than failing schema validation.
		for (const [name, args] of [
			["get_context", { view: "detailed", include_history: true }],
			[
				"set_work_status",
				{
					work_id: "lab",
					status: "DONE",
					linked_source_tasks: [{ section_id: "stats", title: "Sugar Packets Lab" }],
					linked_work_ids: ["other"],
				},
			],
			["set_work_status", { work_id: "lab", status: "NOT_DONE", clear_equivalence: true }],
			[
				"create_todo",
				{ title: "Future", status: "PENDING", activate_at: "2026-10-13T12:00:00Z" },
			],
			["update_manual_task", { task_id: "todo", activate_at: null }],
			[
				"set_manual_task_status",
				{ task_id: "todo", status: "PENDING", activate_at: "2026-10-13T12:00:00Z" },
			],
			[
				"mark_done",
				{
					item_key: "key",
					linked_item_keys: ["other"],
					linked_source_tasks: [{ section_id: "csa", title: "Read" }],
				},
			],
		]) {
			const result = await client.callTool({
				name,
				arguments:
					name === "get_context"
						? args
						: {
								...args,
								user_authorization: { confirmed: true, request: "Fixture write" },
							},
			});
			assert.equal(result.structuredContent.issues[0].code, "PERMISSION_DENIED");
		}
	} finally {
		await client.close();
		await server.close();
	}
});
test("mutation success omits operational telemetry while preserving canonical receipt and errors", () => {
	const result = formatToolResult("mark_done", {
		data: {
			...fixtures.mark_done,
			writes: { application_rows: 1 },
			write_budget: { used_rows: 100 },
			phase6_status: { generation: 2 },
			delivery_scheduling: { alarm_rows: 1 },
			google_mirror: { status: "QUEUED_DURABLE" },
			timing_ms: { worker_total: 10 },
		},
	});
	assert.notEqual(result.isError, true);
	for (const key of [
		"writes",
		"write_budget",
		"phase6_status",
		"delivery_scheduling",
		"google_mirror",
		"timing_ms",
		"generation",
	])
		assert.equal(result.structuredContent.data[key], undefined);
	assert.equal(result.structuredContent.data.entity_version, 1);
	assert.equal(result.structuredContent.mutation.mutation_id, receipt.mutation_id);
	const failure = formatToolResult(
		"mark_done",
		{ error: "WRITE_BUDGET_EXCEEDED" },
		{ mutation_id: "budget-001" },
	);
	assert.equal(failure.isError, true);
	assert.equal(failure.structuredContent.mutation.applied, null);
});

test("PENDING todo mutation output retains structured activation and validates", () => {
	const pending = {
		...task,
		task_scope: "GENERAL",
		section_id: null,
		course_name: null,
		status: "PENDING",
		activate_at: "2026-10-13T12:00:00Z",
	};
	for (const tool of ["create_todo", "update_manual_task", "set_manual_task_status"]) {
		const result = formatToolResult(tool, { data: { ...receipt, task: pending } });
		assert.notEqual(result.isError, true);
		assert.equal(result.structuredContent.data.task.status, "PENDING");
		assert.equal(result.structuredContent.data.task.activate_at, pending.activate_at);
	}
});

test("unlink reports preserved direct completion without allowing ordinary undo to claim DONE", () => {
	const data = {
		...fixtures.unmark_done,
		done: true,
		cleared_equivalence_item_keys: [fixtures.unmark_done.item_key, "teacher"],
		preserved_independent_done: [fixtures.unmark_done.item_key],
	};
	assert.notEqual(formatToolResult("unmark_done", { data }).isError, true);
	assert.equal(
		formatToolResult("unmark_done", { data: { ...fixtures.unmark_done, done: true } }).isError,
		true,
	);
	assert.equal(
		formatToolResult("unmark_done", { data: { ...data, preserved_independent_done: [] } })
			.isError,
		true,
	);
});

test("detailed output accepts historical assessments, past-due evidence and linked completed tasks", async () => {
	const context = await planningContext({
		...fixtures.get_context,
		target: { today: "2026-09-27", requested_range: { from: "2026-09-27", to: "2026-09-27" } },
		manual_tasks: [{ ...task, selection_mode: "UNDATED_ACTIVE" }],
		manual_done: [
			{ item_key: `manual:${task.task_id}`, done: true, marked_at: "2026-09-26T12:00:00Z" },
		],
		schoology: {
			courses: [
				{
					section_id: "1000000003",
					course_name: "Calculus BC",
					assignments: [
						{
							item_key: "schoology:assignment:1000000003:assessment",
							title: "Unit 1",
							due: "2026-09-10",
							grading_category: "40000001",
							submission_state: "UNKNOWN",
						},
						{
							item_key: "schoology:assignment:1000000003:homework",
							title: "Progress check",
							due: "2026-09-10",
							grading_category: "40000004",
							submission_state: "UNKNOWN",
						},
					],
				},
			],
		},
	});
	assert.equal(
		context.planning_evidence.schoology_assignments[0].selection_mode,
		"HISTORICAL_ASSESSMENT",
	);
	assert.equal(
		context.planning_evidence.schoology_assignments[1].selection_mode,
		"PAST_DUE_PROVIDER_EVIDENCE",
	);
	assert.equal(context.manual_tasks[0].completion_state, "DONE");
	const result = formatToolResult("get_context", { data: { ...context, view: "detailed" } });
	assert.notEqual(result.isError, true);
});
