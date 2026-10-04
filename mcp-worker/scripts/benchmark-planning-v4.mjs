// Production-safe: operates only on generated fixtures, with no credentials or network.
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const root = resolve(process.argv[2] ?? new URL("..", import.meta.url).pathname);
const { SccRepository, applySccMigrations } = await import(
	pathToFileURL(`${root}/src/scc-sqlite.ts`)
);
const { planningContext } = await import(pathToFileURL(`${root}/src/planning-context.ts`));
const { buildPlanningResponse } = await import(pathToFileURL(`${root}/src/planning-selection.ts`));
const db = new DatabaseSync(":memory:");
// A small adapter for running the production repository on Node SQLite. Cursor
// row counts measure returned rows here, not Cloudflare billing scan counts.
const storage = {
	sql: {
		exec(query, ...bindings) {
			const stmt = db.prepare(query),
				columns = stmt.columns().map((c) => c.name);
			let rows = [],
				written = 0;
			if (columns.length) rows = stmt.all(...bindings);
			else written = Number(stmt.run(...bindings).changes);
			return {
				toArray: () => rows,
				one: () => rows[0],
				columnNames: columns,
				rowsRead: rows.length,
				rowsWritten: written,
				[Symbol.iterator]: () => rows[Symbol.iterator](),
				raw: () => rows.map((row) => columns.map((c) => row[c]))[Symbol.iterator](),
			};
		},
	},
	transactionSync(fn) {
		db.exec("SAVEPOINT benchmark");
		try {
			const result = fn();
			db.exec("RELEASE benchmark");
			return result;
		} catch (e) {
			db.exec("ROLLBACK TO benchmark");
			db.exec("RELEASE benchmark");
			throw e;
		}
	},
};
applySccMigrations(storage);
const repository = new SccRepository(storage);
const stamp = "2026-10-04T12:00:00Z";
for (let i = 0; i < 6; i++) {
	repository.insertCourse({
		course_id: `schoology:${i}`,
		course_name: `Course ${i}`,
		lms: "SCHOOLOGY",
		timezone: "America/New_York",
		active: true,
		metadata_json: JSON.stringify({ section_id: `s${i}` }),
		created_at: stamp,
		updated_at: stamp,
	});
	repository.insertSource({
		source_id: `doc${i}`,
		course_id: `schoology:${i}`,
		source_type: "HOME_GOOGLE_DOC",
		source_title: "Teacher schedule",
		owner: "HOME",
		active: true,
		created_at: stamp,
		updated_at: stamp,
	});
	repository.insertSourceContext({
		source_context_id: `row${i}`,
		source_ref: `SCCSRC2|HOME|s${i}|2026-10-05`,
		source_id: `doc${i}`,
		section_id: `s${i}`,
		course_name: `Course ${i}`,
		context_date: "2026-10-05",
		context_text: "Read chapter 5; Finish lab report",
		owner: "HOME",
		active: true,
		created_at: stamp,
		updated_at: stamp,
	});
	storage.sql.exec(
		"INSERT INTO source_document_context(source_document_context_id,source_id,section_id,course_name,context_text,structure_json,owner,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
		`full${i}`,
		`doc${i}`,
		`s${i}`,
		`Course ${i}`,
		Array.from(
			{ length: 100 },
			(_, j) =>
				`2026-${j < 50 ? "08" : "11"}-${String((j % 28) + 1).padStart(2, "0")} | Lesson ${j}. ${"Source instructions. ".repeat(10)}`,
		).join("\n") + "\n2026-10-05 Finish lab report\nBring notebook",
		JSON.stringify({ kind: "PARAGRAPHS", paragraphs: [] }),
		"HOME",
		1,
		stamp,
		stamp,
	);
	repository.insertWorkItem({
		work_id: `work${i}`,
		course_id: `schoology:${i}`,
		title: "Lab report",
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_mode: "DUE",
		due_at: "2026-10-05T16:00:00Z",
		canonical_status: "ACTIVE",
		created_at: stamp,
		updated_at: stamp,
	});
}
for (let i = 0; i < 100; i++)
	repository.setLegacyManualDone({
		item_key: `source:s${i % 6}:task:undated:done${i}`,
		done: true,
		marked_at: "2026-08-25T14:00:00Z",
		note: "",
		course_name: `Course ${i % 6}`,
		title: `Previous lesson ${i}`,
		updated_at: stamp,
	});
const stats = (values) => {
	const sorted = values.toSorted((a, b) => a - b);
	return {
		median_ms: sorted[Math.floor(sorted.length / 2)],
		p95_ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
	};
};
async function measure(fn) {
	const samples = [],
		serialization = [];
	let output;
	for (let i = 0; i < 25; i++) {
		const start = performance.now();
		output = await fn(i);
		const end = performance.now();
		JSON.stringify(output);
		serialization.push(performance.now() - end);
		if (i >= 5) samples.push(end - start);
	}
	return {
		...stats(samples),
		serialization: stats(serialization.slice(5)),
		response_bytes: Buffer.byteLength(JSON.stringify(output)),
	};
}
const results = {
	fixture:
		"6 synthetic courses, 600 old document lines + current instructions, 100 old completions; Node SQLite; 5 warmups + 20 samples; no transport",
};
for (const [name, from, to, view] of [
	["small", "2026-10-04", "2026-10-05", "planning"],
	["ordinary", "2026-09-27", "2026-10-11", "planning"],
	["detailed", "2026-09-27", "2026-10-11", "detailed"],
])
	results[name] = await measure(async () => {
		if (view === "planning" && repository.planningRead)
			return (await repository.planningRead(from, to, "2026-10-04", new Date(stamp))).context;
		const detailed = await planningContext(
			repository.phase4Context(from, to, "2026-10-04", new Date(stamp)).context,
			false,
			new Date(stamp),
		);
		return view === "planning" ? buildPlanningResponse(detailed) : detailed;
	});
for (const [name, operation, input] of [
	[
		"status",
		"set_work_status",
		(i) => ({ work_id: "work0", status: i % 2 ? "DONE" : "NOT_DONE" }),
	],
	[
		"source_note",
		"set_manual_note",
		(i) => ({
			source_ref: "SCCSRC2|HOME|s0|2026-10-05",
			note: i % 2 ? "Fixture annotation" : null,
		}),
	],
	[
		"work_note",
		"set_manual_note",
		(i) => ({ work_id: "work0", note: i % 2 ? "Fixture work annotation" : null }),
	],
	[
		"assessment",
		"set_assessment_classification",
		(i) => ({
			work_id: "work0",
			classification: i % 2 ? "ASSESSMENT" : "NOT_ASSESSMENT",
			assessment_date: "2026-10-05",
		}),
	],
]) {
	try {
		results[name] = await measure((i) =>
			repository.mutateManual(
				{
					mutation_id: `benchmark_v4_${name}_${i}`,
					operation,
					input: input(i),
					updated_by: "BENCHMARK",
				},
				() => stamp,
			),
		);
	} catch (error) {
		results[name] = { supported: false, reason: String(error.message) };
	}
}
// Include canonical schema validation, repository writes, response building and
// the SDK's in-memory MCP transport. This is not an HTTP latency benchmark.
const { createServer } = await import(pathToFileURL(`${root}/src/index.ts`));
const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
let transactionMs = 0;
const fixtureEnv = {
	SCC_SQLITE: {
		getByName: () => ({
			fetch: async (_url, init) => {
				const body = JSON.parse(init.body);
				const start = performance.now();
				const result = repository.mutateManual(body, () => stamp);
				transactionMs = performance.now() - start;
				return Response.json({ ok: true, result });
			},
		}),
	},
};
const server = createServer(fixtureEnv, { sub: "BENCHMARK", scope: "scc:read scc:write" });
const client = new Client({ name: "fixture-performance", version: "4" });
const [a, b] = InMemoryTransport.createLinkedPair();
await server.connect(a);
await client.connect(b);
const originalLog = console.log;
console.log = () => {};
results.mcp_writes = {};
try {
	for (const [name, operation, input] of [
		[
			"status",
			"set_work_status",
			(i) => ({ work_id: "work0", status: i % 2 ? "DONE" : "NOT_DONE" }),
		],
		[
			"work_note",
			"set_manual_note",
			(i) => ({ work_id: "work0", note: i % 2 ? "Fixture annotation" : null }),
		],
		[
			"assessment",
			"set_assessment_classification",
			(i) => ({
				work_id: "work0",
				classification: i % 2 ? "ASSESSMENT" : "NOT_ASSESSMENT",
				assessment_date: "2026-10-05",
			}),
		],
	]) {
		const validation = [],
			transaction = [],
			serverTimes = [],
			serialization = [];
		try {
			const measurement = await measure(async (i) => {
				const result = await client.callTool({
					name: operation,
					arguments: {
						...input(i),
						mutation_id: `mcp_fixture_${name}_${i}`,
						user_authorization: {
							confirmed: true,
							request: "Measure synthetic fixture writes",
						},
					},
				});
				if (result.isError)
					throw Error(result.content?.[0]?.text || "Fixture write failed");
				if (i >= 5) {
					transaction.push(transactionMs);
					const timings = result._meta?.performance;
					if (timings) {
						validation.push(timings.validation_ms);
						serverTimes.push(timings.total_server_ms);
						serialization.push(timings.serialization_ms);
					}
				}
				return result.structuredContent;
			});
			results.mcp_writes[name] = {
				...measurement,
				transaction: stats(transaction),
				...(validation.length
					? {
							validation: stats(validation),
							server: stats(serverTimes),
							response_serialization: stats(serialization),
						}
					: { server_instrumentation: "not available in v3" }),
			};
		} catch (error) {
			results.mcp_writes[name] = { supported: false, reason: error.message };
		}
	}
} finally {
	console.log = originalLog;
	await client.close();
	await server.close();
}
db.close();
console.log(JSON.stringify(results, null, 2));
