// Read-only production contract verification. Never prints credentials or academic payloads.
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import Ajv2020 from "ajv/dist/2020.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expandPlanningPayload } from "../src/planning-payload.ts";
const origin = "https://scc-mcp.example.workers.dev";
const credentialPath = os.homedir() + "/.scc-lite/agent-credentials.json";
const stat = fs.lstatSync(credentialPath);
assert.ok(stat.isFile() && !stat.isSymbolicLink() && !(stat.mode & 0o077));
const agentToken = JSON.parse(fs.readFileSync(credentialPath)).SCC_AGENT_READ_TOKEN;
const { accessToken } = createRequire(import.meta.url)("../../benchmark");
const chatToken = await accessToken(origin + "/mcp");
const candidateIndex = process.argv.indexOf("--candidate");
const extra =
	candidateIndex < 0
		? {}
		: {
				"Cloudflare-Workers-Version-Overrides": `scc-lite-mcp="${process.argv[candidateIndex + 1]}"`,
			};
const get = async (route, body) => {
	const result = await fetch(origin + route, {
		method: body === undefined ? "GET" : "POST",
		headers: {
			authorization: `Bearer ${agentToken}`,
			"content-type": "application/json",
			...extra,
		},
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		signal: AbortSignal.timeout(30000),
	});
	assert.equal(result.status, 200, route);
	return result.json();
};
const spec = await get("/agent/openapi.json");
assert.equal(spec.info.version, "1.2.0");
const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
	spec.paths["/agent/context"].post.responses[200].content["application/json"].schema,
);
const summary = { api_version: spec.info.version, surfaces: {} };
for (const [surface, path, token] of [
	["ChatGPT", "/mcp", chatToken],
	["Muse", "/agent/mcp", agentToken],
]) {
	const client = new Client({ name: "SCC read-only contract verification", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(origin + path), {
			requestInit: { headers: { authorization: `Bearer ${token}`, ...extra } },
		}),
	);
	try {
		const tools = (await client.listTools()).tools;
		const contextTool = tools.find((t) => t.name === "get_context");
		assert.ok(contextTool.outputSchema);
		assert.match(contextTool.description, /Factoring\/default inheritance/);
		assert.match(contextTool.description, /must never silently override/);
		if (surface === "ChatGPT") {
			const link = tools.find((t) => t.name === "link_equivalence");
			const undo = tools.find((t) => t.name === "unmark_done");
			assert.match(link.description, /identity_key verbatim as item_key/);
			assert.ok(link.description.includes(undo.annotations.title));
			assert.ok(undo.inputSchema.properties.item_key);
			assert.ok(undo.inputSchema.properties.clear_equivalence);
			assert.match(contextTool.description, /only after completion succeeds/);
			for (const name of ["get_context", "mark_done", "set_work_status", "set_manual_note"]) {
				const d = tools.find((t) => t.name === name).description;
				assert.match(d, /call the normal manual-note mutation/);
				assert.match(d, /MUST explicitly tell the user/);
				assert.match(d, /preserve that information/);
			}
			assert.ok(!tools.some((t) => t.name === "acknowledge_today_assessment"));
		} else
			assert.deepEqual(tools.map((t) => t.name).sort(), [
				"acknowledge_today_assessment",
				"diagnostics",
				"get_changes_since",
				"get_context",
				"health",
			]);
		const results = {};
		for (const view of ["planning", "detailed"]) {
			// The SDK also validates structuredContent against this live tools/list output schema.
			const reply = await client.callTool({ name: "get_context", arguments: { view } });
			assert.ok(!reply.isError);
			const data =
				surface === "ChatGPT" ? reply.structuredContent.data : reply.structuredContent;
			assert.ok(validate(data), JSON.stringify(validate.errors));
			if (view === "planning") {
				const expanded = expandPlanningPayload(data);
				const items = expanded.planning_evidence.courses
					.flatMap((c) => [
						...(c.school_work ?? []),
						...(c.college_work ?? []),
						...(c.assignments ?? []),
						...(c.events ?? []),
						...(c.manual_tasks ?? []),
					])
					.concat(expanded.planning_evidence.general_todos);
				for (const item of items)
					if (item.completion_state !== "DONE")
						assert.ok(
							!item.completed_at,
							"Unfinished work must not expose current completed_at",
						);
				const rm = expanded.planning_evidence.courses
					.flatMap((c) => c.college_work ?? [])
					.find((w) => w.title === "RM Readiness Test and System Check");
				if (rm)
					assert.deepEqual(
						[rm.completion_state, rm.actionability, rm.planning_status],
						["NOT_DONE", "ACTIONABLE", "ACTION_REQUIRED"],
					);
				results.planning = {
					schema_valid: true,
					unfinished_completion_timestamps_absent: true,
					coverage: data.coverage_state,
					health: data.system_health,
					rm_readiness: rm
						? "NOT_DONE/ACTIONABLE/ACTION_REQUIRED"
						: "outside current selection",
				};
			} else
				results.detailed = {
					schema_valid: true,
					stable_fields: [
						"completion_aliases",
						"completion_provenance",
						"history_access",
						"upstream_errors",
					].every((k) => k in data),
				};
		}
		summary.surfaces[surface] = results;
	} finally {
		await client.close();
	}
}
const diagnostic = await get("/agent/diagnostics", {});
summary.diagnostics = {
	overall: diagnostic.overall,
	worker_version: diagnostic.worker_version,
	integrity_ok: diagnostic.integrity_ok,
	issues: diagnostic.issues?.map((i) => i.issue_id),
};
if (candidateIndex >= 0) assert.equal(diagnostic.worker_version, process.argv[candidateIndex + 1]);
console.log(JSON.stringify(summary, null, 2));
