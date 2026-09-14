import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { createCollectorResult } from "../src/collectors/result.ts";
import type { CoursePlanProposal } from "../src/course-plan-import.ts";
import {
	estimateMirrorRowsWritten,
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
	it("repairs legacy mirror state without rejecting collector-owned canonical rows", async () => {
		await inObject("collector-overlay-repair", async (object) => {
			const initial = snapshot();
			object.repository.mirror(initial, "repair", () => NOW);
			object.repository.mutateManual(
				{
					mutation_id: "collector_overlay_phase6_activation",
					operation: "mark_done",
					input: { item_key: initial.data.manual_done[0].item_key },
					updated_by: "test",
				},
				() => "2026-08-27T16:30:00.000Z",
			);
			for (const [index, itemKey] of ["schoology:%a", "schoology:_a"].entries()) {
				object.repository.mutateManual(
					{
						mutation_id: `collector_overlay_manual_order_${index}`,
						operation: "mark_done",
						input: { item_key: itemKey },
						updated_by: "test",
					},
					() => `2026-08-27T16:3${index + 1}:00.000Z`,
				);
			}
			const collected = await createCollectorResult({
				source: {
					provider: "BLACKBOARD_ICS",
					source_id: ICS,
					scope_id: COURSE_ID,
					source_type: "BLACKBOARD_ICS",
				},
				observed_at: "2026-08-27T17:00:00.000Z",
				complete: true,
				disappeared: false,
				items: [
					{
						item_id: "ics:new-live-item",
						kind: "BLACKBOARD_ICS_EVENT",
						content: {
							title: "Live collector item",
							due_at: "2026-09-08T03:59:00.000Z",
						},
						provider_metadata: {
							source_anchor: "VEVENT:new",
							course_hints: [`X-BLACKBOARD-COURSE-ID=${COURSE_ID}`],
						},
					},
				],
				provider_metadata: { ttl_seconds: 14_400 },
				health: {
					status: "HEALTHY",
					observed_at: "2026-08-27T17:00:00.000Z",
					fresh_until: "2026-08-27T21:00:00.000Z",
					last_modified: null,
					etag: null,
					retry_after_seconds: null,
					errors: [],
				},
			});
			object.collectorIngestor.ingest(collected);
			const redundantIssueId = "issue:collector:CONFLICTING_DUE_DATE:redundant";
			object.repository.putReconciliation({
				issue_id: redundantIssueId,
				course_id: COURSE_ID,
				work_id: WORKS[0][0],
				source_id: ICS,
				source_item_id: "collector-duplicate",
				issue_type: "CONFLICTING_DUE_DATE",
				severity: "WARNING",
				details: "Duplicate of an explicitly resolved conflict",
				status: "OPEN",
				created_at: "2026-08-27T17:00:00.000Z",
				updated_at: "2026-08-27T17:00:00.000Z",
			});
			expect(
				object.repository.getById("reconciliation", "issue_id", redundantIssueId),
			).not.toBeNull();
			const liveWork = object.repository
				.phase4Context("2026-09-01", "2026-09-12", "2026-08-27", new Date(NOW))
				.context.college.work_items.find(
					(row: Record<string, unknown>) => row.title === "Live collector item",
				);
			expect(liveWork).toBeDefined();
			const spuriousIssueId = "issue:collector:CONFLICTING_DUE_DATE:spurious";
			object.repository.putReconciliation({
				issue_id: spuriousIssueId,
				course_id: COURSE_ID,
				work_id: String(liveWork?.work_id),
				source_id: ICS,
				source_item_id: "ics:new-live-item",
				issue_type: "CONFLICTING_DUE_DATE",
				severity: "WARNING",
				details: "Same-day timestamp noise",
				status: "OPEN",
				created_at: "2026-08-27T17:00:00.000Z",
				updated_at: "2026-08-27T17:00:00.000Z",
			});
			expect(liveWork?.work_id).toBe(
				"work:collector:src%3Apsy%3Ablackboard-ics:ics%3Anew-live-item",
			);
			const repairedSnapshot = structuredClone(initial);
			repairedSnapshot.captured_at = "2026-08-27T18:00:00.000Z";
			repairedSnapshot.source_hash = "b".repeat(64);
			const merged = translateGoogleSnapshot(repairedSnapshot);
			(
				object.repository as unknown as {
					overlaySqliteAuthority: (dataset: typeof merged) => void;
				}
			).overlaySqliteAuthority(merged);
			expect(
				merged.work_items.find((row) => row.work_id === liveWork?.work_id),
			).toBeDefined();
			const repaired = object.repository.mirror(
				repairedSnapshot,
				"repair",
				() => repairedSnapshot.captured_at,
			);
			expect(repaired).toMatchObject({ ok: true, accepted: true, status: "COMPLETED" });
			expect(
				object.repository.getById("work_items", "work_id", String(liveWork?.work_id)),
			).not.toBeNull();
			expect(
				object.repository.getById("reconciliation", "issue_id", redundantIssueId),
			).toBeNull();
			expect(
				object.repository.getById("reconciliation", "issue_id", spuriousIssueId),
			).toBeNull();
		});
	});

	it("cannot overwrite SQLite-authoritative manual state after Phase 6 activation", async () => {
		await inObject("phase6-refresh-isolation", (object) => {
			const initial = snapshot();
			object.repository.mirror(initial, "repair", () => NOW);
			const itemKey = initial.data.manual_done[0].item_key;
			object.repository.mutateManual(
				{
					mutation_id: "mutation_refresh_isolation",
					operation: "mark_done",
					updated_by: "test",
					input: { item_key: itemKey },
				},
				() => "2026-08-27T16:01:00.000Z",
			);
			const staleGoogle = structuredClone(initial);
			staleGoogle.source_hash = "d".repeat(64);
			staleGoogle.captured_at = "2026-08-27T16:02:00.000Z";
			staleGoogle.data.manual_done[0].done = false;
			staleGoogle.data.manual_done[0].note = "stale Google value";
			object.repository.mirror(staleGoogle, "school_refresh", () => staleGoogle.captured_at);
			expect(
				object.repository.getById("legacy_manual_done", "item_key", itemKey),
			).toMatchObject({ done: 1, note: "Preserve false" });
			expect(object.repository.count("google_mirror_outbox")).toBe(1);
		});
	});

	it("cannot overwrite a pending SQLite-authoritative course plan with a stale Google snapshot", async () => {
		await inObject("phase6-course-plan-refresh-isolation", async (object) => {
			const initial = snapshot();
			object.repository.mirror(initial, "repair", () => NOW);
			const plan: CoursePlanProposal = {
				course: {
					course_id: COURSE_ID,
					institution: "COLLEGE",
					course_code: "PSY 1100",
					course_name: "Introduction to Psychology",
					term: "AU26",
					lms: "BLACKBOARD",
					timezone: "America/New_York",
				},
				source: {
					logical_source_key: "phase6-overlay-plan",
					source_type: "COURSE_PLAN_PDF",
					source_title: "Phase 6 overlay plan",
					version: "2026-08-28",
					revision: "1",
					source_locator: "uploaded PDF",
				},
				items: [
					{
						source_item_key: "quiz-overlay",
						title: "Phase 6 overlay quiz",
						work_type: "QUIZ",
						requirement: "REQUIRED",
						assessment_date: "2026-09-11",
					},
				],
			};
			const preview = await object.coursePlanImporter.preview(plan, NOW);
			await object.repository.mutateCoursePlan(
				{
					mutation_id: "course_plan_refresh_isolation",
					proposal: plan,
					preview_token: preview.preview_token,
					updated_by: "test",
				},
				() => "2026-08-27T16:01:00.000Z",
			);
			const staleGoogle = structuredClone(initial);
			staleGoogle.source_hash = "e".repeat(64);
			staleGoogle.captured_at = "2026-08-27T16:02:00.000Z";
			object.repository.mirror(
				staleGoogle,
				"course_plan_import",
				() => staleGoogle.captured_at,
			);
			expect(
				object.repository.getById("sources", "source_id", preview.source_id),
			).not.toBeNull();
			expect(
				object.repository.getById("work_items", "work_id", preview.items[0].work_id),
			).not.toBeNull();
			expect(object.repository.count("google_mirror_outbox")).toBe(1);
		});
	});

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
				if (index > 0) {
					expect(result.changes).toMatchObject({ inserted: 0, updated: 0, deleted: 0 });
					expect(result.changes.unchanged).toBeGreaterThan(0);
				}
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
			expect(duplicateResult.changes).toMatchObject({ inserted: 0, updated: 0, deleted: 0 });
			expect(duplicateResult.changes.unchanged).toBeGreaterThan(0);
			expect(duplicateResult.estimated_rows_written).toBe(14);
			expect(object.repository.getById("work_items", "work_id", WORKS[0][0])).toEqual(before);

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

	it("writes only rows changed by a normalized snapshot", async () => {
		await inObject("phase3-differential", (object) => {
			const initial = snapshot();
			initial.source_hash = "e".repeat(64);
			initial.captured_at = "2026-08-27T18:00:00.000Z";
			object.repository.mirror(initial, "repair", () => initial.captured_at);

			const changed = structuredClone(initial);
			changed.source_hash = "f".repeat(64);
			changed.captured_at = "2026-08-27T18:01:00.000Z";
			changed.data.source_context[0].manual_note = "Only this authoritative row changed.";
			const result = object.repository.mirror(
				changed,
				"manual_note",
				() => changed.captured_at,
			);
			expect(result.changes).toMatchObject({ inserted: 0, updated: 1, deleted: 0 });
			expect(result.changes.unchanged).toBeGreaterThan(0);
			expect(result.estimated_rows_written).toBe(16);
			expect(object.repository.liveCounts().work_evidence).toBe(4);
			expect(object.repository.liveCounts().reconciliation).toBe(2);
		});
	});

	it("differentially handles representative inserts, updates, removals, and unchanged rows", async () => {
		await inObject("phase3-change-classes", (object) => {
			const initial = snapshot();
			initial.source_hash = "1".repeat(64);
			object.repository.mirror(initial, "repair", () => initial.captured_at);

			const cases: Array<[string, (next: SccGoogleSnapshot) => void]> = [
				[
					"source health",
					(next) => {
						next.data.source_health[0].last_attempt_at = "2026-08-27T16:05:00.000Z";
					},
				],
				[
					"reconciliation",
					(next) => {
						next.data.reconciliation[0].details = "Still explicitly audited";
					},
				],
				[
					"manual state",
					(next) => {
						next.data.manual_state[0].manual_note = "Protected, updated by user";
					},
				],
				[
					"manual note",
					(next) => {
						next.data.source_context[0].manual_note = "Bring two calculators.";
					},
				],
				[
					"legacy ManualDone",
					(next) => {
						next.data.manual_done[0].note = "Still separate";
					},
				],
			];
			let current = initial;
			for (const [index, [label, mutate]] of cases.entries()) {
				const next = structuredClone(current);
				next.source_hash = String(index + 2).repeat(64);
				next.captured_at = `2026-08-27T16:0${index + 1}:00.000Z`;
				mutate(next);
				const result = object.repository.mirror(
					next,
					"manual_state",
					() => next.captured_at,
				);
				expect(result.changes, label).toMatchObject({
					inserted: 0,
					updated: 1,
					deleted: 0,
				});
				expect(result.changes.unchanged, label).toBeGreaterThan(0);
				current = next;
			}

			const inserted = structuredClone(current);
			inserted.source_hash = "7".repeat(64);
			inserted.captured_at = "2026-08-27T16:07:00.000Z";
			inserted.data.manual_done.push({
				item_key: "schoology:new:false",
				done: false,
				marked_at: NOW,
				note: "New legacy row",
				course_name: "AP Calculus BC",
				title: "Series",
			});
			const insertResult = object.repository.mirror(inserted, "legacy_manual_done");
			expect(insertResult.changes).toMatchObject({ inserted: 1, updated: 0, deleted: 0 });

			const mixed = structuredClone(inserted);
			mixed.source_hash = "8".repeat(64);
			mixed.captured_at = "2026-08-27T16:08:00.000Z";
			mixed.data.manual_done.pop();
			mixed.data.manual_state[0].manual_note = "A mixed update";
			const mixedResult = object.repository.mirror(mixed, "manual_state");
			expect(mixedResult.changes).toMatchObject({ inserted: 0, updated: 1, deleted: 1 });
			expect(mixedResult.changes.unchanged).toBeGreaterThan(0);
		});
	});

	it("does not delete canonical work when source context disappears", async () => {
		await inObject("phase3-source-disappearance", (object) => {
			const initial = snapshot();
			object.repository.mirror(initial, "repair", () => NOW);
			const workBefore = object.repository.getById("work_items", "work_id", WORKS[0][0]);
			const next = structuredClone(initial);
			next.source_hash = "9".repeat(64);
			next.captured_at = "2026-08-27T16:10:00.000Z";
			next.data.source_context = [];
			next.data.work_evidence[0].active = false;
			const result = object.repository.mirror(next, "school_refresh");
			expect(result.changes.deleted).toBe(2);
			// The evidence deactivation and derived source-health row both change.
			expect(result.changes.updated).toBe(2);
			expect(object.repository.getById("work_items", "work_id", WORKS[0][0])).toEqual(
				workBefore,
			);
			expect(object.repository.liveCounts().work_items).toBe(2);
			expect(object.repository.liveCounts().work_evidence).toBe(4);
			expect(object.repository.liveCounts().active_work_evidence).toBe(3);
		});
	});

	it("repairs same-hash divergence and restores healthy exact parity", async () => {
		await inObject("phase3-repair", (object, state) => {
			const authoritative = snapshot();
			object.repository.mirror(authoritative, "home_refresh", () => NOW);
			state.storage.sql.exec(
				"UPDATE manual_state SET manual_note = 'divergent local value' WHERE work_id = ?",
				WORKS[0][0],
			);
			object.repository.recordMirrorFailure("manual_state", "missed deferred mirror");
			const repaired = object.repository.mirror(
				authoritative,
				"repair",
				() => "2026-08-27T17:00:00.000Z",
			);
			expect(repaired.status).toBe("COMPLETED");
			expect(repaired.changes).toMatchObject({ inserted: 0, updated: 1, deleted: 0 });
			expect(
				object.repository.getById("manual_state", "work_id", WORKS[0][0])?.manual_note,
			).toBe("Protected");
			expect(object.repository.mirrorStatus().mirror.in_sync).toBe("true");
			expect(repaired.stable_work_ids_match).toBe(true);
			expect(repaired.evidence_relationships_match).toBe(true);
		});
	});

	it("keeps normal-day differential write estimates far below the free-tier incident", () => {
		const duplicate = { inserted: 0, updated: 0, deleted: 0 };
		const oneChange = { inserted: 0, updated: 1, deleted: 0 };
		const normalDay =
			24 * estimateMirrorRowsWritten(oneChange, "COMPLETED") +
			4 * estimateMirrorRowsWritten(oneChange, "COMPLETED") +
			6 * estimateMirrorRowsWritten(oneChange, "COMPLETED") +
			10 * estimateMirrorRowsWritten(oneChange, "COMPLETED") +
			6 * estimateMirrorRowsWritten(duplicate, "DUPLICATE_NOOP");
		// 44 small changed mirrors plus 6 duplicates: metadata included, no repair/backfill.
		expect(normalDay).toBe(788);
		expect(normalDay).toBeLessThan(1_000);
		expect(normalDay).toBeLessThan(100_000 / 100);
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
