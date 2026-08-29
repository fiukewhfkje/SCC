import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import {
	shouldAutomaticallySurfaceAssessment,
	type CoursePlanProposal,
} from "../src/course-plan-import.ts";
import type {
	SccDurableObject,
	SccRepository,
} from "../src/scc-sqlite.ts";

const NOW = "2026-08-28T18:00:00.000Z";
const LATER = "2026-08-29T18:00:00.000Z";
const COURSE_ID = "college:psy1100:au26";
const BLACKBOARD_SOURCE = "source:blackboard:psy1100";

async function withImporter<T>(
	name: string,
	callback: (
		instance: SccDurableObject,
		repository: SccRepository,
		state: DurableObjectState,
	) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`course-plan-${name}`);
	await stub.fetch("https://scc-sqlite.test/not-exposed");
	return runInDurableObject(stub, (instance: SccDurableObject, state) =>
		callback(instance, instance.repository, state),
	);
}

function seedCourse(repository: SccRepository): void {
	repository.insertCourse({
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
	});
}

function seedBlackboard(repository: SccRepository): void {
	repository.insertSource({
		source_id: BLACKBOARD_SOURCE,
		course_id: COURSE_ID,
		source_type: "BLACKBOARD_ICS",
		source_title: "Blackboard calendar",
		owner: "COLLEGE",
		active: true,
		created_at: NOW,
		updated_at: NOW,
	});
}

function seedBlackboardWork(
	repository: SccRepository,
	input: { work_id?: string; title?: string; due_at?: string } = {},
): string {
	const workId = input.work_id ?? "work:blackboard:chapter-1";
	const dueAt = input.due_at ?? "2026-09-18T23:59:00.000-04:00";
	repository.insertWorkItem({
		work_id: workId,
		course_id: COURSE_ID,
		title: input.title ?? "Ch 1 SmartBook",
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_mode: "DUE",
		due_at: dueAt,
		canonical_status: "ACTIVE",
		primary_source_id: BLACKBOARD_SOURCE,
		created_at: NOW,
		updated_at: NOW,
	});
	repository.insertWorkEvidence({
		evidence_id: `evidence:${workId}`,
		work_id: workId,
		course_id: COURSE_ID,
		source_id: BLACKBOARD_SOURCE,
		source_item_id: `event:${workId}`,
		observed_title: input.title ?? "Ch 1 SmartBook",
		observed_due_at: dueAt,
		observed_at: NOW,
		active: true,
	});
	return workId;
}

function proposal(items?: CoursePlanProposal["items"]): CoursePlanProposal {
	return {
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
			logical_source_key: "official-syllabus",
			source_type: "COURSE_PLAN_PDF",
			source_title: "PSY 1100 Autumn 2026 Course Calendar",
			version: "2026-08-15",
			revision: "1",
			source_locator: "uploaded PDF",
		},
		items: items ?? [
			{
				source_item_key: "week-01:smartbook-1",
				title: "Chapter 1 SmartBook",
				work_type: "ASSIGNMENT",
				requirement: "REQUIRED",
				due_at: "2026-09-18T23:59:00.000-04:00",
				source_anchor: "page 4, week 1",
				provenance_text: "Chapter 1 SmartBook due Friday.",
			},
		],
	};
}

async function phase6Commit(
	repository: SccRepository,
	instance: SccDurableObject,
	input: CoursePlanProposal,
	mutationId: string,
	expectedVersion?: number,
	now = NOW,
	testHooks: { failAfterCanonicalWrite?: boolean; failAfterApplicationWrites?: number } = {},
) {
	const preview = await instance.coursePlanImporter.preview(input, now);
	const result = await repository.mutateCoursePlan(
		{
			mutation_id: mutationId,
			proposal: input,
			preview_token: preview.preview_token,
			expected_version: expectedVersion,
			updated_by: "course-plan-test",
		},
		() => now,
		testHooks,
	);
	return { preview, result };
}

describe("AI-driven course-plan import", () => {
	it("uses Phase 6 receipts, versions, generations, and the durable Google outbox", async () => {
		await withImporter("phase6-envelope", async (instance, repository) => {
			seedCourse(repository);
			const committed = await phase6Commit(
				repository,
				instance,
				proposal(),
				"syllabus_phase6_first",
			);
			expect(committed.result).toMatchObject({
				authority: "SQLITE",
				changed: true,
				generation: 1,
				entity_version: 1,
				writes: { application_rows: 3 },
			});
			expect(repository.count("mutation_receipts")).toBe(1);
			expect(repository.count("manual_entity_versions")).toBe(1);
			expect(repository.count("google_mirror_outbox")).toBe(1);
			const pending = repository.pendingGoogleOutbox(4, NOW);
			expect(pending.entries[0]).toMatchObject({
				operation: "import_course_plan",
				payload: {
					generation: 1,
					domain: "course_plan",
					state: {
						source: expect.objectContaining({
							logical_source_key: "official-syllabus",
							source_version: "2026-08-15",
							source_revision: "1",
						}),
						work_items: [expect.objectContaining({ title: "Chapter 1 SmartBook" })],
					},
				},
			});
		});
	});

	it("replans at commit and blocks a conflict introduced after preview", async () => {
		await withImporter("phase6-new-conflict", async (instance, repository, state) => {
			seedCourse(repository);
			seedBlackboard(repository);
			const workId = seedBlackboardWork(repository);
			const preview = await instance.coursePlanImporter.preview(proposal(), NOW);
			expect(preview.ok).toBe(true);
			state.storage.sql.exec(
				"UPDATE work_evidence SET observed_due_at = ? WHERE work_id = ? AND source_id = ?",
				"2026-09-19T23:59:00.000-04:00",
				workId,
				BLACKBOARD_SOURCE,
			);
			await expect(
				repository.mutateCoursePlan(
					{
						mutation_id: "syllabus_conflict_after_preview",
						proposal: proposal(),
						preview_token: preview.preview_token,
						updated_by: "course-plan-test",
					},
					() => LATER,
				),
			).rejects.toThrow("unresolved conflicts");
			expect(repository.count("mutation_receipts")).toBe(0);
			expect(repository.count("google_mirror_outbox")).toBe(0);
			expect(repository.count("work_evidence")).toBe(1);
		});
	});

	it("keeps exact Phase 6 reimport a true no-op with no generation or outbox", async () => {
		await withImporter("phase6-noop", async (instance, repository) => {
			seedCourse(repository);
			const first = await phase6Commit(
				repository,
				instance,
				proposal(),
				"syllabus_phase6_change",
			);
			repository.ackGoogleOutbox(1, 1, `course_plan:${COURSE_ID}:${first.preview.source_id}`);
			const second = await phase6Commit(
				repository,
				instance,
				proposal(),
				"syllabus_phase6_noop",
				1,
				LATER,
			);
			expect(second.result).toMatchObject({
				changed: false,
				generation: 1,
				entity_version: 1,
				writes: { application_rows: 0, metadata_rows: 1 },
			});
			expect(repository.count("google_mirror_outbox")).toBe(0);
			expect(repository.phase6Status().authority_generation).toBe(1);
			const replay = await repository.mutateCoursePlan(
				{
					mutation_id: "syllabus_phase6_noop",
					proposal: proposal(),
					preview_token: second.preview.preview_token,
					expected_version: 1,
					updated_by: "course-plan-test",
				},
				() => "2026-08-30T18:00:00.000Z",
			);
			expect(replay).toMatchObject({ replay: true, writes: { application_rows: 0 } });
			expect(repository.count("google_mirror_outbox")).toBe(0);
		});
	});

	it("bounds one changed item and delivers latest canonical state for older queued work", async () => {
		await withImporter("phase6-bounded", async (instance, repository) => {
			seedCourse(repository);
			const original = proposal([
				...proposal().items,
				{
					source_item_key: "week-02:reflection",
					title: "Week 2 Reflection",
					work_type: "REFLECTION",
					requirement: "REQUIRED",
					due_at: "2026-09-25T23:59:00.000-04:00",
				},
			]);
			const first = await phase6Commit(
				repository,
				instance,
				original,
				"syllabus_bounded_first",
			);
			const revised = structuredClone(original);
			revised.items[1].due_at = "2026-09-26T23:59:00.000-04:00";
			const second = await phase6Commit(
				repository,
				instance,
				revised,
				"syllabus_bounded_second",
				1,
				LATER,
			);
			expect(second.result).toMatchObject({
				generation: 2,
				entity_version: 2,
				writes: { application_rows: 2 },
			});
			expect(second.preview.items.map((item) => item.work_id)).toEqual(
				first.preview.items.map((item) => item.work_id),
			);
			const pending = repository.pendingGoogleOutbox(4, LATER);
			expect(pending.entries).toHaveLength(2);
			expect(pending.entries[0]).toMatchObject({
				generation: 1,
				payload: { generation: 2 },
			});
		});
	});

	it("rejects stale Phase 6 course-plan versions without canonical or outbox changes", async () => {
		await withImporter("phase6-stale", async (instance, repository) => {
			seedCourse(repository);
			await phase6Commit(repository, instance, proposal(), "syllabus_stale_first");
			const revised = proposal();
			revised.items[0].title = "Revised title";
			await expect(
				phase6Commit(repository, instance, revised, "syllabus_stale_rejected", 0, LATER),
			).rejects.toThrow("STALE_VERSION");
			expect(repository.phase6Status().authority_generation).toBe(1);
			expect(repository.count("mutation_receipts")).toBe(1);
			expect(repository.count("google_mirror_outbox")).toBe(1);
		});
	});
	it("previews without mutation, then atomically imports a new plan", async () => {
		await withImporter("new-import", async (instance, repository) => {
			seedCourse(repository);
			const before = repository.liveCounts();
			const preview = await instance.coursePlanImporter.preview(proposal(), NOW);
			expect(preview.ok).toBe(true);
			expect(preview.changes).toMatchObject({
				sources_inserted: 1,
				work_items_inserted: 1,
				evidence_inserted: 1,
			});
			expect(repository.liveCounts()).toEqual(before);
			const committed = await instance.coursePlanImporter.commit(
				proposal(),
				preview.preview_token,
				NOW,
			);
			expect(committed.ok).toBe(true);
			expect(repository.count("work_items")).toBe(1);
			expect(repository.count("work_evidence")).toBe(1);
		});
	});

	it("is an exact zero-write no-op when the identical plan is committed twice", async () => {
		await withImporter("idempotent", async (instance, repository) => {
			seedCourse(repository);
			const first = await instance.coursePlanImporter.preview(proposal(), NOW);
			await instance.coursePlanImporter.commit(proposal(), first.preview_token, NOW);
			const second = await instance.coursePlanImporter.preview(proposal(), LATER);
			expect(second.changes.application_rows_written).toBe(0);
			expect(second.items[0].action).toBe("UNCHANGED");
			const saved = repository.getById<Record<string, string>>(
				"work_items",
				"work_id",
				first.items[0].work_id,
			);
			await instance.coursePlanImporter.commit(proposal(), second.preview_token, LATER);
			expect(
				repository.getById<Record<string, string>>(
					"work_items",
					"work_id",
					first.items[0].work_id,
				)?.updated_at,
			).toBe(saved?.updated_at);
		});
	});

	it("attaches equivalent Blackboard and PDF titles to one stable WorkItem", async () => {
		await withImporter("blackboard-equivalent", async (instance, repository) => {
			seedCourse(repository);
			seedBlackboard(repository);
			const workId = seedBlackboardWork(repository);
			const preview = await instance.coursePlanImporter.preview(proposal(), NOW);
			expect(preview.conflicts).toEqual([]);
			expect(preview.items[0]).toMatchObject({
				work_id: workId,
				matched_by: "NORMALIZED_TITLE",
				canonical_primary_source_id: BLACKBOARD_SOURCE,
			});
			await instance.coursePlanImporter.commit(proposal(), preview.preview_token, NOW);
			expect(repository.count("work_items")).toBe(1);
			expect(repository.count("work_evidence")).toBe(2);
		});
	});

	it("requires judgment for a due conflict and preserves both claims after resolution", async () => {
		await withImporter("due-conflict", async (instance, repository, state) => {
			seedCourse(repository);
			seedBlackboard(repository);
			const workId = seedBlackboardWork(repository, {
				due_at: "2026-09-19T23:59:00.000-04:00",
			});
			const unresolved = await instance.coursePlanImporter.preview(proposal(), NOW);
			expect(unresolved.ok).toBe(false);
			expect(unresolved.conflicts[0].conflict_type).toBe("DUE_DATE_CONFLICT");
			await expect(
				instance.coursePlanImporter.commit(proposal(), unresolved.preview_token, NOW),
			).rejects.toThrow("unresolved conflicts");
			const resolved = proposal();
			resolved.conflict_resolutions = [
				{
					source_item_key: "week-01:smartbook-1",
					work_id: workId,
					preserve_due_precedence: true,
				},
			];
			const preview = await instance.coursePlanImporter.preview(resolved, NOW);
			expect(preview.ok).toBe(true);
			expect(preview.items[0].canonical_due_at).toBe("2026-09-19T23:59:00.000-04:00");
			await instance.coursePlanImporter.commit(resolved, preview.preview_token, NOW);
			const claims = state.storage.sql
				.exec<{ observed_due_at: string }>(
					"SELECT observed_due_at FROM work_evidence WHERE work_id = ? AND active = 1 ORDER BY observed_due_at",
					workId,
				)
				.toArray();
			expect(claims.map((claim) => claim.observed_due_at)).toEqual([
				"2026-09-18T23:59:00.000-04:00",
				"2026-09-19T23:59:00.000-04:00",
			]);
			expect(repository.count("reconciliation")).toBe(1);
		});
	});

	it("reports an unsafe ambiguous identity instead of guessing", async () => {
		await withImporter("ambiguous", async (instance, repository) => {
			seedCourse(repository);
			seedBlackboard(repository);
			seedBlackboardWork(repository, { work_id: "work:a" });
			seedBlackboardWork(repository, { work_id: "work:b" });
			const preview = await instance.coursePlanImporter.preview(proposal(), NOW);
			expect(preview.ok).toBe(false);
			expect(preview.conflicts[0]).toMatchObject({
				conflict_type: "AMBIGUOUS_IDENTITY",
				candidate_work_ids: ["work:a", "work:b"],
			});
			expect(repository.count("work_items")).toBe(2);
		});
	});

	it("rejects unknown courses, identity mismatches, invalid timestamps, and invalid dates", async () => {
		await withImporter("validation", async (instance, repository) => {
			await expect(instance.coursePlanImporter.preview(proposal(), NOW)).rejects.toThrow(
				"Unknown course_id",
			);
			seedCourse(repository);
			const mismatch = proposal();
			mismatch.course.term = "SP27";
			await expect(instance.coursePlanImporter.preview(mismatch, NOW)).rejects.toThrow(
				"course.term",
			);
			const badTimestamp = proposal();
			badTimestamp.items[0].due_at = "2026-09-18";
			await expect(instance.coursePlanImporter.preview(badTimestamp, NOW)).rejects.toThrow(
				"explicit time",
			);
			const badDate = proposal();
			badDate.items[0].assessment_date = "2026-02-30";
			await expect(instance.coursePlanImporter.preview(badDate, NOW)).rejects.toThrow(
				"not a real date",
			);
		});
	});

	it("stores a date-only quiz without inventing a time", async () => {
		await withImporter("date-only", async (instance, repository) => {
			seedCourse(repository);
			const dateOnly = proposal([
				{
					source_item_key: "quiz-1",
					title: "Quiz 1",
					work_type: "QUIZ",
					requirement: "REQUIRED",
					assessment_date: "2026-09-18",
					source_anchor: "page 5",
				},
			]);
			const preview = await instance.coursePlanImporter.preview(dateOnly, NOW);
			await instance.coursePlanImporter.commit(dateOnly, preview.preview_token, NOW);
			const work = repository.getById<Record<string, string | null>>(
				"work_items",
				"work_id",
				preview.items[0].work_id,
			);
			expect(work?.assessment_date).toBe("2026-09-18");
			expect(work?.due_at).toBeNull();
		});
	});

	it("preserves assessment day, availability, deadline, and late window as distinct facts", async () => {
		await withImporter("online-assessment", async (instance, repository) => {
			seedCourse(repository);
			const online = proposal([
				{
					source_item_key: "midterm-online",
					title: "Online Midterm",
					work_type: "MIDTERM",
					requirement: "REQUIRED",
					assessment_date: "2026-10-16",
					available_from: "2026-10-16T08:00:00.000-04:00",
					available_until: "2026-10-16T20:00:00.000-04:00",
					due_at: "2026-10-16T18:00:00.000-04:00",
					late_until: "2026-10-16T19:00:00.000-04:00",
				},
			]);
			const preview = await instance.coursePlanImporter.preview(online, NOW);
			await instance.coursePlanImporter.commit(online, preview.preview_token, NOW);
			const work = repository.getById<Record<string, string>>(
				"work_items",
				"work_id",
				preview.items[0].work_id,
			);
			expect(work).toMatchObject({
				assessment_date: "2026-10-16",
				available_from: "2026-10-16T08:00:00.000-04:00",
				available_until: "2026-10-16T20:00:00.000-04:00",
				due_at: "2026-10-16T18:00:00.000-04:00",
				late_until: "2026-10-16T19:00:00.000-04:00",
			});
		});
	});

	it("uses inclusive 14-day and 30-day assessment surfacing boundaries", () => {
		expect(shouldAutomaticallySurfaceAssessment("QUIZ", "2026-09-11", "2026-08-28")).toBe(true);
		expect(shouldAutomaticallySurfaceAssessment("QUIZ", "2026-09-12", "2026-08-28")).toBe(
			false,
		);
		expect(shouldAutomaticallySurfaceAssessment("FINAL_EXAM", "2026-09-27", "2026-08-28")).toBe(
			true,
		);
		expect(shouldAutomaticallySurfaceAssessment("MIDTERM", "2026-09-28", "2026-08-28")).toBe(
			false,
		);
	});

	it("surfaces only inclusive assessment windows in SQLite get_context", async () => {
		await withImporter("assessment-context", async (instance, repository) => {
			seedCourse(repository);
			const assessments = proposal([
				{
					source_item_key: "quiz-14",
					title: "Quiz exactly 14 days away",
					work_type: "QUIZ",
					requirement: "REQUIRED",
					assessment_date: "2026-09-11",
				},
				{
					source_item_key: "test-15",
					title: "Test 15 days away",
					work_type: "TEST",
					requirement: "REQUIRED",
					assessment_date: "2026-09-12",
				},
				{
					source_item_key: "exam-30",
					title: "Exam exactly 30 days away",
					work_type: "EXAM",
					requirement: "REQUIRED",
					assessment_date: "2026-09-27",
				},
				{
					source_item_key: "final-31",
					title: "Final 31 days away",
					work_type: "FINAL_EXAM",
					requirement: "REQUIRED",
					assessment_date: "2026-09-28",
				},
			]);
			await phase6Commit(repository, instance, assessments, "syllabus_assessment_context");
			const context = repository.phase4Context(
				"2026-08-21",
				"2026-09-04",
				"2026-08-28",
				new Date(NOW),
			).context;
			const workItems = (context.college as { work_items: Array<Record<string, unknown>> })
				.work_items;
			expect(workItems.map((item) => item.title)).toEqual([
				"Quiz exactly 14 days away",
				"Exam exactly 30 days away",
			]);
			expect(workItems.every((item) => item.due_at === "")).toBe(true);
			expect(workItems.every((item) => item.selection_mode === "ASSESSMENT_WINDOW")).toBe(
				true,
			);
			expect(repository.count("work_items")).toBe(4);
			const future = repository.phase4Context(
				"2026-09-28",
				"2026-09-28",
				"2026-08-28",
				new Date(NOW),
			).context;
			expect(
				(future.college as { work_items: Array<Record<string, unknown>> }).work_items.map(
					(item) => item.title,
				),
			).toContain("Final 31 days away");
		});
	});

	it("keeps a major assessment outside the automatic window stored and queryable", async () => {
		await withImporter("future-assessment", async (instance, repository) => {
			seedCourse(repository);
			const future = proposal([
				{
					source_item_key: "final-exam",
					title: "Final Exam",
					work_type: "FINAL_EXAM",
					requirement: "REQUIRED",
					assessment_date: "2026-09-28",
				},
			]);
			const preview = await instance.coursePlanImporter.preview(future, NOW);
			await instance.coursePlanImporter.commit(future, preview.preview_token, NOW);
			expect(
				shouldAutomaticallySurfaceAssessment("FINAL_EXAM", "2026-09-28", "2026-08-28"),
			).toBe(false);
			expect(
				repository.getById<Record<string, string>>(
					"work_items",
					"work_id",
					preview.items[0].work_id,
				),
			).toMatchObject({ assessment_date: "2026-09-28", canonical_status: "ACTIVE" });
		});
	});

	it("preserves stable WorkItems across a revision and bounds a one-item change", async () => {
		await withImporter("revision", async (instance, repository) => {
			seedCourse(repository);
			const original = proposal([
				...proposal().items,
				{
					source_item_key: "week-02:reflection",
					title: "Week 2 Reflection",
					work_type: "REFLECTION",
					requirement: "REQUIRED",
					due_at: "2026-09-25T23:59:00.000-04:00",
				},
			]);
			const first = await instance.coursePlanImporter.preview(original, NOW);
			await instance.coursePlanImporter.commit(original, first.preview_token, NOW);
			const revised = structuredClone(original);
			revised.source.revision = "2";
			revised.items[1].due_at = "2026-09-26T23:59:00.000-04:00";
			const second = await instance.coursePlanImporter.preview(revised, LATER);
			expect(second.items.map((item) => item.work_id)).toEqual(
				first.items.map((item) => item.work_id),
			);
			expect(second.changes).toMatchObject({
				sources_updated: 1,
				work_items_updated: 1,
				evidence_updated: 1,
				work_items_inserted: 0,
				evidence_inserted: 0,
			});
			expect(second.changes.application_rows_written).toBe(3);
			await instance.coursePlanImporter.commit(revised, second.preview_token, LATER);
			expect(repository.count("work_items")).toBe(2);
		});
	});

	it("retains omitted evidence and canonical history without deleting the WorkItem", async () => {
		await withImporter("removed-item", async (instance, repository, state) => {
			seedCourse(repository);
			const original = proposal([
				...proposal().items,
				{
					source_item_key: "removed-later",
					title: "Tentative Reflection",
					work_type: "REFLECTION",
					requirement: "REQUIRED",
				},
			]);
			const first = await instance.coursePlanImporter.preview(original, NOW);
			await instance.coursePlanImporter.commit(original, first.preview_token, NOW);
			const revised = proposal();
			revised.source.revision = "2";
			const second = await instance.coursePlanImporter.preview(revised, LATER);
			expect(second.changes.evidence_deactivated).toBe(1);
			await instance.coursePlanImporter.commit(revised, second.preview_token, LATER);
			expect(repository.count("work_items")).toBe(2);
			const removedEvidence = state.storage.sql
				.exec<{ active: number }>(
					"SELECT active FROM work_evidence WHERE source_item_id = 'removed-later'",
				)
				.one();
			expect(removedEvidence.active).toBe(0);
			expect(repository.count("reconciliation")).toBe(1);
		});
	});

	it("never changes ManualState or legacy ManualDone", async () => {
		await withImporter("manual-authority", async (instance, repository) => {
			seedCourse(repository);
			const first = await instance.coursePlanImporter.preview(proposal(), NOW);
			await instance.coursePlanImporter.commit(proposal(), first.preview_token, NOW);
			const workId = first.items[0].work_id;
			repository.setManualState({
				work_id: workId,
				status: "DONE",
				status_set_at: NOW,
				manual_note: "User authority",
				updated_at: NOW,
				updated_by: "user",
			});
			repository.setLegacyManualDone({
				item_key: "legacy:1",
				done: false,
				note: "kept separate",
				updated_at: NOW,
			});
			const revised = proposal();
			revised.items[0].title = "Chapter 1 SmartBook Revised";
			const preview = await instance.coursePlanImporter.preview(revised, LATER);
			await instance.coursePlanImporter.commit(revised, preview.preview_token, LATER);
			expect(
				repository.getById<Record<string, string>>("manual_state", "work_id", workId),
			).toMatchObject({ status: "DONE", manual_note: "User authority", updated_at: NOW });
			expect(
				repository.getById<Record<string, string>>(
					"legacy_manual_done",
					"item_key",
					"legacy:1",
				),
			).toMatchObject({ done: 0, note: "kept separate", updated_at: NOW });
		});
	});

	it("rejects an altered proposal with an earlier preview token", async () => {
		await withImporter("token", async (instance, repository) => {
			seedCourse(repository);
			const preview = await instance.coursePlanImporter.preview(proposal(), NOW);
			const altered = proposal();
			altered.items[0].title = "Different assignment";
			await expect(
				instance.coursePlanImporter.commit(altered, preview.preview_token, NOW),
			).rejects.toThrow("does not match");
			expect(repository.count("work_items")).toBe(0);
		});
	});

	it("rolls back every row when a multi-item commit fails halfway", async () => {
		await withImporter("rollback", async (instance, repository) => {
			seedCourse(repository);
			const multi = proposal([
				...proposal().items,
				{
					source_item_key: "quiz-2",
					title: "Quiz 2",
					work_type: "QUIZ",
					requirement: "REQUIRED",
					assessment_date: "2026-10-02",
				},
			]);
			const preview = await instance.coursePlanImporter.preview(multi, NOW);
			await expect(
				instance.coursePlanImporter.commit(multi, preview.preview_token, NOW, 3),
			).rejects.toThrow("injected");
			expect(repository.count("work_items")).toBe(0);
			expect(repository.count("work_evidence")).toBe(0);
			expect(repository.count("reconciliation")).toBe(0);
		});
	});

	it("rolls back Phase 6 receipt, version, generation, and outbox with the import", async () => {
		await withImporter("phase6-rollback", async (instance, repository) => {
			seedCourse(repository);
			const preview = await instance.coursePlanImporter.preview(proposal(), NOW);
			await expect(
				repository.mutateCoursePlan(
					{
						mutation_id: "syllabus_phase6_rollback",
						proposal: proposal(),
						preview_token: preview.preview_token,
						updated_by: "course-plan-test",
					},
					() => NOW,
					{ failAfterCanonicalWrite: true },
				),
			).rejects.toThrow("INJECTED_FAILURE_AFTER_CANONICAL_WRITE");
			expect(repository.count("work_items")).toBe(0);
			expect(repository.count("work_evidence")).toBe(0);
			expect(repository.count("mutation_receipts")).toBe(0);
			expect(repository.count("manual_entity_versions")).toBe(0);
			expect(repository.count("google_mirror_outbox")).toBe(0);
			expect(repository.phase6Status().authority_generation).toBe(0);
		});
	});
});
