import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { buildSqliteGoogleContext, compareShadowContexts } from "../src/phase4-shadow.ts";
import type { SccDurableObject, SccGoogleSnapshot } from "../src/scc-sqlite.ts";

const NOW = "2026-08-27T16:00:00.000Z";
const PSY = "college:psy1100:au26";
const ENG = "college:eng1100:au26";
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

function richSnapshot(): SccGoogleSnapshot {
	return {
		version: 1,
		captured_at: NOW,
		source_hash: "a".repeat(64),
		consistency: "DOUBLE_READ_MATCH",
		data: {
			courses: [
				{
					enabled: true,
					course_name: "AP Physics 1",
					section_id: "physics",
					course_id: "schoology-physics",
				},
				{
					enabled: true,
					course_name: "AP Calculus BC",
					section_id: "calculus",
					course_id: "schoology-calculus",
				},
				{
					enabled: true,
					course_name: "AP Statistics",
					section_id: "statistics",
					course_id: "schoology-statistics",
				},
			],
			source_targets: [
				{
					enabled: true,
					section_id: "physics",
					course_name: "AP Physics 1",
					owner: "HOME",
					source_type: "GOOGLE_DOC",
					source_title: "Physics plan",
					source_url: "https://example.invalid/physics",
				},
				{
					enabled: true,
					section_id: "calculus",
					course_name: "AP Calculus BC",
					owner: "SCHOOL",
					source_type: "GOOGLE_SHEET",
					source_title: "Calculus plan",
					source_url: "https://example.invalid/calculus",
				},
				{
					enabled: false,
					section_id: "statistics",
					course_name: "AP Statistics",
					owner: "",
					source_type: "UNCONFIGURED",
					source_title: "",
					source_url: "",
				},
			],
			source_context: [
				{
					source_ref: "SCCSRC1|HOME|physics|2026-08-20",
					section_id: "physics",
					course_name: "AP Physics 1",
					date: "2026-08-20",
					source_title: "Physics plan",
					source_url: "https://example.invalid/physics",
					text: "Boundary lab",
					manual_note: "Bring goggles.",
					last_success_at: NOW,
					owner: "HOME",
				},
				{
					source_ref: "SCCSRC1|SCHOOL|calculus|2026-09-03",
					section_id: "calculus",
					course_name: "AP Calculus BC",
					date: "2026-09-03",
					source_title: "Calculus plan",
					source_url: "https://example.invalid/calculus",
					text: "Boundary limits",
					manual_note: "",
					last_success_at: NOW,
					owner: "SCHOOL",
				},
				{
					source_ref: "SCCSRC1|HOME|physics|2026-09-04",
					section_id: "physics",
					course_name: "AP Physics 1",
					date: "2026-09-04",
					source_title: "Physics plan",
					source_url: "https://example.invalid/physics",
					text: "Outside range",
					manual_note: "",
					last_success_at: NOW,
					owner: "HOME",
				},
			],
			source_health: [
				{
					section_id: "physics",
					course_name: "AP Physics 1",
					status: "STALE",
					warning_code: "SOURCE_STALE",
					warning_detail: "Cached source is stale.",
					current_target: {
						owner: "HOME",
						source_title: "Physics plan",
						source_url: "https://example.invalid/physics",
					},
					cached_source: {
						source_title: "Physics plan",
						source_url: "https://example.invalid/physics",
					},
					last_attempt_at: NOW,
					last_success_at: "2026-08-20T16:00:00.000Z",
				},
				{
					section_id: "calculus",
					course_name: "AP Calculus BC",
					status: "REFRESH_FAILED",
					warning_code: "SOURCE_REFRESH_FAILED",
					warning_detail: "Captured failure",
					current_target: {
						owner: "SCHOOL",
						source_title: "Calculus plan",
						source_url: "https://example.invalid/calculus",
					},
					cached_source: {
						source_title: "Calculus plan",
						source_url: "https://example.invalid/calculus",
					},
					last_attempt_at: NOW,
					last_success_at: NOW,
				},
				{
					section_id: "statistics",
					course_name: "AP Statistics",
					status: "UNCONFIGURED",
					warning_code: "SOURCE_NOT_CONFIGURED",
					warning_detail: "No source is configured.",
					current_target: {
						owner: "",
						source_title: "",
						source_url: "",
					},
					cached_source: {},
					last_attempt_at: NOW,
					last_success_at: "",
				},
			],
			manual_done: [
				{
					item_key: "schoology:physics:assignment-1",
					done: false,
					marked_at: NOW,
					note: "Explicitly reopened",
					course_name: "AP Physics 1",
					title: "Lab",
				},
			],
			lms_courses: [
				{
					course_id: PSY,
					institution: "COLLEGE",
					course_code: "PSY 1100",
					course_name: "Introduction to Psychology",
					term: "AU26",
					lms: "BLACKBOARD",
					timezone: "America/New_York",
					active: true,
					created_at: NOW,
					updated_at: NOW,
				},
				{
					course_id: ENG,
					institution: "COLLEGE",
					course_code: "ENG 1100",
					course_name: "Composition",
					term: "AU26",
					lms: "BLACKBOARD",
					timezone: "America/New_York",
					active: true,
					created_at: NOW,
					updated_at: NOW,
				},
			],
			course_sources: [
				{
					source_id: PDF,
					course_id: PSY,
					source_type: "COURSE_PLAN_PDF",
					source_name: "Course plan",
					source_locator: "PDF",
					refresh_mode: "MANUAL",
					imported_at: NOW,
					last_checked_at: NOW,
					active: true,
					notes: "",
				},
				{
					source_id: ICS,
					course_id: PSY,
					source_type: "BLACKBOARD_ICS",
					source_name: "Blackboard",
					source_locator: "WORKER_SECRET",
					source_url: "https://private.invalid/bearer",
					refresh_mode: "PT4H",
					imported_at: NOW,
					last_checked_at: NOW,
					active: true,
					notes: "",
				},
				{
					source_id: ENG_ICS,
					course_id: ENG,
					source_type: "BLACKBOARD_ICS",
					source_name: "Blackboard",
					source_locator: "WORKER_SECRET",
					source_url: "https://private.invalid/bearer2",
					refresh_mode: "PT4H",
					imported_at: NOW,
					last_checked_at: NOW,
					active: true,
					notes: "",
				},
			],
			work_items: [
				work(MM3, PSY, "MM #3", "2026-10-26T03:59:00.000Z"),
				work(MM5, PSY, "MM #5", "2026-12-02T04:59:00.000Z"),
				work("work:psy:next", PSY, "Next psychology item", "2026-09-07T03:59:00.000Z"),
				work("work:eng:current", ENG, "Current essay", "2026-08-28T03:59:00.000Z"),
				work("work:eng:conflict", ENG, "Due conflict", "2026-08-29T03:59:00.000Z"),
				work(
					"work:eng:inactive",
					ENG,
					"Inactive evidence case",
					"2026-08-30T03:59:00.000Z",
				),
				work(
					"work:eng:preserved",
					ENG,
					"Preserved after disappearance",
					"2026-09-01T03:59:00.000Z",
				),
			],
			work_evidence: [
				evidence("evidence:mm3:pdf", MM3, PSY, PDF, "2026-10-25T03:59:00.000Z"),
				evidence("evidence:mm3:ics", MM3, PSY, ICS, "2026-10-26T03:59:00.000Z"),
				evidence("evidence:mm5:pdf", MM5, PSY, PDF, "2026-12-01T04:59:00.000Z"),
				evidence("evidence:mm5:ics", MM5, PSY, ICS, "2026-12-02T04:59:00.000Z"),
				evidence(
					"evidence:next:ics",
					"work:psy:next",
					PSY,
					ICS,
					"2026-09-07T03:59:00.000Z",
				),
				evidence(
					"evidence:current:pdf",
					"work:eng:current",
					ENG,
					PDF,
					"2026-08-28T03:59:00.000Z",
				),
				evidence(
					"evidence:current:ics",
					"work:eng:current",
					ENG,
					ENG_ICS,
					"2026-08-28T03:59:00.000Z",
				),
				evidence(
					"evidence:conflict:pdf",
					"work:eng:conflict",
					ENG,
					PDF,
					"2026-08-30T03:59:00.000Z",
				),
				evidence(
					"evidence:conflict:ics",
					"work:eng:conflict",
					ENG,
					ENG_ICS,
					"2026-08-29T03:59:00.000Z",
				),
				evidence(
					"evidence:inactive:pdf",
					"work:eng:inactive",
					ENG,
					PDF,
					"2026-08-31T03:59:00.000Z",
					false,
				),
				evidence(
					"evidence:inactive:ics",
					"work:eng:inactive",
					ENG,
					ENG_ICS,
					"2026-08-30T03:59:00.000Z",
				),
			],
			manual_state: [
				{
					work_id: "work:eng:current",
					status: "DONE",
					status_set_at: NOW,
					due_override_at: "2026-08-27T22:00:00.000Z",
					requirement_override: "OPTIONAL",
					title_override: "Revised current essay",
					manual_note: "Submit the revised draft.",
					updated_at: NOW,
					updated_by: "user",
				},
			],
			reconciliation: [
				{
					issue_id: "issue:mm3",
					course_id: PSY,
					work_id: MM3,
					source_id: "",
					source_item_id: "",
					issue_type: "CONFLICTING_DUE_DATE",
					severity: "WARN",
					details: "Audited [SCC_DUE_RESOLUTION:fixture]",
					status: "RESOLVED",
					created_at: NOW,
					resolved_at: NOW,
				},
				{
					issue_id: "issue:mm5",
					course_id: PSY,
					work_id: MM5,
					source_id: "",
					source_item_id: "",
					issue_type: "CONFLICTING_DUE_DATE",
					severity: "WARN",
					details: "Audited [SCC_DUE_RESOLUTION:fixture]",
					status: "RESOLVED",
					created_at: NOW,
					resolved_at: NOW,
				},
				{
					issue_id: "issue:eng",
					course_id: ENG,
					work_id: "work:eng:conflict",
					source_id: ENG_ICS,
					source_item_id: "item:conflict:ics",
					issue_type: "CONFLICTING_DUE_DATE",
					severity: "WARN",
					details: "Active mismatch",
					status: "OPEN",
					created_at: NOW,
					resolved_at: "",
				},
			],
			system_state: {
				timezone: "America/New_York",
				refresh_interval_minutes: 60,
				home_cache_status: "OK",
				school_cache_status: "ERROR",
				blackboard_ics_status: "OK",
				blackboard_ics_last_attempt_at: NOW,
				blackboard_ics_last_success_at: NOW,
				blackboard_ics_last_error: "",
				blackboard_ics_ttl_seconds: 14400,
			},
		},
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
			const snapshot = richSnapshot();
			const openConflict = snapshot.data.reconciliation.find(
				(row) => row.issue_id === "issue:eng",
			);
			if (!openConflict) throw new Error("fixture conflict is missing");
			openConflict.status = "RESOLVED";
			openConflict.resolved_at = NOW;
			object.repository.backfill(snapshot, () => NOW);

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
			const snapshot = richSnapshot();
			snapshot.data.work_items.push({
				...work("work:recurring", PSY, "Tuesday VOT", "2026-09-01T14:30:00.000Z"),
			});
			snapshot.data.work_evidence.push(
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
			object.repository.backfill(snapshot, () => NOW);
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
			object.repository.backfill(richSnapshot(), () => NOW);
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
			const divergent = structuredClone(context);
			divergent.college.work_items.find(
				(row: any) => row.work_id === "work:eng:conflict",
			).evidence[0].observed_due_at = "2026-09-05T03:59:00.000Z";
			const evidenceDiff = compareShadowContexts(context, divergent, {
				google_snapshot: { hash: "same" },
				sqlite_snapshot: { hash: "same" },
			});
			expect(evidenceDiff.diagnostic.affected_work_ids).toContain("work:eng:conflict");
			expect(evidenceDiff.diffs).toContainEqual(
				expect.objectContaining({ domain: "EVIDENCE", severity: "CRITICAL" }),
			);
			expect(result.timing_ms).toEqual(
				expect.objectContaining({
					sqlite_retrieval: expect.any(Number),
					normalization_assembly: expect.any(Number),
					evidence_selection: expect.any(Number),
					total_sqlite_shadow: expect.any(Number),
				}),
			);
		});
	});

	it("returns an empty result without inventing work", async () => {
		await inObject("phase4-empty", (object) => {
			const empty = richSnapshot();
			empty.source_hash = "b".repeat(64);
			empty.data.source_context = [];
			empty.data.work_items = [];
			empty.data.work_evidence = [];
			empty.data.manual_state = [];
			empty.data.reconciliation = [];
			object.repository.backfill(empty, () => NOW);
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

describe("Phase 4 semantic comparator", () => {
	it("ignores key order and equivalent ISO timestamps but finds domain-specific semantic changes", () => {
		const base: any = {
			target: {
				today: "2026-08-27",
				requested_range: { from: "2026-08-20", to: "2026-09-03" },
			},
			configured_courses: [{ section_id: "physics", course_id: "1", course_name: "Physics" }],
			source_context: [
				{
					source_ref: "ref",
					section_id: "physics",
					course_name: "Physics",
					date: "2026-08-27",
					source_title: "Plan",
					source_url: "",
					text: "Lab",
					manual_note: "Note",
					last_success_at: "2026-08-27T12:00:00-04:00",
				},
			],
			source_health: [],
			manual_done: [],
			college: {
				target: {
					today: "2026-08-27",
					requested_range: { from: "2026-08-20", to: "2026-09-03" },
				},
				courses: [],
				sources: [],
				work_items: [],
				reconciliation: [],
				reconciliation_summary: {
					unresolved_count: 0,
					returned_count: 0,
					omitted_count: 0,
				},
				upcoming_fallbacks: [],
				selection_policy: {
					requested_range_items: true,
					nearest_upcoming_when_course_empty: 3,
					full_evidence_only_for_conflicts: true,
				},
				integrity: { ok: true },
				blackboard_ics: {},
				source_precedence: [
					"MANUAL_STATE",
					"BLACKBOARD_ICS",
					"COURSE_PLAN_PDF",
					"BLACKBOARD_REST",
					"WORK_ITEM",
				],
			},
		};
		const equivalent = structuredClone(base);
		equivalent.source_context[0] = {
			...equivalent.source_context[0],
			last_success_at: "2026-08-27T16:00:00.000Z",
		};
		const normalized = compareShadowContexts(base, equivalent, {
			google_snapshot: { hash: "x" },
			sqlite_snapshot: { hash: "x" },
		});
		expect(normalized.status).toBe("PARITY");
		expect(normalized.diagnostic.benign_diff_count).toBe(1);
		const changed = structuredClone(equivalent);
		changed.source_context[0].manual_note = "Wrong note";
		const comparison = compareShadowContexts(base, changed, {
			google_snapshot: { hash: "x" },
			sqlite_snapshot: { hash: "x" },
		});
		expect(comparison.status).toBe("DIVERGED");
		expect(comparison.diffs).toContainEqual(
			expect.objectContaining({
				domain: "MANUAL_NOTES",
				severity: "CRITICAL",
				entity_id: "ref",
				field: "manual_note",
			}),
		);
	});

	it("classifies demonstrably newer Google state as mirror lag but never hides caught-up divergence", () => {
		const google: any = {
			configured_courses: [{ section_id: "a", course_name: "A", course_id: "1" }],
			source_context: [],
			source_health: [],
			manual_done: [],
			target: {},
			college: {},
		};
		const sqlite: any = {
			configured_courses: [],
			source_context: [],
			source_health: [],
			manual_done: [],
			target: {},
			college: {},
		};
		const lag = compareShadowContexts(google, sqlite, {
			google_snapshot: { hash: "new", captured_at: "2026-08-28T12:01:00Z" },
			sqlite_snapshot: { hash: "old", captured_at: "2026-08-28T12:00:00Z" },
		});
		expect(lag.status).toBe("MIRROR_NOT_CAUGHT_UP");
		expect(lag.parity).toBe(false);
		const caughtUp = compareShadowContexts(google, sqlite, {
			google_snapshot: { hash: "same" },
			sqlite_snapshot: { hash: "same" },
		});
		expect(caughtUp.status).toBe("DIVERGED");
		expect(caughtUp.caught_up).toBe(true);
	});

	it("never treats an explicitly degraded mirror as caught up when hashes and contexts match", () => {
		const context: any = {
			configured_courses: [],
			source_context: [],
			source_health: [],
			manual_done: [],
			target: {},
			college: {},
		};
		const comparison = compareShadowContexts(context, structuredClone(context), {
			google_snapshot: { hash: "same" },
			sqlite_snapshot: {
				hash: "same",
				in_sync: false,
				last_attempt_status: "FAILED",
			},
		});
		expect(comparison.status).toBe("MIRROR_NOT_CAUGHT_UP");
		expect(comparison.parity).toBe(true);
		expect(comparison.caught_up).toBe(false);
		expect(comparison.diagnostic.sqlite_mirror_in_sync).toBe(false);
		expect(comparison.diagnostic.sqlite_mirror_last_attempt_status).toBe("FAILED");
	});
});

it("context does not materialize unrelated rich collector caches", async () => {
	const stub = env.SCC_SQLITE.getByName("phase4-selective-cache-read");
	await stub.fetch("https://test.invalid/not-found");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		object.repository.backfill(richSnapshot(), () => NOW);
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
		const result = buildSqliteGoogleContext(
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
		const snapshot = richSnapshot();
		snapshot.data.work_items.push(
			work(
				"work:old:unfinished",
				PSY,
				"September work still open",
				"2026-08-01T12:00:00.000Z",
			),
		);
		snapshot.data.work_items.push(
			work("work:old:completed", PSY, "September work completed", "2026-08-01T12:00:00.000Z"),
		);
		snapshot.data.manual_state.push({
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
		object.repository.backfill(snapshot, () => NOW);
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
