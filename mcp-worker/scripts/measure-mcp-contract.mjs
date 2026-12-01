import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";
const source = {
	source_ref: "SCCSRC2|SCHOOL|1000000003|2026-09-03",
	section_id: "1000000003",
	text: "Finish AP Classroom 1.0-1.8",
	structure: {},
	source_authority: "CURRENT",
};
let reads = 0;
const server = createServer(
	{
		SCC_SQLITE: {
			getByName: () => ({
				fetch: async (url, init) => {
					reads++;
					if (String(url).includes("/context/planning-v4")) {
						const { from, to, today } = JSON.parse(init.body);
						return Response.json({
							context: {
								target: { today, requested_range: { from, to } },
								view: "planning",
								timezone: "America/New_York",
								planning_contract_version: "4.0",
								planning_evidence: {
									courses: [{
										kind: "SCHOOL",
										section_id: source.section_id,
										course_name: "CSA",
										teacher_sources: [{ rows: [source] }],
									}],
									general_todos: [],
								},
								coverage_state: "COMPLETE",
								system_health: "HEALTHY",
								coverage_warnings: [],
							},
							timing_ms: {},
							read_metrics: { queries: 1 },
						});
					}
					if (String(url).includes("/phase4/integrity"))
						return Response.json({
							ok: true,
							manual_tasks: { ok: true },
							source_history: { ok: true },
							source_structure: { ok: true },
							inbox: { ok: true },
						});
					return Response.json({ error: "fixture_unavailable" }, { status: 503 });
				},
			}),
		},
	},
	{ sub: "measurement", scope: "scc:read" },
);
const client = new Client({ name: "measurement", version: "1" });
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
await client.connect(b);
const definitions = await client.listTools();
const report = {
	fixture:
		"synthetic one-source context, healthy integrity, unavailable diagnostic; 10 sequential in-memory calls per tool",
	tool_definition_bytes: Buffer.byteLength(JSON.stringify(definitions)),
	output_schemas: definitions.tools.filter((t) => t.outputSchema).length,
	tools: {},
};
for (const name of ["get_context", "diagnose_system", "check_integrity"]) {
	const times = [];
	let result;
	const startReads = reads;
	for (let i = 0; i < 10; i++) {
		const start = performance.now();
		result = await client.callTool({
			name,
			arguments: name === "get_context" ? { from: "2026-09-03", to: "2026-09-03" } : {},
		});
		assert.ok(!result.isError, `${name}: MCP result was an error`);
		times.push(performance.now() - start);
	}
	const bytes = Buffer.byteLength(JSON.stringify(result));
	report.tools[name] = {
		bytes,
		approx_tokens: Math.ceil(bytes / 4),
		median_ms: times.sort((a, b) => a - b)[5],
		sqlite_requests_per_call: (reads - startReads) / 10,
		is_error: result.isError === true,
	};
}
await client.close();
await server.close();
console.log("MEASUREMENT " + JSON.stringify(report));
