// Compare the same private input to the immutable golden implementation. Emit aggregates only.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { fastPlanningContext } from "../src/fast-context.ts";
import { compactPlanningPayload, expandPlanningPayload } from "../src/planning-payload.ts";
import { outputSchemas } from "../src/mcp-contract.ts";
const golden = "8f41ee2ce640fffad12e66ddc6714de914810184";
const input = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const detailed = input.structuredContent?.data ?? input;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "scc-golden-payload-"));
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const measure = (fn) => {
	for (let i = 0; i < 5; i++) fn();
	const samples = [];
	for (let i = 0; i < 30; i++) {
		const start = performance.now();
		fn();
		samples.push(performance.now() - start);
	}
	return samples.sort((a, b) => a - b)[15];
};
try {
	const root = path.resolve(import.meta.dirname, "../..");
	const archive = spawnSync("git", ["archive", golden, "mcp-worker/src"], {
		cwd: root,
		maxBuffer: 20 * 1024 * 1024,
	});
	if (archive.status !== 0) throw Error("Cannot retrieve immutable golden source");
	const extract = spawnSync("tar", ["-x", "-C", temp], { input: archive.stdout });
	if (extract.status !== 0) throw Error("Cannot extract golden source");
	const { fastPlanningContext: reference } = await import(
		pathToFileURL(path.join(temp, "mcp-worker/src/fast-context.ts"))
	);
	const before = reference(detailed),
		after = compactPlanningPayload(fastPlanningContext(detailed));
	assert.ok(isDeepStrictEqual(expandPlanningPayload(after), before), "unexplained change to a golden fact");
	const schema = outputSchemas.get_context.safeParse({ ...input.structuredContent, data: after });
	assert.ok(schema.success, "optimized MCP output schema");
	const report = {
		golden_commit: golden,
		status: "PASS",
		exact_roundtrip: true,
		before_bytes: bytes(before),
		after_bytes: bytes(after),
		reduction_percent: 100 * (1 - bytes(after) / bytes(before)),
		detailed_bytes: bytes(detailed),
		sqlite_reads: detailed.timing_ms?.sqlite_reads,
		local_median_ms: {
			golden_projection: measure(() => reference(detailed)),
			optimized_projection: measure(() =>
				compactPlanningPayload(fastPlanningContext(detailed)),
			),
			golden_serialization: measure(() => JSON.stringify(before)),
			optimized_serialization: measure(() => JSON.stringify(after)),
		},
		schema_valid: true,
	};
	if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(after), { flag: "wx", mode: 0o600 });
	console.log(JSON.stringify(report, null, 2));
} finally {
	fs.rmSync(temp, { recursive: true, force: true });
}
