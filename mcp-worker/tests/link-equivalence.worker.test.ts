import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { SccDurableObject, SccManualMutationOperation } from "../src/scc-sqlite.ts";
import { sourceTaskItemKey } from "../src/manual-done.ts";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { formatToolResult } from "../src/mcp-contract.ts";
const now = "2026-09-15T12:00:00.000Z";

it("links a reworded syllabus task to retained completion after the old source row disappears", async () => {
	const oldTask = { section_id: "c", title: "Complete Runestone Unit 2 exercises" };
	const replacement = { section_id: "c", title: "Runestone Unit 2: complete the exercises" };
	const oldKey = await sourceTaskItemKey(oldTask);
	const newKey = await sourceTaskItemKey(replacement);
	expect(newKey).not.toBe(oldKey);
	const stub = env.SCC_SQLITE.getByName("reworded-syllabus-equivalence");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject) => {
		const repo = object.repository;
		let n = 0;
		const mutate = (operation: SccManualMutationOperation, input: Record<string, unknown>) =>
			repo.mutateManual(
				{ mutation_id: `syllabus_rewrite_${++n}`, operation, input, updated_by: "test" },
				() => now,
			) as any;
		// Completion identities survive independently of current indexed teacher rows.
		mutate("mark_done", { item_key: oldKey, title: oldTask.title });
		const linked = mutate("link_equivalence", {
			item_keys: [oldKey, newKey],
			titles: { [oldKey]: oldTask.title, [newKey]: replacement.title },
		});
		expect(
			linked.equivalence_members.find((m: any) => m.identity_key === newKey)
				.completion_effect,
		).toBe("INHERITED_DONE");
		expect(linked.disclosure_required).toBe(true);
		expect(mutate("link_equivalence", { item_keys: [oldKey, newKey] }).changed).toBe(false);
		const undone = mutate("unmark_done", { item_key: newKey });
		expect(
			undone.equivalence_members.every((m: any) => m.completion_effect === "LINKED_ONLY"),
		).toBe(true);
		expect(undone.equivalence_item_keys).toContain(oldKey);
		const completed = mutate("mark_done", { item_key: newKey });
		expect(
			completed.equivalence_members.find((m: any) => m.identity_key === newKey)
				.completion_effect,
		).toBe("DIRECT_DONE");
		const corrected = mutate("unmark_done", { item_key: oldKey, clear_equivalence: true });
		expect(
			corrected.equivalence_members.find((m: any) => m.identity_key === newKey)
				.completion_effect,
		).toBe("DIRECT_DONE");
		expect(
			corrected.equivalence_members.find((m: any) => m.identity_key === oldKey)
				.completion_effect,
		).toBe("LINKED_ONLY");
		expect(repo.getById("legacy_manual_done", "item_key", oldKey)?.title).toBe(oldTask.title);
		expect(repo.getById("legacy_manual_done", "item_key", newKey)?.title).toBe(
			replacement.title,
		);
	});
});

for (const pair of [
	"teacher-provider",
	"teacher-work",
	"provider-work",
	"manual-teacher",
	"manual-provider",
	"manual-work",
]) {
	it(`link-only ${pair}: durable, disclosed, idempotent, completion and correction`, async () => {
		const stub = env.SCC_SQLITE.getByName(`link-only-${pair}`);
		await stub.fetch("https://test.invalid/init");
		await runInDurableObject(stub, async (object: SccDurableObject, state) => {
			const repo = object.repository;
			repo.insertCourse({
				course_id: "c",
				course_name: "Course",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				created_at: now,
				updated_at: now,
			});
			for (const id of ["w", "unrelated"])
				repo.insertWorkItem({
					work_id: id,
					course_id: "c",
					title: "Same title",
					canonical_status: "ACTIVE",
					created_at: now,
					updated_at: now,
				});
			const capture = repo.captureTodo(
				{
					mutation_id: `fixture_capture_${pair}`,
					raw_text: "  calc 1–10\n今晚  ",
					source: "WATCHOS",
					captured_at: now,
					timezone: "America/New_York",
				},
				() => now,
			) as any;
			const teacher = await sourceTaskItemKey({ section_id: "c", title: "Pg 150 #1-10" });
			const ids: Record<string, string> = {
				teacher,
				provider: "schoology:assignment:c:a",
				work: "work:w",
				manual: `manual:${capture.task.task_id}`,
			};
			const keys = pair.split("-").map((type) => ids[type]);
			let n = 0;
			const mutate = (
				operation: SccManualMutationOperation,
				input: Record<string, unknown>,
				id = `link_fixture_${++n}`,
			) =>
				repo.mutateManual(
					{ mutation_id: id, operation, input, updated_by: "test" },
					() => now,
				) as any;
			const beforeCapture = repo.getById("manual_tasks", "task_id", capture.task.task_id);
			const input = { item_keys: keys, titles: { [teacher]: "Pg 150 #1-10" } };
			const result = mutate("link_equivalence", input, "link_first_receipt");
			expect(result.disclosure_required).toBe(true);
			expect(result.new_equivalence_links).toHaveLength(1);
			expect(
				result.equivalence_members.every((m: any) => m.completion_effect === "LINKED_ONLY"),
			).toBe(true);
			expect(formatToolResult("link_equivalence", { data: result }).isError).not.toBe(true);
			expect(mutate("link_equivalence", input, "link_first_receipt").replay).toBe(true);
			const again = mutate("link_equivalence", input);
			expect(again.changed).toBe(false);
			expect(again.disclosure_required).toBe(false);
			expect(repo.getById("manual_tasks", "task_id", capture.task.task_id)).toEqual(
				beforeCapture,
			);
			const read = async () =>
				fastPlanningContext(
					await planningContext(
						repo.phase4Context("2026-09-14", "2026-09-16", "2026-09-15", new Date(now))
							.context as any,
					),
				) as any;
			const beforeReads = state.storage.sql.exec("SELECT total_changes() n").one().n;
			const packet = await read();
			await read();
			expect(state.storage.sql.exec("SELECT total_changes() n").one().n).toBe(beforeReads);
			if (pair === "manual-work") {
				const todo = packet.planning_evidence.general_todos.find(
					(t: any) => t.task_id === capture.task.task_id,
				);
				expect(todo.equivalence_group_id).toBeTruthy();
			}
			mutate("mark_done", { item_key: keys[0] });
			const clear = mutate("unmark_done", { item_key: keys[1], clear_equivalence: true });
			expect(
				clear.equivalence_members.find((m: any) => m.identity_key === keys[0])
					.completion_effect,
			).toBe("DIRECT_DONE");
			expect(
				clear.equivalence_members.find((m: any) => m.identity_key === keys[1])
					.completion_effect,
			).toBe("LINKED_ONLY");
			expect(repo.getById("manual_state", "work_id", "unrelated")).toBeNull();
			const saved = repo.getById("manual_tasks", "task_id", capture.task.task_id)!;
			expect(saved.capture_json).toBe(beforeCapture?.capture_json);
			expect(saved.title).toBe(beforeCapture?.title);
			expect(repo.currentIntegrity(new Date(now)).ok).toBe(true);
		});
	});
}
it("link validation is atomic and independent direct completion survives correction", async () => {
	const stub = env.SCC_SQLITE.getByName("link-validation");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository;
		let n = 0;
		const mutate = (
			operation: SccManualMutationOperation,
			input: Record<string, unknown>,
			id = `validation_${++n}`,
		) =>
			repo.mutateManual(
				{ mutation_id: id, operation, input, updated_by: "test" },
				() => now,
			) as any;
		for (const key of ["a", "b"]) mutate("mark_done", { item_key: key });
		mutate("link_equivalence", { item_keys: ["a", "b"] }, "same_request_id");
		expect(() =>
			mutate("link_equivalence", { item_keys: ["a", "c"] }, "same_request_id"),
		).toThrow();
		for (const keys of [
			["a", "work:missing"],
			["a", "manual:missing"],
			["a", "a"],
		])
			expect(() => mutate("link_equivalence", { item_keys: keys })).toThrow();
		const result = mutate("unmark_done", { item_key: "b", clear_equivalence: true });
		expect(
			result.equivalence_members.every((m: any) => m.completion_effect === "DIRECT_DONE"),
		).toBe(true);
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM completion_aliases").one().n).toBe(0);
	});
});
it("manual status completion propagates and link receipts expose every new member", async () => {
	const stub = env.SCC_SQLITE.getByName("manual-linked-status");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject) => {
		const repo = object.repository;
		const capture = repo.captureTodo(
			{
				mutation_id: "linked_status_capture",
				raw_text: "untouched",
				captured_at: now,
				source: "WATCHOS",
				timezone: "America/New_York",
			},
			() => now,
		) as any;
		const key = `manual:${capture.task.task_id}`;
		const linked = repo.mutateManual(
			{
				mutation_id: "linked_status_link",
				operation: "link_equivalence",
				input: { item_keys: [key, "teacher-a", "teacher-b"] },
				updated_by: "test",
			},
			() => now,
		) as any;
		expect(linked.new_equivalence_links).toHaveLength(2);
		repo.mutateManualTask(
			{
				mutation_id: "linked_status_done",
				operation: "set_manual_task_status",
				input: { task_id: capture.task.task_id, status: "DONE" },
				updated_by: "test",
			},
			() => now,
		);
		const clear = repo.mutateManual(
			{
				mutation_id: "linked_status_clear",
				operation: "unmark_done",
				input: { item_key: "teacher-a", clear_equivalence: true },
				updated_by: "test",
			},
			() => now,
		) as any;
		expect(
			clear.equivalence_members.find((m: any) => m.identity_key === key).completion_effect,
		).toBe("DIRECT_DONE");
		expect(repo.getById("manual_tasks", "task_id", capture.task.task_id)?.status).toBe("DONE");
		const done = repo.mutateManual(
			{
				mutation_id: "new_done_disclosure",
				operation: "mark_done",
				input: { item_key: "c", linked_item_keys: ["d", "e"] },
				updated_by: "test",
			},
			() => now,
		) as any;
		expect(done.new_equivalence_links).toHaveLength(2);
		expect(done.disclosure_required).toBe(true);
	});
});

it("repeated correction cannot undo preserved direct completion", async () => {
	const stub = env.SCC_SQLITE.getByName("repeat-correction");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject) => {
		const repo = object.repository;
		const run = (
			id: string,
			operation: SccManualMutationOperation,
			input: Record<string, unknown>,
		) =>
			repo.mutateManual(
				{ mutation_id: id, operation, input, updated_by: "test" },
				() => now,
			) as any;
		const result = run("repeat_done", "mark_done", {
			item_key: "a",
			linked_item_keys: ["b"],
			equivalence_titles: { b: "Exact teacher fragment" },
		});
		expect(result.new_equivalence_links[0].to.title).toBe("Exact teacher fragment");
		for (const id of ["correction_one", "correction_two"]) {
			const correction = run(id, "unmark_done", { item_key: "a", clear_equivalence: true });
			expect(correction.done).toBe(true);
		}
	});
});

it("replay suppresses fresh effects without rewriting the original receipt", async () => {
	const stub = env.SCC_SQLITE.getByName("followup-replay");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const request = {
			mutation_id: "followup_replay",
			operation: "link_equivalence" as const,
			input: { item_keys: ["a", "b"] },
			updated_by: "test",
		};
		const first = object.repository.mutateManual(request, () => now) as any;
		expect(first.changed).toBe(true);
		expect(first.disclosure_required).toBe(true);
		const receipt = () =>
			state.storage.sql
				.exec(
					"SELECT result_json FROM mutation_receipts WHERE mutation_id='followup_replay'",
				)
				.one().result_json;
		const original = receipt();
		const writesBefore = state.storage.sql.exec("SELECT total_changes() n").one().n;
		const replay = object.repository.mutateManual(request, () => now) as any;
		expect(replay).toMatchObject({
			changed: false,
			replay: true,
			already_existed: true,
			disclosure_required: false,
			new_equivalence_links: [],
			writes: { application_rows: 0, metadata_rows: 0 },
		});
		expect(receipt()).toBe(original);
		expect(state.storage.sql.exec("SELECT total_changes() n").one().n).toBe(writesBefore);
		expect(formatToolResult("link_equivalence", { data: replay }).isError).not.toBe(true);
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM completion_aliases").one().n).toBe(1);
	});
});

it("correction through B preserves A and B metadata and detached direct undo clears provenance", async () => {
	const stub = env.SCC_SQLITE.getByName("followup-metadata-undo");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository;
		let n = 0;
		const mutate = (operation: SccManualMutationOperation, input: Record<string, unknown>) =>
			repo.mutateManual(
				{ mutation_id: `followup_mutation_${++n}`, operation, input, updated_by: "test" },
				() => now,
			) as any;
		const create = (title: string) =>
			repo.mutateManualTask(
				{
					mutation_id: `followup_create_${++n}`,
					operation: "create_todo",
					input: { title },
					updated_by: "test",
				},
				() => now,
			) as any;
		const a = create("TEMP equivalence test A").task,
			b = create("TEMP equivalence test B").task,
			untouched = create("unrelated").task;
		const ak = `manual:${a.task_id}`,
			bk = `manual:${b.task_id}`;
		mutate("mark_done", {
			item_key: ak,
			title: a.title,
			note: "A note",
			course_name: "A course",
		});
		mutate("mark_done", {
			item_key: bk,
			title: b.title,
			note: "B note",
			course_name: "B course",
		});
		mutate("link_equivalence", { item_keys: [ak, bk] });
		mutate("unmark_done", {
			item_key: bk,
			title: b.title,
			note: "B changed",
			course_name: "B changed",
			clear_equivalence: true,
		});
		for (const [key, title, note, course] of [
			[ak, a.title, "A note", "A course"],
			[bk, b.title, "B note", "B course"],
		]) {
			expect(repo.getById("legacy_manual_done", "item_key", key)).toMatchObject({
				title,
				note,
				course_name: course,
				done: 1,
			});
		}
		repo.mutateManualTask(
			{
				mutation_id: "followup_reopen_direct",
				operation: "set_manual_task_status",
				input: { task_id: a.task_id, status: "ACTIVE" },
				updated_by: "test",
			},
			() => now,
		);
		expect(repo.getById("manual_tasks", "task_id", a.task_id)?.status).toBe("ACTIVE");
		expect(
			state.storage.sql
				.exec(
					"SELECT direct_done,inherited_done FROM completion_provenance WHERE identity_key=?",
					ak,
				)
				.one(),
		).toMatchObject({
			direct_done: 0,
			inherited_done: 0,
		});
		expect(repo.getById("manual_tasks", "task_id", b.task_id)?.status).toBe("DONE");
		expect(repo.getById("manual_tasks", "task_id", untouched.task_id)?.status).toBe("ACTIVE");
		expect(repo.currentIntegrity(new Date(now)).ok).toBe(true);
	});
});

it("inherited manual completion rejects reopening atomically without unlinking", async () => {
	const stub = env.SCC_SQLITE.getByName("followup-inherited");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository;
		const task = (
			repo.mutateManualTask(
				{
					mutation_id: "inherited_create",
					operation: "create_todo",
					input: { title: "Inherited" },
					updated_by: "test",
				},
				() => now,
			) as any
		).task;
		repo.mutateManual(
			{
				mutation_id: "inherited_complete",
				operation: "mark_done",
				input: { item_key: "teacher" },
				updated_by: "test",
			},
			() => now,
		);
		repo.mutateManual(
			{
				mutation_id: "inherited_link",
				operation: "link_equivalence",
				input: { item_keys: ["teacher", `manual:${task.task_id}`] },
				updated_by: "test",
			},
			() => now,
		);
		const before = repo.getById("manual_tasks", "task_id", task.task_id);
		expect(() =>
			repo.mutateManualTask(
				{
					mutation_id: "inherited_reopen",
					operation: "set_manual_task_status",
					input: { task_id: task.task_id, status: "ACTIVE" },
					updated_by: "test",
				},
				() => now,
			),
		).toThrow("TASK_COMPLETED_THROUGH_EQUIVALENCE");
		expect(repo.getById("manual_tasks", "task_id", task.task_id)).toEqual(before);
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM completion_aliases").one().n).toBe(1);
		expect(repo.currentIntegrity(new Date(now)).ok).toBe(true);
	});
});
