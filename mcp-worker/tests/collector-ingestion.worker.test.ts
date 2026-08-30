import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { createCollectorResult, type CollectorItem } from "../src/collectors/result.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

const NOW = "2026-08-29T12:00:00.000Z";
const LATER = "2026-08-29T12:10:00.000Z";
const COURSE_ID = "college:psy1100:au26";
const SOURCE_ID = "src:college:psy1100:blackboard";

async function inObject<T>(
	name: string,
	callback: (object: SccDurableObject, repository: SccRepository) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`collector-ingestion-${name}`);
	await stub.fetch("https://test.invalid/not-found");
	return runInDurableObject(stub, (object: SccDurableObject) =>
		callback(object, object.repository),
	);
}

function seed(repository: SccRepository): void {
	repository.insertCourse({
		course_id: COURSE_ID,
		course_name: "Introduction to Psychology",
		lms: "BLACKBOARD",
		timezone: "America/New_York",
		active: true,
		created_at: NOW,
		updated_at: NOW,
	});
	repository.insertSource({
		source_id: SOURCE_ID,
		course_id: COURSE_ID,
		source_type: "BLACKBOARD_ICS",
		source_title: "Blackboard calendar",
		owner: "COLLEGE",
		origin: "WORKER_SECRET",
		refresh_mode: "PT4H",
		active: true,
		created_at: NOW,
		updated_at: NOW,
	});
}

function event(itemId = "blackboard:one", due = "2026-09-08T03:59:00.000Z"): CollectorItem {
	return {
		item_id: itemId,
		kind: "BLACKBOARD_ICS_EVENT",
		content: { title: "Chapter 1 SmartBook", due_at: due, description: "Read chapter 1." },
		provider_metadata: { source_anchor: "VEVENT:one", uid: "one" },
	};
}

async function result(
	items: CollectorItem[],
	observedAt: string,
	previousFingerprint?: string | null,
	disappeared = false,
) {
	return createCollectorResult({
		source: {
			provider: "BLACKBOARD_ICS",
			source_id: SOURCE_ID,
			scope_id: COURSE_ID,
			source_type: "BLACKBOARD_ICS",
		},
		observed_at: observedAt,
		complete: true,
		disappeared,
		items,
		provider_metadata: { ttl_seconds: 14_400 },
		health: {
			status: "HEALTHY",
			observed_at: observedAt,
			fresh_until: new Date(Date.parse(observedAt) + 14_400_000).toISOString(),
			last_modified: null,
			etag: null,
			retry_after_seconds: null,
			errors: [],
		},
		previous_fingerprint: previousFingerprint,
	});
}

describe("collector to canonical SQLite ingestion", () => {
	it("creates stable WorkItem/evidence state and makes an identical pass application-write-free", async () => {
		await inObject("differential", async (object, repository) => {
			seed(repository);
			const first = await result([event()], NOW);
			const applied = object.collectorIngestor.ingest(first);
			expect(applied).toMatchObject({
				status: "APPLIED",
				created_work_items: 1,
				upserted_evidence: 1,
				google_outbox_entries: 0,
			});
			const work = repository.getById<Record<string, any>>(
				"work_items",
				"work_id",
				"work:collector:src%3Acollege%3Apsy1100%3Ablackboard:blackboard%3Aone",
			);
			expect(work).toMatchObject({
				title: "Chapter 1 SmartBook",
				due_at: "2026-09-08T03:59:00.000Z",
				canonical_status: "ACTIVE",
			});
			const evidenceBefore = repository.getById<Record<string, any>>(
				"work_evidence",
				"evidence_id",
				"evidence:collector:src%3Acollege%3Apsy1100%3Ablackboard:blackboard%3Aone",
			);

			const identical = await result([event()], LATER, first.semantic_fingerprint);
			const unchanged = object.collectorIngestor.ingest(identical);
			expect(unchanged).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
				observability_rows_written: 2,
				created_work_items: 0,
				upserted_evidence: 0,
				google_outbox_entries: 0,
				write_budget: {
					profile: "PAID_MIGRATION",
					operation_category: "collector_canonical_ingestion",
				},
			});
			expect(repository.getById("work_items", "work_id", work!.work_id as string)).toEqual(
				work,
			);
			expect(
				repository.getById(
					"work_evidence",
					"evidence_id",
					String(evidenceBefore?.evidence_id),
				),
			).toEqual(evidenceBefore);
			expect(unchanged.write_budget?.actual_sql_rows_written).toBe(3);
			expect(unchanged.write_budget?.accounting_rows_written).toBe(2);

			const revisedEvent = event();
			revisedEvent.content = {
				...revisedEvent.content,
				title: "Chapter 1 SmartBook revised",
			};
			const revised = await result(
				[revisedEvent],
				"2026-08-29T12:20:00.000Z",
				identical.semantic_fingerprint,
			);
			expect(object.collectorIngestor.ingest(revised)).toMatchObject({
				status: "APPLIED",
				application_rows_written: 2,
				observability_rows_written: 2,
				updated_work_items: 1,
				upserted_evidence: 1,
				google_outbox_entries: 0,
			});
			expect(repository.count("google_mirror_outbox")).toBe(0);
		});
	});

	it("rejects stale results and preserves manual state and WorkItem history on disappearance", async () => {
		await inObject("stale-disappearance", async (object, repository) => {
			seed(repository);
			const first = await result([event()], NOW);
			object.collectorIngestor.ingest(first);
			const workId = "work:collector:src%3Acollege%3Apsy1100%3Ablackboard:blackboard%3Aone";
			repository.setManualState({
				work_id: workId,
				status: "DONE",
				status_set_at: NOW,
				updated_at: NOW,
				updated_by: "test",
			});
			repository.setLegacyManualDone({
				item_key: "schoology:legacy:assignment",
				done: true,
				marked_at: NOW,
				title: "Legacy assignment",
				updated_at: NOW,
			});

			const exactReplay = await result([event()], NOW);
			expect(object.collectorIngestor.ingest(exactReplay)).toMatchObject({
				status: "STALE_REJECTED",
				application_rows_written: 0,
				observability_rows_written: 0,
			});

			const stale = await result([event("blackboard:changed")], "2026-08-29T11:59:59.000Z");
			expect(object.collectorIngestor.ingest(stale)).toMatchObject({
				status: "STALE_REJECTED",
				application_rows_written: 0,
				observability_rows_written: 0,
			});

			const empty = await result([], LATER, first.semantic_fingerprint, true);
			const disappeared = object.collectorIngestor.ingest(empty);
			expect(disappeared).toMatchObject({
				status: "APPLIED",
				inactivated_evidence: 1,
				upserted_reconciliation: 1,
			});
			expect(repository.getById("work_items", "work_id", workId)).not.toBeNull();
			expect(repository.getById("manual_state", "work_id", workId)).toMatchObject({
				status: "DONE",
			});
			expect(
				repository.getById("legacy_manual_done", "item_key", "schoology:legacy:assignment"),
			).toMatchObject({ done: 1 });
			expect(repository.count("google_mirror_outbox")).toBe(0);
		});
	});

	it("assembles query-time Schoology context entirely from the collector cache", async () => {
		await inObject("schoology-cache", async (object, repository) => {
			repository.insertCourse({
				course_id: "schoology:physics",
				course_name: "AP Physics 1",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: "physics-section" }),
				created_at: NOW,
				updated_at: NOW,
			});
			const collected = await createCollectorResult({
				source: {
					provider: "SCHOOLOGY",
					source_id: "collector:schoology",
					scope_id: "all-active-sections",
					source_type: "SCHOOLOGY_API",
				},
				observed_at: NOW,
				complete: true,
				disappeared: false,
				items: [
					{
						item_id: "schoology:physics-section:assignment-1",
						kind: "SCHOOLOGY_ASSIGNMENT",
						content: {
							title: "Momentum practice",
							due: "2026-08-31T03:59:00.000Z",
							published: true,
							available: true,
						},
						provider_metadata: {
							section_id: "physics-section",
							provider_id: "assignment-1",
						},
					},
				],
				provider_metadata: {},
				health: {
					status: "HEALTHY",
					observed_at: NOW,
					fresh_until: LATER,
					last_modified: null,
					etag: null,
					retry_after_seconds: null,
					errors: [],
				},
			});
			expect(object.collectorIngestor.ingest(collected)).toMatchObject({
				status: "APPLIED",
				google_outbox_entries: 0,
			});
			const cached = repository
				.collectorConfigurations()
				.state.find((row) => row.source_id === "collector:schoology");
			expect(JSON.parse(String(cached?.result_json)).items).toHaveLength(1);

			const context = repository.phase4Context(
				"2026-08-22",
				"2026-09-05",
				"2026-08-29",
				new Date(NOW),
			);
			expect(context.context.schoology).toMatchObject({
				courses: [
					{
						section_id: "physics-section",
						assignments: [
							{
								item_key: "schoology:physics-section:assignment-1",
								title: "Momentum practice",
								submission_state: "UNKNOWN",
								submission_collected: false,
							},
						],
					},
				],
			});
		});
	});

	it("records a due-date reconciliation instead of overwriting independent canonical evidence", async () => {
		await inObject("due-conflict", async (object, repository) => {
			seed(repository);
			repository.insertSource({
				source_id: "source:syllabus",
				course_id: COURSE_ID,
				source_type: "COURSE_PLAN_PDF",
				source_title: "Syllabus",
				owner: "COLLEGE",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertWorkItem({
				work_id: "work:existing",
				course_id: COURSE_ID,
				title: "Chapter 1 SmartBook",
				work_type: "ASSIGNMENT",
				due_at: "2026-09-09T03:59:00.000Z",
				canonical_status: "ACTIVE",
				primary_source_id: "source:syllabus",
				created_at: NOW,
				updated_at: NOW,
			});
			const applied = object.collectorIngestor.ingest(await result([event()], NOW));
			expect(applied).toMatchObject({ upserted_reconciliation: 1, created_work_items: 0 });
			expect(repository.getById("work_items", "work_id", "work:existing")).toMatchObject({
				due_at: "2026-09-09T03:59:00.000Z",
			});
			expect(repository.count("reconciliation")).toBe(1);
		});
	});

	it("does not treat sub-minute timestamp noise on the same due day as a conflict", async () => {
		await inObject("same-day-due", async (object, repository) => {
			seed(repository);
			repository.insertSource({
				source_id: "source:syllabus",
				course_id: COURSE_ID,
				source_type: "COURSE_PLAN_PDF",
				source_title: "Syllabus",
				owner: "COLLEGE",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertWorkItem({
				work_id: "work:same-day",
				course_id: COURSE_ID,
				title: "Chapter 1 SmartBook",
				work_type: "ASSIGNMENT",
				due_at: "2026-09-08T03:59:00.000Z",
				canonical_status: "ACTIVE",
				primary_source_id: "source:syllabus",
				created_at: NOW,
				updated_at: NOW,
			});

			const noisy = event("blackboard:noisy", "2026-09-08T03:59:58.000Z");
			const applied = object.collectorIngestor.ingest(await result([noisy], NOW));
			expect(applied).toMatchObject({ upserted_reconciliation: 0, created_work_items: 0 });
			expect(repository.count("reconciliation")).toBe(0);
		});
	});

	it("does not reopen a due-date conflict that already has an explicit resolution", async () => {
		await inObject("resolved-due-conflict", async (object, repository) => {
			seed(repository);
			repository.insertSource({
				source_id: "source:syllabus",
				course_id: COURSE_ID,
				source_type: "COURSE_PLAN_PDF",
				source_title: "Syllabus",
				owner: "COLLEGE",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertWorkItem({
				work_id: "work:resolved",
				course_id: COURSE_ID,
				title: "Chapter 1 SmartBook",
				work_type: "ASSIGNMENT",
				due_at: "2026-09-09T03:59:00.000Z",
				canonical_status: "ACTIVE",
				primary_source_id: "source:syllabus",
				created_at: NOW,
				updated_at: NOW,
			});
			repository.putReconciliation({
				issue_id: "issue:resolved-due-conflict",
				course_id: COURSE_ID,
				work_id: "work:resolved",
				issue_type: "CONFLICTING_DUE_DATE",
				severity: "WARNING",
				details: "Explicitly resolved",
				status: "RESOLVED",
				created_at: NOW,
				updated_at: NOW,
				resolved_at: NOW,
			});

			const applied = object.collectorIngestor.ingest(await result([event()], NOW));
			expect(applied).toMatchObject({ upserted_reconciliation: 0, created_work_items: 0 });
			expect(repository.count("reconciliation")).toBe(1);
		});
	});
});
