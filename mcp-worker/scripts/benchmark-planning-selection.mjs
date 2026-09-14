// Read-only local replay of a private canonical snapshot. Never prints source text or URLs.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { buildSqliteGoogleContext } from "../src/phase4-shadow.ts";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { compactPlanningPayload, expandPlanningPayload } from "../src/planning-payload.ts";
import { selectPlanningInput } from "../src/planning-selection.ts";
const snapshot = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const baseline = process.argv[3] ?? "3c63465c3788de7ebadb520dfc57201ad7de0473";
const db = new DatabaseSync(":memory:");
for (const s of snapshot.schema.filter((s) => s.type === "table")) db.exec(s.sql);
for (const [table, items] of Object.entries(snapshot)) {
	if (table === "schema" || !items.length) continue;
	const fields = Object.keys(items[0]);
	const sql = db.prepare(
		`INSERT INTO "${table}" (${fields.map((f) => `"${f}"`).join(",")}) VALUES (${fields.map(() => "?").join(",")})`,
	);
	for (const row of items) sql.run(...fields.map((f) => row[f]));
}
for (const s of snapshot.schema.filter((s) => s.type === "index")) db.exec(s.sql);
let queryMs = 0;
const sql = {
	exec(query, ...args) {
		const start = performance.now();
		const out = db.prepare(query).all(...args);
		queryMs += performance.now() - start;
		return { toArray: () => out, rowsRead: out.length, rowsWritten: 0 };
	},
};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "scc-planning-baseline-"));
const archive = spawnSync("git", ["archive", baseline, "mcp-worker/src"], {
	cwd: path.resolve(import.meta.dirname, "../.."),
	maxBuffer: 20 * 1024 * 1024,
});
if (archive.status !== 0) throw Error("baseline archive failed");
const unpack = spawnSync("tar", ["-x", "-C", tmp], { input: archive.stdout });
if (unpack.status !== 0) throw Error("unpack failed");
const old = await import(pathToFileURL(path.join(tmp, "mcp-worker/src/phase4-shadow.ts")));
const byte = (v) => Buffer.byteLength(JSON.stringify(v));
const median = (a) => a.sort((a, b) => a - b)[Math.floor(a.length / 2)];
const count = (p) => {
	const d = expandPlanningPayload(p),
		c = d.planning_evidence.courses;
	return {
		courses: c.length,
		school_work: c.reduce((n, c) => n + (c.school_work?.length ?? 0), 0),
		assignments: c.reduce((n, c) => n + (c.assignments?.length ?? 0), 0),
		events: c.reduce((n, c) => n + (c.events?.length ?? 0), 0),
		teacher_rows: c.reduce(
			(n, c) => n + (c.teacher_sources ?? []).reduce((n, s) => n + (s.rows?.length ?? 0), 0),
			0,
		),
		completed_reference: c.reduce((n, c) => n + (c.completed_reference?.length ?? 0), 0),
		college_work: c.reduce((n, c) => n + (c.college_work?.length ?? 0), 0),
		college_evidence: c.reduce(
			(n, c) =>
				n +
				(c.college_work ?? []).reduce((n, w) => n + (w.source_evidence?.length ?? 0), 0),
			0,
		),
		todos: d.planning_evidence.general_todos.length,
	};
};
const ranges = {
	default: ["2026-09-06", "2026-09-20"],
	narrow: ["2026-09-09", "2026-09-13"],
	calc: ["2026-09-09", "2026-09-10"],
};
const report = {
	baseline,
	environment:
		"Node SQLite in-memory replay; excludes MCP/network/ChatGPT, timings are local medians",
	ranges: {},
};
try {
	for (const [name, [from, to]] of Object.entries(ranges)) {
		const results = {};
		for (const [version, builder] of [
			["before", old.buildSqliteGoogleContext],
			["after", buildSqliteGoogleContext],
		]) {
			const samples = [];
			let payload, detail;
			for (let n = 0; n < 16; n++) {
				queryMs = 0;
				const start = performance.now();
				const built = builder(
					sql,
					from,
					to,
					"2026-09-13",
					new Date("2026-09-14T03:21:00Z"),
				);
				const backendEnd = performance.now();
				const normalized = {
					...built.context,
					target: { today: "2026-09-13", requested_range: { from, to } },
				};
				detail = await planningContext(normalized, true);
				const normalizedEnd = performance.now();
				const selection =
					version === "after" ? selectPlanningInput(detail) : { input: detail };
				const selectedEnd = performance.now();
				const flat = fastPlanningContext(selection.input);
				const responseEnd = performance.now();
				payload =
					version === "after"
						? { ...compactPlanningPayload(flat), planning_selection: selection.summary }
						: compactPlanningPayload(flat);
				const factoredEnd = performance.now();
				JSON.stringify(payload);
				const serializedEnd = performance.now();
				if (n > 0)
					samples.push({
						total_local_ms: serializedEnd - start,
						sqlite_query_ms: queryMs,
						sqlite_assembly_ms: backendEnd - start - queryMs,
						planning_normalization_ms: normalizedEnd - backendEnd,
						selection_ms: selectedEnd - normalizedEnd,
						response_building_ms: responseEnd - selectedEnd,
						evidence_factoring_ms: factoredEnd - responseEnd,
						json_serialization_ms: serializedEnd - factoredEnd,
					});
			}
			const expanded = expandPlanningPayload(payload);
			const calc = expanded.planning_evidence.courses.find(
				(c) => c.course_name === "AP Calculus BC",
			);
			const exact = (calc?.teacher_sources ?? [])
				.flatMap((s) => s.rows ?? [])
				.filter((r) => JSON.stringify(r).includes("11-53 odd"));
			results[version] = {
				bytes: byte(payload),
				unfactored_bytes: byte(
					fastPlanningContext(
						version === "after" ? selectPlanningInput(detail).input : detail,
					),
				),
				approx_tokens_bytes_div4: Math.ceil(byte(payload) / 4),
				counts: count(payload),
				timing_ms: Object.fromEntries(
					Object.keys(samples[0]).map((k) => [k, median(samples.map((s) => s[k]))]),
				),
				calc_bytes: byte(calc ?? {}),
				exact_homework_rows_bytes: byte(exact),
				calc_homework_present: exact.length > 0,
				detailed_bytes: byte(detail),
			};
		}
		report.ranges[name] = results;
	}
	console.log(JSON.stringify(report, null, 2));
} finally {
	db.close();
	fs.rmSync(tmp, { recursive: true, force: true });
}
