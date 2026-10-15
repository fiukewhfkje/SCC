// Offline collector comparison. Provider requests are mocked; no production writes.
// --baseline /absolute/path/to/old/src/collectors/home-google.ts
// Optional --live-inputs /private/captured-layouts.json (never prints source text).
import assert from "node:assert/strict";
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { collectHomeGoogle } from "../src/collectors/home-google.ts";
import {
	fixtureInput,
	csaDocument,
	physicsSheets,
	FILE_ID,
} from "../tests/fixtures/quarter-transition.ts";

const option = (name) => {
	const i = process.argv.indexOf(name);
	return i < 0 ? null : process.argv[i + 1];
};
const baselinePath = option("--baseline");
if (!baselinePath) throw Error("--baseline collector module is required");
const baseline = (await import(pathToFileURL(baselinePath).href)).collectHomeGoogle;
const fixtures = { Physics: { sheets: physicsSheets() }, CSA: { document: csaDocument() } };
if (option("--live-inputs")) {
	const live = JSON.parse(fs.readFileSync(option("--live-inputs"), "utf8"));
	fixtures.CSA = { document: { ...live.docs["AP Computer Science A"], documentId: FILE_ID } };
	fixtures.Biology = { document: { ...live.docs["AP Biology"], documentId: FILE_ID } };
	const snapshot = live.snapshots
		.map((row) => JSON.parse(row.result_json))
		.find((result) => result.source.source_type === "SHEET");
	fixtures.Physics = {
		sheets: snapshot.items
			.filter((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS")
			.map((item) => {
				const values = [];
				for (const line of item.content.text.split("\n")) {
					const match = /^Row (\d+): (.*)$/.exec(line);
					if (match)
						values[Number(match[1]) - 1] = JSON.parse(
							match[2].replace(/(?: \[parsed date:[^\]]+\])+$/, ""),
						);
				}
				return {
					title: item.content.text.match(/^Observed table (.*?) \(/)[1],
					values: Array.from(values, (row) => row ?? []),
				};
			}),
	};
}
const summary = (samples) => {
	const sorted = [...samples].sort((a, b) => a - b);
	return {
		median_ms: +sorted[Math.floor(sorted.length / 2)].toFixed(3),
		p95_ms: +sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(3),
	};
};
const report = { samples_per_version: 31, provider_network: "MOCKED", courses: {} };
for (const [course, fixture] of Object.entries(fixtures)) {
	const { input, requests } = await fixtureInput(fixture);
	const samples = { baseline: [], candidate: [] };
	const results = {};
	const requestCounts = {};
	for (let n = -4; n < 31; n++) {
		// Alternate order and exclude four warm-up pairs.
		for (const name of n % 2 ? ["baseline", "candidate"] : ["candidate", "baseline"]) {
			requests.length = 0;
			const start = performance.now();
			const result = await (name === "baseline" ? baseline : collectHomeGoogle)(input);
			const duration = performance.now() - start;
			assert.equal(result.complete, true);
			if (n >= 0) samples[name].push(duration);
			results[name] = result;
			requestCounts[name] = requests.length;
		}
	}
	const datedProjection = (result) =>
		result.items
			.filter((item) => item.content.date)
			.map((item) => ({
				id: item.item_id,
				content: item.content,
				source_order: item.source_order,
			}));
	assert.deepEqual(datedProjection(results.candidate), datedProjection(results.baseline));
	assert.equal(requestCounts.candidate, requestCounts.baseline);
	if (course !== "CSA")
		assert.equal(results.candidate.semantic_fingerprint, results.baseline.semantic_fingerprint);
	report.courses[course] = {
		baseline: summary(samples.baseline),
		candidate: summary(samples.candidate),
		request_counts: requestCounts,
		normalized_bytes: Object.fromEntries(
			Object.entries(results).map(([name, result]) => [
				name,
				Buffer.byteLength(JSON.stringify(result.items)),
			]),
		),
		dated_rows: datedProjection(results.candidate).length,
		dated_ids_text_structure_order_unchanged: true,
		fingerprint_unchanged:
			results.candidate.semantic_fingerprint === results.baseline.semantic_fingerprint,
	};
}
console.log(JSON.stringify(report, null, 2));
