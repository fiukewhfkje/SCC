import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import {
	shouldAutomaticallySurfaceAssessment,
	type CoursePlanProposal,
} from "../src/course-plan-import.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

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

describe("AI-driven course-plan import", () => {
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
});
