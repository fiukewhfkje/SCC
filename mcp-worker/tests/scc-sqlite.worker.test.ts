import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import {
	applySccMigrations,
	SCC_SQLITE_SCHEMA_VERSION,
	type SccDurableObject,
	type SccRepository,
} from "../src/scc-sqlite.ts";

const NOW = "2026-08-27T16:00:00.000Z";
const LATER = "2026-08-27T17:00:00.000Z";
const COURSE_ID = "college:psy1100:au26";
const SOURCE_ID = "src:college:psy1100:au26:blackboard-ics";
const WORK_ID = "work:09f4e290-exact-logical-id";

async function withRepository<T>(
	name: string,
	callback: (repository: SccRepository, state: DurableObjectState) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(name);
	await stub.fetch("https://scc-sqlite.test/not-exposed");
	return runInDurableObject(stub, (instance: SccDurableObject, state) =>
		callback(instance.repository, state),
	);
}

function seedCourse(repository: SccRepository): void {
	repository.insertCourse({
		course_id: COURSE_ID,
		institution: "COLLEGE",
		course_code: "PSY 1100",
		course_name: "Introduction to Psychology",
		term: "AU26",
		lms: "BLACKBOARD",
		timezone: "America/New_York",
		active: true,
		created_at: NOW,
		updated_at: NOW,
	});
}

function seedSource(repository: SccRepository): void {
	repository.insertSource({
		source_id: SOURCE_ID,
		course_id: COURSE_ID,
		source_type: "BLACKBOARD_ICS",
		source_title: "Blackboard calendar",
		owner: "COLLEGE",
		origin: "WORKER_SECRET",
		refresh_mode: "PT4H",
		last_checked_at: NOW,
		last_imported_at: NOW,
		active: true,
		created_at: NOW,
		updated_at: NOW,
	});
}

function seedWork(repository: SccRepository): void {
	repository.insertWorkItem({
		work_id: WORK_ID,
		course_id: COURSE_ID,
		title: "Chapter 1 SmartBook",
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_mode: "DUE_AT",
		due_at: "2026-09-08T03:59:00.000Z",
		canonical_status: "ACTIVE",
		primary_source_id: SOURCE_ID,
		created_at: NOW,
		updated_at: NOW,
	});
}

describe("SCC Durable Object SQLite foundation", () => {
	it("initializes an empty database at the latest version and repeats migrations safely", async () => {
		await withRepository("empty-init", (repository, state) => {
			expect(repository.schemaInfo().version).toBe(SCC_SQLITE_SCHEMA_VERSION);
			expect(
				repository.schemaInfo().migrations.map((migration) => migration.version),
			).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
			expect(repository.count("work_items")).toBe(0);
			expect(applySccMigrations(state.storage)).toBe(SCC_SQLITE_SCHEMA_VERSION);
			expect(repository.schemaInfo().migrations).toHaveLength(20);
			const tables = state.storage.sql
				.exec<{ name: string }>(
					"SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '_cf_%' ORDER BY name",
				)
				.toArray()
				.map((row) => row.name);
			expect(tables).toEqual([
				"_sql_schema_migrations",
				"assessment_acknowledgements",
				"assessment_classifications",
				"assessment_prompts",
				"collector_state",
				"completion_aliases",
				"completion_provenance",
				"courses",
				"inbox_entries",
				"legacy_manual_done",
				"manual_entity_versions",
				"manual_notes",
				"manual_state",
				"manual_tasks",
				"mutation_receipts",
				"reconciliation",
				"source_context",
				"source_context_history",
				"source_context_history_certifications",
				"source_document_context",
				"source_document_context_history",
				"source_health",
				"sources",
				"system_state",
				"work_evidence",
				"work_items",
				"work_notes",
				"write_budget_state",
			]);
		});
	});

	it("upgrades a version-one database without replaying version one", async () => {
		await withRepository("version-upgrade", (_repository, state) => {
			const objects = state.storage.sql
				.exec<{ type: string; name: string }>(
					"SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY type, name",
				)
				.toArray();
			for (const object of objects.filter((entry) => entry.type === "index")) {
				state.storage.sql.exec(`DROP INDEX ${object.name}`);
			}
			for (const object of objects.filter((entry) => entry.type === "table").reverse()) {
				state.storage.sql.exec(`DROP TABLE ${object.name}`);
			}
			expect(applySccMigrations(state.storage, 1, () => NOW)).toBe(1);
			expect(
				state.storage.sql
					.exec<{ state_value: string }>(
						"SELECT state_value FROM system_state WHERE state_key = 'schema_version'",
					)
					.one().state_value,
			).toBe("1");
			expect(applySccMigrations(state.storage, 2, () => LATER)).toBe(2);
			expect(
				state.storage.sql
					.exec<{ name: string }>(
						"SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'work_items_course_due'",
					)
					.toArray(),
			).toHaveLength(1);
			expect(
				state.storage.sql
					.exec<{ version: number }>(
						"SELECT version FROM _sql_schema_migrations ORDER BY version",
					)
					.toArray()
					.map((row) => row.version),
			).toEqual([1, 2]);
		});
	});

	it("upgrades certified Phase 6 schema version three with nullable assessment fields", async () => {
		await withRepository("version-four-upgrade", (_repository, state) => {
			state.storage.sql.exec("DROP TABLE completion_aliases");
			state.storage.sql.exec("DROP TABLE completion_provenance");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=17");
			state.storage.sql.exec("DROP TABLE IF EXISTS assessment_acknowledgements");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=18");
			state.storage.sql.exec("DROP TABLE IF EXISTS assessment_classifications");
			state.storage.sql.exec("DROP TABLE IF EXISTS assessment_prompts");
			state.storage.sql.exec("DROP TABLE IF EXISTS work_notes");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=20");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=19");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 16");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 15");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 14");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 13");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 12");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 11");
			state.storage.sql.exec("DROP TABLE inbox_entries");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 10");
			state.storage.sql.exec("DROP TABLE source_document_context_history");
			state.storage.sql.exec("DROP TABLE source_document_context");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 9");
			state.storage.sql.exec("ALTER TABLE source_context DROP COLUMN structure_json");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 8");
			state.storage.sql.exec("DROP TABLE source_context_history_certifications");
			state.storage.sql.exec("DROP TABLE source_context_history");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 7");
			state.storage.sql.exec("DROP TABLE manual_tasks");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 6");
			state.storage.sql.exec("DROP TABLE collector_state");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 5");
			state.storage.sql.exec("DROP INDEX work_items_assessment_date");
			for (const column of ["available_until", "available_from", "assessment_date"])
				state.storage.sql.exec(`ALTER TABLE work_items DROP COLUMN ${column}`);
			for (const column of [
				"observed_available_until",
				"observed_available_from",
				"observed_assessment_date",
			])
				state.storage.sql.exec(`ALTER TABLE work_evidence DROP COLUMN ${column}`);
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 4");
			state.storage.sql.exec(
				"UPDATE system_state SET state_value = '3' WHERE state_key = 'schema_version'",
			);
			expect(applySccMigrations(state.storage, 4, () => LATER)).toBe(4);
			const indexes = state.storage.sql
				.exec<{ name: string }>(
					"SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'work_items_assessment_date'",
				)
				.toArray();
			expect(indexes).toHaveLength(1);
			const workColumns = state.storage.sql
				.exec<{ name: string }>("PRAGMA table_info(work_items)")
				.toArray()
				.map((column) => column.name);
			expect(workColumns).toEqual(
				expect.arrayContaining(["assessment_date", "available_from", "available_until"]),
			);
			const evidenceColumns = state.storage.sql
				.exec<{ name: string }>("PRAGMA table_info(work_evidence)")
				.toArray()
				.map((column) => column.name);
			expect(evidenceColumns).toEqual(
				expect.arrayContaining([
					"observed_assessment_date",
					"observed_available_from",
					"observed_available_until",
				]),
			);
		});
	});

	it("migrates inactive teacher rows into certified history without changing current authority", async () => {
		await withRepository("teacher-history-upgrade", (repository, state) => {
			state.storage.sql.exec("DROP TABLE completion_aliases");
			state.storage.sql.exec("DROP TABLE completion_provenance");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=17");
			state.storage.sql.exec("DROP TABLE IF EXISTS assessment_acknowledgements");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=18");
			state.storage.sql.exec("DROP TABLE IF EXISTS assessment_classifications");
			state.storage.sql.exec("DROP TABLE IF EXISTS assessment_prompts");
			state.storage.sql.exec("DROP TABLE IF EXISTS work_notes");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=20");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=19");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 16");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 15");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 14");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 13");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 12");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 8");
			state.storage.sql.exec("DROP TABLE source_context_history_certifications");
			state.storage.sql.exec("DROP TABLE source_context_history");
			repository.insertCourse({
				course_id: "schoology:calc-bc",
				course_name: "AP Calculus BC",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: "1000000003" }),
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertSource({
				source_id: "legacy-source:SCHOOL:1000000003",
				course_id: "schoology:calc-bc",
				source_type: "GOOGLE_DOC",
				source_title: "BC Week 3",
				owner: "SCHOOL",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertSourceContext({
				source_context_id: "context:calc:week2:monday",
				source_ref: "SCCSRC1|SCHOOL|1000000003|2026-08-24",
				source_id: "legacy-source:SCHOOL:1000000003",
				course_id: "schoology:calc-bc",
				section_id: "1000000003",
				course_name: "AP Calculus BC",
				context_date: "2026-08-24",
				source_title: "BC Week 2",
				source_locator:
					"https://docs.google.com/document/d/fixtureCalcWeek2DocumentIdPlaceholder0001/edit",
				context_text: "Monday, 8/24 Chapter 1.2: Limits Graphically and Numerically",
				owner: "SCHOOL",
				origin: "SchoolSourceCache",
				observed_at: NOW,
				last_success_at: NOW,
				active: false,
				created_at: NOW,
				updated_at: NOW,
			});
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 9");
			state.storage.sql.exec("ALTER TABLE source_context DROP COLUMN structure_json");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 11");
			state.storage.sql.exec("DROP TABLE inbox_entries");
			state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version = 10");
			state.storage.sql.exec("DROP TABLE source_document_context_history");
			state.storage.sql.exec("DROP TABLE source_document_context");

			expect(applySccMigrations(state.storage, 9, () => LATER)).toBe(9);
			const history = state.storage.sql
				.exec<Record<string, any>>("SELECT * FROM source_context_history")
				.one();
			expect(history).toMatchObject({
				source_ref: "SCCSRC1|SCHOOL|1000000003|2026-08-24",
				context_date: "2026-08-24",
				source_title: "BC Week 2",
				context_text: "Monday, 8/24 Chapter 1.2: Limits Graphically and Numerically",
				structure_json: "{}",
			});
			expect(
				state.storage.sql
					.exec<{ history_id: string }>(
						"SELECT history_id FROM source_context_history_certifications",
					)
					.one().history_id,
			).toBe(history.history_id);
			expect(applySccMigrations(state.storage, 10, () => LATER)).toBe(10);
			expect(
				state.storage.sql
					.exec<{ total: number }>(
						"SELECT COUNT(*) AS total FROM source_document_context",
					)
					.one().total,
			).toBe(0);
			expect(
				state.storage.sql
					.exec<{ total: number }>(
						"SELECT COUNT(*) AS total FROM source_document_context_history",
					)
					.one().total,
			).toBe(0);
			expect(repository.currentIntegrity(new Date("2026-08-30T12:00:00.000Z"))).toMatchObject(
				{
					ok: true,
					source_history: { ok: true, total: 1, migration_certified: 1 },
				},
			);

			state.storage.sql.exec(
				"UPDATE source_context_history SET source_ref = 'corrupt' WHERE history_id = ?",
				history.history_id,
			);
			expect(repository.currentIntegrity(new Date("2026-08-30T12:00:00.000Z"))).toMatchObject(
				{
					ok: false,
					source_history: { ok: false },
				},
			);
		});
	});

	it("runs bounded database-wide read-only SQL and rejects every mutation path", async () => {
		await withRepository("readonly-sql", (repository) => {
			seedCourse(repository);
			const schema = repository.queryDatabaseReadonly(
				"SELECT name FROM sqlite_schema WHERE type IN ('table','view') ORDER BY name",
			);
			expect(schema.columns).toEqual(["name"]);
			expect(schema.rows).toEqual(
				expect.arrayContaining([{ name: "courses" }, { name: "source_context_history" }]),
			);
			expect(repository.queryDatabaseReadonly("PRAGMA table_info(courses)").rows).toEqual(
				expect.arrayContaining([expect.objectContaining({ name: "course_id" })]),
			);
			expect(
				repository.queryDatabaseReadonly(
					"WITH selected AS (SELECT course_id FROM courses) SELECT * FROM selected",
				).rows,
			).toEqual([{ course_id: COURSE_ID }]);
			expect(
				repository.queryDatabaseReadonly(
					"EXPLAIN QUERY PLAN SELECT * FROM courses WHERE course_id = 'missing'",
				).row_count,
			).toBeGreaterThan(0);
			expect(
				repository.queryDatabaseReadonly(
					"SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
					1,
				),
			).toMatchObject({ row_count: 1, truncated: true, max_rows: 1 });

			expect(
				repository.queryDatabaseReadonly(
					"SELECT CASE WHEN 1=1 THEN 'yes' ELSE 'no' END AS result",
				).rows,
			).toEqual([{ result: "yes" }]);
			for (const sql of [
				"INSERT INTO courses (course_id) VALUES ('bad')",
				"UPDATE courses SET course_name = 'bad'",
				"DELETE FROM courses",
				"REPLACE INTO courses (course_id) VALUES ('bad')",
				"CREATE TABLE bad (id TEXT)",
				"DROP TABLE courses",
				"ALTER TABLE courses ADD COLUMN bad TEXT",
				"VACUUM",
				"ATTACH DATABASE 'bad.db' AS bad",
				"DETACH DATABASE main",
				"BEGIN",
				"END",
				"SELECT 1; END",
				"PRAGMA user_version = 9",
				"WITH doomed AS (SELECT course_id FROM courses) DELETE FROM courses",
				"SELECT course_id FROM courses; DELETE FROM courses",
			]) {
				expect(() => repository.queryDatabaseReadonly(sql), sql).toThrow(/READONLY_SQL/);
			}
			expect(repository.getById("courses", "course_id", COURSE_ID)?.course_name).toBe(
				"Introduction to Psychology",
			);
			expect(() => repository.queryDatabaseReadonly("SELECT * FROM missing_table")).toThrow();
			seedSource(repository);
			expect(repository.getById("sources", "source_id", SOURCE_ID)).not.toBeNull();
		});
	});

	it("round-trips stable IDs exactly, enforces logical uniqueness, and keeps evidence relational", async () => {
		await withRepository("stable-identities", (repository) => {
			seedCourse(repository);
			seedSource(repository);
			seedWork(repository);
			repository.insertWorkEvidence({
				evidence_id: "evidence:fa69a5a0",
				work_id: WORK_ID,
				course_id: COURSE_ID,
				source_id: SOURCE_ID,
				source_item_id: "gradebook:week-01:ch1-smartbook",
				observed_title: "Chapter 1 SmartBook",
				observed_due_at: "2026-09-08T03:59:00.000Z",
				source_anchor: "VEVENT UID",
				observed_at: NOW,
				active: true,
			});

			expect(repository.getById("work_items", "work_id", WORK_ID)?.work_id).toBe(WORK_ID);
			expect(
				repository.getById("work_evidence", "evidence_id", "evidence:fa69a5a0")?.work_id,
			).toBe(WORK_ID);
			expect(() => seedWork(repository)).toThrow();
			expect(() =>
				repository.insertWorkEvidence({
					evidence_id: "evidence:different-id",
					course_id: COURSE_ID,
					source_id: SOURCE_ID,
					source_item_id: "gradebook:week-01:ch1-smartbook",
					observed_at: NOW,
					active: true,
				}),
			).toThrow();
		});
	});

	it("supports unlinked evidence and makes source disappearance non-destructive", async () => {
		await withRepository("source-disappearance", (repository) => {
			seedCourse(repository);
			seedSource(repository);
			seedWork(repository);
			repository.insertWorkEvidence({
				evidence_id: "evidence:linked",
				work_id: WORK_ID,
				course_id: COURSE_ID,
				source_id: SOURCE_ID,
				source_item_id: "gradebook:linked",
				observed_at: NOW,
				active: true,
			});
			repository.insertWorkEvidence({
				evidence_id: "evidence:unlinked",
				work_id: null,
				course_id: COURSE_ID,
				source_id: SOURCE_ID,
				source_item_id: "calendar:unlinked",
				observed_at: NOW,
				active: true,
			});

			expect(
				repository.getById("work_evidence", "evidence_id", "evidence:unlinked")?.work_id,
			).toBeNull();
			expect(repository.markMissingEvidenceInactive(SOURCE_ID, [])).toBe(2);
			expect(repository.count("work_items")).toBe(1);
			expect(repository.getById("work_items", "work_id", WORK_ID)?.canonical_status).toBe(
				"ACTIVE",
			);
		});
	});

	it("isolates manual state, source-ref notes, reconciliation, health, and legacy completion", async () => {
		await withRepository("protected-concepts", (repository) => {
			seedCourse(repository);
			seedSource(repository);
			seedWork(repository);
			const sourceRef = "SCCSRC1|SCHOOL|calc-bc|2026-08-27";
			repository.insertSourceContext({
				source_context_id: "context:school:calc-bc:2026-08-27",
				source_ref: sourceRef,
				course_id: COURSE_ID,
				section_id: "calc-bc",
				course_name: "AP Calculus BC",
				context_date: "2026-08-27",
				context_text: "Limits review",
				owner: "SCHOOL",
				origin: "SchoolSourceCache",
				last_success_at: NOW,
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.setManualState({
				work_id: WORK_ID,
				status: "DONE",
				status_set_at: NOW,
				manual_note: "Student authority",
				updated_at: NOW,
				updated_by: "user",
			});
			repository.setManualNote({
				source_ref: sourceRef,
				source_context_id: "context:school:calc-bc:2026-08-27",
				note: "Bring calculator.",
				created_at: NOW,
				updated_at: NOW,
				updated_by: "user",
			});
			repository.putReconciliation({
				issue_id: "issue:due-conflict",
				course_id: COURSE_ID,
				work_id: WORK_ID,
				source_id: SOURCE_ID,
				issue_type: "CONFLICTING_DUE_DATE",
				severity: "WARNING",
				status: "OPEN",
				created_at: NOW,
				updated_at: NOW,
			});
			repository.putReconciliation({
				issue_id: "issue:due-conflict",
				course_id: COURSE_ID,
				work_id: WORK_ID,
				source_id: SOURCE_ID,
				issue_type: "CONFLICTING_DUE_DATE",
				severity: "WARNING",
				status: "RESOLVED",
				created_at: NOW,
				updated_at: LATER,
				resolved_at: LATER,
			});
			repository.putSourceHealth({
				health_id: "health:blackboard-ics",
				source_id: SOURCE_ID,
				owner: "COLLEGE",
				status: "FAILED_USING_LAST_KNOWN_GOOD",
				warning_code: "REFRESH_FAILED",
				last_attempt_at: LATER,
				last_success_at: NOW,
				last_error: "Safe redacted failure",
				last_known_good_at: NOW,
				has_last_known_good: true,
				ttl_seconds: 14_400,
				updated_at: LATER,
			});
			repository.setLegacyManualDone({
				item_key: "schoology:1000000001:12345",
				done: false,
				marked_at: NOW,
				note: "Explicit false remains meaningful",
				course_name: "AP Physics 1",
				title: "Motion lab",
				updated_at: NOW,
			});

			expect(repository.count("manual_state")).toBe(1);
			expect(repository.count("manual_notes")).toBe(1);
			expect(repository.count("legacy_manual_done")).toBe(1);
			expect(repository.getById("manual_notes", "source_ref", sourceRef)?.note).toBe(
				"Bring calculator.",
			);
			expect(repository.getById("manual_state", "work_id", WORK_ID)?.manual_note).toBe(
				"Student authority",
			);
			expect(
				repository.getById("reconciliation", "issue_id", "issue:due-conflict")?.resolved_at,
			).toBe(LATER);
			expect(
				repository.getById("source_health", "health_id", "health:blackboard-ics")
					?.has_last_known_good,
			).toBe(1);
			expect(repository.getById("courses", "course_id", COURSE_ID)?.timezone).toBe(
				"America/New_York",
			);
			expect(repository.getById("work_items", "work_id", WORK_ID)?.due_at).toBe(
				"2026-09-08T03:59:00.000Z",
			);
			expect(
				repository.getById("legacy_manual_done", "item_key", "schoology:1000000001:12345")
					?.done,
			).toBe(0);
		});
	});
});
