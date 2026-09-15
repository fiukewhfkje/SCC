// Read-only live certification. Reuse the existing benchmark's authenticated MCP
// transport; never print tokens, raw provider bodies, task text, or private URLs.
import { createRequire } from "node:module";
import { auditPlanningReliability } from "./planning-reliability.mjs";
import { expandPlanningPayload } from "../src/planning-payload.ts";
import { outputSchemas } from "../src/mcp-contract.ts";
const require = createRequire(import.meta.url);
const { accessToken, createMcpClient, contextFromToolResult } = require("../../benchmark");
const endpoint = "https://scc-mcp.example.workers.dev/mcp";
const option = (name) => {
	const i = process.argv.indexOf(name);
	return i < 0 ? null : process.argv[i + 1];
};
const expectedVersion = option("--expected-version"),
	expectedCommit = option("--expected-commit");
const client = createMcpClient(endpoint, await accessToken(endpoint), {
	versionOverride: option("--candidate"),
});
await client.initialize();
const definitions = await client.listTools();
const failures = [];
let schemaChecks = 0;
const call = async (name, args = {}) => {
	const result = await client.callTool(name, args);
	if (result.isError) throw Error(`Live ${name} failed`);
	if (!outputSchemas[name].safeParse(result.structuredContent).success)
		failures.push(`schema:${name}`);
	schemaChecks++;
	return contextFromToolResult(result);
};
const diagnostic = await call("diagnose_system"),
	integrity = await call("check_integrity");
if (diagnostic.overall.status !== "HEALTHY") failures.push("source_health");
if (integrity.ok !== true) failures.push("integrity");
if (expectedVersion && diagnostic.deployment.worker_version_id !== expectedVersion)
	failures.push("version_identity");
if (expectedCommit && diagnostic.deployment.worker_git_commit !== expectedCommit)
	failures.push("git_identity");
const detailed = await call("get_context", { view: "detailed" });
const encoded = await call("get_context", {
	view: "planning",
	from: detailed.target.requested_range.from,
	to: detailed.target.requested_range.to,
});
const normal = await call("get_context");
const normalAudit = auditPlanningReliability(detailed, normal);
failures.push(...normalAudit.failures.map((failure) => `default:${failure}`));
const compact = expandPlanningPayload(encoded);
const audit = auditPlanningReliability(detailed, encoded);
failures.push(...audit.failures);
const sqlString = (value) => "'" + String(value).replace(/'/g, "''") + "'";
const sectionIds = detailed.schoology.courses.map((course) => course.section_id);
const selection = sectionIds.length ? sectionIds.map(sqlString).join(",") : "NULL";
const storageCounts = await call("query_database_readonly", {
	sql: `SELECT
 (SELECT count(*) FROM source_context WHERE active=1 AND context_date <= ${sqlString(detailed.target.requested_range.to)} AND section_id IN (${selection})) AS current_rows,
 (SELECT count(*) FROM source_document_context WHERE active=1 AND section_id IN (${selection})) AS documents`,
});
if (storageCounts.rows[0].current_rows > detailed.source_context.length)
	failures.push("storage_current_row_omission");
if (storageCounts.rows[0].documents > detailed.source_document_context.length)
	failures.push("storage_document_omission");

const schemaDefinitions = definitions.tools.filter((tool) => tool.outputSchema).length;
if (schemaDefinitions !== definitions.tools.length) failures.push("missing_output_schema");
console.log(
	JSON.stringify(
		{
			status: failures.length ? "FAIL" : "PASS",
			checked_at: new Date().toISOString(),
			version: diagnostic.deployment.worker_version_id,
			commit: diagnostic.deployment.worker_git_commit,
			health: diagnostic.overall.status,
			integrity_ok: integrity.ok,
			tool_count: definitions.tools.length,
			output_schema_count: schemaDefinitions,
			schema_checks: schemaChecks,
			...audit,
			storage_counts: storageCounts.rows[0],
			returned_current_rows: detailed.source_context.length,
			returned_historical_rows: detailed.historical_source_context.length,
			detailed_bytes: Buffer.byteLength(JSON.stringify(detailed)),
			planning_bytes: Buffer.byteLength(JSON.stringify(encoded)),
			default_planning_bytes: Buffer.byteLength(JSON.stringify(normal)),
			default_selected_projection_fact_match: normalAudit.selected_projection_fact_match,
			coverage_state: compact.coverage_state,
			failures: [...new Set(failures)],
			failure_count: failures.length,
		},
		null,
		2,
	),
);
process.exitCode = failures.length ? 1 : 0;
