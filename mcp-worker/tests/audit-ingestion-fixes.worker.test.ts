import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { collectBlackboardIcs } from "../src/collectors/blackboard.ts";
import { createCollectorResult, type CollectorItem } from "../src/collectors/result.ts";
import { CoursePlanImporter, type CoursePlanProposal } from "../src/course-plan-import.ts";
import { lmsHash } from "../src/due-conflicts.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";

const stamp = (day: number) => `2026-09-${String(day).padStart(2, "0")}T12:00:00Z`;
const source = {
	provider: "BLACKBOARD_ICS",
	source_id: "feed",
	scope_id: "psych",
	source_type: "BLACKBOARD_ICS",
} as const;
const course = {
	course_id: "psych",
	institution: "College",
	course_code: "PSY 1100",
	course_name: "Psychology",
	term: "FA26",
	lms: "BLACKBOARD",
	timezone: "America/New_York",
};

async function inObject(
	name: string,
	fn: (obj: SccDurableObject, storage: DurableObjectStorage) => Promise<void>,
) {
	const stub = env.SCC_SQLITE.getByName(`audit-ingestion-${name}`);
	await stub.fetch("https://scc-sqlite.test/not-exposed");
	await runInDurableObject(stub, async (obj: SccDurableObject, state) => {
		obj.repository.insertCourse({
			...course,
			active: true,
			created_at: stamp(1),
			updated_at: stamp(1),
		});
		await fn(obj, state.storage);
	});
}

function event(title: string, dueAt = stamp(10)): CollectorItem {
	return {
		item_id: "blackboard:feed:fixture",
		kind: "BLACKBOARD_ICS_EVENT",
		content: { title, due_at: dueAt, description: "Provider notes" },
		provider_metadata: { uid: "fixture", course_hints: ["X-COURSE-ID=psych"] },
	};
}

async function snapshot(item: CollectorItem, day: number, previous?: string | null) {
	return createCollectorResult({
		source,
		observed_at: stamp(day),
		complete: true,
		disappeared: false,
		items: [item],
		provider_metadata: { ttl_seconds: 3600 },
		health: {
			status: "HEALTHY",
			observed_at: stamp(day),
			fresh_until: stamp(day).replace("12:00", "13:00"),
			last_modified: null,
			etag: `"tag-${day}"`,
			retry_after_seconds: null,
			errors: [],
		},
		previous_fingerprint: previous,
	});
}

it("compares A→B→A to the transaction snapshot and retains accepted validators and TTL through failure and 304", async () => {
	await inObject("accepted-snapshot", async (obj, storage) => {
		obj.repository.insertSource({
			source_id: source.source_id,
			course_id: course.course_id,
			source_type: source.source_type,
			owner: "COLLEGE",
			active: true,
			created_at: stamp(1),
			updated_at: stamp(1),
		});
		const a = await snapshot(event("Reading A"), 2);
		const b = await snapshot(event("Reading B"), 3, a.semantic_fingerprint);
		const back = await snapshot(event("Reading A"), 4, a.semantic_fingerprint);
		expect(back.changed).toBe(false);
		obj.collectorIngestor.ingest(a);
		obj.collectorIngestor.ingest(b);
		expect(obj.collectorIngestor.ingest(back)).toMatchObject({
			status: "APPLIED",
			updated_work_items: 1,
		});
		const readState = () =>
			storage.sql.exec("SELECT * FROM collector_state WHERE source_id = 'feed'").one();
		expect(storage.sql.exec("SELECT title FROM work_items").one().title).toBe("Reading A");
		const failed = {
			...back,
			observed_at: stamp(5),
			complete: false,
			semantic_fingerprint: null,
			health: {
				...back.health,
				status: "PARSE_FAILURE" as const,
				etag: '"rejected"',
				last_modified: "bad",
				fresh_until: null,
			},
		};
		obj.collectorIngestor.ingest(failed);
		expect(readState()).toMatchObject({ etag: '"tag-4"', last_modified: null, item_count: 1 });
		expect(storage.sql.exec("SELECT ttl_seconds FROM source_health").one().ttl_seconds).toBe(
			3600,
		);
		const priorJson = readState().result_json;

		const replay = await collectBlackboardIcs({
			source_id: source.source_id,
			course_id: course.course_id,
			feed_url: "https://feed.example/calendar",
			observed_at: stamp(6),
			previous_fingerprint: back.semantic_fingerprint,
			previous_etag: '"tag-4"',
			fetch_impl: async () =>
				new Response(null, { status: 304, headers: { ETag: '"unaccepted"' } }),
		});
		expect(obj.collectorIngestor.ingest(replay)).toMatchObject({
			status: "UNCHANGED",
			application_rows_written: 0,
		});
		expect(readState()).toMatchObject({
			etag: '"tag-4"',
			item_count: 1,
			result_json: priorJson,
		});
		expect(storage.sql.exec("SELECT ttl_seconds FROM source_health").one().ttl_seconds).toBe(
			3600,
		);

		const outdated = {
			...replay,
			observed_at: stamp(7),
			semantic_fingerprint: b.semantic_fingerprint,
		};
		expect(obj.collectorIngestor.ingest(outdated)).toMatchObject({
			status: "HEALTH_ONLY",
			application_rows_written: 0,
		});
		expect(readState()).toMatchObject({
			semantic_fingerprint: a.semantic_fingerprint,
			result_json: priorJson,
		});
	});
});

it("preserves identity and other evidence fields on unchanged replay and opens a conflict for a new deadline set", async () => {
	await inObject("replay-evidence", async (obj, storage) => {
		for (const sourceId of ["feed", "syllabus"])
			obj.repository.insertSource({
				source_id: sourceId,
				course_id: course.course_id,
				source_type: sourceId === "feed" ? "BLACKBOARD_ICS" : "COURSE_PLAN_PDF",
				owner: "COLLEGE",
				active: true,
				created_at: stamp(1),
				updated_at: stamp(1),
			});
		obj.repository.insertWorkItem({
			work_id: "reading",
			course_id: course.course_id,
			title: "Chapter 1 Reading",
			due_at: stamp(10),
			primary_source_id: "syllabus",
			canonical_status: "ACTIVE",
			created_at: stamp(1),
			updated_at: stamp(1),
		});
		const first = await snapshot(event("Ch 1 Reading"), 2);
		obj.collectorIngestor.ingest(first);
		storage.sql.exec(
			"UPDATE work_evidence SET observed_assessment_date = '2026-09-10' WHERE source_id = 'feed'",
		);
		const original = storage.sql
			.exec("SELECT * FROM work_evidence WHERE source_id = 'feed'")
			.one();
		expect(JSON.parse(String(original.source_text))).toMatchObject({
			identity_match: "MECHANICAL_ALIAS_AND_DUE",
		});
		const unchanged = await snapshot(event("Ch 1 Reading"), 3);
		expect(obj.collectorIngestor.ingest(unchanged)).toMatchObject({
			status: "UNCHANGED",
			application_rows_written: 0,
		});
		expect(
			storage.sql.exec("SELECT * FROM work_evidence WHERE source_id = 'feed'").one(),
		).toEqual(original);

		const conflict = await snapshot(event("Ch 1 Reading", stamp(11)), 4);
		expect(obj.collectorIngestor.ingest(conflict).upserted_reconciliation).toBe(1);
		storage.sql.exec(
			"UPDATE reconciliation SET status = 'RESOLVED', resolved_at = ?",
			stamp(5),
		);
		expect(
			obj.collectorIngestor.ingest(await snapshot(event("Ch 1 Reading", stamp(11)), 6))
				.upserted_reconciliation,
		).toBe(0);
		expect(
			obj.collectorIngestor.ingest(await snapshot(event("Ch 1 Reading", stamp(12)), 7))
				.upserted_reconciliation,
		).toBe(1);
		expect(
			storage.sql.exec("SELECT status FROM reconciliation ORDER BY created_at").toArray(),
		).toEqual([{ status: "RESOLVED" }, { status: "OPEN" }]);
	});
});

it("keeps college date disagreements readable and recognizes past resolutions only for the same claims", async () => {
	await inObject("resolved-source-deadline", async (obj, storage) => {
		const repository = obj.repository;
		for (const [id, type] of [
			["feed", "BLACKBOARD_ICS"],
			["syllabus", "COURSE_PLAN_PDF"],
		]) {
			repository.insertSource({
				source_id: id,
				course_id: course.course_id,
				source_type: type,
				owner: "COLLEGE",
				active: true,
				created_at: stamp(1),
				updated_at: stamp(1),
			});
		}
		const title = "Chapter 1 Reading";
		const workId = "work:date-warning";
		const blackboardDue = new Date(stamp(10)).toISOString();
		const pdfDue = new Date(stamp(9)).toISOString();
		repository.insertWorkItem({
			work_id: workId,
			course_id: course.course_id,
			title,
			due_at: blackboardDue,
			due_mode: "DUE",
			primary_source_id: "feed",
			canonical_status: "ACTIVE",
			created_at: stamp(1),
			updated_at: stamp(1),
		});
		repository.insertWorkEvidence({
			evidence_id: "evidence:syllabus",
			work_id: workId,
			course_id: course.course_id,
			source_id: "syllabus",
			source_item_id: "syllabus:reading",
			observed_title: title,
			observed_due_at: pdfDue,
			observed_at: stamp(1),
			active: true,
		});
		expect(
			obj.collectorIngestor.ingest(await snapshot(event(title), 2)).upserted_reconciliation,
		).toBe(1);
		expect(repository.currentIntegrity(new Date(stamp(2)))).toMatchObject({
			ok: true,
			due_date_warnings: 1,
			unresolved_reconciliation: 1,
			source_conflicts: 1,
		});
		const issueId = `issue:${lmsHash([course.course_id, workId, "", "", "CONFLICTING_DUE_DATE"].join("\n"))}`;
		repository.putReconciliation({
			issue_id: issueId,
			course_id: course.course_id,
			work_id: workId,
			issue_type: "CONFLICTING_DUE_DATE",
			severity: "WARN",
			details: "Prior review",
			status: "OPEN",
			created_at: stamp(2),
			updated_at: stamp(2),
		});
		const resolution = repository.mutateManual(
			{
				mutation_id: "preserve_existing_deadline",
				operation: "resolve_blackboard_due_conflict",
				updated_by: "user",
				input: {
					course_id: course.course_id,
					title,
					expected_pdf_due_at: pdfDue,
					expected_blackboard_due_at: blackboardDue,
				},
			},
			() => stamp(3),
		);
		expect(resolution).toMatchObject({ changed: true, writes: { application_rows: 2 } });
		expect(repository.currentIntegrity(new Date(stamp(3)))).toMatchObject({
			ok: true,
			unresolved_reconciliation: 0,
		});
		storage.sql.exec(
			"UPDATE work_items SET updated_at = ? WHERE work_id = ?",
			stamp(4),
			workId,
		);
		const refreshed = event(title);
		refreshed.content.description = "New description";
		expect(obj.collectorIngestor.ingest(await snapshot(refreshed, 5))).toMatchObject({
			status: "APPLIED",
			upserted_reconciliation: 0,
		});
		expect(
			obj.collectorIngestor.ingest(await snapshot(event(title, stamp(11)), 6))
				.upserted_reconciliation,
		).toBe(1);
		expect(repository.currentIntegrity(new Date(stamp(6)))).toMatchObject({
			ok: true,
			due_date_warnings: 1,
		});
		storage.sql.exec("UPDATE reconciliation SET severity = 'ERROR' WHERE status = 'OPEN'");
		expect(repository.currentIntegrity(new Date(stamp(6)))).toMatchObject({
			ok: false,
			due_date_warnings: 0,
		});
	});
});

it("evaluates all course-plan withdrawals together and rejects invalid dates and colliding source keys", async () => {
	await inObject("course-plan-withdrawals", async (obj, storage) => {
		const importer = new CoursePlanImporter(storage);
		const initial: CoursePlanProposal = {
			course,
			source: {
				source_type: "COURSE_PLAN_PDF",
				logical_source_key: "fall-plan",
				source_title: "Plan",
			},
			items: [
				{
					source_item_key: "keep",
					title: "Keep",
					requirement: "REQUIRED",
					work_type: "READING",
				},
				{
					source_item_key: "withdraw-a",
					title: "Old reading",
					requirement: "REQUIRED",
					work_type: "READING",
				},
				{
					source_item_key: "withdraw-b",
					title: "Old worksheet",
					requirement: "REQUIRED",
					work_type: "READING",
				},
			],
		};
		const preview = await importer.preview(initial, stamp(1));
		await importer.commit(initial, preview.preview_token, stamp(1));
		const withdrawnWork = preview.items[1].work_id;
		storage.sql.exec(
			"UPDATE work_evidence SET work_id = ? WHERE source_item_id = 'withdraw-b'",
			withdrawnWork,
		);
		obj.repository.insertSource({
			source_id: "inactive",
			course_id: course.course_id,
			source_type: "COURSE_PLAN_PDF",
			owner: "COLLEGE",
			active: false,
			created_at: stamp(1),
			updated_at: stamp(1),
		});
		obj.repository.insertWorkEvidence({
			evidence_id: "inactive-source-claim",
			work_id: withdrawnWork,
			course_id: course.course_id,
			source_id: "inactive",
			source_item_id: "inactive",
			observed_at: stamp(1),
			active: true,
		});
		const revised = {
			...initial,
			items: [
				{
					...initial.items[0],
					available_from: "2026-09-07T12:00:00+02:00",
					available_until: "2026-09-07T11:00:00Z",
				},
			],
		};
		storage.sql.exec(
			`WITH RECURSIVE numbers(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM numbers WHERE n < 100)
			 INSERT INTO work_evidence (evidence_id, work_id, course_id, source_id, source_item_id, observed_at, active)
			 SELECT 'extra-' || n, ?, ?, ?, 'extra-' || n, ?, 1 FROM numbers`,
			withdrawnWork,
			course.course_id,
			preview.source_id,
			stamp(1),
		);
		const next = await importer.preview(revised, stamp(2));
		expect(next.changes).toMatchObject({
			evidence_deactivated: 102,
			reconciliation_upserted: 102,
		});
		const budget = obj.writeBudget.status();
		storage.sql.exec("UPDATE write_budget_state SET used_rows = ?", budget.hard_limit - 180);
		await expect(
			obj.repository.mutateCoursePlan(
				{
					mutation_id: "audit_withdrawal_budget",
					proposal: revised,
					preview_token: next.preview_token,
				},
				() => stamp(2),
			),
		).rejects.toThrow("WRITE_BUDGET_EXHAUSTED");
		expect(
			storage.sql
				.exec(
					"SELECT COUNT(*) AS count FROM work_evidence WHERE source_id = ? AND active = 1",
					preview.source_id,
				)
				.one().count,
		).toBe(103);
		storage.sql.exec("UPDATE write_budget_state SET used_rows = ?", budget.used_rows);
		expect((await importer.commit(revised, next.preview_token, stamp(2))).changes).toEqual(
			next.changes,
		);
		expect(
			storage.sql
				.exec("SELECT canonical_status FROM work_items WHERE work_id = ?", withdrawnWork)
				.one().canonical_status,
		).toBe("SOURCE_MISSING");

		for (const invalid of [
			"2026-02-30T12:00:00Z",
			"2026-09-07T12:00:00",
			"2026-09-07T12:00:00+25:00",
		])
			await expect(
				importer.preview({ ...revised, items: [{ ...revised.items[0], due_at: invalid }] }),
			).rejects.toThrow();
		storage.sql.exec(
			'UPDATE sources SET metadata_json = \'{"logical_source_key":"collision"}\' WHERE source_id = ?',
			preview.source_id,
		);
		await expect(importer.preview(revised, stamp(3))).rejects.toThrow(
			"Logical source identity collides",
		);
	});
});

it("rejects ambiguous section scopes and never reuses a work from another course", async () => {
	await inObject("course-scope", async (obj, storage) => {
		const repository = obj.repository;
		const schoology = {
			provider: "SCHOOLOGY",
			source_id: "schoology",
			scope_id: "school",
			source_type: "SCHOOLOGY_API",
		} as const;
		storage.sql.exec(
			"UPDATE courses SET metadata_json = ? WHERE course_id = ?",
			'{"section_id":"section"}',
			course.course_id,
		);
		repository.insertCourse({
			...course,
			course_id: "other",
			active: true,
			metadata_json: '{"section_id":"section"}',
			created_at: stamp(1),
			updated_at: stamp(1),
		});
		const observe = async (day: number, title: string) =>
			createCollectorResult({
				source: schoology,
				observed_at: stamp(day),
				complete: true,
				disappeared: false,
				provider_metadata: {},
				items: [
					{
						item_id: "assignment",
						kind: "SCHOOLOGY_ASSIGNMENT",
						content: { title },
						provider_metadata: { section_id: "section" },
					},
				],
				health: {
					status: "HEALTHY",
					observed_at: stamp(day),
					fresh_until: null,
					last_modified: null,
					etag: null,
					retry_after_seconds: null,
					errors: [],
				},
			});
		expect(obj.collectorIngestor.ingest(await observe(2, "Reading"))).toMatchObject({
			created_work_items: 0,
			upserted_reconciliation: 1,
		});
		storage.sql.exec("UPDATE courses SET active = 0 WHERE course_id = 'other'");
		expect(obj.collectorIngestor.ingest(await observe(3, "Reading assigned"))).toMatchObject({
			created_work_items: 1,
		});
		const original = storage.sql.exec("SELECT work_id, evidence_id FROM work_evidence").one();

		storage.sql.exec("UPDATE courses SET active = (course_id = 'other')");
		expect(obj.collectorIngestor.ingest(await observe(4, "Reading revised"))).toMatchObject({
			created_work_items: 1,
		});
		const moved = storage.sql.exec("SELECT * FROM work_evidence").one();
		expect(moved).toMatchObject({ course_id: "other", evidence_id: original.evidence_id });
		expect(moved.work_id).not.toBe(original.work_id);
		expect(
			storage.sql
				.exec("SELECT course_id FROM work_items WHERE work_id = ?", moved.work_id)
				.one().course_id,
		).toBe("other");

		storage.sql.exec("UPDATE courses SET active = 1 WHERE course_id = ?", course.course_id);
		expect(obj.collectorIngestor.ingest(await observe(5, "Reading finalized"))).toMatchObject({
			created_work_items: 0,
			inactivated_evidence: 0,
			upserted_reconciliation: 1,
		});
		expect(
			storage.sql.exec("SELECT active FROM work_evidence WHERE source_id = 'schoology'").one()
				.active,
		).toBe(1);
	});
});
