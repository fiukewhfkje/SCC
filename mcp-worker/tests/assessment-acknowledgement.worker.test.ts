import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import { createCollectorResult } from "../src/collectors/result.ts";
import { planningContext } from "../src/planning-context.ts";
import { assessmentCandidates, assessmentDigest } from "../src/assessment-acknowledgement.ts";
const day = "2026-09-28",
	at = "2026-09-28T19:05:00.000Z",
	key = "schoology:assignment:stats:test";
for (const mode of ["undo", "intervening-change"])
	it(`Muse acknowledgement validates fresh canonical state and ${mode}`, async () => {
		const stub = env.SCC_SQLITE.getByName("assessment-ack-" + mode);
		await stub.fetch("https://test.invalid/init");
		await runInDurableObject(stub, async (object: SccDurableObject, state) => {
			const repo = object.repository;
			repo.insertCourse({
				course_id: "stats",
				course_name: "Stats",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({
					section_id: "stats",
					source_policy: { teacher_document: "OPTIONAL" },
				}),
				created_at: at,
				updated_at: at,
			});
			await object.collectorIngestor.ingest(
				await createCollectorResult({
					source: {
						provider: "SCHOOLOGY",
						source_id: "collector:schoology",
						scope_id: "all-active-sections",
						source_type: "SCHOOLOGY_API",
					},
					observed_at: at,
					complete: true,
					disappeared: false,
					items: [
						{
							item_id: key,
							kind: "SCHOOLOGY_ASSIGNMENT",
							content: {
								title: "In-class activity",
								due: day + " 23:59:00",
								type: "assignment",
							},
							provider_metadata: { section_id: "stats", provider_id: "test" },
						},
					],
					provider_metadata: {},
					health: {
						status: "HEALTHY",
						observed_at: at,
						fresh_until: "2026-09-29T00:00:00.000Z",
						last_modified: null,
						etag: null,
						retry_after_seconds: null,
						errors: [],
					},
				}),
			);
			const read = async () =>
				planningContext(repo.phase4Context(day, day, day, new Date(at)).context);
			const candidate = assessmentCandidates(await read(), day)[0];
			expect(candidate).toBeTruthy();
			const input = {
				action: "ACKNOWLEDGE",
				ack_id: "muse_assessment_test_" + mode.replaceAll("-", "_"),
				item_key: key,
				day,
				digest: await assessmentDigest(candidate),
			};
			await expect(
				repo.acknowledgeAssessment(
					{ ...input, item_key: "schoology:assignment:stats:unrelated" },
					new Date(at),
				),
			).rejects.toThrow();
			await expect(
				repo.acknowledgeAssessment({ ...input, day: "2026-09-27" }, new Date(at)),
			).rejects.toThrow();
			await expect(
				repo.acknowledgeAssessment(input, new Date(day + "T18:59:00Z")),
			).rejects.toThrow();
			await expect(
				repo.acknowledgeAssessment({ ...input, digest: "wrong" }, new Date(at)),
			).rejects.toThrow();
			const ack = await repo.acknowledgeAssessment(input, new Date(at));
			expect(ack.done).toBe(true);
			expect(ack.provenance).toBe("MUSE_ASSESSMENT_ACKNOWLEDGEMENT");
			expect((await repo.acknowledgeAssessment(input, new Date(at))).replay).toBe(true);
			expect(
				state.storage.sql.exec("SELECT state FROM assessment_acknowledgements").one().state,
			).toBe("ACKNOWLEDGED");
			const undo = { action: "UNDO", ack_id: input.ack_id, item_key: key };
			if (mode === "intervening-change") {
				repo.mutateManual(
					{
						operation: "unmark_done",
						mutation_id: "assessment_user_reopen",
						updated_by: "user",
						input: { item_key: key },
					},
					() => day + "T19:07:00Z",
				);
				await expect(repo.acknowledgeAssessment(undo, new Date(at))).rejects.toThrow(
					"CHANGED_SINCE",
				);
				await expect(repo.acknowledgeAssessment(input, new Date(at))).rejects.toThrow();
			} else {
				const result = await repo.acknowledgeAssessment(undo, new Date(day + "T20:00:00Z"));
				expect(result.done).toBe(false);
				expect((await repo.acknowledgeAssessment(undo, new Date(at))).replay).toBe(true);
				expect(assessmentCandidates(await read(), day)).toHaveLength(0);
				await expect(repo.acknowledgeAssessment(input, new Date(at))).rejects.toThrow();
			}
		});
	});
it("collector category survives SQLite assembly, provider cache rotation and planning compaction", async () => {
	const { buildPlanningResponse } = await import("../src/planning-selection.ts");
	const stub = env.SCC_SQLITE.getByName("assessment-production-projection");
	await stub.fetch("https://test/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const repo = object.repository;
		repo.insertCourse({
			course_id: "calc",
			course_name: "Calc",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "1000000003" }),
			created_at: at,
			updated_at: at,
		});
		const item = {
			item_id: "schoology:assignment:1000000003:1",
			kind: "SCHOOLOGY_ASSIGNMENT",
			content: {
				title: "Unit 1",
				type: "assignment",
				due: "2026-09-10 14:35:00",
				grading_category: "40000001",
				completed: 1,
			},
			provider_metadata: { section_id: "1000000003", provider_id: "1" },
		};
		const collect = async (items: any[]) =>
			object.collectorIngestor.ingest(
				await createCollectorResult({
					source: {
						provider: "SCHOOLOGY",
						source_id: "collector:schoology",
						scope_id: "all",
						source_type: "SCHOOLOGY_API",
					},
					observed_at: at,
					complete: true,
					disappeared: false,
					items,
					provider_metadata: {},
					health: {
						status: "HEALTHY",
						observed_at: at,
						fresh_until: "2027-01-01T00:00:00Z",
						last_modified: null,
						etag: null,
						retry_after_seconds: null,
						errors: [],
					},
				}),
			);
		await collect([item]);
		const read = async () =>
			buildPlanningResponse(
				await planningContext(repo.phase4Context(day, day, day, new Date(at)).context),
			) as any;
		expect((await read()).planning_evidence.courses[0].assignments[0].planning_status).toBe(
			"HISTORICAL",
		);
		state.storage.sql.exec("UPDATE collector_state SET result_json='{}'");
		expect((await read()).planning_evidence.courses[0].school_work[0].planning_status).toBe(
			"HISTORICAL",
		);
	});
});
