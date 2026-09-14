import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import type { SccDurableObject, ManualTaskMutationRequest } from "../src/scc-sqlite.ts";
import { buildSqliteGoogleContext } from "../src/phase4-shadow.ts";
import { planningContext } from "../src/planning-context.ts";
const before = "2026-10-12T12:00:00.000Z",
	activation = "2026-10-13T12:00:00.000Z";
it("future GENERAL lifecycle is time-derived, independently due, versioned, replayable and soft deleted", async () => {
	const stub = env.SCC_SQLITE.getByName("future-todo-lifecycle");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const repo = object.repository;
		let n = 0;
		const mutate = (
			operation: ManualTaskMutationRequest["operation"],
			input: Record<string, unknown>,
			id = `future_todo_${++n}`,
		) =>
			repo.mutateManualTask(
				{ mutation_id: id, operation, input, updated_by: "test" },
				() => before,
			);
		const task = (result: Record<string, unknown>) => result.task as Record<string, unknown>;
		expect(task(mutate("create_todo", { title: "Ordinary" })).status).toBe("ACTIVE");
		const input = {
			title: "Check NHS results",
			status: "PENDING",
			activate_at: activation,
			due_at: "2026-10-14T12:00:00Z",
		};
		const created = mutate("create_todo", input, "future_create_id");
		const id = task(created).task_id;
		expect(task(created).status).toBe("PENDING");
		expect(mutate("create_todo", input, "future_create_id").replay).toBe(true);
		const read = (at: string) =>
			buildSqliteGoogleContext(
				state.storage.sql,
				"2026-10-12",
				"2026-10-15",
				"2026-10-12",
				new Date(at),
			).context;
		const planningBefore = await planningContext(read(before));
		expect(planningBefore.todos.map((t) => t.task_id)).not.toContain(id);
		expect(planningBefore.pending_todos.map((t) => t.task_id)).toContain(id);
		expect((await planningContext(read(activation))).todos.map((t) => t.task_id)).toContain(id);
		expect(
			state.storage.sql
				.exec("SELECT status FROM manual_tasks WHERE task_id=?", String(id))
				.one().status,
		).toBe("ACTIVE");
		const postponed = task(
			mutate("update_manual_task", { task_id: id, activate_at: "2026-11-01T12:00:00Z" }),
		);
		expect(postponed.status).toBe("PENDING");
		expect(postponed.due_at).toBe("2026-10-14T12:00:00.000Z");
		expect(task(mutate("update_manual_task", { task_id: id, activate_at: null })).status).toBe(
			"ACTIVE",
		);
		expect(
			task(
				mutate("set_manual_task_status", {
					task_id: id,
					status: "PENDING",
					activate_at: activation,
				}),
			).status,
		).toBe("PENDING");
		expect(
			task(mutate("set_manual_task_status", { task_id: id, status: "ACTIVE" })).status,
		).toBe("ACTIVE");
		mutate("update_manual_task", { task_id: id, activate_at: activation });
		expect(task(mutate("set_manual_task_status", { task_id: id, status: "DONE" })).status).toBe(
			"DONE",
		);
		expect(
			task(mutate("set_manual_task_status", { task_id: id, status: "ACTIVE" })).status,
		).toBe("ACTIVE");
		expect(task(mutate("delete_manual_task", { task_id: id })).status).toBe("DELETED");
		expect(
			state.storage.sql
				.exec("SELECT COUNT(*) n FROM manual_tasks WHERE task_id=?", String(id))
				.one().n,
		).toBe(1);
		expect(
			task(
				mutate("set_manual_task_status", {
					task_id: id,
					status: "PENDING",
					activate_at: activation,
				}),
			).status,
		).toBe("PENDING");
		expect(() =>
			mutate("update_manual_task", { task_id: id, activate_at: null, expected_version: 0 }),
		).toThrow("STALE_VERSION");
	});
});
for (const input of [
	{ status: "PENDING" },
	{ status: "BOGUS" },
	{ activate_at: "next month" },
	{ activate_at: "2026-02-30T12:00:00Z" },
	{ activate_at: "2026-10-13" },
])
	it(`rejects invalid future todo ${JSON.stringify(input)}`, async () => {
		const stub = env.SCC_SQLITE.getByName(`invalid-future-${JSON.stringify(input)}`);
		await stub.fetch("https://test.invalid/init");
		await runInDurableObject(stub, (object: SccDurableObject) =>
			expect(() =>
				object.repository.mutateManualTask({
					mutation_id: "invalid_future_01",
					operation: "create_todo",
					input: { title: "Future", ...input },
					updated_by: "test",
				}),
			).toThrow(),
		);
	});
