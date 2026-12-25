import { seedBudget } from "./helpers/write-budget.ts";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import {
	SccRepository,
	type SccDurableObject,
	type SccManualMutationOperation,
} from "../src/scc-sqlite.ts";
import { WRITE_BUDGET_PROFILES, WriteBudgetGuard } from "../src/write-budget.ts";
import type { WriteBudgetAlertEvent } from "../src/write-budget-alerts.ts";
import { exactNormalizedWorkTitle, mechanicalWorkTitleKey } from "../src/work-identity.ts";

const DAY = "2026-10-05";
const NOW = `${DAY}T12:00:00.000Z`;

async function fixture<T>(
	name: string,
	run: (object: SccDurableObject, storage: DurableObjectStorage) => T,
) {
	const stub = env.SCC_SQLITE.getByName(`audit-sqlite-${name}`);
	await stub.fetch("https://test.invalid/init");
	return runInDurableObject(stub, (object, state) => run(object, state.storage));
}

function seedCourse(repo: SccRepository) {
	repo.insertCourse({
		course_id: "audit-course",
		course_name: "Physics",
		lms: "SCHOOLOGY",
		timezone: "America/New_York",
		active: true,
		metadata_json: '{"section_id":"audit-section"}',
		created_at: NOW,
		updated_at: NOW,
	});
	repo.insertSource({
		source_id: "audit-source",
		course_id: "audit-course",
		source_type: "SCHOOLOGY_API",
		source_title: "Physics",
		owner: "SCHOOL",
		active: true,
		created_at: NOW,
		updated_at: NOW,
	});
}

function seedWork(
	repo: SccRepository,
	id: string,
	title = "Mechanics Quiz",
	status = "ACTIVE",
	courseId = "audit-course",
) {
	repo.insertWorkItem({
		work_id: id,
		course_id: courseId,
		title,
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_mode: "DUE",
		due_at: NOW,
		canonical_status: status,
		created_at: NOW,
		updated_at: NOW,
	});
}

function mutate(
	repo: SccRepository,
	id: string,
	operation: SccManualMutationOperation,
	input: Record<string, unknown>,
) {
	return repo.mutateManual({ mutation_id: `audit-${id}`, operation, input }, () => NOW);
}

it("keeps non-Latin letters and combining marks in work identity", () => {
	expect(mechanicalWorkTitleKey("第３章 лаборатория Lab Activity")).toBe("第3章 лаборатория la");
	expect(exactNormalizedWorkTitle("कक्षा ३")).toBe("कक्षा ३");
	expect(mechanicalWorkTitleKey("物理")).not.toBe(mechanicalWorkTitleKey("化学"));
});

it("replays an exact manual task receipt without accounting writes at hard stop", () =>
	fixture("task-replay", ({ repository, writeBudget }, storage) => {
		const request = {
			mutation_id: "audit-todo-replay",
			operation: "create_todo" as const,
			input: { title: "Buy notebooks" },
		};
		const first = repository.mutateManualTask(request);
		const now = new Date();
		const period = now.toISOString().slice(0, 7);
		const { hardStop } = WRITE_BUDGET_PROFILES.PAID_MIGRATION;
		seedBudget(storage, "PAID_MIGRATION", period, hardStop);
		expect(repository.mutateManualTask(request)).toMatchObject({
			replay: true,
			task: first.task,
			writes: { application_rows: 0, metadata_rows: 0, estimated_rows: 0 },
		});
		expect(writeBudget.status(now).used_rows).toBe(hardStop);
		expect(() =>
			repository.mutateManualTask({ ...request, mutation_id: "audit-new-todo" }),
		).toThrow(/WRITE_BUDGET_EXHAUSTED/);
	}));

it("preserves unknown completion when linking incomplete work and retains archived school work and notes", () =>
	fixture("unknown-completion", (_object, storage) => {
		const repo = new SccRepository(storage);
		seedCourse(repo);
		seedWork(repo, "quiz");
		seedWork(repo, "linked", "Practice Worksheet");
		seedWork(repo, "archived", "Archived Quiz", "ARCHIVED");
		mutate(repo, "link", "link_equivalence", { item_keys: ["work:quiz", "work:linked"] });
		mutate(repo, "archived-note", "set_manual_note", {
			work_id: "archived",
			note: "Teacher granted an extension",
		});
		expect(storage.sql.exec("SELECT work_id FROM manual_state").toArray()).toEqual([]);
		expect(repo.phase4Context(DAY, DAY, DAY, new Date(NOW)).context.school_work).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ work_id: "quiz", manual_state: null }),
				expect.objectContaining({
					work_id: "archived",
					manual_state: expect.objectContaining({
						manual_note: "Teacher granted an extension",
					}),
				}),
			]),
		);
		expect(
			mutate(repo, "ask", "claim_assessment_prompt", {
				work_id: "quiz",
				assessment_date: DAY,
			}),
		).toMatchObject({ should_ask: true });
		expect(() =>
			mutate(repo, "ask-archived", "claim_assessment_prompt", {
				work_id: "archived",
				assessment_date: DAY,
			}),
		).toThrow("ASSESSMENT_PROMPT_NOT_ELIGIBLE");
	}));

it("advances the work note version when completion moves the note into manual state", () =>
	fixture("note-version", (_object, storage) => {
		const repo = new SccRepository(storage);
		seedCourse(repo);
		seedWork(repo, "quiz");
		const setNote = (id: string, note: string, version: number) =>
			mutate(repo, id, "set_manual_note", {
				work_id: "quiz",
				note,
				expected_version: version,
			});
		expect(setNote("note1", "First", 0)).toMatchObject({ entity_version: 1 });
		expect(setNote("note2", "Second", 1)).toMatchObject({ entity_version: 2 });
		expect(
			mutate(repo, "done", "set_work_status", { work_id: "quiz", status: "DONE" }),
		).toMatchObject({ entity_version: 3, manual_state: { manual_note: "Second" } });
		expect(() => setNote("stale", "Old editor", 1)).toThrow("STALE_VERSION");
		expect(setNote("note3", "Third", 3)).toMatchObject({ entity_version: 4 });
	}));

it("blocks archival of redundant or synthetic work with user overlays", () =>
	fixture("repair-overlays", (_object, storage) => {
		const repo = new SccRepository(storage);
		seedCourse(repo);
		seedWork(repo, "original");
		seedWork(repo, "work:collector:redundant");
		seedWork(repo, "synthetic", "Synthetic Quiz");
		repo.insertWorkEvidence({
			evidence_id: "synthetic-evidence",
			work_id: "synthetic",
			course_id: "audit-course",
			source_id: "audit-source",
			source_item_id: "fixture:synthetic:quiz",
			active: true,
			observed_at: NOW,
		});
		mutate(repo, "note", "set_manual_note", {
			work_id: "work:collector:redundant",
			note: "Keep this",
		});
		mutate(repo, "class", "set_assessment_classification", {
			work_id: "synthetic",
			classification: "ASSESSMENT",
		});
		mutate(repo, "done", "set_work_status", {
			work_id: "work:collector:redundant",
			status: "DONE",
		});
		// Exercise a standalone note as well as the migrated note and its completion claim.
		mutate(repo, "synthetic-note", "set_manual_note", {
			work_id: "synthetic",
			note: "Also keep this",
		});
		const plan = repo.importFidelityRepairPlan();
		expect(plan.blockers).toEqual(
			expect.arrayContaining([
				{ code: "WORK_HAS_NOTE", work_ids: ["synthetic"] },
				{ code: "WORK_HAS_ASSESSMENT_CLASSIFICATION", work_ids: ["synthetic"] },
				{ code: "WORK_HAS_COMPLETION_PROVENANCE", work_ids: ["work:collector:redundant"] },
			]),
		);
		expect(() => repo.applyImportFidelityRepair(plan, NOW)).toThrow(
			"IMPORT_FIDELITY_REPAIR_BLOCKED",
		);
	}));

it("moves zero-valued provenance with the explicit NOT_DONE state during a repair", () =>
	fixture("repair-not-done", (_object, storage) => {
		const repo = new SccRepository(storage);
		seedCourse(repo);
		seedWork(repo, "original");
		seedWork(repo, "work:collector:redundant");
		mutate(repo, "not-done", "set_work_status", {
			work_id: "work:collector:redundant",
			status: "NOT_DONE",
		});
		const plan = repo.importFidelityRepairPlan();
		expect(plan.blockers).toEqual([]);
		expect(repo.applyImportFidelityRepair(plan, NOW)).toMatchObject({ changed: true });
		expect(storage.sql.exec("SELECT work_id, status FROM manual_state").toArray()).toEqual([
			{ work_id: "original", status: "NOT_DONE" },
		]);
		expect(
			storage.sql
				.exec("SELECT identity_key, direct_done, inherited_done FROM completion_provenance")
				.toArray(),
		).toEqual([{ identity_key: "work:original", direct_done: 0, inherited_done: 0 }]);
	}));

it("detects orphaned references before course projection and validates inbox timestamps after row 1,000", () =>
	fixture("integrity", (_object, storage) => {
		const repo = new SccRepository(storage);
		seedCourse(repo);
		storage.sql.exec(
			`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM ids WHERE n < 1105)
			INSERT INTO inbox_entries(id, created_at, raw_text, source, status)
			SELECT printf('%04d', n), CASE WHEN n <= 1000 THEN ? ELSE 'bad date' END, 'memo', 'test', 'NEW' FROM ids`,
			NOW,
		);
		expect(
			storage.transactionSync(() => {
				storage.sql.exec("PRAGMA defer_foreign_keys = ON");
				seedWork(repo, "orphan-work", "Work", "ACTIVE", "missing-course");
				repo.insertWorkEvidence({
					evidence_id: "orphan-evidence",
					work_id: "orphan-work",
					course_id: "missing-course",
					source_id: "audit-source",
					source_item_id: "provider-item",
					active: true,
					observed_at: NOW,
				});
				storage.sql.exec(
					"INSERT INTO manual_state(work_id, status, status_set_at, updated_at, updated_by) VALUES ('missing-work', 'DONE', ?, ?, 'test')",
					NOW,
					NOW,
				);
				const integrity = repo.currentIntegrity(new Date(NOW));
				expect(integrity).toMatchObject({
					ok: false,
					invalid_course_references: ["orphan-work", "orphan-evidence"],
					orphaned_manual_state: ["missing-work"],
					inbox: { ok: false },
				});
				expect(integrity.inbox.malformed_entries).toHaveLength(100);
				expect(integrity.inbox.malformed_entries[0]).toEqual({ id: "1001", status: "NEW" });
				// Resolve foreign-key violations before committing the fixture transaction.
				storage.sql.exec("DELETE FROM manual_state WHERE work_id = 'missing-work'");
				storage.sql.exec("DELETE FROM work_evidence WHERE evidence_id = 'orphan-evidence'");
				storage.sql.exec("DELETE FROM work_items WHERE work_id = 'orphan-work'");
				return integrity.ok;
			}),
		).toBe(false);
	}));

it("projects only collector telemetry and tolerates malformed snapshot JSON", () =>
	fixture("collector-diagnostics", ({ repository, writeBudget }, storage) => {
		seedCourse(new SccRepository(storage));
		const snapshot = (value: string) => {
			storage.sql.exec(
				`INSERT INTO collector_state(source_id, provider, item_count, last_observed_at, result_json, updated_at)
				 VALUES('audit-source', 'SCHOOLOGY', 0, ?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET result_json = excluded.result_json`,
				NOW,
				value,
				NOW,
			);
			const [state] = repository.diagnosticSnapshot(
				writeBudget.status(),
				null,
			).collector_state;
			return JSON.parse(String(state.result_json));
		};
		const health = { status: "FRESH", fresh_until: NOW, retry_after_seconds: 0 };
		expect(
			snapshot(
				JSON.stringify({
					complete: true,
					changed: false,
					observed_at: NOW,
					health,
					items: [1],
				}),
			),
		).toEqual({ complete: true, changed: false, observed_at: NOW, health });
		expect(snapshot("malformed")).toEqual({
			complete: null,
			changed: null,
			observed_at: null,
			health: { status: null, fresh_until: null, retry_after_seconds: null },
		});
	}));

it("allows SQL functions, quoted text and commented EXPLAIN while rejecting writes and malformed pragmas", () =>
	fixture("readonly", ({ repository }) => {
		expect(
			repository.queryDatabaseReadonly("SELECT replace('update', 'up', 're') AS value").rows,
		).toEqual([{ value: "redate" }]);
		expect(
			repository.queryDatabaseReadonly(
				"/* explain */ -- plan\nEXPLAIN QUERY PLAN SELECT * FROM courses",
			).row_count,
		).toBeGreaterThan(0);
		expect(
			repository.queryDatabaseReadonly("PRAGMA table_info('courses')").row_count,
		).toBeGreaterThan(0);
		for (const sql of [
			"PRAGMA page_size(8192)",
			"PRAGMA foreign_keys('off')",
			"PRAGMA integrity_check(1, 2)",
			"PRAGMA table_info(courses = ignored)",
			"PRAGMA index_list()",
			"PRAGMA page_count = 1",
			"SELECT replace('a', 'a', 'b'); REPLACE INTO courses (course_id) VALUES ('bad')",
			"/* leading comment */ WITH id AS (SELECT 1) DELETE FROM courses",
			"EXPLAIN QUERY PLAN UPDATE courses SET active = 0",
		])
			expect(() => repository.queryDatabaseReadonly(sql), sql).toThrow(/READONLY_SQL/);
	}));

it("rejects an overflowing repair before writing and deduplicates alerts across accounting updates", () =>
	fixture("budget", (_object, storage) => {
		const events: WriteBudgetAlertEvent[] = [];
		const makeGuard = () =>
			new WriteBudgetGuard(storage, "PAID_MIGRATION", {
				publish: (event) => events.push(event),
			});
		const guard = makeGuard();
		const now = new Date();
		const period = now.toISOString().slice(0, 7);
		const before = guard.status(now);
		expect(() =>
			guard.repairState({
				period,
				usedRows: Number.MAX_SAFE_INTEGER,
				reason: "audited access recovery",
				actor: "test",
				now,
			}),
		).toThrow("WRITE_BUDGET_RECOVERY_USAGE_INVALID");
		expect(guard.status(now)).toEqual(before);
		for (const usage of [
			WRITE_BUDGET_PROFILES.PAID_MIGRATION.warning,
			WRITE_BUDGET_PROFILES.PAID_MIGRATION.hardStop,
		]) {
			seedBudget(storage, "PAID_MIGRATION", period, usage);
			makeGuard().status(now);
			storage.sql.exec(
				"UPDATE write_budget_state SET used_rows = used_rows + 1, updated_at = ?",
				new Date(now.getTime() + 1).toISOString(),
			);
			makeGuard().status(new Date(now.getTime() + 1));
		}
		expect(events.map((event) => event.code)).toEqual([
			"WRITE_BUDGET_WARNING",
			"WRITE_BUDGET_WARNING",
			"WRITE_BUDGET_EXHAUSTED",
			"WRITE_BUDGET_EXHAUSTED",
		]);
		expect(events[0].event_id).toBe(events[1].event_id);
		expect(events[2].event_id).toBe(events[3].event_id);
	}));
