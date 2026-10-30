import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import {
	SccRepository,
	type SccDurableObject,
	type SccManualMutationOperation,
	type SccSql,
} from "../src/scc-sqlite.ts";
import { WriteBudgetGuard } from "../src/write-budget.ts";

const now = "2026-10-29T22:00:00.000Z";

// Real workerd SQLite counters, including reads by writes and the budget guard.
// Retain cursors and sample after consumption: rowsRead at exec() undercounts SELECTs.
function meter(storage: DurableObjectStorage) {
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
	return {
		repo,
		measure<T>(operation: () => T) {
			queries.length = 0;
			const started = performance.now();
			const result = operation();
			return {
				result,
				elapsed_ms: performance.now() - started,
				queries: queries.length,
				rows: queries.reduce((sum, { cursor }) => sum + cursor.rowsRead, 0),
				writes: queries.reduce((sum, { cursor }) => sum + cursor.rowsWritten, 0),
				identity_scans: queries.filter(({ query }) =>
					query.includes("json_each(collector_state.result_json"),
				).length,
				provenance_scans: queries.filter(
					({ query }) =>
						query ===
						"SELECT identity_key,direct_done,inherited_done,updated_at FROM completion_provenance",
				).length,
			};
		},
	};
}

const sizes = [
	[20, 100, 100, 2],
	[100, 100, 100, 2],
	[300, 100, 100, 2],
	[100, 300, 100, 2],
	[100, 100, 300, 2],
	[100, 100, 100, 4],
	[300, 1000, 300, 2],
] as const;

for (const [completions, evidence, events, members] of sizes) {
	it(`bounds completion reads C=${completions} E=${evidence} J=${events} G=${members}`, async () => {
		const stub = env.SCC_SQLITE.getByName(
			`read-cost-${completions}-${evidence}-${events}-${members}`,
		);
		await stub.fetch("https://test.invalid/init");
		const results = await runInDurableObject(stub, (_object: SccDurableObject, state) => {
			const seed = new SccRepository(state.storage);
			seed.insertCourse({
				course_id: "c",
				course_name: "AP CSA",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: '{"section_id":"c"}',
				created_at: now,
				updated_at: now,
			});
			seed.insertSource({
				source_id: "s",
				course_id: "c",
				source_type: "SCHOOLOGY_API",
				owner: "HOME",
				active: true,
				created_at: now,
				updated_at: now,
			});
			for (let i = 0; i < evidence; i++) {
				seed.insertWorkItem({
					work_id: `w${i}`,
					course_id: "c",
					title: `Homework ${i}`,
					canonical_status: "ACTIVE",
					created_at: now,
					updated_at: now,
				});
				seed.insertWorkEvidence({
					evidence_id: `e${i}`,
					work_id: `w${i}`,
					course_id: "c",
					source_id: "s",
					source_item_id: `schoology:event:${i}`,
					source_text: JSON.stringify({ type: "assignment", assignment_id: `a${i}` }),
					observed_at: now,
					active: true,
				});
			}
			state.storage.sql.exec(
				"INSERT INTO collector_state(source_id,provider,last_observed_at,result_json,updated_at) VALUES (?,'SCHOOLOGY',?,?,?)",
				"s",
				now,
				JSON.stringify({
					items: Array.from({ length: events }, (_, i) => ({
						kind: "SCHOOLOGY_EVENT",
						content: {
							type: "assignment",
							section_id: "c",
							event_id: String(i),
							assignment_id: `a${i}`,
						},
					})),
				}),
				now,
			);
			for (let i = 0; i < completions; i++)
				seed.setLegacyManualDone({
					item_key: `history-${i}`,
					title: `Completed ${i}`,
					done: true,
					marked_at: now,
					updated_at: now,
				});
			const measured = meter(state.storage);
			let n = 0;
			const request = (
				operation: SccManualMutationOperation,
				input: Record<string, unknown>,
				id = `read_mutation_${++n}`,
			) => ({ mutation_id: id, operation, input, updated_by: "test" });
			const results: Array<Record<string, unknown>> = [];
			const run = (name: string, req: ReturnType<typeof request>) => {
				const { result, ...cost } = measured.measure(() =>
					measured.repo.mutateManual(req, () => now),
				);
				results.push({ name, ...cost });
				return result as any;
			};
			const link = request("link_equivalence", {
				item_keys: [
					"source:runestone",
					"schoology:assignment:c:a0",
					...Array.from({ length: members - 2 }, (_, i) => `source:extra-${i}`),
				],
			});
			expect(run("link_equivalence", link).new_equivalence_links).toHaveLength(members);
			expect(run("receipt_replay", link).replay).toBe(true);
			expect(run("repeated_link", request("link_equivalence", link.input)).changed).toBe(
				false,
			);
			run(
				"second_link",
				request("link_equivalence", {
					item_keys: ["source:loops", "schoology:assignment:c:a1"],
				}),
			);
			const done = run("mark_done", request("mark_done", { item_key: "source:runestone" }));
			expect(
				done.equivalence_members.find((m: any) => m.identity_key === "source:runestone")
					.completion_effect,
			).toBe("DIRECT_DONE");
			expect(
				done.equivalence_members.find((m: any) => m.identity_key === "work:w0")
					.completion_effect,
			).toBe("INHERITED_DONE");
			const independent = run(
				"set_work_status",
				request("set_work_status", { work_id: "w0", status: "DONE" }),
			);
			expect(
				independent.equivalence_members.find((m: any) => m.identity_key === "work:w0")
					.completion_effect,
			).toBe("DIRECT_DONE");
			const undo = run(
				"unmark_done",
				request("unmark_done", { item_key: "source:runestone" }),
			);
			expect(
				undo.equivalence_members.every((m: any) => m.completion_effect === "LINKED_ONLY"),
			).toBe(true);
			const clear = run(
				"clear_equivalence",
				request("unmark_done", { item_key: "source:runestone", clear_equivalence: true }),
			);
			expect(clear.new_equivalence_links).toEqual([]);
			expect(
				state.storage.sql.exec("SELECT status FROM manual_state WHERE work_id='w0'").one()
					.status,
			).toBe("NOT_DONE");
			expect(results.find((r) => r.name === "receipt_replay")?.writes).toBe(0);
			expect(results.find((r) => r.name === "repeated_link")?.writes).toBeLessThan(10);
			return results;
		});
		console.log(
			"COMPLETION_READ_BENCHMARK",
			JSON.stringify({ completions, evidence, events, members, results }),
		);
		for (const cost of results) {
			expect(cost.identity_scans, String(cost.name)).toBeLessThanOrEqual(1);
			expect(cost.provenance_scans, String(cost.name)).toBeLessThanOrEqual(4);
			expect(cost.queries, String(cost.name)).toBeLessThan(250 + members * 30);
			expect(cost.rows, String(cost.name)).toBeLessThan(
				40 * (completions + evidence + events) + members * 1000,
			);
			expect(cost.writes, String(cost.name)).toBeLessThan(100 + members * 20);
		}
	}, 60_000);
}

it("refreshes mutation snapshots and combines provider claims without losing manual direct completion", async () => {
	const stub = env.SCC_SQLITE.getByName("completion-snapshot-semantics");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (_object: SccDurableObject, state) => {
		const seed = new SccRepository(state.storage);
		seed.insertCourse({
			course_id: "c",
			course_name: "Course",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			created_at: now,
			updated_at: now,
		});
		seed.insertSource({
			source_id: "s",
			course_id: "c",
			source_type: "SCHOOLOGY_API",
			owner: "HOME",
			active: true,
			created_at: now,
			updated_at: now,
		});
		const cache = (event: string, assignment: string) =>
			JSON.stringify({
				items: [
					{
						kind: "SCHOOLOGY_EVENT",
						content: {
							type: "assignment",
							section_id: "c",
							event_id: event,
							assignment_id: assignment,
						},
					},
				],
			});
		state.storage.sql.exec(
			"INSERT INTO collector_state(source_id,provider,last_observed_at,result_json,updated_at) VALUES ('s','SCHOOLOGY',?,?,?)",
			now,
			cache("e", "a"),
			now,
		);
		for (const [item_key, done] of [
			["schoology:event:e", true],
			["section:c:assignment:a", false],
		] as const)
			seed.setLegacyManualDone({ item_key, done, marked_at: now, updated_at: now });
		const capture = seed.captureTodo(
			{
				mutation_id: "snapshot_capture",
				raw_text: "Original capture",
				source: "CHATGPT",
				captured_at: now,
			},
			() => now,
		) as any;
		const manual = `manual:${capture.task.task_id}`;
		// Represents an existing DONE manual task without provenance, which linking bootstraps.
		state.storage.sql.exec(
			"UPDATE manual_tasks SET status='DONE' WHERE task_id=?",
			capture.task.task_id,
		);
		const measured = meter(state.storage);
		let n = 0;
		const run = (operation: SccManualMutationOperation, input: Record<string, unknown>) =>
			measured.measure(() =>
				measured.repo.mutateManual(
					{
						mutation_id: `snapshot_mutation_${++n}`,
						operation,
						input,
						updated_by: "test",
					},
					() => now,
				),
			);
		const linked = run("link_equivalence", {
			item_keys: [manual, "schoology:assignment:c:a", "source:teacher"],
		});
		expect(linked.identity_scans).toBe(1);
		expect(linked.provenance_scans).toBeLessThanOrEqual(3);
		const members = linked.result.equivalence_members as any[];
		for (const key of [manual, "schoology:assignment:c:a"])
			expect(members.find((m) => m.identity_key === key).completion_effect).toBe(
				"DIRECT_DONE",
			);
		expect(members.find((m) => m.identity_key === "source:teacher").completion_effect).toBe(
			"INHERITED_DONE",
		);
		const cleared = run("unmark_done", { item_key: "source:teacher", clear_equivalence: true });
		expect(cleared.identity_scans).toBe(1);
		expect(
			(cleared.result.equivalence_members as any[]).find((m) => m.identity_key === manual)
				.completion_effect,
		).toBe("DIRECT_DONE");
		expect(seed.getById("manual_tasks", "task_id", capture.task.task_id)?.status).toBe("DONE");
		expect(seed.getById("manual_tasks", "task_id", capture.task.task_id)?.title).toBe(
			"Original capture",
		);
		// A later collector rotation must be visible to the same repository instance.
		state.storage.sql.exec(
			"UPDATE collector_state SET result_json=? WHERE source_id='s'",
			cache("new-event", "new-assignment"),
		);
		const fresh = run("mark_done", { item_key: "schoology:event:new-event" });
		expect(fresh.identity_scans).toBe(1);
		expect(fresh.result.item_key).toBe("schoology:assignment:c:new-assignment");
	});
});
