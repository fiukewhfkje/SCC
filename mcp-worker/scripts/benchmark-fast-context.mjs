// Offline, read-only comparison against a securely captured MCP detailed response.
// Usage: node --experimental-strip-types scripts/benchmark-fast-context.mjs /private/response.json
import fs from "node:fs";
import { fastPlanningContext } from "../src/fast-context.ts";
import { outputSchemas } from "../src/mcp-contract.ts";
const result = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const envelope = result.structuredContent;
if (!envelope?.data?.source_context) throw new Error("Expected a detailed get_context response");
const fast = fastPlanningContext(envelope.data);
const projected = { ...result, structuredContent: { ...envelope, data: fast } };
outputSchemas.get_context.parse(projected.structuredContent);
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const sections = (value) =>
	Object.fromEntries(Object.entries(value).map(([key, item]) => [key, bytes(item)]));
const serialization = (value) => {
	const elapsed = [];
	for (let n = 0; n < 20; n++) {
		const start = performance.now();
		JSON.stringify(value);
		elapsed.push(performance.now() - start);
	}
	return elapsed.sort((a, b) => a - b)[10];
};
console.log(
	JSON.stringify(
		{
			baseline_bytes: bytes(result),
			fast_bytes: bytes(projected),
			removed_bytes: bytes(result) - bytes(projected),
			approximate_tokens_bytes_divided_by_four: {
				before: Math.ceil(bytes(result) / 4),
				after: Math.ceil(bytes(projected) / 4),
			},
			baseline_sections: sections(envelope.data),
			fast_sections: sections(fast),
			planning_sections: sections(fast.planning_evidence),
			local_serialization_median_ms: {
				before: serialization(result),
				after: serialization(projected),
			},
			counts: Object.fromEntries(
				Object.entries(fast.planning_evidence)
					.filter(([, value]) => Array.isArray(value))
					.map(([key, value]) => [key, value.length]),
			),
			schema_valid: true,
		},
		null,
		2,
	),
);
