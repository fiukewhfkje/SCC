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
		provider_metadata: {
			source_anchor: "VEVENT:one",
			uid: "one",
			course_hints: [`X-BLACKBOARD-COURSE-ID=${COURSE_ID}`],
		},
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

async function schoolContextResult(
	title: string,
	fileId: string,
	observedAt: string,
	rows: Array<{ date: string; text: string }>,
	previousFingerprint?: string | null,
) {
	return createCollectorResult({
		source: {
			provider: "SCHOOL_GOOGLE_BRIDGE",
			source_id: "legacy-source:SCHOOL:1000000003",
			scope_id: "1000000003",
			source_type: "GOOGLE_DOC",
		},
		observed_at: observedAt,
		complete: true,
		disappeared: false,
		items: rows.map((row, index) => ({
			item_id: `school-google:${fileId}:${index}`,
			kind: "GOOGLE_DOC_TABLE_ROW",
			content: row,
			provider_metadata: { row_index: index },
		})),
		provider_metadata: { file_id: fileId, title, name: title },
		health: {
			status: "HEALTHY",
			observed_at: observedAt,
			fresh_until: new Date(Date.parse(observedAt) + 600_000).toISOString(),
			last_modified: null,
			etag: null,
			retry_after_seconds: null,
			errors: [],
		},
		previous_fingerprint: previousFingerprint,
	});
}

describe("collector to canonical SQLite ingestion", () => {
	it("replaces Google identity and locators despite an identical semantic fingerprint", async () => {
		await inObject("identity-only-rollover", async (object, repository) => {
			repository.insertCourse({
				course_id: "schoology:calc-bc",
				course_name: "AP Calculus BC",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: "1000000003" }),
				created_at: NOW,
				updated_at: NOW,
			});
			const old = await schoolContextResult("BC Week 3", "old-google-file", NOW, [
				{ date: "2026-09-04", text: "Same text" },
			]);
			object.collectorIngestor.ingest(old);
			const next = await schoolContextResult("BC Week 4", "new-google-file", LATER, [
				{ date: "2026-09-04", text: "Same text" },
			]);
			next.semantic_fingerprint = old.semantic_fingerprint;
			next.changed = false;
			next.provider_metadata.source_url =
				"https://docs.google.com/document/d/old-google-file/edit";
			expect(object.collectorIngestor.ingest(next)).toMatchObject({
				status: "APPLIED",
				upserted_context: 1,
			});
			const source = repository
				.collectorConfigurations()
				.sources.find((row) => row.source_id === next.source.source_id)!;
			expect(JSON.parse(String(source.metadata_json))).toMatchObject({
				file_id: "new-google-file",
				source_url: "https://docs.google.com/document/d/new-google-file/edit",
			});
			expect(
				JSON.stringify(
					repository.phase4Context(
						"2026-09-04",
						"2026-09-04",
						"2026-09-04",
						new Date(LATER),
					).context,
				),
			).toContain("new-google-file");
		});
	});

	it("accounts a delayed prior-period observation in the current processing period", async () => {
		await inObject("delayed-prior-period", async (object, repository) => {
			seed(repository);
			const staleObservation = await result([event()], "2026-08-01T12:00:00.000Z");
			const applied = object.collectorIngestor.ingest(staleObservation);
			expect(applied).toMatchObject({
				status: "APPLIED",
				write_budget: {
					period: new Date().toISOString().slice(0, 7),
					operation_category: "collector_canonical_ingestion",
				},
			});
			expect(repository.count("work_items")).toBe(1);
		});
	});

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
			expect(cached).not.toHaveProperty("result_json");
			expect(cached?.item_count).toBe(1);
			const snapshot = repository.queryDatabaseReadonly(
				"SELECT result_json FROM collector_state WHERE source_id = 'collector:schoology'",
			).rows[0];
			expect(JSON.parse(String(snapshot.result_json)).items).toHaveLength(1);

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

	it("retains and recovers the exact Calc Week 2 rows after Week 3 becomes current", async () => {
		await inObject("calc-week-history", async (object, repository) => {
			repository.insertCourse({
				course_id: "schoology:calc-bc",
				course_name: "AP Calculus BC",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: "1000000003" }),
				created_at: NOW,
				updated_at: NOW,
			});
			const week2Rows = [
				{
					date: "2026-08-24",
					text: "Monday, 8/24 Chapter 1.2: Limits Graphically and Numerically\nNotes\nHomework: Pg 72. 1, 3, 5, 17-23 odd, 25, 27, 29, 65-70, and 77-80",
				},
				{
					date: "2026-08-25",
					text: "Tuesday, 8/25 Chapter 1.3: Limits Analytically Day 1\nNotes\nHomework: Pg. 84 7-85 odd, 87-93 odd (do analytically only), 95, 97, 99, 109, 111, 123-125",
				},
				{
					date: "2026-08-26",
					text: "Wednesday, 8/26 Chapter 1.3: Limits Analytically Day 2\nNotes\nHomework",
				},
				{ date: "2026-08-27", text: "Thursday, 8/27 Work Day" },
				{
					date: "2026-08-28",
					text: "Friday, 8/28 Chapter 1.4: Continuity Day 1\nNotes\nHomework:",
				},
			];
			const week2 = await schoolContextResult(
				"BC Week 2",
				"fixtureCalcWeek2DocumentIdPlaceholder0001",
				NOW,
				week2Rows,
			);
			expect(object.collectorIngestor.ingest(week2)).toMatchObject({
				status: "APPLIED",
				upserted_context: 5,
				inactivated_context: 0,
			});

			const week3Rows = [
				{ date: "2026-08-31", text: "Monday, 8/31 Chapter 1.4: Continuity Day 2" },
				{ date: "2026-09-01", text: "Tuesday, 9/1 Chapter 1.5" },
			];
			const week3 = await schoolContextResult(
				"BC Week 3",
				"fixtureCalcWeek3DocumentIdPlaceholder0003",
				LATER,
				week3Rows,
				week2.semantic_fingerprint,
			);
			expect(object.collectorIngestor.ingest(week3)).toMatchObject({
				status: "APPLIED",
				upserted_context: 2,
				inactivated_context: 5,
			});

			const history = repository.queryDatabaseReadonly(
				"SELECT section_id, context_date, source_title, source_locator, context_text FROM source_context_history ORDER BY context_date",
			);
			expect(history.rows).toHaveLength(5);
			expect(history.rows.map((row) => row.context_date)).toEqual(
				week2Rows.map((row) => row.date),
			);
			expect(history.rows).toEqual(
				expect.arrayContaining(
					week2Rows.map((row) =>
						expect.objectContaining({
							section_id: "1000000003",
							context_date: row.date,
							source_title: "BC Week 2",
							source_locator: "fixtureCalcWeek2DocumentIdPlaceholder0001",
							context_text: row.text,
						}),
					),
				),
			);
			const historical = repository.phase4Context(
				"2026-08-24",
				"2026-08-28",
				"2026-08-31",
				new Date(LATER),
			).context as any;
			expect(historical.source_context).toHaveLength(5);
			expect(historical.source_context).toEqual(
				expect.arrayContaining(
					week2Rows.map((row) =>
						expect.objectContaining({
							section_id: "1000000003",
							date: row.date,
							source_title: "BC Week 2",
							source_authority: "HISTORICAL",
							text: row.text,
						}),
					),
				),
			);
			const current = repository.phase4Context(
				"2026-08-31",
				"2026-09-01",
				"2026-08-31",
				new Date(LATER),
			).context as any;
			expect(current.source_context).toEqual(
				expect.arrayContaining([
					expect.objectContaining({
						date: "2026-08-31",
						source_title: "BC Week 3",
						source_authority: "CURRENT",
					}),
				]),
			);

			const unchangedWeek3 = await schoolContextResult(
				"BC Week 3",
				"fixtureCalcWeek3DocumentIdPlaceholder0003",
				"2026-08-29T12:20:00.000Z",
				week3Rows,
				week3.semantic_fingerprint,
			);
			expect(object.collectorIngestor.ingest(unchangedWeek3)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});
			expect(
				repository.queryDatabaseReadonly("SELECT * FROM source_context_history").row_count,
			).toBe(5);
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

describe("Blackboard account scope regression", () => {
	it("rejects unrelated account events and retains verified Psych events", async () => {
		await inObject("account-scope", async (object, repository) => {
			seed(repository);
			const other = event("other");
			other.provider_metadata = { uid: "other", course_hints: ["X-COURSE-ID=old-course"] };
			const unknown = event("unknown");
			unknown.provider_metadata = { uid: "unknown" };
			unknown.content.title = "Ancient writing assignment";
			const meeting = event("meeting");
			meeting.provider_metadata!.uid_family = "CALENDAR";
			meeting.content.title = "Psych meeting";
			const applied = object.collectorIngestor.ingest(
				await result([other, unknown, event(), meeting], NOW),
			);
			expect(applied.created_work_items).toBe(2);
			expect(repository.count("work_evidence")).toBe(2);
			const stored = repository.getById<Record<string, any>>(
				"collector_state",
				"source_id",
				SOURCE_ID,
			);
			expect(JSON.parse(String(stored?.result_json)).items).toHaveLength(4);
			expect(
				repository.getById<Record<string, any>>(
					"work_items",
					"work_id",
					"work:collector:src%3Acollege%3Apsy1100%3Ablackboard:meeting",
				)?.work_type,
			).toBe("EVENT");
		});
	});
	it("scope replay preserves enriched canonical metadata and bounded restoration is guarded and idempotent", async () => {
		await inObject("metadata-replay", async (object, repository) => {
			seed(repository);
			const first = await result([event()], NOW);
			object.collectorIngestor.ingest(first);
			const id = "work:collector:src%3Acollege%3Apsy1100%3Ablackboard:blackboard%3Aone";
			const expected = repository.getById<Record<string, any>>("work_items", "work_id", id)!;
			const restore = {
				title: "Rich imported lab title",
				work_type: "LAB",
				due_mode: "DUE",
				updated_at: NOW,
			};
			expect(() =>
				repository.restoreBlackboardMetadata([
					{ expected, restore: { ...restore, due_at: NOW } },
				]),
			).toThrow("INVALID_METADATA_REPAIR_FIELDS");
			expect(() =>
				repository.restoreBlackboardMetadata([
					{ expected: { ...expected, title: "stale" }, restore },
				]),
			).toThrow("METADATA_REPAIR_PRECONDITION_CHANGED");
			expect(() =>
				repository.restoreBlackboardMetadata([
					{ expected, restore },
					{ expected, restore },
				]),
			).toThrow("INVALID_METADATA_REPAIR_ID");
			expect(repository.getById<Record<string, any>>("work_items", "work_id", id)).toEqual(
				expected,
			);
			expect(
				repository.restoreBlackboardMetadata([{ expected, restore }]).restored_work_items,
			).toBe(1);
			expect(
				repository.restoreBlackboardMetadata([{ expected, restore }]).restored_work_items,
			).toBe(0);
			const before = repository.getById<Record<string, any>>("work_items", "work_id", id);
			const repeated = await result([event()], LATER, first.semantic_fingerprint);
			repeated.changed = false;
			expect(object.collectorIngestor.ingest(repeated).updated_work_items).toBe(0);
			expect(repository.getById<Record<string, any>>("work_items", "work_id", id)).toEqual(
				before,
			);
		});
	});

	it("inactivates existing contamination on an unchanged feed without deleting work, manual state or provenance", async () => {
		await inObject("account-cleanup-unchanged", async (object, repository) => {
			seed(repository);
			const verified = await result([event()], NOW);
			object.collectorIngestor.ingest(verified);
			const id = "work:collector:src%3Acollege%3Apsy1100%3Ablackboard:blackboard%3Aone";
			repository.setManualState({
				work_id: id,
				status: "DONE",
				status_set_at: NOW,
				updated_at: NOW,
				updated_by: "scope-test",
			});
			const raw = event();
			raw.provider_metadata = { uid: "one" };
			const unscoped = await result([raw], LATER, verified.semantic_fingerprint);
			unscoped.changed = false;
			const repaired = object.collectorIngestor.ingest(unscoped);
			expect(repaired.inactivated_evidence).toBe(1);
			expect(repository.count("work_items")).toBe(1);
			expect(
				repository.getById<Record<string, any>>("manual_state", "work_id", id)?.status,
			).toBe("DONE");
			expect(
				repository.getById<Record<string, any>>(
					"work_evidence",
					"evidence_id",
					"evidence:collector:src%3Acollege%3Apsy1100%3Ablackboard:blackboard%3Aone",
				)?.active,
			).toBe(0);
			const repeated = await result([raw], "2026-08-29T12:20:00.000Z");
			repeated.changed = false;
			expect(object.collectorIngestor.ingest(repeated).application_rows_written).toBe(0);
		});
	});
});

it("explicit Blackboard cancellation withdraws evidence without deleting work or manual state, and can reappear", async () => {
	await inObject("cancelled-calendar", async (object, repo) => {
		seed(repo);
		const first = await result([event()], NOW);
		object.collectorIngestor.ingest(first);
		const work = repo.queryDatabaseReadonly("SELECT work_id FROM work_items").rows[0];
		repo.mutateManual({
			mutation_id: "cancel_manual_state",
			updated_by: "test",
			operation: "set_work_status",
			input: {
				work_id: work.work_id,
				status: "NOT_DONE",
				manual_note: "Keep this clarification",
			},
		});
		const before = repo.queryDatabaseReadonly("SELECT * FROM manual_state").rows;
		const cancelled = event();
		cancelled.provider_metadata = { ...cancelled.provider_metadata, cancelled: true };
		const second = await result([cancelled], LATER, first.semantic_fingerprint);
		object.collectorIngestor.ingest(second);
		expect(repo.queryDatabaseReadonly("SELECT active FROM work_evidence").rows).toEqual([
			{ active: 0 },
		]);
		expect(repo.queryDatabaseReadonly("SELECT work_id FROM work_items").rows).toEqual([work]);
		expect(repo.queryDatabaseReadonly("SELECT * FROM manual_state").rows).toEqual(before);
		object.collectorIngestor.ingest(
			await result([cancelled], "2026-08-29T12:15:00.000Z", second.semantic_fingerprint),
		);
		expect(repo.queryDatabaseReadonly("SELECT active FROM work_evidence").rows).toEqual([
			{ active: 0 },
		]);
		object.collectorIngestor.ingest(
			await result([event()], "2026-08-29T12:20:00.000Z", second.semantic_fingerprint),
		);
		expect(
			repo.queryDatabaseReadonly("SELECT work_id, active FROM work_evidence").rows,
		).toEqual([{ work_id: work.work_id, active: 1 }]);
	});
});
