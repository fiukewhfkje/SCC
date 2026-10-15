import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { createCollectorResult } from "../src/collectors/result.ts";
import { inactiveProviderWork } from "../src/sqlite-context.ts";
import { planningContext } from "../src/planning-context.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
const NOW = "2026-09-16T12:00:00.000Z",
	LATER = "2026-09-16T12:10:00.000Z";
const OLD = "3000000010",
	NEW = "3000000011";
const key = (id: string) => `schoology:assignment:csa:${id}`;
async function collection(ids: string[], at: string, complete = true) {
	return createCollectorResult({
		source: {
			provider: "SCHOOLOGY",
			source_id: "provider",
			scope_id: "all-active-sections",
			source_type: "SCHOOLOGY_API",
		},
		observed_at: at,
		complete,
		disappeared: false,
		items: ids.map((id) => ({
			item_id: key(id),
			kind: "SCHOOLOGY_ASSIGNMENT",
			content: {
				title: id === OLD ? "Eclipse Program #5 and #6" : "Eclipse Programs #5 and #6",
				due: id === OLD ? "2026-09-16T23:59:00Z" : "2026-09-18T23:59:00Z",
			},
			provider_metadata: { section_id: "csa", provider_id: id },
		})),
		provider_metadata: {},
		health: {
			status: complete ? "HEALTHY" : "PARTIAL",
			observed_at: at,
			fresh_until: new Date(Date.parse(at) + 1800000).toISOString(),
			last_modified: null,
			etag: null,
			retry_after_seconds: null,
			errors: [],
		},
	});
}
it("AP CSA replacement preserves identities/history and only suppresses confirmed withdrawal", async () => {
	const stub = env.SCC_SQLITE.getByName("provider-withdrawal-csa");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const repo = object.repository,
			sql = state.storage.sql;
		repo.insertCourse({
			course_id: "csa",
			course_name: "AP CSA",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "csa" }),
			created_at: NOW,
			updated_at: NOW,
		});
		const read = (at = LATER) =>
			repo.phase4Context("2026-09-16", "2026-09-23", "2026-09-16", new Date(at))
				.context as any;
		object.collectorIngestor.ingest(await collection([OLD], NOW));
		const oldWork = sql
			.exec("SELECT work_id FROM work_evidence WHERE source_item_id = ?", key(OLD))
			.one().work_id;
		object.collectorIngestor.ingest(await collection([NEW], "2026-09-16T12:05:00Z", false));
		expect(read().school_work.map((w: any) => w.work_id)).toContain(oldWork);
		expect(
			sql.exec("SELECT active FROM work_evidence WHERE source_item_id = ?", key(OLD)).one()
				.active,
		).toBe(1);
		object.collectorIngestor.ingest(await collection([NEW], LATER));
		const evidence = sql.exec("SELECT * FROM work_evidence ORDER BY source_item_id").toArray();
		expect(evidence).toHaveLength(2);
		expect(evidence[0]).toMatchObject({
			source_item_id: key(OLD),
			active: 0,
			work_id: oldWork,
		});
		expect(evidence[1]).toMatchObject({ source_item_id: key(NEW), active: 1 });
		expect(evidence[1].work_id).not.toBe(oldWork);
		expect(sql.exec("SELECT * FROM work_items").toArray()).toHaveLength(2);
		expect(
			sql.exec("SELECT canonical_status FROM work_items WHERE work_id = ?", oldWork).one()
				.canonical_status,
		).toBe("ACTIVE");
		expect(read().school_work.map((w: any) => w.work_id)).not.toContain(oldWork);
		const planning = await planningContext(read());
		expect(JSON.stringify(planning.planning_evidence)).not.toContain(OLD);
		expect(JSON.stringify(planning.planning_evidence)).toContain(NEW);
		expect(repo.currentIntegrity(new Date(LATER)).inactive_provider_work).toEqual([
			expect.objectContaining({ work_id: oldWork, suppressed_from_planning: true }),
		]);
		expect(read("2026-09-16T14:00:00Z").school_work.map((w: any) => w.work_id)).toContain(
			oldWork,
		);
		object.collectorIngestor.ingest(await collection([], "2026-09-16T12:15:00Z", false));
		expect(read("2026-09-16T12:15:00Z").school_work.map((w: any) => w.work_id)).toContain(
			oldWork,
		);
		object.collectorIngestor.ingest(await collection([OLD, NEW], "2026-09-16T12:20:00Z"));
		expect(read("2026-09-16T12:20:00Z").school_work.map((w: any) => w.work_id)).toContain(
			oldWork,
		);
		expect(
			sql.exec("SELECT work_id FROM work_evidence WHERE source_item_id = ?", key(OLD)).one()
				.work_id,
		).toBe(oldWork);
	});
});
it("requires all sources current, zero active evidence and no independent/manual authority", () => {
	const work = { work_id: "old", canonical_status: "ACTIVE", primary_source_id: "s" };
	const evidence = {
		work_id: "old",
		source_id: "s",
		source_item_id: key(OLD),
		active: 0,
		observed_at: NOW,
	};
	const source = { source_id: "s", active: 1 };
	const health = {
		source_id: "s",
		status: "HEALTHY",
		last_success_at: NOW,
		ttl_seconds: 1800,
		metadata_json: JSON.stringify({ provider: "SCHOOLOGY" }),
	};
	const check = (o: any = {}) =>
		inactiveProviderWork(
			o.works ?? [work],
			o.evidences ?? [evidence],
			o.sources ?? [source],
			o.health ?? [health],
			o.manuals ?? [],
			o.done ?? [],
			new Date(LATER),
		);
	expect(check()).toHaveLength(1);
	for (const status of ["INCOMPLETE", "PARTIAL", "ERROR", "STALE", "NOT_CONFIGURED"])
		expect(check({ health: [{ ...health, status }] })).toEqual([]);
	for (const patch of [
		{ ttl_seconds: null },
		{ last_success_at: null },
		{ last_success_at: "2026-09-15T12:00:00Z" },
		{ last_success_at: "2026-09-17T12:00:00Z" },
		{ metadata_json: "{}" },
	])
		expect(check({ health: [{ ...health, ...patch }] })).toEqual([]);
	expect(check({ health: [] })).toEqual([]);
	expect(check({ sources: [{ ...source, active: 0 }] })).toEqual([]);
	expect(check({ evidences: [] })).toEqual([]);
	expect(check({ evidences: [evidence, { ...evidence, active: 1 }] })).toEqual([]);
	expect(check({ evidences: [evidence, { ...evidence, source_id: "independent-pdf" }] })).toEqual(
		[],
	);
	for (const patch of [
		{ status: "NOT_DONE" },
		{ due_override_at: LATER },
		{ title_override: "Keep" },
		{ requirement_override: "REQUIRED" },
		{ manual_note: "Still required" },
	])
		expect(check({ manuals: [{ work_id: "old", ...patch }] })).toEqual([]);
	for (const item_key of [`section:csa:assignment:${OLD}`, "work:old"])
		expect(check({ done: [{ item_key, done: 0, marked_at: NOW }] })).toEqual([]);
	expect(check({ manuals: [{ work_id: "old", status: "DONE" }] })).toHaveLength(1);
	expect(
		check({
			health: [{ ...health, metadata_json: JSON.stringify({ provider: "BLACKBOARD_ICS" }) }],
		}),
	).toHaveLength(1);
});
