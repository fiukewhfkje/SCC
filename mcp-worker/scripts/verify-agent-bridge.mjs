// Actual HTTPS/MCP smoke test. Only summaries are printed; no academic text or secrets.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const origin = "https://scc-mcp.example.workers.dev";
const credentialPath = path.join(os.homedir(), ".scc-lite", "agent-credentials.json");
const token =
	process.env.SCC_AGENT_READ_TOKEN ||
	(() => {
		const stat = fs.lstatSync(credentialPath);
		assert.ok(stat.isFile() && !stat.isSymbolicLink() && !(stat.mode & 0o077));
		return JSON.parse(fs.readFileSync(credentialPath)).SCC_AGENT_READ_TOKEN;
	})();
const candidate = process.argv[process.argv.indexOf("--candidate") + 1];
const headers = {
	authorization: `Bearer ${token}`,
	...(process.argv.includes("--candidate")
		? { "Cloudflare-Workers-Version-Overrides": `scc-lite-mcp="${candidate}"` }
		: {}),
};
const rest = async (route, body, auth = headers) =>
	fetch(origin + route, {
		method: body === undefined ? "GET" : "POST",
		headers: { ...auth, "content-type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
		signal: AbortSignal.timeout(30000),
	});
assert.equal(
	(await rest("/agent/context", {}, { ...headers, authorization: "Bearer invalid" })).status,
	401,
);
assert.equal((await rest("/mcp", {})).status, 401);
const { accessToken } = createRequire(import.meta.url)("../../benchmark");
const legacyToken = await accessToken(origin + "/mcp");
assert.equal(
	(await rest("/agent/diagnostics", {}, { ...headers, authorization: `Bearer ${legacyToken}` }))
		.status,
	401,
);
assert.equal((await rest("/agent/mark_done", {})).status, 404);
const spec = await (await rest("/agent/openapi.json")).json();
assert.equal(spec.openapi, "3.1.0");
const userAgentChecks = [];
for (const ua of ["node", "Muse", "scc-agent-smoke/1", "Mozilla/5.0"]) {
	const result = await rest("/agent/health", undefined, { ...headers, "user-agent": ua });
	assert.equal(result.status, 200);
	const health = (await result.json()).data;
	assert.equal(health.diagnostics_recommended, health.overall !== "HEALTHY");
	userAgentChecks.push({ ua, status: result.status });
}
const diagnosticResponse = await rest("/agent/diagnostics", {});
assert.equal(diagnosticResponse.status, 200);
const diagnostic = (await diagnosticResponse.json()).data;
assert.equal(diagnostic.canonical_context_readable, true);
assert.equal(diagnostic.integrity_ok, true);
if (process.argv.includes("--candidate")) assert.equal(diagnostic.worker_version, candidate);
assert.ok(!JSON.stringify(diagnostic).includes(token));
assert.equal((await rest("/agent/diagnostics", { sql: "SELECT 1" })).status, 400);
const read = await rest("/agent/context", {});
assert.equal(read.status, 200);
const context = await read.json();
const baseline = (await (await rest("/agent/changes", {})).json()).data;
assert.equal(baseline.baseline, true);
assert.equal(baseline.has_changes, false);
assert.ok(baseline.next_cursor);
const quiet = (await (await rest("/agent/changes", { cursor: baseline.next_cursor })).json()).data;
assert.equal(quiet.has_changes, false);
assert.equal(quiet.next_cursor, baseline.next_cursor);
const reset = (await (await rest("/agent/changes", { cursor: "invalid" })).json()).data;
assert.equal(reset.reset_required, true);
const client = new Client({ name: "SCC external HTTPS verification", version: "1" });
await client.connect(
	new StreamableHTTPClientTransport(new URL(origin + "/agent/mcp"), { requestInit: { headers } }),
);
try {
	const tools = (await client.listTools()).tools;
	assert.equal(tools.length, Object.keys(spec.paths).length);
	for (const name of [
		"set_work_status",
		"set_assessment_classification",
		"claim_assessment_prompt",
		"query_database_readonly",
	])
		assert.ok(tools.some((t) => t.name === name));
	const mcp = await client.callTool({ name: "get_context", arguments: {} });
	assert.ok(!mcp.isError);
	const stable = (value) => {
		const copy = structuredClone(value);
		delete copy.generated_at;
		delete copy.data?.timing_ms;
		return copy;
	};
	assert.ok(
		isDeepStrictEqual(stable(mcp.structuredContent), stable(context)),
		"MCP and REST context differ after removing timestamps and timings",
	);
	const query = await client.callTool({
		name: "query_database_readonly",
		arguments: { sql: "SELECT 1" },
	});
	assert.equal(query.structuredContent.ok, true);
	const unauthorized = await client.callTool({
		name: "set_manual_note",
		arguments: { work_id: "work:missing", note: "Inference" },
	});
	assert.equal(unauthorized.isError, true);
	const poll = await client.callTool({
		name: "get_changes_since",
		arguments: { cursor: quiet.next_cursor },
	});
	assert.equal(poll.structuredContent.data.has_changes, false);
	const health = await client.callTool({ name: "health", arguments: {} });
	assert.equal(health.structuredContent.ok, true);
	const mcpDiagnostic = await client.callTool({ name: "diagnostics", arguments: {} });
	assert.ok(!mcpDiagnostic.isError);
	assert.ok(
		isDeepStrictEqual(
			{ ...mcpDiagnostic.structuredContent.data, generated_at: null },
			{ ...diagnostic, generated_at: null },
		),
		"MCP and REST diagnostics differ after removing generated_at",
	);
	console.log(
		JSON.stringify(
			{
				status: "PASS",
				user_agent_checks: userAgentChecks,
				diagnostic: {
					overall: diagnostic.overall,
					notification: diagnostic.notification,
					worker_version: diagnostic.worker_version,
					integrity_ok: diagnostic.integrity_ok,
					issues: diagnostic.issues.map((i) => i.issue_id),
				},
				endpoint: origin + "/agent/mcp",
				authenticated_rest: true,
				sdk_streamable_http: true,
				canonical_permissions_and_user_confirmation: true,
				repeated_poll_quiet: true,
				invalid_cursor_reset: true,
				context_bytes: Buffer.byteLength(JSON.stringify(context), "utf8"),
				cursor_bytes: baseline.next_cursor.length,
				coverage_state: context.data.coverage_state,
				tools: tools.map((t) => t.name),
			},
			null,
			2,
		),
	);
} finally {
	await client.close();
}
