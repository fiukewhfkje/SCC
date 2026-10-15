import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { buildSqliteContext } from "../src/sqlite-context.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import fixture from "./fixtures/canonical-context.json";
function canonicalFixture(): Record<string, any[]> {
	return structuredClone(fixture);
}
function seed(object: SccDurableObject, rows = canonicalFixture()) {
	const sql = (object as any).state.storage.sql;
	for (const [table, records] of Object.entries(rows))
		for (const row of records) {
			const columns = Object.keys(row);
			sql.exec(
				"INSERT INTO " +
					table +
					" (" +
					columns.join(",") +
					") VALUES (" +
					columns.map(() => "?").join(",") +
					")",
				...columns.map((key) =>
					typeof row[key] === "boolean" ? Number(row[key]) : row[key],
				),
			);
		}
}
const NOW = "2026-08-27T16:00:00.000Z";
const PSY = "college:psy1100:au26";
const PDF = "src:psy:course-plan";
const ICS = "src:psy:blackboard-ics";
const ENG_ICS = "src:eng:blackboard-ics";
const MM3 = "work:a02ebb6c:269797aa-22a7-4a7d-b81b-4e01a341d490";
const MM5 = "work:1df3dc68:7db4b892-d2d4-41ed-be95-aaa9581a2afb";

function work(work_id: string, course_id: string, title: string, due_at: string) {
	return {
		work_id,
		course_id,
		title,
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_mode: "DUE_AT",
		due_at,
		late_until: "",
		canonical_status: "ACTIVE",
		primary_source_id: course_id === PSY ? ICS : ENG_ICS,
		notes: "",
		created_at: NOW,
		updated_at: NOW,
	};
}

function evidence(
	evidence_id: string,
	work_id: string,
	course_id: string,
	source_id: string,
	observed_due_at: string,
	active = true,
) {
	return {
		evidence_id,
		work_id,
		course_id,
		source_id,
		source_item_id: evidence_id.replace("evidence:", "item:"),
		observed_title: work_id.includes("current")
			? "Current essay"
			: work_id === MM3
				? "MM #3"
				: work_id === MM5
					? "MM #5"
					: "Observed item",
		observed_due_at,
		source_anchor: source_id === PDF ? "PDF p. 2" : "VEVENT",
		source_text: source_id === PDF ? "Course plan" : "Blackboard",
		observed_at: NOW,
		active,
	};
}

async function inObject<T>(name: string, callback: (object: SccDurableObject) => T | Promise<T>) {
	const stub = env.SCC_SQLITE.getByName(name);
	await stub.fetch("https://test.invalid/not-found");
	return runInDurableObject(stub, (object) => callback(object));
}

describe("Phase 4 SQLite get_context assembly", () => {
	it("keeps source freshness separate from structural canonical integrity", async () => {
		await inObject("phase4-stale-source-is-degraded", (object) => {
			const snapshot = canonicalFixture();
			const openConflict = snapshot.reconciliation.find(
				(row) => row.issue_id === "issue:eng",
			);
			if (!openConflict) throw new Error("fixture conflict is missing");
			openConflict.status = "RESOLVED";
			openConflict.resolved_at = NOW;
			seed(object, snapshot);

			const staleAt = new Date(Date.parse(NOW) + 5 * 60 * 60 * 1_000);
			const stale = object.repository.phase4Context(
				"2026-08-27",
				"2026-08-27",
				"2026-08-27",
				staleAt,
			).context as any;
			expect(stale.college.integrity.ok).toBe(true);
			expect(stale.college.integrity.stale_ics_sources).toEqual([ENG_ICS, ICS]);

			for (const sourceId of [ICS, ENG_ICS]) {
				object.repository.putSourceHealth({
					health_id: `health:fresh:${sourceId}`,
					source_id: sourceId,
					owner: "COLLEGE",
					section_id: PSY,
					status: "UNCHANGED",
					last_attempt_at: staleAt.toISOString(),
					last_success_at: staleAt.toISOString(),
					has_last_known_good: true,
					ttl_seconds: 14_400,
					updated_at: staleAt.toISOString(),
				});
			}
			const fresh = object.repository.phase4Context(
				"2026-08-27",
				"2026-08-27",
				"2026-08-27",
				staleAt,
			).context as any;
			expect(fresh.college.integrity.ok).toBe(true);
			expect(fresh.college.integrity.stale_ics_sources).toEqual([]);
		});
	});

	it("does not classify recurring dates from one source as a cross-source conflict", async () => {
		await inObject("phase4-same-source-recurring", (object) => {
			const snapshot = canonicalFixture();
			snapshot.work_items.push({
				...work("work:recurring", PSY, "Tuesday VOT", "2026-09-01T14:30:00.000Z"),
			});
			snapshot.work_evidence.push(
				evidence(
					"evidence:recurring:1",
					"work:recurring",
					PSY,
					ICS,
					"2026-09-01T14:30:00.000Z",
				),
				evidence(
					"evidence:recurring:2",
					"work:recurring",
					PSY,
					ICS,
					"2026-09-08T14:30:00.000Z",
				),
			);
			seed(object, snapshot);
			object.repository.putSourceHealth({
				health_id: "health:collector:newer-blackboard",
				source_id: ICS,
				owner: "COLLEGE",
				section_id: PSY,
				status: "UNCHANGED",
				last_attempt_at: "2026-08-27T17:00:00.000Z",
				last_success_at: "2026-08-27T17:00:00.000Z",
				has_last_known_good: true,
				ttl_seconds: 14_400,
				updated_at: "2026-08-27T17:00:00.000Z",
			});
			object.repository.insertWorkItem({
				work_id: "work:schoology-cache-only",
				course_id: "schoology-physics",
				title: "Schoology cache item",
				work_type: "ASSIGNMENT",
				canonical_status: "ACTIVE",
				created_at: NOW,
				updated_at: NOW,
			});
			const result = object.repository.phase4Context(
				"2026-09-01",
				"2026-09-10",
				"2026-08-27",
				new Date(NOW),
			);
			expect((result.context as any).college.integrity.source_conflicts).toBe(1);
			expect((result.context as any).college.integrity.invalid_course_references).toEqual([]);
			expect((result.context as any).college.blackboard_ics).toMatchObject({
				status: "UNCHANGED",
				last_attempt_at: "2026-08-27T17:00:00.000Z",
				last_success_at: "2026-08-27T17:00:00.000Z",
			});
		});
	});

	it("covers source ownership, boundaries, manual authorities, compact/conflict evidence, fallback, and resolved regressions", async () => {
		await inObject("phase4-rich", (object) => {
			seed(object);
			const result = object.repository.phase4Context(
				"2026-08-20",
				"2026-09-03",
				"2026-08-27",
				new Date(NOW),
			);
			const context = result.context as any;
			expect(context.source_context.map((row: any) => row.source_ref)).toEqual([
				"SCCSRC1|HOME|physics|2026-08-20",
				"SCCSRC1|SCHOOL|calculus|2026-09-03",
			]);
			expect(context.source_context[0].manual_note).toBe("Bring goggles.");
			expect(
				Object.fromEntries(
					context.source_health.map((row: any) => [row.section_id, row.status]),
				),
			).toEqual({
				physics: "STALE",
				calculus: "REFRESH_FAILED",
				statistics: "UNCONFIGURED",
			});
			expect(context.manual_done).toEqual([
				expect.objectContaining({
					item_key: "schoology:physics:assignment-1",
					done: false,
				}),
			]);
			const current = context.college.work_items.find(
				(row: any) => row.work_id === "work:eng:current",
			);
			expect(current).toMatchObject({
				title: "Revised current essay",
				requirement: "OPTIONAL",
				due_at: "2026-08-27T22:00:00.000Z",
				due_source: "MANUAL_STATE",
				status: "DONE",
				manual_note: "Submit the revised draft.",
				has_conflict: false,
			});
			const conflict = context.college.work_items.find(
				(row: any) => row.work_id === "work:eng:conflict",
			);
			expect(conflict.evidence).toHaveLength(2);
			expect(conflict).toMatchObject({
				due_at: "2026-08-29T03:59:00.000Z",
				due_source: "BLACKBOARD_ICS",
				has_conflict: true,
			});
			const inactive = context.college.work_items.find(
				(row: any) => row.work_id === "work:eng:inactive",
			);
			expect(inactive.evidence.map((row: any) => row.evidence_id)).toEqual([
				"evidence:inactive:ics",
			]);
			expect(
				context.college.work_items.find((row: any) => row.work_id === "work:eng:preserved")
					.due_source,
			).toBe("WORK_ITEM");
			const psychology = context.college.work_items.filter(
				(row: any) => row.course_id === PSY,
			);
			expect(psychology).toHaveLength(3);
			expect(psychology.every((row: any) => row.selection_mode === "NEAREST_UPCOMING")).toBe(
				true,
			);
			expect(context.college.integrity.resolved_source_conflicts).toBe(2);
			expect(context.college.reconciliation.map((row: any) => row.issue_id)).toEqual([
				"issue:eng",
			]);
			expect(result.timing_ms).toEqual(
				expect.objectContaining({
					sqlite_retrieval: expect.any(Number),
					normalization_assembly: expect.any(Number),
					evidence_selection: expect.any(Number),
					total_sqlite: expect.any(Number),
				}),
			);
		});
	});

	it("returns an empty result without inventing work", async () => {
		await inObject("phase4-empty", (object) => {
			const empty = canonicalFixture();

			empty.source_context = [];
			empty.manual_notes = [];
			empty.work_items = [];
			empty.work_evidence = [];
			empty.manual_state = [];
			empty.reconciliation = [];
			seed(object, empty);
			const context = object.repository.phase4Context(
				"2026-08-20",
				"2026-09-03",
				"2026-08-27",
				new Date(NOW),
			).context as any;
			expect(context.source_context).toEqual([]);
			expect(context.college.work_items).toEqual([]);
			expect(context.college.upcoming_fallbacks).toEqual([]);
		});
	});
});

it("context does not materialize unrelated rich collector caches", async () => {
	const stub = env.SCC_SQLITE.getByName("phase4-selective-cache-read");
	await stub.fetch("https://test.invalid/not-found");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		seed(object);
		state.storage.sql.exec(
			"INSERT INTO collector_state (source_id, provider, last_observed_at, result_json, updated_at) VALUES (?, 'BLACKBOARD_ICS', ?, ?, ?)",
			ICS,
			NOW,
			JSON.stringify({ unused: "x".repeat(100000) }),
			NOW,
		);
		let returnedCacheRows = -1;
		const sql = {
			exec(query: string, ...bindings: any[]) {
				const cursor = state.storage.sql.exec(query, ...bindings);
				if (query.includes("result_json FROM collector_state")) {
					const values = cursor.toArray();
					returnedCacheRows = values.length;
					return {
						...cursor,
						rowsRead: cursor.rowsRead,
						rowsWritten: cursor.rowsWritten,
						toArray: () => values,
					} as any;
				}
				return cursor;
			},
		};
		const result = buildSqliteContext(
			sql,
			"2026-08-20",
			"2026-09-03",
			"2026-08-27",
			new Date(NOW),
		);
		expect(returnedCacheRows).toBe(0);
		expect(result.read_metrics.rows_written).toBe(0);
		expect(
			state.storage.sql
				.exec(
					"SELECT length(result_json) AS bytes FROM collector_state WHERE source_id = ?",
					ICS,
				)
				.one().bytes,
		).toBeGreaterThan(100000);
	});
});

it("retains old unfinished college work while excluding completed history from current selection", async () => {
	await inObject("college-year-retention", (object) => {
		const snapshot = canonicalFixture();
		snapshot.work_items.push(
			work(
				"work:old:unfinished",
				PSY,
				"September work still open",
				"2026-08-01T12:00:00.000Z",
			),
		);
		snapshot.work_items.push(
			work("work:old:completed", PSY, "September work completed", "2026-08-01T12:00:00.000Z"),
		);
		snapshot.manual_state.push({
			work_id: "work:old:completed",
			status: "DONE",
			status_set_at: NOW,
			due_override_at: "",
			requirement_override: "",
			title_override: "",
			manual_note: "",
			updated_at: NOW,
			updated_by: "test",
		});
		seed(object, snapshot);
		const context = object.repository.phase4Context(
			"2026-11-01",
			"2026-11-15",
			"2026-11-08",
			new Date("2026-11-08T12:00:00Z"),
		).context as any;
		expect(
			context.college.work_items.some((item: any) => item.work_id === "work:old:unfinished"),
		).toBe(true);
		expect(
			context.college.work_items.some((item: any) => item.work_id === "work:old:completed"),
		).toBe(false);
		expect(
			object.repository.getById("work_items", "work_id", "work:old:completed"),
		).not.toBeNull();
	});
});
