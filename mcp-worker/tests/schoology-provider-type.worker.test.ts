import { env } from "cloudflare:workers";
import { createExecutionContext, runInDurableObject } from "cloudflare:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expect, it } from "vitest";
import { collectSchoology } from "../src/collectors/schoology.ts";
import worker, { signOAuthPayload } from "../src/index.ts";
import { formatToolResult } from "../src/mcp-contract.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";

it("preserves raw Schoology grade-item types through SQLite and both MCP transports at the November 11 boundary", async () => {
	const section = "1000000005"; // Biology's reviewed assessment category is section-specific.
	const observed = "2026-11-10T12:00:00Z";
	const beforeBoundary = "2026-11-10";
	const boundary = "2026-11-11";
	const discussionTitle = "Cell Communication Project Slides + Presentation";
	const gradeItems = [
		{ id: "1", title: "Read chapter", type: "assignment", due: `${beforeBoundary}T18:00:00Z` },
		{
			id: "2",
			title: discussionTitle,
			type: "discussion",
			completed: 1,
			due: `${boundary} 18:00:00`,
		},
		{
			id: "3",
			title: "Reviewed assessment",
			type: "grade_column",
			grading_category: "40000002",
		},
		{ id: "4", title: "Lab simulation", type: "external_tool" },
		{ id: "5", title: "Future provider type", type: "event" },
		{ id: "6", title: "Untyped legacy item" },
	].map((item) => ({ due: `${boundary}T18:00:00Z`, published: 1, available: 1, ...item }));
	const collected = await collectSchoology({
		consumer_key: "fixture-key",
		consumer_secret: "fixture-secret",
		base_url: "https://schoology.test",
		source_id: "collector:schoology",
		scope_id: "all-active-sections",
		observed_at: observed,
		events_from: beforeBoundary,
		events_to: boundary,
		fetch_impl: async (input) => {
			switch (new URL(String(input)).pathname) {
				case "/v1/users/me":
					return Response.json({ id: "42" });
				case "/v1/users/42/sections":
					return Response.json({ section: [{ id: section, course_title: "Biology" }] });
				case `/v1/sections/${section}/grade_items`:
					return Response.json({ assignment: gradeItems });
				case "/v1/users/42/events":
					return Response.json({
						event: [
							{
								id: "7",
								assignment_id: "2",
								section_id: section,
								type: "assignment",
								title: discussionTitle,
								start: `${boundary}T23:00:00Z`,
								description: "Bring your slides",
							},
						],
					});
				default:
					throw Error("Unexpected Schoology fixture URL");
			}
		},
	});
	expect(collected.complete).toBe(true);
	const stub = env.SCC_SQLITE.getByName("schoology-provider-type-contract");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject) => {
		object.repository.insertCourse({
			course_id: `schoology:${section}`,
			course_name: "Biology",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: section }),
			created_at: observed,
			updated_at: observed,
		});
		expect(object.collectorIngestor.ingest(collected).status).toBe("APPLIED");
	});

	const origin = "https://scc.test";
	const signingSecret = "fixture-signing-secret";
	const museBearer = "fixture-muse-bearer-".repeat(3);
	const chatBearer = await signOAuthPayload(
		{
			typ: "access",
			aud: origin + "/mcp",
			scope: "scc:read scc:write",
			exp: Math.floor(Date.now() / 1000) + 300,
		},
		signingSecret,
	);
	const config = {
		...env,
		SCC_OAUTH_SIGNING_SECRET: signingSecret,
		SCC_AGENT_READ_TOKEN: museBearer,
		SCC_AGENT_RATE_LIMIT: { limit: async () => ({ success: true }) },
		SCC_SQLITE: { getByName: () => stub },
	} as unknown as typeof env;
	const clients = [
		new Client({ name: "ChatGPT", version: "1" }),
		new Client({ name: "Muse", version: "1" }),
	];
	const connect = (client: Client, path: string, token: string) =>
		client.connect(
			new StreamableHTTPClientTransport(new URL(origin + path), {
				requestInit: { headers: { authorization: `Bearer ${token}` } },
				fetch: async (input, init) =>
					worker.fetch(new Request(input, init), config, createExecutionContext()),
			}),
		);
	const tool = "get_context";
	const read = async (view: "planning" | "detailed", to = boundary) => {
		const outputs = await Promise.all(
			clients.map((client) =>
				client.callTool({ name: tool, arguments: { view, from: "2026-11-08", to } }),
			),
		);
		const data = outputs.map((output) => {
			expect(output.structuredContent).toMatchObject({ ok: true, data: { view } });
			const { timing_ms: _timing, ...context } = (output.structuredContent as any).data;
			return context;
		});
		expect(data[0]).toEqual(data[1]);
		return data[0];
	};
	try {
		await connect(clients[0], "/mcp", chatBearer);
		await connect(clients[1], "/agent/mcp", museBearer);
		const [chatTool, museTool] = await Promise.all(
			clients.map(async (client) =>
				(await client.listTools()).tools.find((entry) => entry.name === tool),
			),
		);
		expect(chatTool?.outputSchema).toBeDefined();
		expect(chatTool).toEqual(museTool);

		const before = await read("planning", beforeBoundary);
		expect(
			before.planning_evidence.courses[0].assignments.map((item: any) => item.title),
		).not.toContain(discussionTitle);
		const [planning, detailed] = await Promise.all([read("planning"), read("detailed")]);
		const course = planning.planning_evidence.courses[0];
		const planned = new Map<string, any>(
			course.assignments.map((item: any) => [item.title, item]),
		);
		const full = new Map<string, any>(
			detailed.schoology.courses[0].assignments.map((item: any) => [item.title, item]),
		);
		const actionable = {
			completion_state: "NOT_DONE",
			actionability: "ACTIONABLE",
			planning_status: "ACTION_REQUIRED",
		};
		const discussion = {
			...actionable,
			type: "discussion",
			due_date: boundary,
			due_local: `${boundary}T18:00:00`,
		};
		expect(planned.get(discussionTitle)).toMatchObject({
			...discussion,
			event: { description: "Bring your slides" },
		});
		expect(full.get(discussionTitle)).toMatchObject({
			...discussion,
			due_at: null,
			due_timezone_state: "UNKNOWN",
			provider_metadata: { completed: 1 },
		});
		expect(planned.get(discussionTitle)).not.toHaveProperty("assessment_kind");
		expect(course.events ?? []).toEqual([]);
		expect(course.school_work ?? []).toEqual([]);
		expect(course.assignments).toHaveLength(gradeItems.length);
		for (const items of [planned, full]) {
			expect(items.get("Read chapter")).toMatchObject({ ...actionable, type: "assignment" });
			expect(items.get("Reviewed assessment")).toMatchObject({
				type: "grade_column",
				assessment_kind: "IN_CLASS",
				assessment_basis: "REVIEWED_PROVIDER_CATEGORY",
				completion_state: "UNKNOWN",
				actionability: "INFORMATIONAL",
			});
			expect(items.get("Lab simulation")).toMatchObject({
				...actionable,
				type: "external_tool",
			});
			expect(items.get("Future provider type")).toMatchObject({
				...actionable,
				type: "event",
			});
		}
		expect(planned.get("Untyped legacy item")).not.toHaveProperty("type");
		expect(full.get("Untyped legacy item")).toHaveProperty("type", null);

		// The widened provider field must leave unrelated result validation fail-closed.
		planned.get(discussionTitle).actionability = "discussion";
		const malformed = formatToolResult(tool, { data: planning });
		expect(malformed).toMatchObject({
			isError: true,
			structuredContent: { ok: false, data: null },
		});

		const completion = await clients[1].callTool({
			name: "mark_done",
			arguments: {
				item_key: "schoology:event:7",
				mutation_id: "provider_type_linked_done",
				user_authorization: {
					confirmed: true,
					request: "Mark the fixture discussion done",
				},
			},
		});
		expect(completion.structuredContent).toMatchObject({ ok: true });
		const after = (await read("planning")).planning_evidence.courses[0];
		expect(after.assignments.map((item: any) => item.title)).not.toContain(discussionTitle);
		expect(
			after.completed_reference.filter((item: any) => item.title === discussionTitle),
		).toHaveLength(1);
		const afterDetailed = (await read("detailed")).schoology.courses[0].assignments;
		expect(afterDetailed.find((item: any) => item.title === discussionTitle)).toMatchObject({
			type: "discussion",
			completion_state: "DONE",
			actionability: "COMPLETED",
		});
	} finally {
		await Promise.all(clients.map((client) => client.close()));
	}
});
