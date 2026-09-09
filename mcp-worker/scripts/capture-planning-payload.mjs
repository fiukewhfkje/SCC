// Existing authenticated read-only transport. Private captures stay outside the repository.
import fs from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { accessToken, createMcpClient, contextFromToolResult } = require("../../benchmark");
const directory = process.argv[2];
if (!directory || !directory.startsWith("/tmp/"))
	throw Error("Supply a private /tmp capture directory");
fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
const endpoint = "https://scc-mcp.example.workers.dev/mcp";
const client = createMcpClient(endpoint, await accessToken(endpoint));
await client.initialize();
const samples = [];
for (let i = 0; i < 5; i++) {
	const start = performance.now();
	const result = await client.callTool("get_context", { view: "planning" });
	const data = contextFromToolResult(result);
	samples.push({
		latency_ms: performance.now() - start,
		planning_bytes: Buffer.byteLength(JSON.stringify(data)),
		tool_bytes: Buffer.byteLength(JSON.stringify(result)),
	});
	if (i === 0)
		fs.writeFileSync(`${directory}/planning.json`, JSON.stringify(result), { mode: 0o600 });
}
const detailed = await client.callTool("get_context", { view: "detailed" });
const data = contextFromToolResult(detailed);
fs.writeFileSync(`${directory}/detailed.json`, JSON.stringify(detailed), { mode: 0o600 });
const diagnostic = contextFromToolResult(await client.callTool("diagnose_system"));
const report = {
	checked_at: new Date().toISOString(),
	samples,
	median_latency_ms: samples.map((s) => s.latency_ms).sort((a, b) => a - b)[2],
	detailed_bytes: Buffer.byteLength(JSON.stringify(data)),
	sqlite_reads: data.timing_ms?.sqlite_reads,
	version: diagnostic.deployment,
	health: diagnostic.overall.status,
	collectors: diagnostic.collectors,
};
fs.writeFileSync(`${directory}/metrics.json`, JSON.stringify(report, null, 2), { mode: 0o600 });
console.log(JSON.stringify(report, null, 2));
