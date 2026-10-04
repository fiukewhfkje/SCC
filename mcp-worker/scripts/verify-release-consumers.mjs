// Release completion requires snapshots exported from the actual registered consumers.
// Fresh SDK tools/list output is not evidence that an account's cached tools refreshed.
import fs from "node:fs";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { SCC_CONTRACT_REVISION } from "../src/contract-revision.ts";
import { createServer } from "../src/index.ts";
import { canonicalContract, canonicalTools, compactWireSchema } from "../src/mcp-contract.ts";
import { agentOpenApi } from "../src/agent-bridge.ts";
import { contextInstructions } from "../src/context-instructions.ts";

export function verifyRegisteredConsumers(chat, muse, openapi) {
	const server = createServer({}, { sub: "SCHEMA", scope: "scc:read scc:write" });
	try {
		const registry = canonicalTools(server);
		for (const [label, snapshot] of [
			["ChatGPT", chat],
			["Muse", muse],
		]) {
			assert.ok(
				Array.isArray(snapshot.tools),
				`${label}: export the actual registered MCP tools/list`,
			);
			assert.deepEqual(
				snapshot.tools.map((t) => t.name).sort(),
				registry.map((t) => t.name).sort(),
				`${label}: stale tool names`,
			);
			for (const tool of registry) {
				const loaded = snapshot.tools.find((t) => t.name === tool.name);
				assert.deepEqual(
					loaded.inputSchema,
					compactWireSchema(tool.inputSchema)["~standard"].jsonSchema.input(),
					`${label}/${tool.name}: stale input schema`,
				);
				assert.deepEqual(
					loaded.outputSchema,
					compactWireSchema(tool.outputSchema)["~standard"].jsonSchema.output(),
					`${label}/${tool.name}: stale output schema`,
				);
				assert.deepEqual(
					loaded._meta?.["scc/policy"],
					tool.policy,
					`${label}/${tool.name}: stale policy`,
				);
				assert.deepEqual(
					loaded._meta?.["scc/contract"],
					{ revision: SCC_CONTRACT_REVISION, schema_fingerprint: tool.schemaFingerprint },
					`${label}/${tool.name}: stale fingerprint`,
				);
				assert.equal(
					loaded.description,
					tool.description,
					`${label}/${tool.name}: stale instructions`,
				);
			}
		}
		const expected = agentOpenApi(
			"https://scc-mcp.example.workers.dev",
			contextInstructions(),
			server,
		);
		assert.equal(
			openapi.info.version,
			SCC_CONTRACT_REVISION,
			"Muse OpenAPI integration: stale revision",
		);
		assert.deepEqual(
			openapi.paths,
			expected.paths,
			"Muse OpenAPI integration: stale cached operations",
		);
		assert.deepEqual(
			openapi["x-scc-contract"],
			canonicalContract(server),
			"Muse OpenAPI integration: stale fingerprint",
		);
		return {
			status: "PASS",
			registered_consumers: ["ChatGPT MCP", "Muse MCP", "Muse OpenAPI"],
			contract: canonicalContract(server),
		};
	} finally {
		void server.close();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const read = (flag) => {
		const index = process.argv.indexOf(flag);
		const envName = {
			"--chatgpt-tools": "SCC_CHATGPT_REGISTERED_TOOLS",
			"--muse-tools": "SCC_MUSE_REGISTERED_TOOLS",
			"--muse-openapi": "SCC_MUSE_IMPORTED_OPENAPI",
		}[flag];
		const filename = (index >= 0 ? process.argv[index + 1] : undefined) || process.env[envName];
		assert.ok(
			filename,
			`Release incomplete: ${flag} export from the actual registered consumer is required; raw Worker discovery cannot substitute.`,
		);
		return JSON.parse(fs.readFileSync(filename, "utf8"));
	};
	console.log(
		JSON.stringify(
			verifyRegisteredConsumers(
				read("--chatgpt-tools"),
				read("--muse-tools"),
				read("--muse-openapi"),
			),
			null,
			2,
		),
	);
}
