// Existing authenticated read-only transport. Private captures stay outside the repository.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { accessToken, createMcpClient, contextFromToolResult } = require("../../benchmark");
const argument = process.argv[2];
if (!argument?.startsWith("/tmp/")) throw Error("Supply a fresh private /tmp capture directory");
const tmp = fs.realpathSync("/tmp");
const directory = path.join(fs.realpathSync(path.dirname(argument)), path.basename(argument));
if (!directory.startsWith(tmp + path.sep)) throw Error("Capture directory must be inside /tmp");
fs.mkdirSync(directory, { mode: 0o700 });
const writePrivate = (name, value) =>
	fs.writeFileSync(path.join(directory, name), JSON.stringify(value), {
		flag: "wx",
		mode: 0o600,
	});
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
	if (i === 0) writePrivate("planning.json", result);
}
const detailed = await client.callTool("get_context", { view: "detailed" });
const data = contextFromToolResult(detailed);
writePrivate("detailed.json", detailed);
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
writePrivate("metrics.json", report);
console.log(JSON.stringify(report, null, 2));
