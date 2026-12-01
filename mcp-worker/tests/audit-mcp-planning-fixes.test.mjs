import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { agentOpenApi, changesSince, stableFacts } from "../src/agent-bridge.ts";
import { agentDiagnostics } from "../src/agent-diagnostics.ts";
import { collectSchoology } from "../src/collectors/index.ts";
import { buildSystemDiagnostic } from "../src/diagnostics.ts";
import { planningDocumentExcerpts } from "../src/document-excerpts.ts";
import worker, { createServer, getSystemDiagnostic, signOAuthPayload } from "../src/index.ts";
import { sourceTaskItemKey } from "../src/manual-done.ts";
import { canonicalContract } from "../src/mcp-contract.ts";
import { bytesToBase64Url, hmacBase64Url } from "../src/oauth-crypto.ts";
import { planningContext } from "../src/planning-context.ts";
import { expandPlanningPayload } from "../src/planning-payload.ts";
import { buildPlanningResponse } from "../src/planning-selection.ts";

const origin = "https://scc.test";
const section_id = "scc-section";
const date = "2026-10-05";
const now = new Date(`${date}T12:00:00Z`);
const target = { today: date, requested_range: { from: date, to: "2026-10-08" } };

test("cached discovery is identical across scopes and invalid MCP writes retain the receipt ID", async () => {
	let mutations = 0;
	const env = {
		SCC_SQLITE: {
			getByName: () => ({
				fetch: async () => {
					mutations++;
					return Response.json({ task_id: "new-task", changed: true, replay: false });
				},
			}),
		},
	};
	const connect = async (principal) => {
		const server = createServer(env, principal);
		const client = new Client({ name: "audit", version: "1" });
		const [a, b] = InMemoryTransport.createLinkedPair();
		await server.connect(a);
		await client.connect(b);
		return { server, client };
	};
	const interactive = await connect({ sub: "CHATGPT", scope: "scc:read scc:write" });
	const reader = await connect({ sub: "MUSE", scope: "scc:read" });
	const scheduled = await connect({ sub: "MUSE", scope: "scc:read scc:write", scheduled: true });
	try {
		const listing = await interactive.client.listTools();
		assert.equal(listing.tools.length, 22);
		for (const other of [reader, scheduled]) {
			assert.equal(JSON.stringify(await other.client.listTools()), JSON.stringify(listing));
			assert.deepEqual(
				canonicalContract(other.server),
				canonicalContract(interactive.server),
			);
			assert.equal(
				JSON.stringify(agentOpenApi(origin, "fixture", other.server)),
				JSON.stringify(agentOpenApi(origin, "fixture", interactive.server)),
			);
		}
		const args = {
			title: "Study",
			mutation_id: "audit_mutation_id",
			user_authorization: { confirmed: true, request: "Add a Study todo" },
		};
		const invalid = await interactive.client.callTool({
			name: "create_todo",
			arguments: { ...args, title: 42 },
		});
		assert.equal(invalid.isError, true);
		assert.equal(invalid.structuredContent.mutation.mutation_id, args.mutation_id);
		const scopeDenied = await reader.client.callTool({ name: "create_todo", arguments: args });
		assert.equal(scopeDenied.isError, true);
		assert.match(scopeDenied.content[0].text, /write permission is missing/);
		const scheduledDenied = await scheduled.client.callTool({
			name: "create_todo",
			arguments: args,
		});
		assert.equal(scheduledDenied.isError, true);
		assert.match(scheduledDenied.content[0].text, /Scheduled execution/);
		assert.equal(mutations, 0);
		await interactive.client.callTool({ name: "create_todo", arguments: args });
		assert.equal(mutations, 1);
	} finally {
		for (const { server, client } of [interactive, reader, scheduled]) {
			await client.close();
			await server.close();
		}
	}
});

test("confirmed college assessments keep lifecycle and SCHOOL overrides retain original metadata", async () => {
	const item_key = "schoology:assignment:scc-section:7";
	const sourceDue = "2026-10-06 11:00:00";
	const overrideDue = "2026-10-07T19:00:00Z";
	const detailed = await planningContext(
		{
			target,
			configured_courses: [{ section_id, course_name: "School" }],
			school_work: [
				{
					work_id: "school-work",
					provider_keys: [item_key],
					manual_state: {
						title_override: "Read chapter five",
						due_override_at: overrideDue,
					},
				},
			],
			schoology: {
				courses: [
					{
						section_id,
						course_name: "School",
						assignments: [{ item_key, title: "Original title", due: sourceDue }],
					},
				],
			},
			college: {
				courses: [{ course_id: "college", course_name: "College" }],
				work_items: ["2026-10-04", date, "2026-10-06"].map((assessment_date, index) => ({
					work_id: `assessment-${index}`,
					course_id: "college",
					title: `Quiz ${index}`,
					work_type: "QUIZ",
					assessment_date,
				})),
			},
		},
		false,
		now,
	);
	const [assignment] = detailed.planning_evidence.schoology_assignments;
	assert.equal(assignment.title, "Read chapter five");
	assert.equal(assignment.due_at, "2026-10-07T19:00:00.000Z");
	assert.deepEqual(assignment.provider_metadata, {
		source_due: sourceDue,
		source_title: "Original title",
	});
	const planning = expandPlanningPayload(buildPlanningResponse(detailed));
	const courses = planning.planning_evidence.courses;
	assert.equal(
		courses.find((course) => course.section_id === section_id).assignments[0].title,
		assignment.title,
	);
	const assessments = courses.find((course) => course.course_id === "college").college_work;
	assert.deepEqual(
		assessments.map((work) => work.planning_status),
		["HISTORICAL", "TODAY", "UPCOMING"],
	);
	assert.ok(
		assessments.every(
			(work) =>
				work.assessment_kind === "IN_CLASS" &&
				work.assessment_basis === "TRUSTED_COURSE_PLAN",
		),
	);
});

test("document review survives truncation and excerpt fragments resolve original and legacy transitions", async () => {
	const base = { section_id, source_id: "doc", source_document_context_id: "context" };
	const invalidDateFull = planningDocumentExcerpts(
		{ ...base, text: "Completing something on 2/30" },
		"2026-02-26",
		"2026-03-04",
	);
	assert.equal(invalidDateFull.omitted_lines, 0);
	assert.equal(invalidDateFull.review_required, undefined);
	assert.match(invalidDateFull.text, /2\/30/);
	const excerpt = planningDocumentExcerpts(
		{
			...base,
			text: [
				"Completing something on 2/30",
				...Array.from({ length: 9 }, (_, i) => `Undated detail ${i + 2}`),
			].join("\n"),
		},
		"2026-02-26",
		"2026-03-04",
	);
	assert.equal(excerpt.review_required, true);
	assert.match(excerpt.text, /2\/30/);
	const long = planningDocumentExcerpts({ ...base, text: "a".repeat(8500) }, date, date);
	assert.equal(long.review_required, true);
	assert.match(long.text, /^Line 1: a+$/);

	for (const [title, legacy] of [
		["Complete the worksheet", false],
		["Line 2: Complete the worksheet", true],
	]) {
		const raw = { ...base, text: `${date}\nComplete the worksheet; Read chapter five` };
		const item_key = await sourceTaskItemKey({ section_id, title });
		for (const doc of [raw, planningDocumentExcerpts(raw, date, date)]) {
			const detailed = await planningContext(
				{
					target,
					configured_courses: [{ section_id, course_name: "School" }],
					source_document_context: [doc],
					manual_done: [{ item_key, done: true, marked_at: now.toISOString() }],
				},
				false,
				now,
			);
			const planning = buildPlanningResponse(detailed);
			const [selected] =
				planning.planning_evidence.courses[0].teacher_sources[0].document_excerpts;
			assert.equal(selected.completion_effects[0].title, "Complete the worksheet");
			assert.equal(selected.completion_effects[0].completion_state, "DONE");
			assert.equal(selected.completion_effects[0].item_key, item_key, String(legacy));
			assert.equal(selected.completion_effects.length, 1);
		}
	}
	const detailed = await planningContext(
		{
			target,
			configured_courses: [{ section_id, course_name: "School" }],
			source_document_context: [long],
		},
		false,
		now,
	);
	assert.equal(buildPlanningResponse(detailed).document_review_required, true);

	const malformedInWindow = planningDocumentExcerpts(
		{
			...base,
			text: "February 26: Read chapter 2\nBring the book\n\n2026-02-30: Submit the lab report",
		},
		"2026-02-25",
		"2026-03-05",
	);
	assert.match(malformedInWindow.text, /Submit the lab report/);
	assert.equal(malformedInWindow.omitted_lines, 0);

	const repeatedRaw = {
		...base,
		text: "2026-10-05\nComplete the worksheet\n2026-10-06\nComplete the worksheet",
	};
	const line2Key = await sourceTaskItemKey({
		section_id,
		title: "Line 2: Complete the worksheet",
	});
	for (const doc of [
		repeatedRaw,
		planningDocumentExcerpts(repeatedRaw, "2026-10-05", "2026-10-05"),
	]) {
		const repDetailed = await planningContext(
			{
				target: { today: date, requested_range: { from: "2026-10-05", to: "2026-10-06" } },
				configured_courses: [{ section_id, course_name: "School" }],
				source_document_context: [doc],
				manual_done: [{ item_key: line2Key, done: true, marked_at: now.toISOString() }],
			},
			false,
			now,
		);
		const effects = repDetailed.source_document_context[0].planning_tasks.filter((task) =>
			task.title.includes("Complete the worksheet"),
		);
		assert.equal(effects[0].completion_state, "DONE");
		assert.equal(effects[0].source_task.title, "Line 2: Complete the worksheet");
		if (effects.length > 1) assert.equal(effects[1].completion_state, "UNKNOWN");
		const repPlanning = buildPlanningResponse(repDetailed);
		const [repExcerpt] =
			repPlanning.planning_evidence.courses[0].teacher_sources[0].document_excerpts;
		assert.deepEqual(
			repExcerpt.completion_effects.map((e) => [e.title, e.completion_state]),
			[["Line 2: Complete the worksheet", "DONE"]],
		);
	}
});

test("old signed cursors force one reset baseline with general_completed_reference and then track changes", async () => {
	const secret = "test cursor secret";
	let completed = [{ task_id: "todo:1" }];
	const reader = async () => ({
		planning_evidence: {
			courses: [],
			general_todos: [],
			general_completed_reference: completed,
		},
	});
	const hash = async (value) =>
		bytesToBase64Url(
			new Uint8Array(
				await crypto.subtle.digest(
					"SHA-256",
					new TextEncoder().encode(JSON.stringify(stableFacts(value))),
				),
			),
		);
	const sections = { general_todos: await hash([]) };
	const body = bytesToBase64Url(
		new TextEncoder().encode(
			JSON.stringify({
				v: 1,
				scope: "[null,null]",
				sequence: 1,
				expires: Date.now() + 60_000,
				sections,
				revision: await hash(sections),
			}),
		),
	);
	const cursor = `${body}.${await hmacBase64Url(secret, `scc-agent-cursor-v1:${body}`)}`;
	const adopted = await changesSince(reader, secret, { cursor });
	assert.equal(adopted.reset_required, true);
	assert.equal(adopted.baseline, true);
	assert.equal(adopted.has_changes, false);
	assert.deepEqual(adopted.context.planning_evidence.general_completed_reference, completed);
	completed = [...completed, { task_id: "todo:2" }];
	const changed = await changesSince(reader, secret, { cursor: adopted.next_cursor });
	assert.equal(changed.has_changes, true);
	assert.deepEqual(changed.changes[0].changed_sections, ["general_completed_reference"]);
});

test("OAuth distinguishes replay and Auth DO failures, and bounds or rate limits requests", async () => {
	const env = { SCC_OAUTH_SIGNING_SECRET: "test signing secret" };
	const verifier = "test verifier";
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
	const code = await signOAuthPayload(
		{
			typ: "code",
			client_id: "fixture",
			redirect_uri: origin,
			resource: `${origin}/mcp`,
			code_challenge: bytesToBase64Url(new Uint8Array(digest)),
			exp: Math.floor(Date.now() / 1000) + 60,
		},
		env.SCC_OAUTH_SIGNING_SECRET,
	);
	const form = new URLSearchParams({
		grant_type: "authorization_code",
		client_id: "fixture",
		redirect_uri: origin,
		code,
		code_verifier: verifier,
	});
	const token = (binding, body = form) =>
		worker.fetch(
			new Request(`${origin}/oauth/token`, { method: "POST", body }),
			{ ...env, ...binding },
			{},
		);
	for (const [storeStatus, status, error] of [
		[409, 400, "invalid_grant"],
		[500, 503, "temporarily_unavailable"],
	]) {
		const response = await token({
			SCC_AUTH_STATE: {
				getByName: () => ({
					fetch: async () => new Response(null, { status: storeStatus }),
				}),
			},
		});
		assert.equal(response.status, status);
		assert.equal((await response.json()).error, error);
	}
	assert.equal((await token({}, "x".repeat(16001))).status, 413);
	const request = new Request(`${origin}/oauth/authorize`, {
		headers: { "cf-connecting-ip": "192.0.2.1" },
	});
	const limited = await worker.fetch(
		request,
		{
			SCC_AGENT_RATE_LIMIT: {
				limit: async ({ key }) => {
					assert.equal(key, "oauth:192.0.2.1");
					return { success: false };
				},
			},
		},
		{},
	);
	assert.equal(limited.status, 429);
	assert.equal(limited.headers.get("retry-after"), "60");

	for (const body of ["{", "null", '{"providers":"HOME_GOOGLE"}']) {
		const response = await worker.fetch(
			new Request(`${origin}/internal/collectors/run`, {
				method: "POST",
				headers: { authorization: "Bearer fixture" },
				body,
			}),
			{ SCC_SQLITE_MIGRATION_SECRET: "fixture" },
			{},
		);
		assert.equal(response.status, 400);
	}
	const start = await worker.fetch(
		new Request(`${origin}/collector/google/start`, {
			method: "POST",
			headers: { authorization: "Bearer fixture" },
		}),
		{
			SCC_SQLITE_MIGRATION_SECRET: "fixture",
			GOOGLE_OAUTH_CLIENT_ID: "fixture",
			GOOGLE_OAUTH_CLIENT_SECRET: "fixture",
			GOOGLE_TOKEN_ENCRYPTION_KEY: "fixture",
			SCC_AUTH_STATE: {
				getByName: () => ({ fetch: async () => new Response(null, { status: 500 }) }),
			},
		},
		{},
	);
	assert.equal(start.status, 503);
	assert.equal((await start.json()).authorization_url, undefined);
});

test("diagnostics distinguish unrun HOME collection, invalid scopes, and harmless labels", async () => {
	const sqlite = {
		schema: {},
		sources: [{ source_id: "home", source_type: "DOC", owner: "HOME", active: 1 }],
		collector_state: [],
		source_health: [],
		counts: { legacy_manual_done: 16 },
		integrity: { ok: true, label: "refresh_token" },
		invariants: { ok: true },
		reconciliation: { unresolved: 0 },
		system_state: {},
		write_budget: { mode: "NORMAL" },
	};
	const auth = { available: true, grant_present: true, expected_scopes_valid: false };
	const report = buildSystemDiagnostic({ sqlite, auth, runtime: {} });
	assert.equal(report.collectors.home_google.status, "NOT_RUN");
	assert.equal(report.collectors.home_google.sources[0].semantic_result, "NOT_RUN");
	assert.equal(report.collectors.canvas.status, "EXPECTED_DISABLED");
	assert.equal(report.overall.status, "DEGRADED");
	const agent = await agentDiagnostics(
		async () => ({ coverage_state: "COMPLETE" }),
		async () => report,
	);
	assert.ok(agent.issues.some((issue) => issue.issue_id === "HOME_GOOGLE_SCOPE_MISMATCH"));
	assert.throws(
		() =>
			buildSystemDiagnostic({
				sqlite: {
					...sqlite,
					integrity: { ok: true, refresh_token: "fixture-credential-value" },
				},
				auth,
				runtime: {},
			}),
		/DIAGNOSTIC_SECRET_REDACTION_FAILED/,
	);
	let releaseSqlite;
	const waiting = new Promise((resolve) => {
		releaseSqlite = resolve;
	});
	const malformedAuth = await getSystemDiagnostic({
		SCC_SQLITE: { getByName: () => ({ fetch: () => waiting }) },
		SCC_AUTH_STATE: {
			getByName: () => ({
				fetch: async () => {
					releaseSqlite(Response.json(sqlite));
					return new Response("{");
				},
			}),
		},
	});
	assert.equal(malformedAuth.auth.home_google.available, false);
});

test("the active Schoology collector reads pagination and isolates malformed sibling data", async () => {
	const result = await collectSchoology({
		source_id: "collector:schoology",
		scope_id: "fixture",
		consumer_key: "fixture",
		consumer_secret: "fixture",
		events_from: "2026-10-05",
		events_to: "2026-10-08",
		fetch_impl: async (input, init) => {
			const url = new URL(input);
			assert.equal(init.method, "GET");
			assert.ok(init.signal);
			if (url.pathname.endsWith("/me")) return Response.json({ uid: "1" });
			if (url.pathname.endsWith("/sections"))
				return Response.json({ section: [{ id: "7" }, { id: "8" }] });
			if (url.pathname.endsWith("/8/grade_items")) return Response.json({ assignment: [42] });
			if (url.pathname.endsWith("/7/grade_items"))
				return Response.json(
					url.searchParams.has("start")
						? { assignment: [{ id: "second", title: "Second" }] }
						: {
								assignment: [{ id: "first", title: "First" }],
								links: { next: "/v1/sections/7/grade_items?start=1" },
							},
				);
			assert.equal(url.pathname, "/v1/users/1/events");
			return Response.json({
				event: [{ id: "event", title: "Event", start: "2026-10-06 10:00:00" }],
			});
		},
	});
	assert.equal(result.health.status, "PARTIAL");
	assert.deepEqual(
		result.items
			.filter((item) => item.kind === "SCHOOLOGY_ASSIGNMENT")
			.map((item) => item.content.id)
			.sort(),
		["first", "second"],
	);
	assert.ok(result.items.some((item) => item.kind === "SCHOOLOGY_EVENT"));
});
