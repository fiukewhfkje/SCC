// Bounded reviewed identities only; default dry-run. No fuzzy discovery or SQL writes.
import fs from "node:fs";
import { createRequire } from "node:module";
const { accessToken, createMcpClient, contextFromToolResult } = createRequire(import.meta.url)(
	"../../benchmark",
);
const manifest = JSON.parse(
	fs.readFileSync(new URL("./planning-repair-20260927.json", import.meta.url), "utf8"),
);
const endpoint = "https://scc-mcp.example.workers.dev/mcp";
const client = createMcpClient(endpoint, await accessToken(endpoint));
await client.initialize();
const call = async (name, args) => {
	const r = await client.callTool(name, args);
	if (r.isError) throw Error(name + " rejected");
	return contextFromToolResult(r);
};
const detail = await call("get_context", { view: "detailed", include_history: true });
const providers = detail.schoology.courses.flatMap((c) => c.assignments);
const aliases = detail.completion_aliases;
const root = (k) => aliases.find((a) => a.alias_key === k)?.item_key ?? k;
const plan = manifest.map((m, i) => {
	const source = detail.manual_done.find((r) => r.item_key === m.source_item_key);
	const provider = providers.find((r) => r.item_key === m.provider_item_key);
	if (
		!source?.done ||
		source.title !== m.source_title ||
		!provider ||
		provider.title !== m.provider_title ||
		provider.manual_completion_state === "NOT_DONE"
	)
		throw Error("Review precondition failed for entry " + i);
	return {
		...m,
		already_linked: root(m.source_item_key) === root(m.provider_item_key),
		mutation_id: `planning_repair_20260927_${i}`,
	};
});
console.log(
	JSON.stringify({ mode: process.argv.includes("--apply") ? "APPLY" : "DRY_RUN", plan }, null, 2),
);
if (process.argv.includes("--apply"))
	for (const m of plan) {
		if (m.already_linked) continue;
		const result = await call("link_equivalence", {
			mutation_id: m.mutation_id,
			members: [{ item_key: m.source_item_key }, { item_key: m.provider_item_key }],
		});
		console.log(JSON.stringify({ mutation_id: m.mutation_id, result }));
	}
