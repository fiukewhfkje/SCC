// Read-only live certification. Reuse the existing benchmark's authenticated MCP
// transport; never print tokens, raw provider bodies, task text, or private URLs.
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { fastPlanningContext } from "../src/fast-context.ts";
import { expandPlanningPayload } from "../src/planning-payload.ts";
import { outputSchemas } from "../src/mcp-contract.ts";
import { normalizedGoogleText } from "../src/collectors/google-structure.ts";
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
const compact = expandPlanningPayload(encoded);
const allFactsMatch = isDeepStrictEqual(compact, fastPlanningContext(detailed));
if (!allFactsMatch) failures.push("full_projection_fact_mismatch");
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

const courses = compact.planning_evidence.courses;
const items = [
	...compact.planning_evidence.general_todos,
	...courses.flatMap((c) => [
		...(c.manual_tasks ?? []),
		...(c.assignments ?? []),
		...(c.events ?? []),
		...(c.school_work ?? []),
		...(c.college_work ?? []),
	]),
];
const projectedIds = new Set(items.map((i) => i.task_id ?? i.work_id ?? i.item_key));
let itemChecks = 0,
	evidenceChecks = 0;
for (const item of [
	...detailed.manual_tasks,
	...detailed.todos,
	...detailed.college.work_items.filter((i) => i.completion_state !== "DONE"),
]) {
	if (!projectedIds.has(item.task_id ?? item.work_id)) failures.push("active_item_preservation");
	itemChecks++;
}
const projectedRows = courses.flatMap((c) =>
	(c.teacher_sources ?? []).flatMap((s) => s.rows ?? []),
);
const reconstruct = (row) =>
	row.text ??
	(row.columns
		? Object.values(row.columns)
		: (row.structure?.cells ?? []).map((c) => c.text ?? "")
	)
		.map(normalizedGoogleText)
		.filter(Boolean)
		.join(" | ");
for (const row of [...detailed.source_context, ...detailed.historical_source_context]) {
	if (
		!projectedRows.some(
			(p) =>
				p.source_ref === row.source_ref &&
				normalizedGoogleText(reconstruct(p)) === normalizedGoogleText(row.text) &&
				(!row.manual_note || p.manual_note === row.manual_note),
		)
	)
		failures.push("teacher_evidence_preservation");
	evidenceChecks++;
}
const documents = courses.flatMap((c) =>
	(c.teacher_sources ?? []).flatMap((s) => s.document_context ?? []),
);
for (const doc of detailed.source_document_context) {
	if (
		!documents.some(
			(p) =>
				p.source_document_context_id === doc.source_document_context_id &&
				normalizedGoogleText(reconstruct(p)) === normalizedGoogleText(doc.text),
		)
	)
		failures.push("document_evidence_preservation");
	evidenceChecks++;
}
for (const course of detailed.schoology.courses)
	for (const item of [...(course.assignments ?? []), ...(course.events ?? [])]) {
		if (
			item.completion_state === "DONE" &&
			items.some((p) => p.item_key === item.item_key && p.completion_state !== "DONE")
		)
			failures.push("completion_resurrection");
	}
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
			full_projection_fact_match: allFactsMatch,
			storage_counts: storageCounts.rows[0],
			returned_current_rows: detailed.source_context.length,
			returned_historical_rows: detailed.historical_source_context.length,
			item_preservation_checks: itemChecks,
			teacher_and_document_checks: evidenceChecks,
			detailed_bytes: Buffer.byteLength(JSON.stringify(detailed)),
			planning_bytes: Buffer.byteLength(JSON.stringify(encoded)),
			coverage_state: compact.coverage_state,
			failures: [...new Set(failures)],
			failure_count: failures.length,
		},
		null,
		2,
	),
);
process.exitCode = failures.length ? 1 : 0;
