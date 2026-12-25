import { seedBudget } from "./helpers/write-budget.ts";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { applySccMigrations, type SccDurableObject } from "../src/scc-sqlite.ts";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
const now = "2026-09-08T12:00:00.000Z";
it("direct captures preserve verbatim provenance and ordinary lifecycle, permanently deduplicating retries", async () => {
	const stub = env.SCC_SQLITE.getByName("direct-capture-lifecycle");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const repo = object.repository;
		for (const source of ["WATCHOS", "CHROMEBOOK"]) {
			const input = {
				mutation_id: `direct_capture_${source}`,
				raw_text: "  finish weird bio chart tomorrow\n" + "x".repeat(600),
				source,
				captured_at: now,
				timezone: "America/New_York",
			};
			const first = repo.captureTodo(input, () => now) as any;
			expect(first.task).toMatchObject({
				task_scope: "GENERAL",
				status: "ACTIVE",
				section_id: null,
				capture: {
					raw_text: input.raw_text,
					source,
					captured_at: now,
					timezone: "America/New_York",
					received_at: now,
				},
			});
			expect(first.task.title).toHaveLength(500);
			expect(repo.captureTodo(input, () => now)).toMatchObject({
				replay: true,
				changed: false,
			});
			const read = () =>
				planningContext(
					repo.phase4Context("2026-09-01", "2026-09-15", "2026-09-08", new Date(now))
						.context as any,
				).then(fastPlanningContext) as Promise<any>;
			expect(
				(await read()).planning_evidence.general_todos.find(
					(task: any) => task.task_id === first.task.task_id,
				).capture.raw_text,
			).toBe(input.raw_text);
			const transition = (status: string, id: string, version?: number) =>
				repo.mutateManualTask(
					{
						mutation_id: id,
						operation: "set_manual_task_status",
						input: {
							task_id: first.task.task_id,
							status,
							...(version === undefined ? {} : { expected_version: version }),
						},
						updated_by: "test",
					},
					() => now,
				) as any;
			const done = transition("DONE", `done_${source}`, first.entity_version);
			expect(
				(await read()).planning_evidence.general_todos.some(
					(task: any) => task.task_id === first.task.task_id,
				),
			).toBe(false);
			expect(() => transition("ACTIVE", `stale_${source}`, first.entity_version)).toThrow();
			transition("ACTIVE", `undo_${source}`, done.entity_version);
			repo.mutateManualTask(
				{
					mutation_id: `delete_${source}`,
					operation: "delete_manual_task",
					input: { task_id: first.task.task_id },
					updated_by: "test",
				},
				() => now,
			);
			state.storage.sql.exec(
				"DELETE FROM mutation_receipts WHERE mutation_id=?",
				input.mutation_id,
			);
			expect(repo.captureTodo(input, () => now)).toMatchObject({
				replay: true,
				task: { status: "DELETED" },
			});
			expect(() => repo.captureTodo({ ...input, raw_text: "different" }, () => now)).toThrow(
				"Idempotency conflict",
			);
		}
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM manual_tasks").one().n).toBe(2);
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM inbox_entries").one().n).toBe(0);
	});
});
it("schema 15 drains only pending legacy captures once, retaining the archive and exact provenance", async () => {
	const stub = env.SCC_SQLITE.getByName("direct-capture-migrate");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const sql = state.storage.sql;
		sql.exec("DROP INDEX legacy_capture_id");
		sql.exec("ALTER TABLE inbox_entries DROP COLUMN capture_id");
		sql.exec("DROP INDEX manual_tasks_capture_id");
		sql.exec("ALTER TABLE manual_tasks DROP COLUMN capture_id");
		sql.exec("ALTER TABLE manual_tasks DROP COLUMN capture_json");
		sql.exec("ALTER TABLE manual_tasks DROP COLUMN activate_at");
		sql.exec("DROP TABLE completion_provenance");
		sql.exec("DELETE FROM _sql_schema_migrations WHERE version=17");
		sql.exec("DROP TABLE IF EXISTS assessment_acknowledgements");
		sql.exec("DELETE FROM _sql_schema_migrations WHERE version=18");
		sql.exec("DROP TABLE IF EXISTS assessment_classifications");
		sql.exec("DROP TABLE IF EXISTS assessment_prompts");
		sql.exec("DROP TABLE IF EXISTS work_notes");
		sql.exec("DELETE FROM _sql_schema_migrations WHERE version=20");
		sql.exec("DELETE FROM _sql_schema_migrations WHERE version=19");
		sql.exec("DELETE FROM _sql_schema_migrations WHERE version=16");
		sql.exec("DELETE FROM _sql_schema_migrations WHERE version=15");
		for (const [id, status] of [
			["pending", "NEW"],
			["processed", "APPLIED"],
			["dismissed", "DISMISSED"],
		])
			sql.exec(
				"INSERT INTO inbox_entries(id,created_at,captured_at,raw_text,source,status,processed_at) VALUES(?,?,?,?,?,?,?)",
				id,
				now,
				now,
				"  exact raw\ntext  ",
				"WATCHOS",
				status,
				status === "NEW" ? null : now,
			);
		const entry = {
			id: "pending",
			raw_text: "  exact raw\ntext  ",
			source: "WATCHOS",
			captured_at: now,
		};
		sql.exec(
			"INSERT INTO mutation_receipts VALUES(?,?,?,?,?,?)",
			"legacy_pending_id",
			"legacy",
			"capture_inbox_entry",
			JSON.stringify({ entry }),
			now,
			1,
		);
		expect(applySccMigrations(state.storage, 15)).toBe(15);
		expect(applySccMigrations(state.storage, 15)).toBe(15);
		expect(sql.exec("SELECT COUNT(*) n FROM manual_tasks").one().n).toBe(1);
		expect(sql.exec("SELECT COUNT(*) n FROM inbox_entries").one().n).toBe(3);
		expect(sql.exec("SELECT COUNT(*) n FROM inbox_entries WHERE status='NEW'").one().n).toBe(0);
		expect(
			object.repository.captureTodo(
				{
					mutation_id: "legacy_pending_id",
					raw_text: entry.raw_text,
					source: "WATCHOS",
					captured_at: now,
				},
				() => now,
			),
		).toMatchObject({
			replay: true,
			task: {
				status: "ACTIVE",
				task_scope: "GENERAL",
				capture: { raw_text: entry.raw_text, legacy_inbox_id: "pending" },
			},
		});
	});
});

it("exact capture retries remain read-only at the write-budget hard stop", async () => {
	const stub = env.SCC_SQLITE.getByName("capture-replay-hard-stop");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const request = {
			mutation_id: "capture_budget_retry",
			raw_text: "remember this",
			source: "WATCHOS",
		};
		object.repository.captureTodo(request);
		const guard = object.writeBudget;
		const before = guard.status();
		seedBudget(state.storage, before.profile, before.period, before.hard_limit);
		expect(object.repository.captureTodo(request)).toMatchObject({
			replay: true,
			changed: false,
		});
		expect(guard.status().used_rows).toBe(before.hard_limit);
		expect(() => object.repository.captureTodo({ ...request, raw_text: "different" })).toThrow(
			"Idempotency conflict",
		);
		expect(() =>
			object.repository.captureTodo({ ...request, mutation_id: "new_capture_at_limit" }),
		).toThrow("WRITE_BUDGET_EXHAUSTED");
	});
});

it("capture hour and client never assign a course; unscoped imports remain valid GENERAL todos", async () => {
	const stub = env.SCC_SQLITE.getByName("capture-no-schedule-inference");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject) => {
		for (const source of ["WATCHOS", "CHROMEBOOK"]) {
			for (const hour of [9, 11, 14, 20]) {
				const at = `2026-09-21T${String(hour).padStart(2, "0")}:00:00-04:00`;
				const result = object.repository.captureTodo(
					{
						mutation_id: `no_schedule_${source}_${hour}`,
						source,
						raw_text: "Finish the worksheet",
						captured_at: at,
						timezone: "America/New_York",
					},
					() => "2026-09-22T01:00:00.000Z",
				) as any;
				expect(result.task).toMatchObject({
					task_scope: "GENERAL",
					section_id: null,
					course_name: null,
					status: "ACTIVE",
				});
				expect(result.task.capture.schedule_hint).toBeUndefined();
			}
		}
	});
});
