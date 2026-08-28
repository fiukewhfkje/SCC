import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import {
	translateGoogleSnapshot,
	type SccDurableObject,
	type SccGoogleSnapshot,
} from "../src/scc-sqlite.ts";

const NOW = "2026-08-27T16:00:00.000Z";
const COURSE_ID = "college:psy1100:au26";
const PDF = "src:psy:course-plan";
const ICS = "src:psy:blackboard-ics";
const WORKS = [
	[
		"work:a02ebb6c:269797aa-22a7-4a7d-b81b-4e01a341d490",
		"MM #3 Exam 1 Reflection",
		"2026-10-26T03:59:00.000Z",
	],
	[
		"work:1df3dc68:7db4b892-d2d4-41ed-be95-aaa9581a2afb",
		"MM #5 Exam 2 Reflection",
		"2026-12-02T04:59:00.000Z",
	],
] as const;

function snapshot(): SccGoogleSnapshot {
	return {
		version: 1,
		captured_at: NOW,
		source_hash: "a".repeat(64),
		consistency: "DOUBLE_READ_MATCH",
		data: {
			courses: [
				{
					enabled: true,
					course_name: "AP Calculus BC",
					section_id: "1000000003",
					course_id: "2000000003",
				},
			],
			source_targets: [
				{
					enabled: true,
					section_id: "1000000003",
					course_name: "AP Calculus BC",
					owner: "SCHOOL",
					source_type: "GOOGLE_SHEET",
					source_title: "Calculus plan",
					source_url: "https://docs.google.com/spreadsheets/d/safe",
				},
				{
					enabled: true,
					section_id: "unconfigured-section",
					course_name: "Unconfigured Course",
					owner: "",
					source_type: "",
					source_title: "",
					source_url: "",
				},
			],
			source_context: [
				{
					source_ref: "SCCSRC1|SCHOOL|1000000003|2026-08-27",
					section_id: "1000000003",
					course_name: "AP Calculus BC",
					date: "2026-08-27",
					source_title: "Calculus plan",
					source_url: "https://docs.google.com/spreadsheets/d/safe",
					text: "Limits review",
					manual_note: "Bring calculator.",
					last_success_at: NOW,
					owner: "SCHOOL",
				},
			],
			source_health: [
				{
					section_id: "1000000003",
					course_name: "AP Calculus BC",
					status: "FRESH",
					warning_code: "",
					warning_detail: "",
					current_target: { owner: "SCHOOL", source_title: "Calculus plan" },
					cached_source: { source_title: "Calculus plan" },
					last_attempt_at: NOW,
					last_success_at: NOW,
				},
			],
			manual_done: [
				{
					item_key: "schoology:1000000003:false",
					done: false,
					marked_at: NOW,
					note: "Preserve false",
					course_name: "AP Calculus BC",
					title: "Limits",
				},
			],
			lms_courses: [
				{
					course_id: COURSE_ID,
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
			],
			course_sources: [
				{
					source_id: PDF,
					course_id: COURSE_ID,
					source_type: "COURSE_PLAN_PDF",
					source_name: "Course plan",
					source_locator: "PDF page",
					refresh_mode: "MANUAL",
					imported_at: NOW,
					last_checked_at: NOW,
					active: true,
				},
				{
					source_id: ICS,
					course_id: COURSE_ID,
					source_type: "BLACKBOARD_ICS",
					source_name: "Blackboard",
					source_url: "https://private.invalid/bearer",
					source_locator: "WORKER_SECRET",
					refresh_mode: "PT4H",
					imported_at: NOW,
					last_checked_at: NOW,
					active: true,
				},
			],
			work_items: WORKS.map(([work_id, title, due_at]) => ({
				work_id,
				course_id: COURSE_ID,
				title,
				work_type: "REFLECTION",
				requirement: "REQUIRED",
				due_mode: "DUE_AT",
				due_at,
				canonical_status: "ACTIVE",
				primary_source_id: ICS,
				created_at: NOW,
				updated_at: NOW,
			})),
			work_evidence: WORKS.flatMap(([workId, title, due], workIndex) => [
				{
					evidence_id: `evidence:pdf:${workIndex}`,
					work_id: workId,
					course_id: COURSE_ID,
					source_id: PDF,
					source_item_id: `pdf:${workIndex}`,
					observed_title: title,
					observed_due_at: workIndex
						? "2026-12-01T04:59:00.000Z"
						: "2026-10-25T03:59:00.000Z",
					source_anchor: "PDF",
					source_text: "Plan",
					observed_at: NOW,
					active: true,
				},
				{
					evidence_id: `evidence:ics:${workIndex}`,
					work_id: workId,
					course_id: COURSE_ID,
					source_id: ICS,
					source_item_id: `ics:${workIndex}`,
					observed_title: title,
					observed_due_at: due,
					source_anchor: "VEVENT",
					source_text: "Blackboard",
					observed_at: NOW,
					active: true,
				},
			]),
			manual_state: [
				{
					work_id: WORKS[0][0],
					status: "NOT_DONE",
					status_set_at: NOW,
					manual_note: "Protected",
					updated_at: NOW,
					updated_by: "user",
				},
			],
			reconciliation: WORKS.map(([work_id], index) => ({
				issue_id: `issue:conflict:${index}`,
				course_id: COURSE_ID,
				work_id,
				source_id: ICS,
				source_item_id: `ics:${index}`,
				issue_type: "CONFLICTING_DUE_DATE",
				severity: "WARN",
				details: "Audited",
				status: "RESOLVED",
				created_at: NOW,
				resolved_at: NOW,
			})),
			system_state: {
				timezone: "America/New_York",
				refresh_interval_minutes: 60,
				blackboard_ics_status: "OK",
				blackboard_ics_last_attempt_at: NOW,
				blackboard_ics_last_success_at: NOW,
				blackboard_ics_ttl_seconds: 14400,
			},
		},
	};
}

async function inObject<T>(
	name: string,
	callback: (object: SccDurableObject, state: DurableObjectState) => T | Promise<T>,
) {
	const stub = env.SCC_SQLITE.getByName(name);
	await stub.fetch("https://test.invalid/not-found");
	return runInDurableObject(stub, callback);
}

describe("SCC SQLite Phase 2 backfill", () => {
	it("preserves stable IDs, relationships, ownership, notes, health, legacy state, and resolved conflicts", async () => {
		await inObject("phase2-parity", (object) => {
			const result = object.repository.backfill(snapshot(), () => NOW);
			expect(result.ok).toBe(true);
			expect(result.stable_work_ids_match).toBe(true);
			expect(result.evidence_relationships_match).toBe(true);
			expect(result.counts.work_items).toBe(2);
			expect(result.counts.work_evidence).toBe(4);
			expect(result.counts.manual_state).toBe(1);
			expect(result.counts.manual_notes).toBe(1);
			expect(result.counts.legacy_manual_done).toBe(1);
			expect(result.counts.sources).toBe(4);
			expect(result.counts.resolved_reconciliation).toBe(2);
			expect(result.conflicts.ok).toBe(true);
			expect(object.repository.getById("work_items", "work_id", WORKS[0][0])?.work_id).toBe(
				WORKS[0][0],
			);
			expect(
				object.repository.getById("work_evidence", "evidence_id", "evidence:ics:0")
					?.work_id,
			).toBe(WORKS[0][0]);
			expect(
				object.repository.getById(
					"manual_notes",
					"source_ref",
					"SCCSRC1|SCHOOL|1000000003|2026-08-27",
				)?.note,
			).toBe("Bring calculator.");
			expect(
				object.repository.getById(
					"legacy_manual_done",
					"item_key",
					"schoology:1000000003:false",
				)?.done,
			).toBe(0);
			const translated = translateGoogleSnapshot(snapshot());
			expect(translated.source_context[0].owner).toBe("SCHOOL");
			expect(
				translated.sources.find((row) => row.source_id === ICS)?.metadata_json,
			).not.toContain("private.invalid");
			expect(
				translated.sources.find((row) => row.source_type === "UNCONFIGURED"),
			).toMatchObject({ owner: "SYSTEM", active: 0 });
		});
	});

	it("is idempotent and does not reset translated timestamps", async () => {
		await inObject("phase2-idempotent", (object) => {
			object.repository.backfill(snapshot(), () => NOW);
			const before = object.repository.getById("work_items", "work_id", WORKS[0][0]);
			const rerun = object.repository.backfill(snapshot(), () => "2026-08-27T18:00:00.000Z");
			expect(rerun.ok).toBe(true);
			expect(object.repository.liveCounts().work_items).toBe(2);
			expect(object.repository.liveCounts().work_evidence).toBe(4);
			expect(object.repository.getById("work_items", "work_id", WORKS[0][0])).toEqual(before);
		});
	});

	it("rolls back an invalid replacement and retains the prior completed snapshot", async () => {
		await inObject("phase2-rollback", (object, state) => {
			object.repository.backfill(snapshot(), () => NOW);
			const invalid = snapshot();
			invalid.source_hash = "b".repeat(64);
			invalid.data.work_evidence.push({
				...invalid.data.work_evidence[0],
				evidence_id: "evidence:different-id",
			});
			expect(() =>
				object.repository.backfill(invalid, () => "2026-08-27T19:00:00.000Z"),
			).toThrow();
			expect(object.repository.liveCounts().work_items).toBe(2);
			expect(object.repository.liveCounts().work_evidence).toBe(4);
			expect(
				state.storage.sql
					.exec<{ state_value: string }>(
						"SELECT state_value FROM system_state WHERE state_key = 'backfill:source_snapshot_hash'",
					)
					.one().state_value,
			).toBe("a".repeat(64));
			expect(
				state.storage.sql
					.exec<{ state_value: string }>(
						"SELECT state_value FROM system_state WHERE state_key = 'backfill:last_attempt_status'",
					)
					.one().state_value,
			).toBe("FAILED_ROLLED_BACK");
		});
	});

	it("rejects malformed consistency metadata and duplicate stable IDs before mutation", () => {
		const changed = snapshot();
		changed.consistency = "CHANGED" as never;
		expect(() => translateGoogleSnapshot(changed)).toThrow(/consistency/);
		const duplicate = snapshot();
		duplicate.data.work_items.push({ ...duplicate.data.work_items[0] });
		expect(() => translateGoogleSnapshot(duplicate)).toThrow(/duplicate logical IDs/);
	});

	it("benchmarks the isolated representative SQLite context path", async () => {
		await inObject("phase2-benchmark", (object) => {
			object.repository.backfill(snapshot(), () => NOW);
			const result = object.repository.benchmark(1);
			expect(result.n).toBe(1);
			expect(result.query_count).toBe(10);
			expect(result.payload_bytes).toBeGreaterThan(0);
			expect(result.raw_sqlite_query_ms.p95).toBeGreaterThanOrEqual(0);
		});
	});
});

describe("SCC SQLite Phase 3 Google-authoritative mirroring", () => {
	it("applies every modeled category through one transactional normalized snapshot", async () => {
		await inObject("phase3-categories", (object) => {
			const categories = [
				"home_refresh",
				"school_refresh",
				"blackboard_ics",
				"course_plan_import",
				"manual_state",
				"manual_note",
				"legacy_manual_done",
				"reconciliation",
				"repair",
			] as const;
			categories.forEach((category, index) => {
				const next = snapshot();
				next.source_hash = String(index + 1).padStart(64, "0");
				next.captured_at = `2026-08-27T16:${String(index).padStart(2, "0")}:00.000Z`;
				const result = object.repository.mirror(next, category, () => next.captured_at);
				expect(result.ok).toBe(true);
				expect(result.category).toBe(category);
			});
			const status = object.repository.mirrorStatus();
			expect(status.mirror.in_sync).toBe("true");
			expect(status.mirror.last_success_category).toBe("repair");
			expect(status.counts.work_evidence).toBe(4);
			expect(status.counts.manual_state).toBe(1);
			expect(status.counts.manual_notes).toBe(1);
			expect(status.counts.legacy_manual_done).toBe(1);
			expect(status.counts.resolved_reconciliation).toBe(2);
		});
	});

	it("makes duplicate delivery a no-op and rejects stale out-of-order snapshots", async () => {
		await inObject("phase3-ordering", (object) => {
			const current = snapshot();
			current.source_hash = "b".repeat(64);
			current.captured_at = "2026-08-27T18:00:00.000Z";
			object.repository.mirror(current, "home_refresh", () => current.captured_at);
			const before = object.repository.getById("work_items", "work_id", WORKS[0][0]);

			const duplicate = structuredClone(current);
			duplicate.captured_at = "2026-08-27T18:01:00.000Z";
			const duplicateResult = object.repository.mirror(
				duplicate,
				"home_refresh",
				() => duplicate.captured_at,
			);
			expect(duplicateResult.status).toBe("DUPLICATE_NOOP");
			expect(object.repository.getById("work_items", "work_id", WORKS[0][0])).toEqual(
				before,
			);

			const stale = snapshot();
			stale.source_hash = "c".repeat(64);
			stale.captured_at = "2026-08-27T17:59:59.000Z";
			stale.data.work_items = [];
			stale.data.work_evidence = [];
			stale.data.manual_state = [];
			stale.data.reconciliation = [];
			const staleResult = object.repository.mirror(stale, "school_refresh");
			expect(staleResult.status).toBe("STALE_REJECTED");
			expect(object.repository.liveCounts().work_items).toBe(2);
			expect(object.repository.liveCounts().work_evidence).toBe(4);
		});
	});

	it("rolls back mirror failures, marks degradation, and preserves last-known-good data", async () => {
		await inObject("phase3-failure", (object) => {
			object.repository.mirror(snapshot(), "course_plan_import", () => NOW);
			const invalid = snapshot();
			invalid.source_hash = "d".repeat(64);
			invalid.captured_at = "2026-08-27T19:00:00.000Z";
			invalid.data.work_evidence.push({
				...invalid.data.work_evidence[0],
				evidence_id: "evidence:different-id",
			});
			expect(() => object.repository.mirror(invalid, "blackboard_ics")).toThrow();
			expect(object.repository.liveCounts().work_items).toBe(2);
			expect(object.repository.liveCounts().work_evidence).toBe(4);
			expect(object.repository.liveCounts().manual_state).toBe(1);
			expect(object.repository.mirrorStatus().mirror.in_sync).toBe("false");
			expect(object.repository.mirrorStatus().mirror.last_attempt_status).toBe("FAILED");
		});
	});
});
