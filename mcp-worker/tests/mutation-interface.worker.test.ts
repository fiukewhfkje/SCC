import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import { runManualTaskMutation, runAuthoritativeManualMutation } from "../src/index.ts";
import { formatToolResult } from "../src/mcp-contract.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";

it("real SQLite mutation payloads keep caller state and omit operational accounting", async ({
	annotate,
}) => {
	const stub = env.SCC_SQLITE.getByName("mutation-interface");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject) => {
		object.repository.insertCourse({
			course_id: "schoology:csa",
			course_name: "CSA",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "csa" }),
			created_at: "2026-09-08T00:00:00Z",
			updated_at: "2026-09-08T00:00:00Z",
		});
	});
	const bound = {
		...env,
		SCC_SQLITE: { getByName: () => stub } as unknown as DurableObjectNamespace,
	};
	const metrics = [];
	const measure = (name: string, raw: Record<string, unknown>) => {
		const result = formatToolResult(name, { data: raw });
		expect(result.isError).not.toBe(true);
		const value = result.structuredContent.data!;
		for (const field of [
			"writes",
			"write_budget",
			"timing_ms",
			"google_mirror",
			"downstream_mirror",
			"phase6_status",
			"generation",
		])
			expect(value[field]).toBeUndefined();
		expect(value.entity_version).toBe(raw.entity_version);
		expect(value.changed).toBe(raw.changed);
		expect(value.replay).toBe(raw.replay);
		const bytes = (v: unknown) => new TextEncoder().encode(JSON.stringify(v)).length;
		// Same actual domain result, old pass-through envelope versus compact envelope.
		metrics.push({
			name,
			before: bytes({
				...result,
				structuredContent: { ...result.structuredContent, data: raw },
			}),
			after: bytes(result),
		});
		return raw;
	};
	const school = measure(
		"create_manual_task",
		await runManualTaskMutation(
			bound,
			"create_manual_task",
			{ section_id: "csa", title: "Read chapter", mutation_id: "measure_school_001" },
			"test",
		),
	);
	measure(
		"create_todo",
		await runManualTaskMutation(
			bound,
			"create_todo",
			{ title: "Groceries", mutation_id: "measure_todo_001" },
			"test",
		),
	);
	const task_id = (school.task as Record<string, unknown>).task_id;
	measure(
		"update_manual_task",
		await runManualTaskMutation(
			bound,
			"update_manual_task",
			{ task_id, title: "Read chapter 2", mutation_id: "measure_update_001" },
			"test",
		),
	);
	measure(
		"set_manual_task_status",
		await runManualTaskMutation(
			bound,
			"set_manual_task_status",
			{ task_id, status: "DONE", mutation_id: "measure_status_001" },
			"test",
		),
	);
	measure(
		"delete_manual_task",
		await runManualTaskMutation(
			bound,
			"delete_manual_task",
			{ task_id, mutation_id: "measure_delete_001" },
			"test",
		),
	);
	for (const operation of ["mark_done", "unmark_done"] as const)
		measure(
			operation,
			await runAuthoritativeManualMutation(
				bound,
				operation,
				{
					item_key: "schoology:assignment:csa:42",
					title: "AP Classroom",
					mutation_id: `measure_${operation}_001`,
				},
				"test",
			),
		);
	await annotate(JSON.stringify(metrics), "mutation-interface-metrics");
});
