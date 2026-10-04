import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";

it("an old active teacher row due today survives SQLite through compact planning", async () => {
	const stub = env.SCC_SQLITE.getByName("reliability-old-teacher");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject) => {
		const r = object.repository,
			now = "2026-09-09T12:00:00Z";
		r.insertCourse({
			course_id: "schoology:stats",
			course_name: "Stats",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "stats" }),
			created_at: now,
			updated_at: now,
		});
		r.insertSourceContext({
			source_context_id: "old-needle",
			source_ref: "SCCSRC2|SCHOOL|stats|2026-07-01",
			section_id: "stats",
			course_name: "Stats",
			context_date: "2026-07-01",
			context_text: "Finish the independent research project by September 9",
			owner: "SCHOOL",
			active: true,
			created_at: now,
			updated_at: now,
		});
		const raw = r.phase4Context("2026-09-09", "2026-09-09", "2026-09-09").context as any;
		expect(
			raw.source_context.some(
				(row: any) => row.source_ref === "SCCSRC2|SCHOOL|stats|2026-07-01",
			),
		).toBe(true);
		expect(JSON.stringify(fastPlanningContext(await planningContext(raw)))).toContain(
			"Finish the independent research project by September 9",
		);
	});
});

it("old archived evidence without current counterpart remains discoverable", async () => {
	const stub = env.SCC_SQLITE.getByName("reliability-old-archive");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		object.repository.insertCourse({
			course_id: "schoology:stats",
			course_name: "Stats",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "stats" }),
			created_at: "2026-09-09T12:00:00Z",
			updated_at: "2026-09-09T12:00:00Z",
		});
		state.storage.sql.exec(`INSERT INTO source_context_history
   (history_id,source_context_id,source_ref,section_id,context_date,context_text,owner,content_fingerprint,archived_at,created_at)
   VALUES ('history-old','old','old-ref','stats','2026-01-01','Independent lab still needs a conclusion','SCHOOL','old-fingerprint','2026-01-02','2026-01-01')`);
		const raw = object.repository.phase4Context("2026-09-09", "2026-09-09", "2026-09-09")
			.context as any;
		expect(raw.source_context.some((row: any) => row.source_ref === "old-ref")).toBe(true);
		const compact = fastPlanningContext(await planningContext(raw));
		expect(JSON.stringify(compact)).toContain("Independent lab still needs a conclusion");
		expect(JSON.stringify(compact)).toContain("HISTORICAL");
	});
});

it("a context larger than the former row cap preserves the last source fact", async () => {
	const stub = env.SCC_SQLITE.getByName("reliability-row-cap");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		object.repository.insertCourse({
			course_id: "schoology:stats",
			course_name: "Stats",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "stats" }),
			created_at: "2026-09-09T12:00:00Z",
			updated_at: "2026-09-09T12:00:00Z",
		});
		state.storage.sql.exec(`INSERT INTO source_context
   (source_context_id,source_ref,section_id,context_date,context_text,owner,active,created_at,updated_at)
   WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<2501)
   SELECT 'row-'||n,'ref-'||n,'stats',date('2019-01-01','+'||n||' days'),'Independent fact '||n,'SCHOOL',1,'2026-09-09','2026-09-09' FROM seq`);
		const raw = object.repository.phase4Context("2026-09-09", "2026-09-09", "2026-09-09")
			.context as any;
		expect(raw.source_context).toHaveLength(2501);
		expect(raw.source_context.some((row: any) => row.source_ref === "ref-2501")).toBe(true);
	});
});

it("undated document evidence also survives beyond its former 250-source cap", async () => {
	const stub = env.SCC_SQLITE.getByName("reliability-document-cap");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		object.repository.insertCourse({
			course_id: "schoology:stats",
			course_name: "Stats",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "stats" }),
			created_at: "2026-09-09T12:00:00Z",
			updated_at: "2026-09-09T12:00:00Z",
		});
		state.storage.sql
			.exec(`INSERT INTO sources(source_id,source_type,owner,active,created_at,updated_at)
   WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n<251)
   SELECT 'doc-'||n,'GOOGLE_DOC','SCHOOL',1,'2026-09-09','2026-09-09' FROM seq`);
		state.storage.sql.exec(`INSERT INTO source_document_context
   (source_document_context_id,source_id,section_id,context_text,structure_json,owner,active,created_at,updated_at)
   SELECT source_id,source_id,'stats','Undated task '||source_id,'{}','SCHOOL',1,'2026-09-09','2026-09-09' FROM sources`);
		const raw = object.repository.phase4Context("2026-09-09", "2026-09-09", "2026-09-09")
			.context as any;
		expect(raw.source_document_context).toHaveLength(251);
		const compact = fastPlanningContext(await planningContext(raw));
		expect(
			(compact.planning_evidence.courses[0].teacher_sources as any[]).flatMap(
				(source) => source.document_excerpts,
			),
		).toHaveLength(251);
	});
});

for (const [day, due] of [
	["2026-09-13", "2026-09-14T03:59:00Z"],
	["2026-03-08", "2026-03-09T03:59:00Z"],
	["2026-11-01", "2026-11-02T04:59:00Z"],
])
	it(`SQLite includes every college deadline on its Eastern day ${day}`, async () => {
		const stub = env.SCC_SQLITE.getByName(`college-midnight-${day}`);
		await stub.fetch("https://test.invalid/init");
		await runInDurableObject(stub, async (object: SccDurableObject) => {
			const r = object.repository,
				now = "2026-09-09T12:00:00Z";
			r.insertCourse({
				course_id: "psych",
				course_name: "Psych",
				lms: "BLACKBOARD",
				timezone: "America/New_York",
				active: true,
				created_at: now,
				updated_at: now,
			});
			for (let i = 0; i < 4; i++)
				r.insertWorkItem({
					work_id: `psych-${i}`,
					course_id: "psych",
					title: `Response ${i}`,
					due_at: due,
					canonical_status: "ACTIVE",
					created_at: now,
					updated_at: now,
				});
			const raw = r.phase4Context(day, day, day).context as any;
			expect(raw.college.work_items).toHaveLength(4);
			expect(
				raw.college.work_items.every(
					(item: any) => item.selection_mode === "REQUESTED_RANGE",
				),
			).toBe(true);
		});
	});

it("college source selection preserves supplementary facts beyond twenty evidence records", async () => {
	const stub = env.SCC_SQLITE.getByName("college-source-facts");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject) => {
		const r = object.repository,
			now = "2026-09-09T12:00:00Z";
		r.insertCourse({
			course_id: "psych",
			course_name: "Psych",
			lms: "BLACKBOARD",
			timezone: "America/New_York",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.insertSource({
			source_id: "board",
			course_id: "psych",
			source_type: "BLACKBOARD_ICS",
			owner: "COLLEGE",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.insertWorkItem({
			work_id: "response",
			course_id: "psych",
			title: "Response",
			due_at: "2026-09-10T03:59:00Z",
			canonical_status: "ACTIVE",
			created_at: now,
			updated_at: now,
		});
		for (let i = 0; i < 21; i++)
			r.insertWorkEvidence({
				evidence_id: `evidence-${i}`,
				work_id: "response",
				course_id: "psych",
				source_id: "board",
				source_item_id: `provider-${i}`,
				observed_title: "Response",
				observed_due_at: "2026-09-10T03:59:00Z",
				source_text: `Independent instruction ${i}`,
				observed_at: now,
				active: true,
			});
		const raw = r.phase4Context("2026-09-09", "2026-09-09", "2026-09-09").context as any;
		expect(raw.college.work_items[0].evidence).toHaveLength(21);
		const compact = fastPlanningContext(await planningContext(raw));
		const facts = compact.planning_evidence.courses.find(
			(course: any) => course.course_id === "psych",
		)!.college_work as any[];
		expect(facts[0].source_evidence).toHaveLength(21);
		expect(JSON.stringify(facts)).toContain("Independent instruction 20");
	});
});
