// Deterministic local CPU microbenchmarks across MCP schema/server startup,
// planning projection/compaction, course-plan preview, and Google structure parsing.
import { DatabaseSync } from "node:sqlite";
import { createServer } from "../src/index.ts";
import { agentOpenApi } from "../src/agent-bridge.ts";
import { contextInstructions } from "../src/context-instructions.ts";
import { planningCalendarDate, planningContext } from "../src/planning-context.ts";
import { buildPlanningResponse } from "../src/planning-selection.ts";
import { applySccMigrations } from "../src/scc-sqlite.ts";
import { CoursePlanImporter } from "../src/course-plan-import.ts";
import { classifyGoogleStructure } from "../src/collectors/google-structure.ts";

function summarize(samples) {
	const sorted = [...samples].sort((a, b) => a - b);
	return {
		p50_ms: Number(sorted[Math.floor(sorted.length / 2)].toFixed(3)),
		p95_ms: Number(sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)].toFixed(3)),
	};
}

function bench(warmup, iterations, fn) {
	for (let i = 0; i < warmup; i++) fn(i);
	const samples = [];
	for (let i = 0; i < iterations; i++) {
		const start = performance.now();
		fn(i);
		samples.push(performance.now() - start);
	}
	return summarize(samples);
}

async function benchAsync(warmup, iterations, fn) {
	for (let i = 0; i < warmup; i++) await fn(i);
	const samples = [];
	for (let i = 0; i < iterations; i++) {
		const start = performance.now();
		await fn(i);
		samples.push(performance.now() - start);
	}
	return summarize(samples);
}

// 1 & 2. createServer & agentOpenApi
const principal = { sub: "audit-bench", scope: "scc:read scc:write" };
const createServerStats = bench(5, 50, () => {
	createServer({}, principal);
});

const serverForOpenApi = createServer({}, principal);
const instructions = contextInstructions();
const openApiStats = bench(5, 50, () => {
	JSON.stringify(agentOpenApi("https://example.invalid", instructions, serverForOpenApi));
});

// 3. planningCalendarDate (5,000 explicit timestamps)
const timestamps = Array.from({ length: 5000 }, (_, i) => {
	const day = String((i % 28) + 1).padStart(2, "0");
	const hour = String(i % 24).padStart(2, "0");
	return `2026-10-${day}T${hour}:30:00.000Z`;
});
const calendarDateStats = bench(2, 5, () => {
	for (const ts of timestamps) planningCalendarDate(ts);
});

// 4. planning_pipeline (100 assignments, 100 events, 100 college works, 20 teacher rows, 10 documents)
const planningRawFixture = {
	target: {
		today: "2026-10-05",
		requested_range: { from: "2026-10-04", to: "2026-10-18" },
	},
	configured_courses: Array.from({ length: 6 }, (_, c) => ({
		course_id: `schoology:${c}`,
		section_id: `sec_${c}`,
		course_name: `School Course ${c}`,
		source_policy: "ENABLED",
	})),
	source_context: Array.from({ length: 20 }, (_, i) => ({
		source_ref: `SCCSRC2|HOME|sec_${i % 6}|2026-10-${String((i % 10) + 4).padStart(2, "0")}`,
		source_id: `src_doc_${i % 6}`,
		section_id: `sec_${i % 6}`,
		course_name: `School Course ${i % 6}`,
		date: `2026-10-${String((i % 10) + 4).padStart(2, "0")}`,
		text: `Read section ${i}; Complete worksheet ${i}`,
		structure: {},
		source_authority: "CURRENT",
	})),
	historical_source_context: [],
	source_document_context: Array.from({ length: 10 }, (_, i) => ({
		source_document_context_id: `sdc_${i}`,
		source_id: `src_doc_${i % 6}`,
		section_id: `sec_${i % 6}`,
		course_name: `School Course ${i % 6}`,
		context_scope: "SOURCE",
		source_title: `Syllabus ${i}`,
		text: Array.from(
			{ length: 20 },
			(_, line) => `2026-10-${String((line % 14) + 5).padStart(2, "0")} Complete task ${line}`,
		).join("\n"),
		source_authority: "CURRENT",
	})),
	source_health: [],
	manual_done: [],
	manual_tasks: [],
	todos: [],
	school_work: Array.from({ length: 100 }, (_, i) => ({
		work_id: `sw_${i}`,
		course_id: `schoology:${i % 6}`,
		section_id: `sec_${i % 6}`,
		course_name: `School Course ${i % 6}`,
		title: `School Assignment ${i}`,
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_at: `2026-10-${String((i % 14) + 5).padStart(2, "0")}T23:59:00Z`,
		provider_keys: [`schoology:assignment:sec_${i % 6}:a_${i}`],
		provider_assignments: [{ item_key: `schoology:assignment:sec_${i % 6}:a_${i}` }],
	})),
	schoology: {
		courses: Array.from({ length: 6 }, (_, c) => ({
			section_id: `sec_${c}`,
			course_name: `School Course ${c}`,
			assignments: Array.from({ length: 17 }, (_, j) => {
				const idx = c * 17 + j;
				if (idx >= 100) return null;
				return {
					item_key: `schoology:assignment:sec_${c}:a_${idx}`,
					assignment_id: `a_${idx}`,
					title: `School Assignment ${idx}`,
					due: `2026-10-${String((idx % 14) + 5).padStart(2, "0")}T23:59:00Z`,
					requirement: "REQUIRED",
				};
			}).filter(Boolean),
			events: Array.from({ length: 17 }, (_, j) => {
				const idx = c * 17 + j;
				if (idx >= 100) return null;
				return {
					item_key: `schoology:event:sec_${c}:ev_${idx}`,
					event_id: `ev_${idx}`,
					assignment_id: idx % 2 === 0 ? `a_${idx}` : undefined,
					title: `Event ${idx}`,
					start: `2026-10-${String((idx % 14) + 5).padStart(2, "0")}T12:00:00Z`,
				};
			}).filter(Boolean),
		})),
	},
	college: {
		courses: [
			{ course_id: "col_0", course_name: "College Psych", lms: "BLACKBOARD" },
			{ course_id: "col_1", course_name: "College Stats", lms: "BLACKBOARD" },
		],
		work_items: Array.from({ length: 100 }, (_, i) => ({
			work_id: `cw_${i}`,
			course_id: `col_${i % 2}`,
			course_name: i % 2 === 0 ? "College Psych" : "College Stats",
			title: `College Module ${i}`,
			work_type: "ASSIGNMENT",
			requirement: "REQUIRED",
			due_mode: "DUE",
			due_at: `2026-10-${String((i % 14) + 5).padStart(2, "0")}T23:59:00Z`,
			record_state: "ACTIVE",
			completion_state: "NOT_DONE",
			actionability: "ACTIONABLE",
			source_evidence: [
				{
					evidence_id: `cev_${i}`,
					source_id: `bb_src_${i % 2}`,
					source_type: "BLACKBOARD_ICS",
					observed_title: `College Module ${i}`,
					observed_due_at: `2026-10-${String((i % 14) + 5).padStart(2, "0")}T23:59:00Z`,
					source_anchor: `VEVENT:mod_${i}`,
				},
			],
		})),
		unresolved_reconciliation: [],
	},
	assessment_questions: Array.from({ length: 20 }, (_, i) => ({
		work_id: `sw_${i}`,
		date: "2026-10-05",
		state: i < 5 ? "UNRESOLVED" : "RESOLVED",
		prompt_eligible: i === 0,
	})),
};

const planningNow = new Date("2026-10-05T12:00:00Z");
const planningPipelineStats = await benchAsync(3, 20, async () => {
	const detailed = await planningContext(planningRawFixture, false, planningNow);
	buildPlanningResponse(detailed);
});

// 5. course_plan_preview (1,000 existing works/evidence, 1,000 proposal items)
const db = new DatabaseSync(":memory:");
const sqliteAdapter = {
	sql: {
		exec(query, ...bindings) {
			const stmt = db.prepare(query);
			const columns = stmt.columns().map((c) => c.name);
			let rows = [];
			let written = 0;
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
		db.exec("SAVEPOINT bench_cp");
		try {
			const result = fn();
			db.exec("RELEASE bench_cp");
			return result;
		} catch (error) {
			db.exec("ROLLBACK TO bench_cp");
			db.exec("RELEASE bench_cp");
			throw error;
		}
	},
};
applySccMigrations(sqliteAdapter);
const stamp = "2026-10-05T12:00:00.000Z";
sqliteAdapter.sql.exec(
	`INSERT INTO courses(course_id,institution,course_code,course_name,term,lms,timezone,active,created_at,updated_at)
	 VALUES('col_bench','COLLEGE','PSY 1100','Psychology','AU26','BLACKBOARD','America/New_York',1,?,?)`,
	stamp,
	stamp,
);
sqliteAdapter.sql.exec(
	`INSERT INTO sources(source_id,course_id,source_type,source_title,owner,active,created_at,updated_at)
	 VALUES('src_bb_bench','col_bench','BLACKBOARD_ICS','BB','COLLEGE',1,?,?)`,
	stamp,
	stamp,
);
for (let i = 0; i < 1000; i++) {
	const due = `2026-11-${String((i % 28) + 1).padStart(2, "0")}T23:59:00.000-05:00`;
	sqliteAdapter.sql.exec(
		`INSERT INTO work_items(work_id,course_id,title,work_type,requirement,due_mode,due_at,canonical_status,primary_source_id,created_at,updated_at)
		 VALUES(?,?,?,'ASSIGNMENT','REQUIRED','DUE',?,'ACTIVE','src_bb_bench',?,?)`,
		`cp_w_${i}`,
		"col_bench",
		`Syllabus Unit ${i}`,
		due,
		stamp,
		stamp,
	);
	sqliteAdapter.sql.exec(
		`INSERT INTO work_evidence(evidence_id,work_id,course_id,source_id,source_item_id,observed_title,observed_due_at,observed_at,active)
		 VALUES(?,?,?,?,?,?,?, ?,1)`,
		`cp_e_${i}`,
		`cp_w_${i}`,
		"col_bench",
		"src_bb_bench",
		`bb:cp:${i}`,
		`Syllabus Unit ${i}`,
		due,
		stamp,
	);
}
const importer = new CoursePlanImporter(sqliteAdapter);
const coursePlanProposal = {
	course: {
		course_id: "col_bench",
		institution: "COLLEGE",
		course_code: "PSY 1100",
		course_name: "Psychology",
		term: "AU26",
		lms: "BLACKBOARD",
		timezone: "America/New_York",
	},
	source: {
		logical_source_key: "bench-syllabus",
		source_type: "COURSE_PLAN_PDF",
		source_title: "Bench Course Plan",
		version: "2026-10",
		revision: "1",
		source_locator: "bench.pdf",
	},
	items: Array.from({ length: 1000 }, (_, i) => ({
		source_item_key: `unit-${i}`,
		title: `Syllabus Module Unmatched ${i}`,
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_at: `2026-12-${String((i % 28) + 1).padStart(2, "0")}T23:59:00.000-05:00`,
		source_anchor: `p.${(i % 10) + 1}`,
		provenance_text: `Module ${i} due`,
	})),
};
const coursePlanPreviewStats = await benchAsync(1, 3, async () => {
	await importer.preview(coursePlanProposal, stamp);
});
db.close();

// 6. google_structure_2000_rows
const googleRows = Array.from({ length: 2000 }, (_, rowIndex) => ({
	tableId: "0",
	rowIndex,
	sourceOrder: [0, rowIndex],
	cells: [
		`2026-10-${String((rowIndex % 28) + 1).padStart(2, "0")}`,
		`Task ${rowIndex}`,
	],
}));
const googleStructureStats = bench(2, 10, () => {
	classifyGoogleStructure(googleRows, "bench_doc", stamp);
});

const output = {
	create_server: createServerStats,
	agent_openapi: openApiStats,
	planning_calendar_date_5000: calendarDateStats,
	planning_pipeline: planningPipelineStats,
	course_plan_preview_1000: coursePlanPreviewStats,
	google_structure_2000_rows: googleStructureStats,
};
console.log("AUDIT_CPU_BENCHMARK_JSON " + JSON.stringify(output));
