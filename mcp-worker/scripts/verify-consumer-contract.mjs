// Read-only production contract verification. Never prints credentials or academic payloads.
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { expandPlanningPayload } from "../src/planning-payload.ts";
import { createServer } from "../src/index.ts";
import {
	canonicalTools,
	canonicalContract,
	compactWireSchema,
	toolPolicySchema,
} from "../src/mcp-contract.ts";
import { SCC_CONTRACT_REVISION } from "../src/contract-revision.ts";
const origin = "https://scc-mcp.example.workers.dev";
const credentialPath = os.homedir() + "/.scc-lite/agent-credentials.json";
const agentToken =
	process.env.SCC_AGENT_READ_TOKEN ||
	(() => {
		const stat = fs.lstatSync(credentialPath);
		assert.ok(stat.isFile() && !stat.isSymbolicLink() && !(stat.mode & 0o077));
		return JSON.parse(fs.readFileSync(credentialPath)).SCC_AGENT_READ_TOKEN;
	})();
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
assert.equal(spec.info.version, SCC_CONTRACT_REVISION);
assert.match(spec.info.description, /one canonical tool registry\/contract/);
const reference = createServer({}, { sub: "SCHEMA", scope: "scc:read scc:write" });
const registry = canonicalTools(reference);
assert.deepEqual(spec["x-scc-contract"], canonicalContract(reference));
await reference.close();
const authorityTables = [
	"work_items",
	"manual_state",
	"manual_notes",
	"legacy_manual_done",
	"completion_aliases",
	"completion_provenance",
	"manual_tasks",
	"work_notes",
	"assessment_classifications",
	"assessment_prompts",
	"manual_entity_versions",
	"mutation_receipts",
];
const authoritySnapshot = async () => {
	const rows = {};
	for (const table of authorityTables) {
		const result = await get("/agent/tools/query_database_readonly", {
			sql: `SELECT * FROM ${table}`,
			max_rows: 1000,
		});
		assert.equal(result.ok, true);
		assert.equal(result.data.truncated, false);
		rows[table] = result.data.rows.map((row) => JSON.stringify(row)).sort();
	}
	return rows;
};
const before = await authoritySnapshot();
const syntheticWorkId = `policy-verification-missing:${crypto.randomUUID()}`;
const missing = await get("/agent/tools/query_database_readonly", {
	sql: `SELECT work_id FROM work_items WHERE work_id='${syntheticWorkId}'`,
});
assert.equal(missing.data.rows.length, 0, "Synthetic verification identity must be absent");
const deniedWrites = {
	set_work_status: { work_id: syntheticWorkId, status: "DONE" },
	set_manual_note: { work_id: syntheticWorkId, note: "Synthetic verification only" },
	set_assessment_classification: { work_id: syntheticWorkId, classification: "NOT_ASSESSMENT" },
};
const validate = new Ajv2020({ strict: false, validateFormats: false }).compile(
	spec.paths["/agent/tools/get_context"].post.responses[200].content["application/json"].schema,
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
		assert.equal(client.getServerVersion().version, SCC_CONTRACT_REVISION);
		assert.equal(client.getServerCapabilities().tools.listChanged, true);
		const tools = (await client.listTools()).tools;
		assert.deepEqual(tools.map((t) => t.name).sort(), registry.map((t) => t.name).sort());
		assert.equal(Object.keys(spec.paths).length, registry.length);
		for (const tool of registry) {
			const wire = tools.find((t) => t.name === tool.name);
			assert.ok(toolPolicySchema.safeParse(wire._meta?.["scc/policy"]).success, tool.name);
			assert.deepEqual(wire._meta["scc/policy"], tool.policy, tool.name);
			assert.equal(wire.annotations.readOnlyHint, tool.policy.kind === "read");
			assert.equal(
				Boolean(wire.inputSchema.properties?.user_authorization),
				tool.policy.kind === "user_write",
				`${surface}/${tool.name}: authorization property`,
			);
			assert.equal(
				wire.inputSchema.required?.includes("user_authorization") ?? false,
				tool.policy.kind === "user_write",
				`${surface}/${tool.name}: authorization required`,
			);
			assert.deepEqual(
				wire.inputSchema,
				compactWireSchema(tool.inputSchema)["~standard"].jsonSchema.input(),
			);
			assert.deepEqual(
				wire.outputSchema,
				compactWireSchema(tool.outputSchema)["~standard"].jsonSchema.output(),
			);
			assert.deepEqual(wire._meta["scc/contract"], {
				revision: SCC_CONTRACT_REVISION,
				schema_fingerprint: tool.schemaFingerprint,
			});
			const operation = spec.paths[`/agent/tools/${tool.name}`].post;
			assert.deepEqual(operation["x-scc-contract"], wire._meta["scc/contract"]);
			assert.deepEqual(
				{
					kind: operation["x-scc-kind"],
					scheduled_allowed: operation["x-scc-scheduled-allowed"],
				},
				tool.policy,
			);
		}
		const contextTool = tools.find((t) => t.name === "get_context");
		assert.ok(contextTool.outputSchema);
		assert.match(contextTool.description, /Factoring\/default inheritance/);
		assert.match(contextTool.description, /must never silently override/);
		const toolsKey = JSON.stringify(tools);
		if (!summary.tool_contract) summary.tool_contract = toolsKey;
		else assert.equal(toolsKey, summary.tool_contract, "ChatGPT/Muse contract parity");
		for (const name of [
			"set_work_status",
			"set_manual_note",
			"set_assessment_classification",
			"claim_assessment_prompt",
			"query_database_readonly",
		])
			assert.ok(
				tools.some((t) => t.name === name),
				name,
			);
		assert.ok(!tools.some((t) => t.name === "acknowledge_today_assessment"));
		const results = {};
		for (const view of ["planning", "detailed"]) {
			// The SDK also validates structuredContent against this live tools/list output schema.
			const reply = await client.callTool({ name: "get_context", arguments: { view } });
			assert.ok(!reply.isError);
			const data = reply.structuredContent.data;
			assert.ok(
				validate(reply.structuredContent),
				JSON.stringify(validate.errors?.map(({ instancePath, keyword }) => ({ instancePath, keyword }))),
			);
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
			} else {
				const missingFields = [
					"completion_aliases",
					"completion_provenance",
					"history_access",
					"upstream_errors",
				].filter((key) => !Object.hasOwn(data, key));
				assert.equal(missingFields.length, 0, `${surface} detailed: missing ${missingFields.join(", ")}`);
				results.detailed = { schema_valid: true, stable_fields: true };
			}
		}
		for (const [name, args] of Object.entries(deniedWrites)) {
			const denied = await client.callTool({ name, arguments: args });
			assert.equal(denied.isError, true);
			assert.ok(JSON.stringify(denied).includes("user_authorization"), `${name}: missing authorization rejection`);
		}
		results.unauthorized_writes_rejected = true;
		results.canonical_policy_metadata = true;
		results.all_user_writes_require_authorization = true;
		results.contract = spec["x-scc-contract"];
		summary.surfaces[surface] = results;
	} finally {
		await client.close();
	}
	const scheduled = new Client({ name: "SCC scheduled policy verification", version: "1" });
	await scheduled.connect(
		new StreamableHTTPClientTransport(new URL(origin + path), {
			requestInit: {
				headers: {
					authorization: `Bearer ${token}`,
					...extra,
					"x-scc-execution-mode": "scheduled",
				},
			},
		}),
	);
	try {
		for (const [name, args] of Object.entries(deniedWrites)) {
			const denied = await scheduled.callTool({
				name,
				arguments: {
					...args,
					user_authorization: {
						confirmed: true,
						request: "Synthetic guard verification only",
					},
				},
			});
			assert.equal(denied.isError, true);
			assert.ok(denied.structuredContent.issues[0].message.includes("Scheduled execution cannot"), `${name}: missing scheduled execution rejection`);
		}
		// A proven absent identity reaches the existing domain eligibility check without claiming
		// a real prompt. Successful once-only claims and unchanged coursework are fixture-tested.
		const claim = await scheduled.callTool({
			name: "claim_assessment_prompt",
			arguments: {
				work_id: syntheticWorkId,
				assessment_date: new Date().toISOString().slice(0, 10),
			},
		});
		assert.equal(claim.isError, true);
		assert.ok(claim.structuredContent.issues[0].message.includes("Unknown work_id"), "Synthetic claim did not reach eligibility check");
		summary.surfaces[surface].scheduled_semantic_writes_rejected = true;
		summary.surfaces[surface].scheduled_prompt_domain_check_reached_without_write = true;
	} finally {
		await scheduled.close();
	}
}
delete summary.tool_contract;
const diagnostic = (await get("/agent/diagnostics", {})).data;
summary.diagnostics = {
	overall: diagnostic.overall,
	worker_version: diagnostic.worker_version,
	integrity_ok: diagnostic.integrity_ok,
	issues: diagnostic.issues?.map((i) => i.issue_id),
};
if (candidateIndex >= 0) assert.equal(diagnostic.worker_version, process.argv[candidateIndex + 1]);
assert.equal(diagnostic.integrity_ok, true);
const after = await authoritySnapshot();
const changedTables = authorityTables
	.filter((table) => !isDeepStrictEqual(after[table], before[table]))
	.map((table) => `${table} (${before[table].length} → ${after[table].length} rows)`);
assert.equal(changedTables.length, 0, `Stored authority changed: ${changedTables.join(", ")}`);
summary.canonical_tool_count = registry.length;
summary.coursework_authority_and_prompts_unchanged = true;
console.log(JSON.stringify(summary, null, 2));
