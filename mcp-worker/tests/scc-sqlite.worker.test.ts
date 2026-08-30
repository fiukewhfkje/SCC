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
			).toEqual([1, 2, 3, 4, 5, 6, 7]);
			expect(repository.count("work_items")).toBe(0);
			expect(applySccMigrations(state.storage)).toBe(SCC_SQLITE_SCHEMA_VERSION);
			expect(repository.schemaInfo().migrations).toHaveLength(7);
			const tables = state.storage.sql
				.exec<{ name: string }>(
					"SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '_cf_%' ORDER BY name",
				)
				.toArray()
				.map((row) => row.name);
			expect(tables).toEqual([
				"_sql_schema_migrations",
				"collector_state",
				"courses",
				"google_mirror_outbox",
				"legacy_manual_done",
				"manual_entity_versions",
				"manual_notes",
				"manual_state",
				"manual_tasks",
				"mutation_receipts",
				"reconciliation",
				"source_context",
				"source_health",
				"sources",
				"system_state",
				"work_evidence",
				"work_items",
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
