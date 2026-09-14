// Compare full local planning pipelines against one immutable Git baseline.
// Reads an existing private snapshot; prints only sizes/counts/timings.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
const baseline = process.argv[3];
if (!baseline) throw Error("Supply snapshot path and baseline Git commit");
const snapshot = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const db = new DatabaseSync(":memory:");
for (const item of snapshot.schema.filter((s) => s.type === "table")) db.exec(item.sql);
for (const [table, items] of Object.entries(snapshot)) {
	if (table === "schema" || !items.length) continue;
	const fields = Object.keys(items[0]);
	const statement = db.prepare(
		`INSERT INTO "${table}" (${fields.map((f) => `"${f}"`).join(",")}) VALUES (${fields.map(() => "?").join(",")})`,
	);
	for (const row of items) statement.run(...fields.map((f) => row[f]));
}
for (const item of snapshot.schema.filter((s) => s.type === "index")) db.exec(item.sql);
const sql = {
	exec(query, ...bindings) {
		const rows = db.prepare(query).all(...bindings);
		return { toArray: () => rows, rowsRead: rows.length, rowsWritten: 0 };
	},
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scc-functional-baseline-"));
try {
	const archive = spawnSync("git", ["archive", baseline, "mcp-worker/src"], {
		cwd: path.resolve(import.meta.dirname, "../.."),
		maxBuffer: 20 * 1024 * 1024,
	});
	if (
		archive.status !== 0 ||
		spawnSync("tar", ["-x", "-C", tmp], { input: archive.stdout }).status !== 0
	)
		throw Error("Cannot unpack baseline");
	const report = {
		baseline,
		environment:
			"In-memory Node SQLite; 15 measured repetitions, excludes provider/network/model time",
		ranges: {},
	};
	const median = (a) => a.sort((x, y) => x - y)[Math.floor(a.length / 2)];
	for (const [name, from, to] of [
		["default", "2026-09-06", "2026-09-20"],
		["narrow", "2026-09-09", "2026-09-13"],
		["calc", "2026-09-09", "2026-09-10"],
	]) {
		const result = {};
		for (const [version, root] of [
			["before", path.join(tmp, "mcp-worker/src")],
			["after", path.resolve(import.meta.dirname, "../src")],
		]) {
			const { buildSqliteGoogleContext } = await import(
				pathToFileURL(path.join(root, "phase4-shadow.ts"))
			);
			const { planningContext } = await import(
				pathToFileURL(path.join(root, "planning-context.ts"))
			);
			const { buildPlanningResponse } = await import(
				pathToFileURL(path.join(root, "planning-selection.ts"))
			);
			const times = [];
			let bytes;
			for (let n = 0; n < 16; n++) {
				const start = performance.now();
				const built = buildSqliteGoogleContext(
					sql,
					from,
					to,
					"2026-09-13",
					new Date("2026-09-14T03:21:00Z"),
				);
				const detail = await planningContext({
					...built.context,
					target: { today: "2026-09-13", requested_range: { from, to } },
				});
				const payload = buildPlanningResponse(detail);
				bytes = Buffer.byteLength(JSON.stringify(payload));
				if (n) times.push(performance.now() - start);
			}
			result[version] = { bytes, median_ms: median(times) };
		}
		report.ranges[name] = result;
	}
	console.log(JSON.stringify(report, null, 2));
} finally {
	db.close();
	fs.rmSync(tmp, { recursive: true, force: true });
}
