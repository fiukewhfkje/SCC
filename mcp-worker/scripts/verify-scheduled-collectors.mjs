import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const SLOT_MS = 600_000;

function activeSources(diagnostic) {
	const sources = new Map();
	for (const provider of ["home_google", "school_google_bridge", "schoology", "blackboard_ics"])
		if (!diagnostic.collectors?.[provider]?.enabled)
			throw new Error(`Required collector is absent or disabled: ${provider}`);
	for (const [provider, collector] of Object.entries(diagnostic.collectors ?? {})) {
		if (!collector.enabled) continue;
		if (!collector.configured || !collector.sources?.length)
			throw new Error(`Enabled collector has no configured sources: ${provider}`);
		for (const source of collector.sources) {
			if (source.enabled === false) continue;
			sources.set(`${provider}/${source.source_id}`, source);
		}
	}
	if (!sources.size) throw new Error("No active collector sources in detailed diagnostic");
	return sources;
}

export function scheduledCollectionGate({ since, version, commit, cycles = 2 }) {
	const sinceMs = Date.parse(since);
	if (!Number.isFinite(sinceMs) || !Number.isInteger(cycles) || cycles < 2)
		throw new Error("A valid start time and at least two cycles are required");
	const observations = new Map();
	return (diagnostic) => {
		if (diagnostic.deployment?.worker_version_id !== version)
			throw new Error("Scheduled gate worker version mismatch");
		if (diagnostic.deployment?.worker_git_commit !== commit)
			throw new Error("Scheduled gate build commit mismatch");
		const sources = activeSources(diagnostic);
		for (const key of observations.keys()) {
			if (!sources.has(key)) throw new Error(`Collector source disappeared: ${key}`);
		}
		const progress = [];
		for (const [key, source] of sources) {
			const slots = observations.get(key) ?? [];
			const success = Date.parse(source.last_success_at);
			const attempt = Date.parse(source.last_attempt_at);
			const healthy = source.status === "HEALTHY" && source.stale === false;
			if (healthy && success > sinceMs && attempt <= success) {
				const slot = Math.floor(success / SLOT_MS);
				const previous = slots.at(-1);
				if (previous === undefined || slot > previous) {
					if (previous !== undefined && slot !== previous + 1) slots.length = 0;
					slots.push(slot);
					if (slots.length > cycles) slots.shift();
				}
			}
			observations.set(key, slots);
			progress.push({ source: key, cycles: slots.length, healthy });
		}
		return {
			status:
				diagnostic.overall?.status === "HEALTHY" &&
				diagnostic.integrity?.ok === true &&
				progress.every((source) => source.healthy && source.cycles >= cycles)
					? "PASS"
					: "WAITING",
			since,
			version,
			required_cycles: cycles,
			progress,
		};
	};
}

async function main() {
	const option = (name, fallback) => {
		const index = process.argv.indexOf(name);
		return index < 0 ? fallback : process.argv[index + 1];
	};
	const since = option("--since", new Date().toISOString());
	const version = option("--expected-version");
	const commit = option("--expected-commit");
	if (!version || !/^[a-f0-9]{40}$/.test(commit ?? ""))
		throw new Error("Supply --expected-version and --expected-commit");
	const timeoutMinutes = Number(option("--timeout-minutes", "25"));
	if (!Number.isFinite(timeoutMinutes) || timeoutMinutes <= 0) throw new Error("Invalid timeout");
	const evaluate = scheduledCollectionGate({ since, version, commit });
	const require = createRequire(import.meta.url);
	const { accessToken, createMcpClient, contextFromToolResult } = require("../../benchmark");
	const endpoint = "https://scc-mcp.example.workers.dev/mcp";
	const client = createMcpClient(endpoint, await accessToken(endpoint));
	await client.initialize();
	const deadline = Date.now() + timeoutMinutes * 60_000;
	let previous;
	do {
		const result = await client.callTool("diagnose_system", { view: "detailed" });
		if (result.isError) throw new Error("Scheduled gate diagnostic failed");
		const report = evaluate(contextFromToolResult(result));
		const serialized = JSON.stringify(report);
		if (serialized !== previous) console.log(serialized);
		if (report.status === "PASS") return;
		previous = serialized;
		await delay(Math.min(30_000, Math.max(0, deadline - Date.now())));
	} while (Date.now() < deadline);
	throw new Error("Scheduled collectors did not complete two fresh consecutive cycles");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	main().catch((error) => {
		console.error(error.message);
		process.exitCode = 1;
	});
