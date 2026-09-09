import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { createCollectorResult, type CollectorItem } from "../src/collectors/result.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import { planningContext } from "../src/planning-context.ts";
import { fastPlanningContext } from "../src/fast-context.ts";

it("canonical Stats event completion survives refresh, cache rotation, replay, and exact counterpart undo", async () => {
	const stub = env.SCC_SQLITE.getByName("school-canonical-completion");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const repo = object.repository;
		const start = "2026-09-08T12:00:00.000Z";
		repo.insertCourse({
			course_id: "schoology:stats",
			course_name: "AP Statistics",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "stats" }),
			created_at: start,
			updated_at: start,
		});
		const titles = [
			"Book HW",
			"Outlines DUE: Ch 1 intro-2.1",
			"Unit 1 Progress Check B MCQ due",
		];
		const items: CollectorItem[] = titles.map((title, i) => ({
			item_id: `schoology:event:${i}`,
			kind: "SCHOOLOGY_EVENT",
			content: {
				title,
				start: "2026-09-08T23:00:00Z",
				type: i === 2 ? "assignment" : "event",
				...(i === 2 ? { assignment_id: "pc" } : {}),
			},
			provider_metadata: { section_id: "stats", provider_id: String(i) },
		}));
		items.push({
			item_id: "schoology:assignment:stats:pc",
			kind: "SCHOOLOGY_ASSIGNMENT",
			content: {
				title: "Provider counterpart with different title",
				due: "2026-09-08T23:00:00Z",
				published: true,
				available: true,
			},
			provider_metadata: { section_id: "stats", provider_id: "pc" },
		});
		const collect = async (at: string, values = items) =>
			object.collectorIngestor.ingest(
				await createCollectorResult({
					source: {
						provider: "SCHOOLOGY",
						source_id: "collector:schoology",
						scope_id: "all-active-sections",
						source_type: "SCHOOLOGY_API",
					},
					observed_at: at,
					complete: true,
					disappeared: false,
					items: values,
					provider_metadata: {},
					health: {
						status: "HEALTHY",
						observed_at: at,
						fresh_until: "2027-01-01T00:00:00.000Z",
						last_modified: null,
						etag: null,
						retry_after_seconds: null,
						errors: [],
					},
				}),
			);
		await collect(start);
		const work = (key: string) =>
			String(
				state.storage.sql
					.exec("SELECT work_id FROM work_evidence WHERE source_item_id=?", key)
					.one().work_id,
			);
		const read = async () =>
			fastPlanningContext(
				await planningContext(
					repo.phase4Context("2026-09-01", "2026-09-15", "2026-09-08", new Date(start))
						.context as any,
				),
			) as any;
		const active = (context: any) =>
			context.planning_evidence.courses.flatMap((course: any) => [
				...(course.events ?? []),
				...(course.assignments ?? []),
				...(course.school_work ?? []),
			]);
		const set = (id: string, status: string, n: number) =>
			repo.mutateManual(
				{
					mutation_id: `canonical_stats_${n}`,
					operation: "set_work_status",
					input: { work_id: id, status },
					updated_by: "test",
				},
				() => `2026-09-08T12:${String(n).padStart(2, "0")}:00.000Z`,
			);
		expect(active(await read()).some((item: any) => item.title === "Book HW")).toBe(true);
		for (let i = 0; i < 3; i++) {
			const id = work(`schoology:event:${i}`),
				result = set(id, "DONE", i + 1);
			expect(set(id, "DONE", i + 1).replay).toBe(true);
			expect(result.status).toBe("DONE");
			expect(active(await read()).some((item: any) => item.work_id === id)).toBe(false);
			if (i === 0)
				expect(active(await read()).some((item: any) => item.title === titles[1])).toBe(
					true,
				);
		}
		await collect("2026-09-08T12:05:00.000Z");
		expect(active(await read())).toHaveLength(0);
		const counterpart = work("schoology:assignment:stats:pc");
		set(counterpart, "NOT_DONE", 6);
		let remaining = active(await read());
		expect(remaining).toHaveLength(1);
		expect(remaining[0].completion_state).toBe("NOT_DONE");
		set(work("schoology:event:2"), "DONE", 7);
		expect(active(await read())).toHaveLength(0);
		// Source refresh may stop returning old events; retained evidence still links their identities.
		await collect("2026-09-08T12:08:00.000Z", []);
		expect(active(await read())).toHaveLength(0);
		set(counterpart, "NOT_DONE", 9);
		remaining = active(await read());
		expect(
			remaining.every((item: any) => item.title !== titles[0] && item.title !== titles[1]),
		).toBe(true);
		expect(remaining).toHaveLength(1);
		set(counterpart, "DONE", 10);
		expect(active(await read())).toHaveLength(0);
		// Existing override fields survive a status-only mutation.
		const id = work("schoology:event:0");
		repo.mutateManual({
			mutation_id: "canonical_override",
			operation: "set_work_status",
			input: {
				work_id: id,
				status: "DONE",
				title_override: "My title",
				due_override_at: "2026-09-09T12:00:00.000Z",
				requirement_override: "OPTIONAL",
			},
			updated_by: "test",
		});
		set(id, "NOT_DONE", 11);
		expect(repo.getById("manual_state", "work_id", id)).toMatchObject({
			title_override: "My title",
			requirement_override: "OPTIONAL",
			due_override_at: "2026-09-09T12:00:00.000Z",
		});
	});
});
