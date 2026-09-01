import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import {
	applySccMigrations,
	SCC_SQLITE_SCHEMA_VERSION,
	type ManualTaskMutationRequest,
	type SccDurableObject,
	type SccRepository,
} from "../src/scc-sqlite.ts";

const T0 = "2026-08-30T04:30:00.000Z";
const T1 = "2026-08-30T05:30:00.000Z";

async function withRepository<T>(
	name: string,
	callback: (repository: SccRepository, state: DurableObjectState) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`manual-task-${name}`);
	await stub.fetch("https://scc-sqlite.test/not-exposed");
	return runInDurableObject(stub, (instance: SccDurableObject, state) =>
		callback(instance.repository, state),
	);
}

function seedHighSchoolCourse(
	repository: SccRepository,
	sectionId = "section:stats",
	courseName = "AP Statistics",
): void {
	repository.insertCourse({
		course_id: `schoology:${sectionId}`,
		course_name: courseName,
		lms: "SCHOOLOGY",
		timezone: "America/New_York",
		active: true,
		metadata_json: JSON.stringify({ section_id: sectionId }),
		created_at: T0,
		updated_at: T0,
	});
}

function mutation(
	mutationId: string,
	operation: ManualTaskMutationRequest["operation"],
	input: Record<string, unknown>,
): ManualTaskMutationRequest {
	return {
		mutation_id: mutationId,
		operation,
		input,
		updated_by: "manual-task-test",
	};
}

function create(
	repository: SccRepository,
	mutationId: string,
	input: Record<string, unknown> = {},
	now = T0,
) {
	return repository.mutateManualTask(
		mutation(mutationId, "create_manual_task", {
			section_id: "section:stats",
			title: "Outlines 1.0–1.4",
			due_at: "2026-09-04T23:59:00-04:00",
			...input,
		}),
		() => now,
	);
}

describe("ManualTask schema and canonical mutations", () => {
	it("applies the forward-only migration idempotently without changing imported tables", async () => {
		await withRepository("migration", (repository, state) => {
			seedHighSchoolCourse(repository);
			state.storage.sql.exec(
				`INSERT INTO work_items
				 (work_id, course_id, title, canonical_status, created_at, updated_at)
				 VALUES ('legacy-work', 'schoology:section:stats', 'Imported work', 'ACTIVE', ?, ?)`,
				T0,
				T0,
			);
			state.storage.sql.exec("DROP INDEX manual_tasks_section_status_due");
			state.storage.sql.exec("DROP INDEX manual_tasks_status_due");
			state.storage.sql.exec("DROP TABLE manual_tasks");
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
			state.storage.sql.exec(
				"UPDATE system_state SET state_value = '6' WHERE state_key = 'schema_version'",
			);

			expect(applySccMigrations(state.storage, 7, () => T1)).toBe(7);
			expect(applySccMigrations(state.storage, 7, () => T1)).toBe(7);
			expect(repository.schemaInfo().version).toBe(7);
			expect(applySccMigrations(state.storage, SCC_SQLITE_SCHEMA_VERSION, () => T1)).toBe(
				SCC_SQLITE_SCHEMA_VERSION,
			);
			expect(repository.schemaInfo().version).toBe(SCC_SQLITE_SCHEMA_VERSION);
			expect(repository.getById("work_items", "work_id", "legacy-work")?.title).toBe(
				"Imported work",
			);
			const indexes = state.storage.sql
				.exec<{ name: string }>(
					"SELECT name FROM sqlite_schema WHERE type = 'index' AND tbl_name = 'manual_tasks' ORDER BY name",
				)
				.toArray()
				.map((row) => row.name);
			expect(indexes).toEqual([
				"manual_tasks_section_status_due",
				"manual_tasks_status_due",
				"sqlite_autoindex_manual_tasks_1",
			]);
			expect(() =>
				state.storage.sql.exec(
					`INSERT INTO manual_tasks
					 (task_id, section_id, course_name, title, status, origin, created_at, updated_at)
					 VALUES ('bad-status', 'section:stats', 'AP Statistics', 'Task', 'INVALID', 'USER', ?, ?)`,
					T0,
					T0,
				),
			).toThrow();
			expect(() =>
				state.storage.sql.exec(
					`INSERT INTO manual_tasks
					 (task_id, section_id, course_name, title, status, origin, created_at, updated_at)
					 VALUES ('bad-origin', 'section:stats', 'AP Statistics', 'Task', 'ACTIVE', 'IMPORT', ?, ?)`,
					T0,
					T0,
				),
			).toThrow();
		});
	});

	it("creates a complete task using canonical course identity and validates structured input", async () => {
		await withRepository("create", (repository) => {
			seedHighSchoolCourse(repository);
			const result = create(repository, "manual_create_0001");
			expect(result).toMatchObject({
				authority: "SQLITE",
				changed: true,
				replay: false,
				downstream_mirror_required: false,
				generation: 1,
				entity_version: 1,
				task: {
					section_id: "section:stats",
					course_name: "AP Statistics",
					title: "Outlines 1.0–1.4",
					due_at: "2026-09-05T03:59:00.000Z",
					note: null,
					status: "ACTIVE",
					origin: "USER",
					created_at: T0,
					updated_at: T0,
				},
			});
			const task = result.task as Record<string, unknown>;
			expect(task.task_id).toMatch(
				/^manual-task:[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
			);
			expect(repository.count("manual_tasks")).toBe(1);
			expect(repository.count("google_mirror_outbox")).toBe(0);
			expect(repository.count("work_evidence")).toBe(0);
			expect(repository.count("reconciliation")).toBe(0);
			expect(repository.count("legacy_manual_done")).toBe(0);

			expect(() =>
				create(repository, "manual_unknown_01", { section_id: "unknown" }),
			).toThrow(/Unknown or inactive high-school section_id/);
			expect(() => create(repository, "manual_blank_title", { title: "   " })).toThrow(
				/title is required/,
			);
			expect(() =>
				create(repository, "manual_long_title", { title: "x".repeat(501) }),
			).toThrow(/title is too long/);
			expect(() =>
				create(repository, "manual_long_note_1", { note: "x".repeat(2001) }),
			).toThrow(/note is too long/);
			expect(() =>
				create(repository, "manual_natural_due", { due_at: "Thursday night" }),
			).toThrow(/exact ISO-8601 timestamp/);
			const undated = create(repository, "manual_undated_01", {
				title: "Bring calculator",
				due_at: null,
				note: null,
			});
			expect(undated.task).toMatchObject({ due_at: null, note: null });
		});
	});

	it("replays one logical create after ambiguity and allows intentional duplicates", async () => {
		await withRepository("idempotency", (repository) => {
			seedHighSchoolCourse(repository);
			expect(() =>
				repository.mutateManualTask(
					mutation("manual_interrupted", "create_manual_task", {
						section_id: "section:stats",
						title: "Outlines 1.0–1.4",
					}),
					() => T0,
					{ failAfterCanonicalWrite: true },
				),
			).toThrow("INJECTED_FAILURE_AFTER_CANONICAL_WRITE");
			expect(repository.count("manual_tasks")).toBe(0);

			const first = create(repository, "manual_retry_many");
			for (let index = 0; index < 5; index += 1) {
				const replay = create(repository, "manual_retry_many", {}, T1);
				expect(replay).toMatchObject({
					replay: true,
					generation: 1,
					task: { task_id: (first.task as Record<string, unknown>).task_id },
					writes: { application_rows: 0, metadata_rows: 0, estimated_rows: 0 },
				});
			}
			const duplicate = create(repository, "manual_duplicate_2");
			expect((duplicate.task as Record<string, unknown>).task_id).not.toBe(
				(first.task as Record<string, unknown>).task_id,
			);
			expect(repository.count("manual_tasks")).toBe(2);
			expect(repository.count("work_items")).toBe(0);
			expect(repository.count("work_evidence")).toBe(0);
			expect(repository.count("google_mirror_outbox")).toBe(0);
		});
	});

	it("patches only supplied fields, supports explicit clears, and resolves section changes", async () => {
		await withRepository("update", (repository) => {
			seedHighSchoolCourse(repository);
			seedHighSchoolCourse(repository, "section:physics", "AP Physics 1");
			const created = create(repository, "manual_update_create", { note: "Bring ruler" });
			const taskId = String((created.task as Record<string, unknown>).task_id);

			const titleOnly = repository.mutateManualTask(
				mutation("manual_update_title", "update_manual_task", {
					task_id: taskId,
					title: "Revised outlines",
				}),
				() => T1,
			);
			expect(titleOnly.task).toMatchObject({
				title: "Revised outlines",
				due_at: "2026-09-05T03:59:00.000Z",
				note: "Bring ruler",
				section_id: "section:stats",
			});
			const patched = repository.mutateManualTask(
				mutation("manual_update_fields", "update_manual_task", {
					task_id: taskId,
					due_at: null,
					note: null,
					section_id: "section:physics",
				}),
				() => "2026-08-30T06:30:00.000Z",
			);
			expect(patched.task).toMatchObject({
				section_id: "section:physics",
				course_name: "AP Physics 1",
				title: "Revised outlines",
				due_at: null,
				note: null,
				updated_at: "2026-08-30T06:30:00.000Z",
			});
			const replay = repository.mutateManualTask(
				mutation("manual_update_fields", "update_manual_task", {
					task_id: taskId,
					due_at: null,
					note: null,
					section_id: "section:physics",
				}),
				() => T1,
			);
			expect(replay).toMatchObject({ replay: true, task: patched.task });
			expect(() =>
				repository.mutateManualTask(
					mutation("manual_update_missing", "update_manual_task", {
						task_id: "manual-task:missing",
						title: "Nope",
					}),
				),
			).toThrow("Unknown manual task_id");
		});
	});

	it("supports done, undo, repeated status, and soft deletion without ManualDone", async () => {
		await withRepository("lifecycle", (repository) => {
			seedHighSchoolCourse(repository);
			const created = create(repository, "manual_lifecycle_create");
			const taskId = String((created.task as Record<string, unknown>).task_id);
			const done = repository.mutateManualTask(
				mutation("manual_lifecycle_done", "set_manual_task_status", {
					task_id: taskId,
					status: "DONE",
				}),
				() => T1,
			);
			expect(done.task).toMatchObject({ status: "DONE" });
			const repeatedDone = repository.mutateManualTask(
				mutation("manual_lifecycle_done_again", "set_manual_task_status", {
					task_id: taskId,
					status: "DONE",
				}),
				() => T1,
			);
			expect(repeatedDone).toMatchObject({ changed: false, task: { status: "DONE" } });
			const active = repository.mutateManualTask(
				mutation("manual_lifecycle_undo", "set_manual_task_status", {
					task_id: taskId,
					status: "ACTIVE",
				}),
				() => T1,
			);
			expect(active.task).toMatchObject({ status: "ACTIVE" });
			const deleted = repository.mutateManualTask(
				mutation("manual_lifecycle_delete", "delete_manual_task", { task_id: taskId }),
				() => T1,
			);
			expect(deleted.task).toMatchObject({ status: "DELETED" });
			const replay = repository.mutateManualTask(
				mutation("manual_lifecycle_delete", "delete_manual_task", { task_id: taskId }),
				() => T1,
			);
			expect(replay).toMatchObject({ replay: true, task: { status: "DELETED" } });
			expect(repository.getById("manual_tasks", "task_id", taskId)?.status).toBe("DELETED");
			expect(repository.count("manual_tasks")).toBe(1);
			expect(repository.count("legacy_manual_done")).toBe(0);
			expect(repository.count("manual_state")).toBe(0);
			expect(repository.count("google_mirror_outbox")).toBe(0);
		});
	});

	it("uses the dedicated Durable Object fast path without creating an outbox or alarm", async () => {
		const stub = env.SCC_SQLITE.getByName("manual-task-fast-path-endpoint");
		await stub.fetch("https://scc-sqlite.test/not-exposed");
		await runInDurableObject(stub, (instance: SccDurableObject) => {
			seedHighSchoolCourse(instance.repository);
		});
		const response = await stub.fetch("https://scc-sqlite.test/manual-tasks/mutate", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(
				mutation("manual_endpoint_create", "create_manual_task", {
					section_id: "section:stats",
					title: "Fast path",
				}),
			),
		});
		expect(response.ok).toBe(true);
		await runInDurableObject(stub, async (instance: SccDurableObject, state) => {
			expect(instance.repository.count("manual_tasks")).toBe(1);
			expect(instance.repository.count("google_mirror_outbox")).toBe(0);
			expect(await state.storage.getAlarm()).toBeNull();
		});
	});
});

describe("ManualTask context and integrity", () => {
	it("returns active bounded, undated, and recently overdue work alongside imported branches", async () => {
		await withRepository("context", (repository, state) => {
			seedHighSchoolCourse(repository);
			seedHighSchoolCourse(repository, "section:physics", "AP Physics 1");
			const active = create(repository, "manual_context_active", {
				title: "Outline 1.0-1.4",
				due_at: "2026-08-30T23:59:00-04:00",
			});
			create(repository, "manual_context_undated", {
				section_id: "section:physics",
				title: "Bring lab notebook",
				due_at: null,
			});
			create(repository, "manual_context_overdue", {
				title: "Recently overdue",
				due_at: "2026-08-29T23:59:00-04:00",
			});
			create(repository, "manual_context_old", {
				title: "Old overdue",
				due_at: "2026-08-20T23:59:00-04:00",
			});
			const done = create(repository, "manual_context_done", { title: "Finished" });
			repository.mutateManualTask(
				mutation("manual_context_done_status", "set_manual_task_status", {
					task_id: (done.task as Record<string, unknown>).task_id,
					status: "DONE",
				}),
			);
			const deleted = create(repository, "manual_context_deleted", { title: "Cancelled" });
			repository.mutateManualTask(
				mutation("manual_context_delete_status", "delete_manual_task", {
					task_id: (deleted.task as Record<string, unknown>).task_id,
				}),
			);

			repository.insertSource({
				source_id: "teacher:stats",
				course_id: "schoology:section:stats",
				source_type: "GOOGLE_DOC",
				source_title: "Stats plan",
				owner: "HOME",
				active: true,
				created_at: T0,
				updated_at: T0,
			});
			repository.insertSource({
				source_id: "schoology:stats",
				course_id: "schoology:section:stats",
				source_type: "SCHOOLOGY",
				source_title: "Schoology",
				owner: "SYSTEM",
				active: true,
				created_at: T0,
				updated_at: T0,
			});
			state.storage.sql.exec(
				`INSERT INTO collector_state
				 (source_id, provider, last_observed_at, last_complete_at, item_count, result_json, updated_at)
				 VALUES (?, 'SCHOOLOGY', ?, ?, 1, ?, ?)`,
				"schoology:stats",
				T0,
				T0,
				JSON.stringify({
					items: [
						{
							item_id: "schoology:assignment:section:stats:1",
							kind: "SCHOOLOGY_ASSIGNMENT",
							content: {
								section_id: "section:stats",
								title: "Outline 1.0-1.4",
								due: "2026-08-31T03:59:00.000Z",
							},
							provider_metadata: { section_id: "section:stats", provider_id: "1" },
						},
					],
				}),
				T0,
			);
			repository.insertSourceContext({
				source_context_id: "context:stats",
				source_ref: "SCCSRC1|HOME|section:stats|2026-08-30",
				source_id: "teacher:stats",
				course_id: "schoology:section:stats",
				section_id: "section:stats",
				course_name: "AP Statistics",
				context_date: "2026-08-30",
				context_text: "Outline 1.0-1.4",
				owner: "HOME",
				active: true,
				created_at: T0,
				updated_at: T0,
			});

			repository.insertCourse({
				course_id: "college:psych",
				course_name: "Introduction to Psychology",
				lms: "BLACKBOARD",
				timezone: "America/New_York",
				active: true,
				created_at: T0,
				updated_at: T0,
			});
			repository.insertSource({
				source_id: "blackboard:psych",
				course_id: "college:psych",
				source_type: "BLACKBOARD_ICS",
				source_title: "Blackboard",
				owner: "COLLEGE",
				active: true,
				created_at: T0,
				updated_at: T0,
			});
			repository.insertWorkItem({
				work_id: "work:identical-looking",
				course_id: "college:psych",
				title: "Outline 1.0-1.4",
				due_at: "2026-08-31T03:59:00.000Z",
				canonical_status: "ACTIVE",
				primary_source_id: "blackboard:psych",
				created_at: T0,
				updated_at: T0,
			});

			const context = repository.phase4Context(
				"2026-08-30",
				"2026-08-30",
				"2026-08-30",
				new Date("2026-08-30T04:30:00.000Z"),
			).context as Record<string, any>;
			expect(context.manual_tasks.map((task: any) => task.title)).toEqual([
				"Recently overdue",
				"Outline 1.0-1.4",
				"Bring lab notebook",
			]);
			expect(context.manual_tasks[1]).toMatchObject({
				task_id: (active.task as Record<string, unknown>).task_id,
				section_id: "section:stats",
				course_name: "AP Statistics",
				status: "ACTIVE",
				origin: "USER",
			});
			expect(context.source_context).toHaveLength(1);
			expect(context.schoology.courses.map((course: any) => course.section_id)).toEqual([
				"section:physics",
				"section:stats",
			]);
			expect(
				context.schoology.courses.find(
					(course: any) => course.section_id === "section:stats",
				).assignments,
			).toMatchObject([{ title: "Outline 1.0-1.4" }]);
			expect(context.college.work_items).toHaveLength(1);
			expect(context.college.work_items[0].title).toBe("Outline 1.0-1.4");
			expect(context.manual_tasks).toHaveLength(3);
		});
	});

	it("detects orphaned or malformed state without requiring Evidence", async () => {
		await withRepository("integrity", (repository, state) => {
			seedHighSchoolCourse(repository);
			create(repository, "manual_integrity_healthy");
			const healthy = repository.currentIntegrity(new Date(T0)) as Record<string, any>;
			expect(healthy.ok).toBe(true);
			expect(healthy.manual_tasks).toMatchObject({
				ok: true,
				total: 1,
				active: 1,
				orphaned_sections: [],
				malformed_tasks: [],
			});
			expect(JSON.stringify(healthy.manual_tasks)).not.toMatch(/evidence|reconciliation/i);

			state.storage.sql.exec(
				`INSERT INTO manual_tasks
				 (task_id, section_id, course_name, title, due_at, status, note, origin, created_at, updated_at)
				 VALUES ('manual-task:orphan', 'section:missing', 'Missing', 'Orphan', 'not-a-date',
				 'ACTIVE', NULL, 'USER', ?, ?)`,
				T0,
				T0,
			);
			const unhealthy = repository.currentIntegrity(new Date(T0)) as Record<string, any>;
			expect(unhealthy.ok).toBe(false);
			expect(unhealthy.manual_tasks.orphaned_sections).toEqual([
				{ section_id: "section:missing", task_count: 1 },
			]);
			expect(unhealthy.manual_tasks.malformed_tasks).toEqual([
				{ task_id: "manual-task:orphan", fields: ["due_at"] },
			]);
		});
	});
});
