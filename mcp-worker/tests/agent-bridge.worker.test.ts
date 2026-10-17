import { env } from "cloudflare:workers";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import worker, { SCC_TOOL_NAMES, signOAuthPayload } from "../src/index.ts";
import { changesSince, handleAgentRequest } from "../src/agent-bridge.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
const secret = "test-only-agent-credential-".repeat(3);
const origin = "https://scc.test";
const ctx = () => createExecutionContext();
const limits = { limit: async () => ({ success: true }) };
const configuration = {
	...env,
	SCC_AGENT_READ_TOKEN: secret,
	SCC_AGENT_RATE_LIMIT: limits,
	SCC_OAUTH_SIGNING_SECRET: "oauth-test-only",
} as any;
const request = (path: string, body?: unknown, token = secret) =>
	new Request(origin + path, {
		method: body === undefined ? "GET" : "POST",
		headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
it("Muse static bearer creates a visible todo, rejects unauthorized and scheduled writes before storage, and deletes it", async () => {
	const stub = env.SCC_SQLITE.getByName("muse-bearer-write-fixture");
	await stub.fetch("https://test/init");
	let accesses = 0;
	const testEnv = {
		...configuration,
		SCC_SQLITE: {
			getByName: () => {
				accesses++;
				return stub;
			},
		},
	};
	const input = {
		title: "Muse bearer fixture todo",
		mutation_id: "muse_bearer_write_fixture_create",
		user_authorization: { confirmed: true, request: "add a todo: Muse bearer fixture todo" },
	};
	const { user_authorization: _, ...unauthorized } = input;
	const denied = await worker.fetch(
		request("/agent/tools/create_todo", unauthorized),
		testEnv,
		ctx(),
	);
	expect(denied.status).toBe(400);
	expect(await denied.json()).toMatchObject({
		ok: false,
		issues: [{ message: expect.stringContaining("user_authorization is required") }],
	});
	const scheduled = request("/agent/tools/create_todo", input);
	scheduled.headers.set("x-scc-execution-mode", "scheduled");
	const blocked = await worker.fetch(scheduled, testEnv, ctx());
	expect(blocked.status).toBe(400);
	expect(await blocked.json()).toMatchObject({
		ok: false,
		issues: [{ message: expect.stringContaining("Scheduled execution cannot") }],
	});
	expect(accesses).toBe(0);
	const created = await worker.fetch(request("/agent/tools/create_todo", input), testEnv, ctx());
	expect(created.status).toBe(200);
	const result = await created.json<any>();
	expect(result.ok).toBe(true);
	expect(result.mutation.applied).toBe(true);
	const taskId = result.data.task.task_id;
	try {
		const context = await worker.fetch(request("/agent/tools/get_context", {}), testEnv, ctx());
		expect(context.status).toBe(200);
		expect(await context.json()).toMatchObject({
			ok: true,
			data: {
				planning_evidence: {
					general_todos: expect.arrayContaining([
						expect.objectContaining({ task_id: taskId, title: input.title }),
					]),
				},
			},
		});
	} finally {
		const removed = await worker.fetch(
			request("/agent/tools/delete_manual_task", {
				task_id: taskId,
				mutation_id: "muse_bearer_write_fixture_delete",
				user_authorization: {
					confirmed: true,
					request: "delete the Muse bearer fixture todo",
				},
			}),
			testEnv,
			ctx(),
		);
		expect(removed.status).toBe(200);
		expect((await removed.json<any>()).ok).toBe(true);
	}
	await runInDurableObject(stub, (object: SccDurableObject) => {
		expect(object.repository.getById("manual_tasks", "task_id", taskId)).toMatchObject({
			status: "DELETED",
		});
	});
	const cleaned = await worker.fetch(request("/agent/tools/get_context", {}), testEnv, ctx());
	expect((await cleaned.json<any>()).data.planning_evidence.general_todos).not.toEqual(
		expect.arrayContaining([expect.objectContaining({ task_id: taskId })]),
	);
});
it("fails closed, limits traffic, rejects origins, and never exposes other SCC routes", async () => {
	expect(
		(
			await worker.fetch(
				request("/agent/context", {}),
				{ ...configuration, SCC_AGENT_READ_TOKEN: undefined },
				ctx(),
			)
		).status,
	).toBe(404);
	expect(
		(await worker.fetch(request("/agent/context", {}, "wrong"), configuration, ctx())).status,
	).toBe(401);
	expect(
		(
			await worker.fetch(
				request("/agent/context", {}),
				{ ...configuration, SCC_AGENT_RATE_LIMIT: undefined },
				ctx(),
			)
		).status,
	).toBe(503);
	expect(
		(
			await worker.fetch(
				request("/agent/context", {}),
				{
					...configuration,
					SCC_AGENT_RATE_LIMIT: { limit: async () => ({ success: false }) },
				},
				ctx(),
			)
		).status,
	).toBe(429);
	const cross = request("/agent/context", {});
	cross.headers.set("origin", "https://evil.test");
	expect((await worker.fetch(cross, configuration, ctx())).status).toBe(403);
	expect((await worker.fetch(request("/mcp", {}), configuration, ctx())).status).toBe(401);
	expect((await worker.fetch(request("/agent/mark_done", {}), configuration, ctx())).status).toBe(
		404,
	);
	expect(
		(await worker.fetch(request("/agent/context", { sql: "SELECT 1" }), configuration, ctx()))
			.status,
	).toBe(400);
	expect(
		(
			await worker.fetch(
				request("/agent/changes", { cursor: "x".repeat(100001) }),
				configuration,
				ctx(),
			)
		).status,
	).toBe(413);
	const openapi = await (
		await worker.fetch(request("/agent/openapi.json", undefined, ""), configuration, ctx())
	).json<any>();
	expect(openapi.openapi).toBe("3.1.0");
	expect(openapi.info.description).toContain("One get_context call is normally sufficient");
	expect(openapi.paths["/agent/tools/diagnostics"].post.description).toContain(
		"get_context shows",
	);
	expect(openapi.paths["/agent/tools/health"].post.description).toContain(
		"Normal briefs call get_context directly",
	);
	expect(Object.keys(openapi.paths).sort()).toEqual(
		Object.values(SCC_TOOL_NAMES)
			.map((name) => `/agent/tools/${name}`)
			.sort(),
	);
});
it("read OAuth audience cannot cross into legacy MCP and legacy tokens cannot cross into the agent", async () => {
	const token = await signOAuthPayload(
		{
			typ: "access",
			aud: origin + "/agent/mcp",
			scope: "scc:read",
			exp: Math.floor(Date.now() / 1000) + 300,
		},
		configuration.SCC_OAUTH_SIGNING_SECRET,
	);
	expect(
		(await worker.fetch(request("/agent/missing", undefined, token), configuration, ctx()))
			.status,
	).toBe(404);
	expect((await worker.fetch(request("/mcp", {}, token), configuration, ctx())).status).toBe(401);
	const legacy = await signOAuthPayload(
		{
			typ: "access",
			aud: origin + "/mcp",
			scope: "scc:read scc:write",
			exp: Math.floor(Date.now() / 1000) + 300,
		},
		configuration.SCC_OAUTH_SIGNING_SECRET,
	);
	expect(
		(await worker.fetch(request("/agent/context", {}, legacy), configuration, ctx())).status,
	).toBe(401);
	const metadata = await (
		await worker.fetch(
			request("/.well-known/oauth-protected-resource/agent/mcp"),
			configuration,
			ctx(),
		)
	).json<any>();
	expect(metadata.scopes_supported).toEqual(["scc:read", "scc:write"]);
	const params = new URLSearchParams({ scope: "scc:read scc:write" });
	expect(
		(
			await worker.fetch(
				new Request(origin + "/agent/oauth/authorize?" + params),
				configuration,
				ctx(),
			)
		).status,
	).toBe(400);
});
it("snapshot cursors are deterministic, restart safe, scoped, quiet and recoverable", async () => {
	let state: any = {
		timezone: "America/New_York",
		planning_evidence: { courses: [], general_todos: [] },
		timing_ms: { total: 1 },
	};
	const reader = async () => structuredClone(state);
	const first = await changesSince(reader, secret, {});
	expect(first.baseline).toBe(true);
	expect(first.has_changes).toBe(false);
	state.timing_ms.total = 999;
	const quiet = await changesSince(reader, secret, { cursor: first.next_cursor });
	expect(quiet.has_changes).toBe(false);
	expect(quiet.next_cursor).toBe(first.next_cursor);
	expect(quiet).not.toHaveProperty("context");
	state.planning_evidence.general_todos.push({
		task_id: "manual:1",
		title: "Read",
		due_at: null,
		status: "ACTIVE",
	});
	const changed = await changesSince(reader, secret, { cursor: quiet.next_cursor });
	expect(changed.has_changes).toBe(true);
	expect(changed.changes[0].changed_sections).toContain("general_todos");
	expect(
		await changesSince(async () => structuredClone(state), secret, {
			cursor: quiet.next_cursor,
		}),
	).toEqual(changed);
	expect((await changesSince(reader, secret, { cursor: changed.next_cursor })).has_changes).toBe(
		false,
	);
	for (const cursor of ["invalid", first.next_cursor + "x"])
		expect((await changesSince(reader, secret, { cursor })).reset_required).toBe(true);
	const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 86400000);
	try {
		expect(
			(await changesSince(reader, secret, { cursor: first.next_cursor })).reset_required,
		).toBe(true);
	} finally {
		clock.mockRestore();
	}
	expect(
		(await changesSince(reader, "rotated-secret", { cursor: first.next_cursor }))
			.reset_required,
	).toBe(true);
	expect(
		(await changesSince(reader, secret, { cursor: first.next_cursor, from: "2026-09-01" }))
			.reset_required,
	).toBe(true);
	for (const update of [
		{ due_at: "2026-11-01T01:30:00-04:00" },
		{ due_at: "2026-11-01T01:30:00-05:00" },
		{ due_at: null },
		{ status: "DONE" },
		{ status: "ACTIVE" },
		{ note: "Use Thursday class" },
	]) {
		const before = await changesSince(reader, secret, {});
		Object.assign(state.planning_evidence.general_todos[0], update);
		expect(
			(await changesSince(reader, secret, { cursor: before.next_cursor })).has_changes,
		).toBe(true);
	}
});
it("unavailable database yields a fixed error without advancing cursors or leaking details", async () => {
	const result = await handleAgentRequest(
		request("/agent/changes", {}),
		configuration,
		ctx(),
		async () => null,
		"instructions",
		() => {
			throw Error("sensitive database detail");
		},
	);
	expect(result.status).toBe(503);
	expect(await result.text()).not.toContain("sensitive");
});
it("real SQLite context is identical, preserves notes and unknown dates, detects completion and reopening through HTTP MCP", async () => {
	const stub = env.SCC_SQLITE.getByName("agent-bridge-fixture");
	await stub.fetch("https://test/init");
	const now = new Date().toISOString();
	const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(
		new Date(),
	);
	await runInDurableObject(stub, (object: SccDurableObject) => {
		const r = object.repository;
		r.insertCourse({
			course_id: "schoology:agent",
			course_name: "Agent Fixture",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "agent" }),
			created_at: now,
			updated_at: now,
		});
		r.insertSourceContext({
			source_context_id: "agent-row",
			source_ref: `SCCSRC2|SCHOOL|agent|${today}`,
			section_id: "agent",
			course_name: "Agent Fixture",
			context_date: today,
			context_text: "Continue chapter practice",
			manual_note: "Confirmed: needed for class Thursday",
			owner: "SCHOOL",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.setManualNote({
			source_ref: `SCCSRC2|SCHOOL|agent|${today}`,
			source_context_id: "agent-row",
			note: "Confirmed: needed for class Thursday",
			created_at: now,
			updated_at: now,
			updated_by: "test",
		});
		r.mutateManualTask({
			mutation_id: "agent_fixture_create_01",
			operation: "create_manual_task",
			input: { section_id: "agent", title: "Undated manual work", due_at: null },
			updated_by: "test",
		});
	});
	const testEnv = { ...configuration, SCC_SQLITE: { getByName: () => stub } };
	const actual = await (
		await worker.fetch(request("/agent/context", {}), testEnv, ctx())
	).json<any>();
	const detailed = await worker.fetch(
		request("/agent/context", { view: "detailed" }),
		testEnv,
		ctx(),
	);
	expect((await detailed.json<any>()).data.view).toBe("detailed");
	expect(
		(await worker.fetch(request("/agent/changes", { view: "detailed" }), testEnv, ctx()))
			.status,
	).toBe(400);
	expect(actual.ok).toBe(true);
	expect(actual.schema_version).toBe("4.0");
	const course = actual.data.planning_evidence.courses[0];
	expect(course.teacher_sources[0].rows[0].manual_note).toBe(
		"Confirmed: needed for class Thursday",
	);
	expect(course.teacher_sources[0].rows[0].due_at).toBeUndefined();
	expect(course.manual_tasks[0].due_at == null).toBe(true);
	const client = new Client({ name: "external-agent-test", version: "1" });
	const transport = new StreamableHTTPClientTransport(new URL(origin + "/agent/mcp"), {
		requestInit: { headers: { authorization: `Bearer ${secret}` } },
		fetch: async (input, init) => worker.fetch(new Request(input, init), testEnv, ctx()),
	});
	await client.connect(transport);
	try {
		const tools = (await client.listTools()).tools;
		expect(tools.find((t) => t.name === "get_context")?.description).toContain(
			"One get_context call is normally sufficient",
		);
		expect(tools.find((t) => t.name === "health")?.description).toContain(
			"Optional health-only check",
		);
		expect(tools.find((t) => t.name === "diagnostics")?.description).toContain(
			"get_context shows",
		);
		expect(tools.map((t) => t.name).sort()).toEqual(Object.values(SCC_TOOL_NAMES).sort());
		const restDiagnostic = await (
			await worker.fetch(request("/agent/diagnostics", {}), testEnv, ctx())
		).json<any>();
		const mcpDiagnostic = (await client.callTool({ name: "diagnostics", arguments: {} }))
			.structuredContent as any;
		expect({ ...mcpDiagnostic.data, generated_at: null }).toEqual({
			...restDiagnostic.data,
			generated_at: null,
		});
		expect(restDiagnostic.data.integrity_ok).toBe(true);
		const context = await client.callTool({ name: "get_context", arguments: {} });
		const { timing_ms: _beforeTiming, ...beforeData } = actual.data;
		const { timing_ms: _afterTiming, ...afterData } = (context.structuredContent as any).data;
		expect(afterData).toEqual(beforeData);
		const denied = await client.callTool({
			name: "set_manual_note",
			arguments: { source_ref: `SCCSRC2|SCHOOL|agent|${today}`, note: "Inference" },
		});
		expect(denied.isError).toBe(true);
		const poll = async (cursor?: string) =>
			(
				await client.callTool({
					name: "get_changes_since",
					arguments: cursor ? { cursor } : {},
				})
			).structuredContent?.data as any;
		let previous = await poll();
		for (const status of ["DONE", "ACTIVE"]) {
			await runInDurableObject(stub, (object: SccDurableObject) =>
				object.repository.mutateManualTask({
					mutation_id: `agent_fixture_${status}_01`,
					operation: "set_manual_task_status",
					input: { task_id: course.manual_tasks[0].task_id, status },
					updated_by: "test",
				}),
			);
			const changed = await poll(previous.next_cursor);
			expect(changed.has_changes).toBe(true);
			expect((await poll(changed.next_cursor)).has_changes).toBe(false);
			previous = changed;
		}
		const integrity = await (await stub.fetch("https://test/phase4/integrity")).json<any>();
		expect(integrity.ok).toBe(true);
	} finally {
		await client.close();
	}
});
it("ChatGPT OAuth PKCE flow grants requested parity scopes with a separate resource audience", async () => {
	const { bytesToBase64Url } = await import("../src/oauth-crypto.ts");
	const verifier = "test-verifier-".repeat(5);
	const challenge = bytesToBase64Url(
		new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
	);
	const config = { ...configuration, SCC_MCP_LOGIN_SECRET: "test-login" };
	const params = new URLSearchParams({
		client_id: "https://chatgpt.com",
		redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
		resource: origin + "/agent/mcp",
		response_type: "code",
		code_challenge_method: "S256",
		code_challenge: challenge,
		state: "test-state",
		scope: "scc:read scc:write",
	});
	const form = await worker.fetch(
		new Request(origin + "/agent/oauth/authorize?" + params),
		config,
		ctx(),
	);
	expect(form.status).toBe(200);
	expect(await form.text()).toContain('action="/agent/oauth/authorize"');
	params.set("login_secret", "test-login");
	const consent = await worker.fetch(
		new Request(origin + "/agent/oauth/authorize", { method: "POST", body: params }),
		config,
		ctx(),
	);
	expect(consent.status).toBe(302);
	const code = new URL(consent.headers.get("location")!).searchParams.get("code")!;
	const tokenBody = new URLSearchParams({
		grant_type: "authorization_code",
		client_id: "https://chatgpt.com",
		redirect_uri: params.get("redirect_uri")!,
		resource: origin + "/agent/mcp",
		code,
		code_verifier: verifier,
	});
	const tokens = await (
		await worker.fetch(
			new Request(origin + "/agent/oauth/token", { method: "POST", body: tokenBody }),
			config,
			ctx(),
		)
	).json<any>();
	expect(tokens.scope).toBe("scc:read scc:write");
	expect(tokens.access_token).toBeTruthy();
	expect(
		(
			await worker.fetch(
				request("/agent/missing", undefined, tokens.access_token),
				config,
				ctx(),
			)
		).status,
	).toBe(404);
	expect(
		(await worker.fetch(request("/mcp", {}, tokens.access_token), config, ctx())).status,
	).toBe(401);
	expect(
		(
			await worker.fetch(
				new Request(origin + "/agent/oauth/token", { method: "POST", body: tokenBody }),
				config,
				ctx(),
			)
		).status,
	).toBe(400);
	const refresh = new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: tokens.refresh_token,
		resource: origin + "/agent/mcp",
	});
	const renewed = await (
		await worker.fetch(
			new Request(origin + "/agent/oauth/token", { method: "POST", body: refresh }),
			config,
			ctx(),
		)
	).json<any>();
	expect(renewed.scope).toBe("scc:read scc:write");
});

it("diagnostics validates empty input and preserves authentication, rate and User-Agent behavior", async () => {
	for (const body of [
		{ sql: "SELECT 1" },
		{ path: "/etc/passwd" },
		{ command: "ls" },
		{ cursor: "change" },
	])
		expect(
			(await worker.fetch(request("/agent/diagnostics", body), configuration, ctx())).status,
		).toBe(400);
	expect(
		(await worker.fetch(request("/agent/diagnostics", {}, "wrong"), configuration, ctx()))
			.status,
	).toBe(401);
	expect(
		(
			await worker.fetch(
				request("/agent/diagnostics", {}),
				{
					...configuration,
					SCC_AGENT_RATE_LIMIT: { limit: async () => ({ success: false }) },
				},
				ctx(),
			)
		).status,
	).toBe(429);
	for (const ua of ["", "node", "Muse", "scc-test/1", "Mozilla/5.0"]) {
		const req = request("/agent/diagnostics", {});
		if (ua) req.headers.set("user-agent", ua);
		const response = await worker.fetch(req, configuration, ctx());
		expect(response.status).toBe(200);
	}
});
it("obsolete assessment acknowledgement is retired; read-only OAuth cannot mutate", async () => {
	expect(
		(await worker.fetch(request("/agent/assessment", {}), configuration, ctx())).status,
	).toBe(404);
	const token = await signOAuthPayload(
		{
			typ: "access",
			aud: origin + "/agent/mcp",
			scope: "scc:read",
			exp: Math.floor(Date.now() / 1000) + 300,
		},
		configuration.SCC_OAUTH_SIGNING_SECRET,
	);
	const response = await worker.fetch(
		request(
			"/agent/tools/set_assessment_classification",
			{
				work_id: "work:test",
				classification: "NOT_ASSESSMENT",
				user_authorization: { confirmed: true, request: "This is submitted work" },
			},
			token,
		),
		configuration,
		ctx(),
	);
	expect(response.status).toBe(400);
	expect((await response.json<any>()).issues[0].code).toBe("PERMISSION_DENIED");
});
