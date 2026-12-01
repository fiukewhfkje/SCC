import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { CollectorIngestor } from "../src/collectors/ingestion.ts";
import { createCollectorResult, type CollectorItem } from "../src/collectors/result.ts";
import {
	SccRepository,
	type SccDurableObject,
	type SccSql,
} from "../src/scc-sqlite.ts";
import { WriteBudgetGuard } from "../src/write-budget.ts";

const NOW = "2026-10-05T12:00:00.000Z";
const LATER = "2026-10-05T12:10:00.000Z";
const DAY = "2026-10-05";

function createMeter(storage: DurableObjectStorage) {
	const queries: Array<{ query: string; cursor: SqlStorageCursor }> = [];
	const sql: SccSql = {
		exec(query, ...bindings) {
			const cursor = storage.sql.exec(query, ...bindings);
			queries.push({ query, cursor });
			return cursor as any;
		},
	};
	const measuredStorage = {
		sql: sql as SqlStorage,
		transactionSync: <T>(f: () => T) => storage.transactionSync(f),
	};
	const guard = new WriteBudgetGuard(measuredStorage, "PAID_MIGRATION");
	const repo = new SccRepository(guard.storage, guard);
	const ingestor = new CollectorIngestor(guard.storage, guard);
	return {
		repo,
		ingestor,
		async measure<T>(fn: () => T | Promise<T>) {
			queries.length = 0;
			const started = performance.now();
			const result = await fn();
			return {
				result,
				elapsed_ms: Number((performance.now() - started).toFixed(3)),
				queries: queries.length,
				rowsRead: queries.reduce((sum, { cursor }) => sum + cursor.rowsRead, 0),
				rowsWritten: queries.reduce((sum, { cursor }) => sum + cursor.rowsWritten, 0),
			};
		},
	};
}

function seedPlanningContextFixture(repo: SccRepository, storage: DurableObjectStorage): void {
	for (let i = 0; i < 6; i++) {
		const courseId = `schoology:${i}`;
		const sectionId = `sec_${i}`;
		repo.insertCourse({
			course_id: courseId,
			course_name: `School Course ${i}`,
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: sectionId }),
			created_at: NOW,
			updated_at: NOW,
		});
		repo.insertSource({
			source_id: `src_doc_${i}`,
			course_id: courseId,
			source_type: "HOME_GOOGLE_DOC",
			source_title: `Agenda ${i}`,
			owner: "HOME",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		repo.insertSource({
			source_id: `src_schoology_${i}`,
			course_id: courseId,
			source_type: "SCHOOLOGY_API",
			source_title: `Schoology ${i}`,
			owner: "HOME",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
	}
	for (let i = 0; i < 4; i++) {
		const extraIdx = 6 + i;
		repo.insertSource({
			source_id: `src_doc_${extraIdx}`,
			course_id: `schoology:${extraIdx % 6}`,
			source_type: "HOME_GOOGLE_DOC",
			source_title: `Supplemental Doc ${extraIdx}`,
			owner: "HOME",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
	}
	for (let i = 0; i < 2; i++) {
		const courseId = `schoology:disabled:${i}`;
		repo.insertCourse({
			course_id: courseId,
			course_name: `Disabled Course ${i}`,
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: false,
			metadata_json: JSON.stringify({ section_id: `disabled_sec_${i}` }),
			created_at: NOW,
			updated_at: NOW,
		});
		repo.insertSource({
			source_id: `src_dis_doc_${i}`,
			course_id: courseId,
			source_type: "HOME_GOOGLE_DOC",
			source_title: `Disabled Agenda ${i}`,
			owner: "HOME",
			active: false,
			created_at: NOW,
			updated_at: NOW,
		});
	}
	for (let i = 0; i < 80; i++) {
		const active = i % 2 === 0;
		const c = (active ? i / 2 : (i - 1) / 2) % 6;
		const slot = Math.floor(i / 12);
		const date =
			slot === 0
				? DAY
				: `2026-09-${String(28 - slot).padStart(2, "0")}`;
		if (active) {
			repo.insertSourceContext({
				source_context_id: `sc_${i}`,
				source_ref: `SCCSRC2|HOME|sec_${c}|${date}`,
				source_id: `src_doc_${c}`,
				course_id: `schoology:${c}`,
				section_id: `sec_${c}`,
				course_name: `School Course ${c}`,
				context_date: date,
				source_title: `Agenda ${c}`,
				context_text: `Read chapter ${i}; Complete worksheet ${i}`,
				owner: "HOME",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
		} else {
			storage.sql.exec(
				`INSERT INTO source_context_history(history_id,source_context_id,source_ref,source_id,course_id,section_id,course_name,context_date,source_title,context_text,structure_json,owner,observed_at,last_success_at,content_fingerprint,archived_at,created_at)
				 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
				`sch_${i}`,
				`sc_hist_${i}`,
				`SCCSRC2|HOME|sec_${c}|2026-09-${String((i % 19) + 1).padStart(2, "0")}|${i}`,
				`src_doc_${c}`,
				`schoology:${c}`,
				`sec_${c}`,
				`School Course ${c}`,
				`2026-09-${String((i % 19) + 1).padStart(2, "0")}`,
				`Agenda ${c}`,
				`Historical assignment ${i}`,
				"{}",
				"HOME",
				NOW,
				NOW,
				`fp_sch_${i}`,
				NOW,
				NOW,
			);
		}
	}
	for (let i = 0; i < 500; i++) {
		const d = i % 2;
		storage.sql.exec(
			`INSERT INTO source_context_history(history_id,source_context_id,source_ref,source_id,course_id,section_id,course_name,context_date,source_title,context_text,structure_json,owner,observed_at,last_success_at,content_fingerprint,archived_at,created_at)
			 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
			`dis_hist_${i}`,
			`dis_sc_${i}`,
			`SCCSRC2|HOME|disabled_sec_${d}|2026-08-${String((i % 28) + 1).padStart(2, "0")}|${i}`,
			`src_dis_doc_${d}`,
			`schoology:disabled:${d}`,
			`disabled_sec_${d}`,
			`Disabled Course ${d}`,
			`2026-08-${String((i % 28) + 1).padStart(2, "0")}`,
			`Disabled Agenda ${d}`,
			`Disabled historical note ${i}`,
			"{}",
			"HOME",
			NOW,
			NOW,
			`fp_dis_${i}`,
			NOW,
			NOW,
		);
	}
	const paragraphs = Array.from({ length: 40 }, (_, k) => ({
		index: k,
		text: `Paragraph ${k} with syllabus instructions and exercises for week ${(k % 8) + 1}.`,
	}));
	for (let i = 0; i < 10; i++) {
		const c = i % 6;
		storage.sql.exec(
			`INSERT INTO source_document_context(source_document_context_id,source_id,course_id,section_id,course_name,source_title,context_text,structure_json,owner,active,created_at,updated_at)
			 VALUES(?,?,?,?,?,?,?,?,?,1,?,?)`,
			`sdc_${i}`,
			`src_doc_${i}`,
			`schoology:${c}`,
			`sec_${c}`,
			`School Course ${c}`,
			`Syllabus Document ${i}`,
			paragraphs.map((p) => p.text).join("\n"),
			JSON.stringify({ kind: "PARAGRAPHS", paragraphs }),
			"HOME",
			NOW,
			NOW,
		);
	}
	for (let c = 0; c < 2; c++) {
		const courseId = `college:${c}`;
		repo.insertCourse({
			course_id: courseId,
			institution: "COLLEGE",
			course_code: `CS 10${c}`,
			course_name: `College Course ${c}`,
			term: "AU26",
			lms: "BLACKBOARD",
			timezone: "America/New_York",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		repo.insertSource({
			source_id: `src_bb_${c}`,
			course_id: courseId,
			source_type: "BLACKBOARD_ICS",
			source_title: `Blackboard ${c}`,
			owner: "COLLEGE",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
	}
	for (let i = 0; i < 150; i++) {
		const isSchool = i < 50;
		const courseId = isSchool ? `schoology:${i % 6}` : `college:${i % 2}`;
		const sourceId = isSchool ? `src_schoology_${i % 6}` : `src_bb_${i % 2}`;
		const workId = `work_${i}`;
		repo.insertWorkItem({
			work_id: workId,
			course_id: courseId,
			title: i === 0 ? "Chapter 5 Quiz" : `Assignment ${i}`,
			work_type: "ASSIGNMENT",
			requirement: "REQUIRED",
			due_mode: "DUE",
			due_at: i === 0 ? `${DAY}T14:00:00Z` : "2026-10-08T23:59:00Z",
			canonical_status: "ACTIVE",
			primary_source_id: sourceId,
			created_at: NOW,
			updated_at: NOW,
		});
	}
	for (let i = 0; i < 450; i++) {
		const w = i % 150;
		const isSchool = w < 50;
		const courseId = isSchool ? `schoology:${w % 6}` : `college:${w % 2}`;
		const sourceId = isSchool ? `src_schoology_${w % 6}` : `src_bb_${w % 2}`;
		repo.insertWorkEvidence({
			evidence_id: `ev_${i}`,
			work_id: `work_${w}`,
			course_id: courseId,
			source_id: sourceId,
			source_item_id: `${isSchool ? "schoology:assignment" : "bb:ev"}:${i}`,
			observed_title: w === 0 ? "Chapter 5 Quiz" : `Assignment ${w}`,
			observed_due_at: w === 0 ? `${DAY}T14:00:00Z` : "2026-10-08T23:59:00Z",
			observed_at: NOW,
			active: true,
		});
	}
	storage.sql.exec(
		`INSERT INTO collector_state(source_id,provider,last_observed_at,last_complete_at,item_count,result_json,updated_at)
		 VALUES('src_schoology_0','SCHOOLOGY',?,?,?,?,?)`,
		NOW,
		NOW,
		150,
		JSON.stringify({
			items: Array.from({ length: 150 }, (_, i) => ({
				kind: "SCHOOLOGY_ASSIGNMENT",
				content: {
					section_id: `sec_${i % 6}`,
					assignment_id: `sa_${i}`,
					title: `Schoology Task ${i}`,
					due_at: "2026-10-08T23:59:00Z",
				},
			})),
		}),
		NOW,
	);
	storage.sql.exec(
		`INSERT INTO collector_state(source_id,provider,last_observed_at,last_complete_at,item_count,result_json,updated_at)
		 VALUES('src_bb_0','BLACKBOARD_ICS',?,?,?,?,?)`,
		NOW,
		NOW,
		150,
		JSON.stringify({
			items: Array.from({ length: 150 }, (_, i) => ({
				kind: "BLACKBOARD_ICS_EVENT",
				content: {
					title: `Blackboard Event ${i}`,
					due_at: "2026-10-08T23:59:00Z",
				},
				provider_metadata: { uid: `bb_${i}` },
			})),
		}),
		NOW,
	);
}

it("captures deterministic workerd SQLite benchmark across hot paths", async () => {
	const results: Record<string, unknown> = {};

	// Scenarios 1, 2, 4: Planning, Detailed, Check Integrity, Claim Assessment Prompt
	const planningStub = env.SCC_SQLITE.getByName("audit-bench-planning");
	await planningStub.fetch("https://test.invalid/init");
	const planningRes = await runInDurableObject(
		planningStub,
		async (_obj: SccDurableObject, state) => {
			const seed = new SccRepository(state.storage);
			seedPlanningContextFixture(seed, state.storage);
			const meter = createMeter(state.storage);

			const planning = await meter.measure(() =>
				meter.repo.planningRead(DAY, "2026-10-12", DAY, new Date(NOW)),
			);
			expect((planning.result.context as any).coverage_state).toBeDefined();

			const detailed = await meter.measure(() =>
				meter.repo.phase4Context(DAY, "2026-10-12", DAY, new Date(NOW)),
			);
			expect((detailed.result.context as any).source_context.length).toBeGreaterThan(0);

			const integrity = await meter.measure(() => meter.repo.currentIntegrity(new Date(NOW)));
			expect((integrity.result as any).ok).toBe(true);

			const claim1 = await meter.measure(() =>
				meter.repo.mutateManual(
					{
						mutation_id: "bench_claim_1",
						operation: "claim_assessment_prompt",
						input: { work_id: "work_0", assessment_date: DAY },
						updated_by: "MUSE",
					},
					() => NOW,
				),
			);
			expect((claim1.result as any).should_ask).toBe(true);

			const claim2 = await meter.measure(() =>
				meter.repo.mutateManual(
					{
						mutation_id: "bench_claim_2",
						operation: "claim_assessment_prompt",
						input: { work_id: "work_0", assessment_date: DAY },
						updated_by: "MUSE",
					},
					() => NOW,
				),
			);
			expect((claim2.result as any).should_ask).toBe(false);

			return {
				get_context_planning: {
					elapsed_ms: planning.elapsed_ms,
					queries: planning.queries,
					rowsRead: planning.rowsRead,
					rowsWritten: planning.rowsWritten,
				},
				get_context_detailed: {
					elapsed_ms: detailed.elapsed_ms,
					queries: detailed.queries,
					rowsRead: detailed.rowsRead,
					rowsWritten: detailed.rowsWritten,
				},
				check_integrity: {
					elapsed_ms: integrity.elapsed_ms,
					queries: integrity.queries,
					rowsRead: integrity.rowsRead,
					rowsWritten: integrity.rowsWritten,
				},
				claim_assessment_prompt_first: {
					elapsed_ms: claim1.elapsed_ms,
					queries: claim1.queries,
					rowsRead: claim1.rowsRead,
					rowsWritten: claim1.rowsWritten,
				},
				claim_assessment_prompt_repeat: {
					elapsed_ms: claim2.elapsed_ms,
					queries: claim2.queries,
					rowsRead: claim2.rowsRead,
					rowsWritten: claim2.rowsWritten,
				},
			};
		},
	);
	Object.assign(results, planningRes);

	// Scenario 3: diagnosticSnapshot with 6 large (~150KB) collector_state snapshots
	const diagStub = env.SCC_SQLITE.getByName("audit-bench-diagnostics");
	await diagStub.fetch("https://test.invalid/init");
	const diagRes = await runInDurableObject(diagStub, async (_obj: SccDurableObject, state) => {
		const bigItems = Array.from({ length: 600 }, (_, j) => ({
			kind: "SCHOOLOGY_ASSIGNMENT",
			item_id: `item_${j}`,
			content: { title: `Homework item ${j}`, body: "x".repeat(180) },
		}));
		const bigJson = JSON.stringify({
			complete: true,
			changed: false,
			observed_at: NOW,
			health: { status: "HEALTHY", fresh_until: LATER, retry_after_seconds: null },
			items: bigItems,
		});
		for (let i = 0; i < 6; i++) {
			state.storage.sql.exec(
				`INSERT INTO courses(course_id,course_name,lms,timezone,active,created_at,updated_at) VALUES(?,?, 'SCHOOLOGY','America/New_York',1,?,?)`,
				`dc_${i}`,
				`Diag Course ${i}`,
				NOW,
				NOW,
			);
			state.storage.sql.exec(
				`INSERT INTO sources(source_id,course_id,source_type,owner,active,created_at,updated_at) VALUES(?,?, 'SCHOOLOGY_API','HOME',1,?,?)`,
				`ds_${i}`,
				`dc_${i}`,
				NOW,
				NOW,
			);
			state.storage.sql.exec(
				`INSERT INTO collector_state(source_id,provider,last_observed_at,last_complete_at,item_count,result_json,updated_at) VALUES(?, 'SCHOOLOGY',?,?,?,?,?)`,
				`ds_${i}`,
				NOW,
				NOW,
				600,
				bigJson,
				NOW,
			);
		}
		const meter = createMeter(state.storage);
		const budget = meter.repo ? meter : null;
		expect(budget).not.toBeNull();
		const m = await meter.measure(() =>
			meter.repo.diagnosticSnapshot(
				{
					profile: "PAID_MIGRATION",
					period: "2026-10",
					used_rows: 100,
					warning_limit: 50000,
					degraded_limit: 100000,
					hard_limit: 200000,
					mode: "NORMAL",
					state_valid: true,
				},
				null,
				new Date(NOW),
			),
		);
		expect((m.result as any).collector_state).toHaveLength(6);
		return {
			elapsed_ms: m.elapsed_ms,
			queries: m.queries,
			rowsRead: m.rowsRead,
			rowsWritten: m.rowsWritten,
		};
	});
	results.diagnostic_snapshot = diagRes;

	// Scenario 5: multi-work equivalence (10 works, 300 legacy_manual_done, 300 work_evidence)
	const eqStub = env.SCC_SQLITE.getByName("audit-bench-equivalence");
	await eqStub.fetch("https://test.invalid/init");
	const eqRes = await runInDurableObject(eqStub, async (_obj: SccDurableObject, state) => {
		const seed = new SccRepository(state.storage);
		seed.insertCourse({
			course_id: "c_eq",
			course_name: "Equivalence Course",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: '{"section_id":"c_eq"}',
			created_at: NOW,
			updated_at: NOW,
		});
		seed.insertSource({
			source_id: "s_eq",
			course_id: "c_eq",
			source_type: "SCHOOLOGY_API",
			owner: "HOME",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		for (let i = 0; i < 300; i++) {
			seed.insertWorkItem({
				work_id: `weq_${i}`,
				course_id: "c_eq",
				title: `EQ Work ${i}`,
				canonical_status: "ACTIVE",
				created_at: NOW,
				updated_at: NOW,
			});
			seed.insertWorkEvidence({
				evidence_id: `eeq_${i}`,
				work_id: `weq_${i}`,
				course_id: "c_eq",
				source_id: "s_eq",
				source_item_id: `schoology:event:${i}`,
				source_text: JSON.stringify({ type: "assignment", assignment_id: `aeq_${i}` }),
				observed_at: NOW,
				active: true,
			});
			seed.setLegacyManualDone({
				item_key: `history:eq:${i}`,
				title: `Done ${i}`,
				done: true,
				marked_at: NOW,
				updated_at: NOW,
			});
		}
		const meter = createMeter(state.storage);
		const keys = Array.from({ length: 10 }, (_, i) => `work:weq_${i}`);
		const link = await meter.measure(() =>
			meter.repo.mutateManual(
				{
					mutation_id: "bench_eq_link",
					operation: "link_equivalence",
					input: { item_keys: keys },
					updated_by: "test",
				},
				() => NOW,
			),
		);
		expect((link.result as any).new_equivalence_links.length).toBeGreaterThanOrEqual(10);

		const done = await meter.measure(() =>
			meter.repo.mutateManual(
				{
					mutation_id: "bench_eq_done",
					operation: "set_work_status",
					input: { work_id: "weq_0", status: "DONE" },
					updated_by: "test",
				},
				() => NOW,
			),
		);
		expect((done.result as any).changed).toBe(true);

		return {
			link_10_works: {
				elapsed_ms: link.elapsed_ms,
				queries: link.queries,
				rowsRead: link.rowsRead,
				rowsWritten: link.rowsWritten,
			},
			set_work_status_10_works: {
				elapsed_ms: done.elapsed_ms,
				queries: done.queries,
				rowsRead: done.rowsRead,
				rowsWritten: done.rowsWritten,
			},
		};
	});
	Object.assign(results, eqRes);

	// Scenario 6: collector_cold_ingestion (20 courses, 300 existing works, 150 new scoped items)
	const ingStub = env.SCC_SQLITE.getByName("audit-bench-ingestion");
	await ingStub.fetch("https://test.invalid/init");
	const ingRes = await runInDurableObject(ingStub, async (_obj: SccDurableObject, state) => {
		const seed = new SccRepository(state.storage);
		for (let c = 0; c < 20; c++) {
			seed.insertCourse({
				course_id: `ing_c_${c}`,
				course_name: `Ing Course ${c}`,
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: `ing_sec_${c}` }),
				created_at: NOW,
				updated_at: NOW,
			});
		}
		seed.insertSource({
			source_id: "src_ing",
			course_id: "ing_c_0",
			source_type: "SCHOOLOGY_API",
			owner: "HOME",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		for (let w = 0; w < 300; w++) {
			seed.insertWorkItem({
				work_id: `existing_w_${w}`,
				course_id: `ing_c_${w % 20}`,
				title: `Existing Assignment ${w}`,
				work_type: "ASSIGNMENT",
				requirement: "REQUIRED",
				due_mode: "DUE",
				due_at: "2026-10-10T23:59:00Z",
				canonical_status: "ACTIVE",
				created_at: NOW,
				updated_at: NOW,
			});
		}
		const items: CollectorItem[] = Array.from({ length: 150 }, (_, i) => ({
			item_id: `schoology:new_assign_${i}`,
			kind: "SCHOOLOGY_ASSIGNMENT",
			content: {
				section_id: `ing_sec_${i % 20}`,
				assignment_id: `new_assign_${i}`,
				title: `Fresh Assignment ${i}`,
				due_at: "2026-10-12T23:59:00Z",
			},
		}));
		const collectorResult = await createCollectorResult({
			source: {
				provider: "SCHOOLOGY",
				source_id: "src_ing",
				scope_id: "ing_c_0",
				source_type: "SCHOOLOGY_API",
			},
			observed_at: NOW,
			complete: true,
			disappeared: false,
			items,
			provider_metadata: {},
			health: {
				status: "HEALTHY",
				observed_at: NOW,
				fresh_until: LATER,
				last_modified: null,
				etag: null,
				retry_after_seconds: null,
				errors: [],
			},
		});
		const meter = createMeter(state.storage);
		const m = await meter.measure(() => meter.ingestor.ingest(collectorResult));
		expect((m.result as any).created_work_items).toBe(150);
		return {
			elapsed_ms: m.elapsed_ms,
			queries: m.queries,
			rowsRead: m.rowsRead,
			rowsWritten: m.rowsWritten,
		};
	});
	results.collector_cold_ingestion = ingRes;

	// Scenario 7: blackboard_304_replay (200 verified cached events + 300 unrelated work_evidence)
	const bbStub = env.SCC_SQLITE.getByName("audit-bench-bb-304");
	await bbStub.fetch("https://test.invalid/init");
	const bbRes = await runInDurableObject(bbStub, async (_obj: SccDurableObject, state) => {
		const seed = new SccRepository(state.storage);
		seed.insertCourse({
			course_id: "bb_c",
			course_name: "Intro Psych",
			lms: "BLACKBOARD",
			timezone: "America/New_York",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		seed.insertCourse({
			course_id: "other_c",
			course_name: "Other Course",
			lms: "BLACKBOARD",
			timezone: "America/New_York",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		seed.insertSource({
			source_id: "src_bb",
			course_id: "bb_c",
			source_type: "BLACKBOARD_ICS",
			owner: "COLLEGE",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		seed.insertSource({
			source_id: "src_other",
			course_id: "other_c",
			source_type: "BLACKBOARD_ICS",
			owner: "COLLEGE",
			active: true,
			created_at: NOW,
			updated_at: NOW,
		});
		for (let i = 0; i < 300; i++) {
			seed.insertWorkItem({
				work_id: `other_w_${i}`,
				course_id: "other_c",
				title: `Unrelated Work ${i}`,
				canonical_status: "ACTIVE",
				created_at: NOW,
				updated_at: NOW,
			});
			seed.insertWorkEvidence({
				evidence_id: `other_ev_${i}`,
				work_id: `other_w_${i}`,
				course_id: "other_c",
				source_id: "src_other",
				source_item_id: `other:item:${i}`,
				observed_title: `Unrelated Work ${i}`,
				observed_at: NOW,
				active: true,
			});
		}
		const bbItems: CollectorItem[] = Array.from({ length: 200 }, (_, i) => ({
			item_id: `bb:ev_${i}`,
			kind: "BLACKBOARD_ICS_EVENT",
			content: {
				title: `Psych Reading ${i}`,
				due_at: "2026-10-15T23:59:00Z",
				description: `Read unit ${i}`,
			},
			provider_metadata: {
				source_anchor: `VEVENT:bb_${i}`,
				uid: `bb_uid_${i}`,
				course_hints: ["X-BLACKBOARD-COURSE-ID=bb_c"],
			},
		}));
		const initial = await createCollectorResult({
			source: {
				provider: "BLACKBOARD_ICS",
				source_id: "src_bb",
				scope_id: "bb_c",
				source_type: "BLACKBOARD_ICS",
			},
			observed_at: NOW,
			complete: true,
			disappeared: false,
			items: bbItems,
			provider_metadata: { ttl_seconds: 14_400 },
			health: {
				status: "HEALTHY",
				observed_at: NOW,
				fresh_until: LATER,
				last_modified: null,
				etag: '"bb-etag-1"',
				retry_after_seconds: null,
				errors: [],
			},
		});
		const meter = createMeter(state.storage);
		const first = meter.ingestor.ingest(initial);
		expect(first.created_work_items).toBe(200);

		const replay304 = await meter.measure(() =>
			meter.ingestor.ingest({
				schema_version: 1,
				source: initial.source,
				observed_at: LATER,
				complete: true,
				disappeared: false,
				items: [],
				provider_metadata: { conditional_not_modified: true, ttl_seconds: 14_400 },
				health: {
					status: "UNCHANGED",
					observed_at: LATER,
					fresh_until: null,
					last_modified: null,
					etag: '"bb-etag-1"',
					retry_after_seconds: null,
					errors: [],
				},
				semantic_fingerprint: initial.semantic_fingerprint,
				changed: false,
			}),
		);
		expect((replay304.result as any).status).toBe("UNCHANGED");
		return {
			elapsed_ms: replay304.elapsed_ms,
			queries: replay304.queries,
			rowsRead: replay304.rowsRead,
			rowsWritten: replay304.rowsWritten,
		};
	});
	results.blackboard_304_replay = bbRes;

	console.log("AUDIT_SQLITE_BENCHMARK_JSON " + JSON.stringify(results));
}, 60_000);
