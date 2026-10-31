import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";
import { outputSchemas } from "../src/mcp-contract.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
it("real SQLite MCP contracts preserve IDs, receipts, history and manual authority", async () => {
	const stub = env.SCC_SQLITE.getByName("mcp-domain-contract");
	await stub.fetch("https://test.invalid/init");
	const now = new Date().toISOString();
	await runInDurableObject(stub, (object: SccDurableObject) => {
		const r = object.repository;
		r.insertCourse({
			course_id: "college:contract",
			institution: "Test",
			course_code: "TEST 1",
			course_name: "Test College",
			term: "2026",
			lms: "BLACKBOARD",
			timezone: "America/New_York",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.insertCourse({
			course_id: "schoology:csa",
			course_name: "CSA",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "csa" }),
			created_at: now,
			updated_at: now,
		});
		r.insertSourceContext({
			source_context_id: "row:csa",
			source_ref: "SCCSRC2|SCHOOL|csa|2026-09-03",
			section_id: "csa",
			course_name: "CSA",
			context_date: "2026-09-03",
			context_text: "Finish AP Classroom 1.0-1.8; Read chapter 2",
			owner: "SCHOOL",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.insertSourceContext({
			source_context_id: "row:csa:replacement",
			source_ref: "SCCSRC2|SCHOOL|csa|2026-09-04",
			section_id: "csa",
			course_name: "CSA",
			context_date: "2026-09-04",
			context_text: "Complete AP Classroom 1.0-1.8",
			owner: "SCHOOL",
			active: true,
			created_at: now,
			updated_at: now,
		});
	});
	const server = createServer(
		{ ...env, SCC_SQLITE: { getByName: () => stub } as unknown as DurableObjectNamespace },
		{ sub: "mcp-test", scope: "scc:read scc:write" },
	);
	const client = new Client({ name: "mcp-worker-test", version: "1" });
	const [a, b] = InMemoryTransport.createLinkedPair();
	const call = async (name: string, args: Record<string, unknown> = {}) => {
		const result = await client.callTool({
			name,
			arguments: [
				"get_context",
				"diagnose_system",
				"check_integrity",
				"query_database_readonly",
			].includes(name)
				? args
				: {
						...args,
						user_authorization: {
							confirmed: true,
							request: "Fixture explicit user write",
						},
					},
		});
		expect(result.isError, JSON.stringify(result)).not.toBe(true);
		expect(outputSchemas[name].safeParse(result.structuredContent).success).toBe(true);
		return result.structuredContent as any;
	};
	try {
		await server.connect(a);
		await client.connect(b);
		let context = await call("get_context", {
			view: "detailed",
			from: "2026-09-03",
			to: "2026-09-03",
		});
		expect(context.data.timing_ms.sqlite_reads.rows_written).toBe(0);
		expect(context.data.timing_ms.sqlite_reads.rows_read).toBeGreaterThan(0);
		expect(context.data.timing_ms.sqlite_reads.queries).toBeGreaterThan(0);
		const source = context.data.source_context[0];
		const note = await call("set_manual_note", {
			source_ref: source.source_ref,
			note: "Calculator",
			mutation_id: "worker_note_01",
		});
		expect(note.data.source_ref).toBe(source.source_ref);
		expect(note.mutation.applied).toBe(true);
		expect(
			(
				await call("set_manual_note", {
					source_ref: source.source_ref,
					note: "Calculator",
					mutation_id: "worker_note_01",
				})
			).mutation.idempotent_replay,
		).toBe(true);

		const listed = (await client.listTools()).tools;
		const noteTool = listed.find((tool) => tool.name === "set_manual_note")!;
		expect(JSON.stringify(noteTool.inputSchema.properties?.note)).toContain('"null"');
		expect(
			listed.filter((tool) => /manual_note/.test(tool.name)).map((tool) => tool.name),
		).toEqual(["set_manual_note"]);
		const task = source.planning_tasks[0];
		await call("mark_done", { source_task: task.source_task, mutation_id: "worker_mark_01" });

		const snapshot = async () =>
			runInDurableObject(stub, (object: SccDurableObject) => ({
				source: object.repository.getById("source_context", "source_context_id", "row:csa"),
				completion: object.repository.getById(
					"legacy_manual_done",
					"item_key",
					task.item_key,
				),
				aliases: object.repository.count("completion_aliases"),
			}));
		const beforeNotes = await snapshot();
		const writeNote = (value: string | null, version: number, mutationId: string) =>
			call("set_manual_note", {
				source_ref: source.source_ref,
				note: value,
				expected_version: version,
				mutation_id: mutationId,
			});
		expect(note.data).toMatchObject({
			previous_note: null,
			manual_note: "Calculator",
			entity_version: 1,
		});
		const replaced = await writeNote("foo", 1, "worker_note_02");
		expect(replaced.data).toMatchObject({
			previous_note: "Calculator",
			manual_note: "foo",
			entity_version: 2,
		});
		const corrected = await writeNote("bar", 2, "worker_note_03");
		expect(corrected.data).toMatchObject({
			previous_note: "foo",
			manual_note: "bar",
			entity_version: 3,
		});
		const stale = await client.callTool({
			name: "set_manual_note",
			arguments: {
				source_ref: source.source_ref,
				note: "stale",
				expected_version: 2,
				mutation_id: "worker_note_stale",
			},
		});
		expect(stale.isError).toBe(true);
		const cleared = await writeNote(null, 3, "worker_note_04");
		expect(cleared.data).toMatchObject({
			previous_note: "bar",
			manual_note: null,
			entity_version: 4,
		});
		expect((await writeNote(null, 3, "worker_note_04")).mutation.idempotent_replay).toBe(true);
		const afterClear = await call("get_context", {
			view: "detailed",
			from: "2026-09-03",
			to: "2026-09-03",
		});
		expect(afterClear.data.source_context[0].manual_note || null).toBeNull();
		const unchanged = await writeNote(null, 4, "worker_note_05");
		expect(unchanged.data).toMatchObject({
			changed: false,
			entity_version: 4,
			manual_note: null,
		});
		await writeNote("Calculator", 4, "worker_note_06");
		// Old receipts replay without replacing newer state, even after clear/recreate.
		expect((await writeNote("bar", 2, "worker_note_03")).mutation.idempotent_replay).toBe(true);
		expect(await snapshot()).toEqual(beforeNotes);
		context = await call("get_context", {
			view: "detailed",
			from: "2026-09-03",
			to: "2026-09-03",
		});
		expect(context.data.source_context[0].planning_tasks[0].actionability).toBe("COMPLETED");
		expect(context.data.source_context[0].text).toBe(source.text);
		expect(context.data.source_context[0].planning_tasks[1].actionability).not.toBe(
			"COMPLETED",
		);
		await call("unmark_done", {
			item_key: context.data.source_context[0].planning_tasks[0].item_key,
			mutation_id: "worker_unmark_01",
		});
		const school = await call("create_manual_task", {
			section_id: "csa",
			title: "Independent task",
			mutation_id: "worker_manual_01",
		});
		const todo = await call("create_todo", {
			title: "Groceries",
			mutation_id: "worker_todo_01",
		});
		const manualId = school.data.task.task_id;
		const todoId = todo.data.task.task_id;
		context = await call("get_context", {
			view: "detailed",
			from: "2026-09-03",
			to: "2026-09-03",
		});
		expect(
			context.data.manual_tasks.some(
				(row: any) => row.task_id === manualId && row.actionability === "ACTIONABLE",
			),
		).toBe(true);
		expect(context.data.todos.some((row: any) => row.task_id === todoId)).toBe(true);
		const fast = await call("get_context", { from: "2026-09-03", to: "2026-09-03" });
		expect(fast.data.view).toBe("planning");
		expect(fast.data.source_context).toBeUndefined();
		expect(
			fast.data.planning_evidence.courses
				.flatMap((course: any) => course.manual_tasks ?? [])
				.map((row: any) => row.task_id),
		).toContain(manualId);
		expect(fast.data.planning_evidence.general_todos.map((row: any) => row.task_id)).toContain(
			todoId,
		);
		expect(
			fast.data.planning_evidence.courses.find((course: any) => course.section_id === "csa")
				.teacher_sources[0].rows[0].source_ref,
		).toBe(source.source_ref);
		expect(
			fast.data.planning_evidence.courses.find((course: any) => course.section_id === "csa")
				.teacher_sources[0].rows[0].text,
		).toBe(source.text);
		expect(
			fast.data.planning_evidence.courses.find((course: any) => course.section_id === "csa")
				.teacher_sources[0].rows[0].manual_note,
		).toBe("Calculator");

		await call("update_manual_task", {
			task_id: manualId,
			title: "Updated",
			expected_version: school.data.entity_version,
			mutation_id: "worker_update_01",
		});
		await call("set_manual_task_status", {
			task_id: manualId,
			status: "DONE",
			mutation_id: "worker_status_01",
		});
		await call("delete_manual_task", { task_id: todoId, mutation_id: "worker_delete_01" });
		expect(
			(
				await call("query_database_readonly", {
					sql: "SELECT task_id,status FROM manual_tasks ORDER BY task_id",
				})
			).data.rows,
		).toHaveLength(2);
		expect((await call("check_integrity")).data.ok).toBe(true);
		await call("diagnose_system");
		const captured = await stub.fetch("https://test.invalid/inbox/capture", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				mutation_id: "worker_capture_01",
				raw_text: "Read notes",
				source: "test",
			}),
		});
		expect(captured.ok).toBe(true);
		const afterCapture = await call("get_context");
		expect(
			afterCapture.data.planning_evidence.general_todos.some(
				(task: any) => task.capture?.raw_text === "Read notes",
			),
		).toBe(true);
		const proposal = {
			course: {
				course_id: "college:contract",
				institution: "Test",
				course_code: "TEST 1",
				course_name: "Test College",
				term: "2026",
				lms: "BLACKBOARD",
				timezone: "America/New_York",
			},
			source: {
				logical_source_key: "plan",
				source_type: "COURSE_PLAN_PDF",
				source_title: "Plan",
			},
			items: [
				{
					source_item_key: "week1",
					title: "Read chapter",
					work_type: "READING",
					requirement: "REQUIRED",
					due_at: "2026-09-03T12:00:00Z",
					provenance_text: "Chapter reading from PDF",
					source_anchor: "page 1",
				},
			],
		};
		const preview = await call("import_course_plan", { mode: "preview", proposal });
		expect(preview.data.preview_token).toBeTruthy();
		const committed = await call("import_course_plan", {
			mode: "commit",
			proposal,
			preview_token: preview.data.preview_token,
			mutation_id: "worker_course_commit",
		});
		const collegeContext = await call("get_context", {
			view: "detailed",
			from: "2026-09-03",
			to: "2026-09-03",
		});
		const workId = collegeContext.data.college.work_items[0].work_id;
		expect(committed.data.work_ids).toContain(workId);
		await call("set_work_status", {
			work_id: workId,
			status: "DONE",
			mutation_id: "worker_work_done",
			updated_by: "untrusted-name",
		});
		expect(
			(await call("get_context", { view: "detailed", from: "2026-09-03", to: "2026-09-03" }))
				.data.college.work_items[0].actionability,
		).toBe("COMPLETED");
		const author = await call("query_database_readonly", {
			sql: "SELECT updated_by FROM manual_state WHERE work_id = '" + workId + "'",
		});
		expect(author.data.rows[0].updated_by).toBe("mcp-test");

		// The SDK validates the advertised JSON output schema, which is stricter
		// than safeParse() stripping undeclared fields from a linked teacher task.
		const readLinked = () =>
			call("get_context", {
				view: "detailed",
				from: "2026-09-03",
				to: "2026-09-04",
			});
		const replacement = (await readLinked()).data.source_context.find(
			(row: any) => row.source_ref === "SCCSRC2|SCHOOL|csa|2026-09-04",
		).planning_tasks[0];
		const linked = await call("link_equivalence", {
			members: [{ item_key: task.item_key }, { item_key: replacement.item_key }],
			mutation_id: "worker_reworded_link",
		});
		const assertLinked = async () => {
			const context = await readLinked();
			const tasks = context.data.source_context
				.flatMap((row: any) => row.planning_tasks)
				.filter(
					(item: any) => item.equivalence_group_id === linked.data.equivalence_group_id,
				);
			expect(tasks).toHaveLength(2);
			expect(tasks.filter((item: any) => item.equivalent_to)).toHaveLength(1);
			expect(context.data.timing_ms.sqlite_reads.rows_written).toBe(0);
		};
		await assertLinked();
		await call("mark_done", {
			item_key: replacement.item_key,
			mutation_id: "worker_reworded_done",
		});
		await readLinked();
		await call("unmark_done", {
			item_key: replacement.item_key,
			mutation_id: "worker_reworded_undo",
		});
		await assertLinked();
	} finally {
		await client.close();
		await server.close();
	}
});
