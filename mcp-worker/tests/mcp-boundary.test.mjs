import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";

async function session(fetch, callback, scope = "scc:read scc:write") {
	const server = createServer(
		{ SCC_SQLITE: { getByName: () => ({ fetch }) } },
		{ sub: "contract-test", scope },
	);
	const client = new Client({ name: "contract-test", version: "1" });
	const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
	try {
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		await callback(client);
	} finally {
		await client.close();
		await server.close();
	}
}

for (const version of ["SCCSRC1", "SCCSRC2"]) {
	test(`get_context ${version} source_ref passes the MCP note consumer unchanged`, async () => {
		const source_ref = `${version}|SCHOOL|1000000003|2026-09-03`;
		const row = {
			source_ref,
			section_id: "1000000003",
			text: "Finish practice",
			structure: {},
		};
		const requests = [];
		await session(
			async (url, init) => {
				if (String(url).includes("/phase6/mutate")) {
					const request = JSON.parse(init.body);
					requests.push(request);
					return Response.json({
						ok: true,
						result: { changed: true, source_ref, manual_note: request.input.note },
					});
				}
				return Response.json({
					context: {
						target: {
							today: JSON.parse(init.body).today,
							requested_range: { from: "2026-09-03", to: "2026-09-03" },
						},
						college: {
							courses: [],
							sources: [],
							work_items: [],
							reconciliation: [],
							integrity: { ok: true },
						},
						configured_courses: [{ section_id: "1000000003", course_name: "CSA" }],
						source_context: [row],
						source_health: [],
						manual_done: [],
					},
					snapshot: {},
				});
			},
			async (client) => {
				const context = await client.callTool({
					name: "get_context",
					arguments: { from: "2026-09-03", to: "2026-09-03" },
				});
				// Read compatibility text too: both representations must preserve the evidence.
				const parsed = JSON.parse(context.content[0].text);
				assert.deepEqual(parsed.source_context, [row]);
				const result = await client.callTool({
					name: "set_manual_note",
					arguments: {
						source_ref: parsed.source_context[0].source_ref,
						note: "Bring calculator",
						mutation_id: "boundary-note-001",
					},
				});
				assert.notEqual(result.isError, true, JSON.stringify(result));
				assert.equal(requests.length, 1);
				assert.equal(requests[0].input.source_ref, source_ref);
				assert.equal(requests[0].mutation_id, "boundary-note-001");
				assert.deepEqual(context.structuredContent, parsed);
			},
		);
	});
}

test("check_integrity returns detailed categories as structured content", async () => {
	const report = {
		ok: false,
		source_history: { ok: false, missing: ["history:1"] },
		manual_tasks: { ok: true },
	};
	await session(
		async () => Response.json(report),
		async (client) => {
			const result = await client.callTool({ name: "check_integrity", arguments: {} });
			assert.deepEqual(result.structuredContent, report);
			assert.deepEqual(JSON.parse(result.content[0].text), report);
		},
	);
});

test("MCP permission failures never reach SQLite", async () => {
	await session(
		async () => {
			assert.fail("unauthorized database access");
		},
		async (client) => {
			for (const [name, args] of [
				["get_context", {}],
				["check_integrity", {}],
				[
					"set_manual_note",
					{ source_ref: "SCCSRC2|SCHOOL|1000000003|2026-09-03", note: "test" },
				],
			]) {
				const result = await client.callTool({ name, arguments: args });
				assert.equal(result.isError, true);
				assert.match(result.content[0].text, /permission is missing/);
			}
		},
		"",
	);
});
