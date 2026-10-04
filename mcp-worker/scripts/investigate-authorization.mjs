// Read-only evidence capture; credentials remain in runtime settings.
import fs from "node:fs";
import { createRequire } from "node:module";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
const origin = "https://scc-mcp.example.workers.dev";
const { accessToken } = createRequire(import.meta.url)("../../benchmark");
const out = process.env.SCC_CONTRACT_EVIDENCE_DIR || "/workspace/scratch/scc-authorization";
const phase = process.argv.includes("--after") ? "after" : "before";
fs.mkdirSync(out, { recursive: true });
for (const [label, route, token] of [
	["chatgpt", "/mcp", await accessToken(origin + "/mcp")],
	["muse", "/agent/mcp", process.env.SCC_AGENT_READ_TOKEN],
]) {
	const client = new Client({ name: "authorization-investigation", version: "1" });
	await client.connect(
		new StreamableHTTPClientTransport(new URL(origin + route), {
			requestInit: { headers: { authorization: `Bearer ${token}` } },
		}),
	);
	try {
		const listing = await client.listTools();
		fs.writeFileSync(`${out}/${label}-tools-${phase}.json`, JSON.stringify(listing, null, 2));
		console.log(
			JSON.stringify({
				label,
				server: client.getServerVersion(),
				capabilities: client.getServerCapabilities(),
				count: listing.tools.length,
				writes: listing.tools
					.filter((t) => t._meta?.["scc/policy"]?.kind === "user_write")
					.map((t) => ({
						name: t.name,
						authorization: t.inputSchema.properties?.user_authorization,
						required: t.inputSchema.required,
					})),
			}),
		);
	} finally {
		await client.close();
	}
}
const response = await fetch(origin + "/agent/openapi.json");
const spec = await response.json();
fs.writeFileSync(`${out}/openapi-${phase}.json`, JSON.stringify(spec, null, 2));
console.log(
	JSON.stringify({
		openapi_version: spec.info?.version,
		writes: Object.entries(spec.paths)
			.filter(([, p]) => p.post?.["x-scc-kind"] === "user_write")
			.map(([p, v]) => ({
				path: p,
				authorization:
					!!v.post.requestBody.content["application/json"].schema.properties
						.user_authorization,
			})),
	}),
);
