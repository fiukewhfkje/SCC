import { discoverInitialSchoolSources } from "../src/collectors/initial-source-discovery.ts";
import { createCollectorResult } from "../src/collectors/result.ts";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import { planningContext } from "../src/planning-context.ts";
import { courseSourcePolicy, courseCoverage } from "../src/course-source-policy.ts";
const now = "2026-09-07T16:00:00.000Z";
it("optional Stats teacher source preserves required Schoology coverage and deterministic event evidence", async () => {
	const stub = env.SCC_SQLITE.getByName("stats-source-policy");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const r = object.repository;
		r.insertCourse({
			course_id: "stats",
			course_name: "AP Statistics",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "1000000004" }),
			created_at: now,
			updated_at: now,
		});
		r.insertSource({
			source_id: "collector:schoology",
			source_type: "SCHOOLOGY",
			source_title: "Schoology",
			owner: "HOME",
			active: true,
			created_at: now,
			updated_at: now,
		});
		const events = [
			{
				title: "Book HW",
				description: "Textbook problems 1, 3, 5, 7",
				start: "2026-09-04",
				end: "2026-09-11",
				type: "event",
			},
			{
				title: "Welcome assembly",
				description: "Meet in the auditorium",
				start: "2026-09-07",
				end: "2026-09-07",
				type: "event",
			},
			{
				title: "Book HW",
				description: "Outside selected window",
				start: "2026-10-01",
				end: "2026-10-02",
				type: "event",
			},
		];
		state.storage.sql.exec(
			`INSERT INTO collector_state (source_id,provider,last_observed_at,last_complete_at,item_count,result_json,updated_at) VALUES ('collector:schoology','SCHOOLOGY',?,?,3,?,?)`,
			now,
			now,
			JSON.stringify({
				items: events.map((content, i) => ({
					item_id: `event:${i}`,
					kind: "SCHOOLOGY_EVENT",
					provider_metadata: { section_id: "1000000004", provider_id: String(i) },
					content,
				})),
			}),
			now,
		);
		state.storage.sql.exec(
			`INSERT INTO source_health (health_id,source_id,owner,section_id,status,has_last_known_good,last_success_at,last_attempt_at,metadata_json,updated_at) VALUES ('health:schoology','collector:schoology','HOME','all-active-sections','HEALTHY',1,?,?,?,?)`,
			now,
			now,
			JSON.stringify({ provider: "SCHOOLOGY" }),
			now,
		);
		const raw = r.phase4Context(
			"2026-09-07",
			"2026-09-07",
			"2026-09-07",
			new Date(now),
		).context;
		expect(raw.source_health_summary).toEqual({ status: "HEALTHY", warnings: [] });
		expect((raw.course_coverage as any[])[0]).toMatchObject({
			coverage_state: "COMPLETE",
			teacher_source: { expectation: "OPTIONAL", status: "NOT_CONFIGURED" },
			discovery: "ENABLED",
		});
		const planned = await planningContext(raw);
		expect(planned.coverage_state).toBe("COMPLETE");
		expect(planned.planning_evidence.schoology_events.map((x) => x.title)).toEqual([
			"Book HW",
			"Welcome assembly",
		]);
		expect(planned.planning_evidence.schoology_events[0]).toMatchObject({
			...events[0],
			event_id: "0",
			section_id: "1000000004",
			interpretation: "MODEL_OWNED",
			selection_mode: "REQUESTED_RANGE",
		});
		expect(planned.schoology.courses[0].events).toEqual(
			planned.planning_evidence.schoology_events,
		);
		expect(
			planned.planning_evidence.schoology_events.every(
				(x) =>
					x.actionability === "INFORMATIONAL" &&
					x.completion_state === "UNKNOWN" &&
					x.interpretation === "MODEL_OWNED",
			),
		).toBe(true);
		state.storage.sql.exec("UPDATE source_health SET status='INCOMPLETE'");
		const failed = r.phase4Context(
			"2026-09-07",
			"2026-09-07",
			"2026-09-07",
			new Date(now),
		).context;
		expect((failed.course_coverage as any[])[0].coverage_state).toBe("INCOMPLETE");
		expect((failed.source_health_summary as any).warnings[0].warning_code).toBe(
			"schoology_coverage_unavailable",
		);
		expect((await planningContext(failed)).planning_evidence.schoology_events).toHaveLength(2);
	});
});
it("course metadata controls expectations without disabling discovery or ignoring adopted-source failures", () => {
	const policy = courseSourcePolicy("1000000004");
	expect(policy).toEqual({
		schoology: "REQUIRED",
		teacher_document: "OPTIONAL",
		discovery: "ENABLED",
	});
	expect(
		courseSourcePolicy("other", { source_policy: { teacher_document: "OPTIONAL" } }),
	).toEqual(policy);
	expect(
		courseSourcePolicy("1000000004", { source_policy: { teacher_document: "REQUIRED" } })
			.teacher_document,
	).toBe("REQUIRED");
	const course = {
		section_id: "1000000004",
		course_name: "AP Statistics",
		source_policy: policy,
	};
	expect(
		courseCoverage(course, { status: "HEALTHY" }, { status: "HEALTHY" }, new Date(now))
			.coverage_state,
	).toBe("COMPLETE");
	expect(
		courseCoverage(course, { status: "INCOMPLETE" }, { status: "HEALTHY" }, new Date(now))
			.coverage_state,
	).toBe("INCOMPLETE");
});

it("adopted first teacher source becomes canonical current evidence without changing optional policy", async () => {
	const stub = env.SCC_SQLITE.getByName("stats-first-source");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const course = {
			course_id: "stats",
			course_name: "AP Statistics",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "1000000004" }),
			created_at: now,
			updated_at: now,
		};
		object.repository.insertCourse(course);
		const results = await discoverInitialSchoolSources(
			{
				courses: [course],
				sources: [],
				now: new Date("2026-09-07T12:00:00Z"),
				consumer_key: "test",
				consumer_secret: "test",
				bridge_url: "https://test.invalid",
				bridge_secret: "test",
			},
			{
				discover: async () => [
					{
						fileId: "statsSource",
						sourceType: "DOC",
						title: "Statistics syllabus",
						url: "https://docs.google.com/document/d/statsSource/edit",
						path: "Resources",
						order: 0,
					},
				],
				collect: async ({ target }) =>
					createCollectorResult({
						source: {
							provider: "SCHOOL_GOOGLE_BRIDGE",
							source_id: target.source_id,
							scope_id: target.section_id,
							source_type: "DOC",
						},
						observed_at: now,
						complete: true,
						disappeared: false,
						items: [
							{
								item_id: "row:stats",
								kind: "SOURCE_CONTEXT",
								content: { date: "2026-09-07", text: "Raw teacher evidence" },
							},
						],
						provider_metadata: { file_id: target.file_id },
						health: {
							status: "HEALTHY",
							observed_at: now,
							fresh_until: null,
							last_modified: null,
							etag: null,
							retry_after_seconds: null,
							errors: [],
						},
					}),
				ingest: async (result) => object.collectorIngestor.ingest(result),
			},
		);
		expect(results[0].discovery_state).toBe("ADOPTED");
		const context = await planningContext(
			object.repository.phase4Context("2026-09-07", "2026-09-07", "2026-09-07", new Date(now))
				.context,
		);
		expect(context.planning_evidence.teacher_rows[0].text).toBe("Raw teacher evidence");
		expect((context as any).course_coverage[0].teacher_source).toEqual({
			expectation: "OPTIONAL",
			status: "HEALTHY",
		});
		expect(
			state.storage.sql.exec("SELECT metadata_json FROM courses").one().metadata_json,
		).toBe(course.metadata_json);
	});
});

it("a completion older than 500 overlays still prevents resurrection", async () => {
	const stub = env.SCC_SQLITE.getByName("old-completion-contract");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		for (let i = 0; i < 501; i++)
			state.storage.sql.exec(
				"INSERT INTO legacy_manual_done (item_key,done,marked_at,updated_at) VALUES (?,1,?,?)",
				`assignment:${i}`,
				`2026-09-${i === 0 ? "01" : "07"}T12:00:00.000Z`,
				now,
			);
		const raw = object.repository.phase4Context(
			"2026-09-07",
			"2026-09-07",
			"2026-09-07",
			new Date(now),
		).context;
		expect((raw.manual_done as unknown[]).length).toBe(501);
		const context = await planningContext({
			...raw,
			schoology: {
				courses: [
					{
						section_id: "csa",
						assignments: [
							{
								item_key: "assignment:0",
								title: "AP Classroom quizzes",
								submission_state: "UNKNOWN",
								due: "2026-09-07",
							},
						],
					},
				],
			},
		});
		expect(context.planning_evidence.schoology_assignments[0]).toMatchObject({
			item_key: "assignment:0",
			completion_state: "DONE",
			actionability: "COMPLETED",
		});
		expect(context.manual_done).toHaveLength(1);
	});
});
