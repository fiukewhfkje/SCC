import { parseSchoolBridgePayload } from "../src/collectors/school-google-bridge.ts";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it, vi } from "vitest";
import { runConfiguredCollectors } from "../src/index.ts";
import {
	currentness,
	discoverRotatingSource,
	canonicalGoogleUrl,
	configuredGoogleFileId,
} from "../src/collectors/rotating-source.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";

it("scheduled BC Week 2 → Week 3 → Week 4 survives display title mutations and preserves history", async () => {
	const stub = env.SCC_SQLITE.getByName("sequential-bc-rollover");
	await stub.fetch("https://test.invalid/not-found");
	await runInDurableObject(stub, async (object: SccDurableObject, state) => {
		const repository = object.repository;
		const sourceId = "legacy-source:SCHOOL:1000000003",
			courseId = "calc",
			section = "1000000003";
		const weeks = [
			{ id: "calc-week-two", title: "BC Week 2", range: "8/24-8/28", date: "2026-08-28" },
			{ id: "calc-week-three", title: "BC Week 3", range: "8/31-9/4", date: "2026-09-04" },
			{ id: "calc-week-four", title: "BC Week 4", range: "9/7-9/11", date: "2026-09-11" },
		];
		repository.insertCourse({
			course_id: courseId,
			course_name: "AP Calculus BC",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: section }),
			created_at: "2026-08-24T12:00:00Z",
			updated_at: "2026-08-24T12:00:00Z",
		});
		repository.insertSource({
			source_id: sourceId,
			course_id: courseId,
			owner: "SCHOOL",
			source_type: "DOC",
			source_title: weeks[0].title,
			active: true,
			metadata_json: JSON.stringify({
				file_id: weeks[0].id,
				source_url: "https://docs.google.com/document/d/unrelated-old-file/edit",
				rotation: {
					selected: {
						file_id: weeks[0].id,
						period: { start: "2026-08-24", end: "2026-08-28" },
					},
				},
			}),
			created_at: "2026-08-24T12:00:00Z",
			updated_at: "2026-08-24T12:00:00Z",
		});
		state.storage.sql.exec(
			"INSERT INTO system_state (state_key, state_value, updated_at) VALUES (?, ?, ?)",
			"google:source_discovery_next_at",
			"2099-01-01T00:00:00Z",
			"2026-08-24T12:00:00Z",
		);
		const response = (value: unknown) => Response.json(value);
		let visible = 1,
			discoveryCount = 0,
			failure = false,
			empty = false;
		const targets: string[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: any, init: any) => {
				const url = new URL(String(input));
				if (url.hostname === "bridge.test") {
					const id = JSON.parse(init.body).target.file_id;
					targets.push(id);
					const week = weeks.find((w) => w.id === id)!;
					return response({
						ok: true,
						contract_version: 1,
						items: [
							{
								item_id: `school-google:${id}:0`,
								kind: "GOOGLE_DOC_TABLE_ROW",
								content: {
									date: week.date,
									text: `${week.date} homework`,
									cells: [week.date, "homework"],
								},
								provider_metadata: { row_index: 0, block_kind: "DOC_TABLE_ROW" },
							},
						],
						provider_metadata: { file_id: id, title: week.title },
					});
				}
				discoveryCount++;
				if (failure) return new Response("unavailable", { status: 503 });
				if (url.pathname === "/v1/users/me") return response({ uid: "student" });
				if (url.pathname.includes("folder"))
					return response({
						"folder-item": empty
							? []
							: weeks.slice(0, visible).map((w) => ({
									id: w.id,
									type: "document",
									title: `${w.title}: ${w.range}`,
									body: canonicalGoogleUrl(w.id, "DOC"),
								})),
					});
				return response({ document: [], page: [], total: 0 });
			}),
		);
		const runtime = {
			SCHOOL_BRIDGE_URL: "https://bridge.test/collect",
			SCHOOL_BRIDGE_SECRET: "secret",
			SCHOOLOGY_CONSUMER_KEY: "key",
			SCHOOLOGY_CONSUMER_SECRET: "secret",
			SCC_SQLITE: {
				getByName: () => ({
					fetch: async (url: any, init: any) =>
						String(url).endsWith("/collectors/config")
							? response({
									...repository.collectorConfigurations(),
									write_budget: { mode: "NORMAL" },
								})
							: response(
									object.collectorIngestor.ingest(JSON.parse(init.body).result),
								),
				}),
			},
		};
		try {
			for (let i = 0; i < weeks.length; i++) {
				visible = i + 1;
				const before = discoveryCount;
				const now = new Date(
					["2026-08-24T12:00:00Z", "2026-08-31T12:00:00Z", "2026-09-07T12:00:00Z"][i],
				);
				const result = await runConfiguredCollectors(
					runtime as any,
					new Set(["SCHOOL_GOOGLE_BRIDGE"]),
					false,
					now,
				);
				expect(result.results[0]).toMatchObject({ status: "APPLIED" });
				expect(discoveryCount).toBeGreaterThan(before);
				expect(targets.at(-1)).toBe(weeks[i].id);
				const source = state.storage.sql
					.exec<any>("SELECT * FROM sources WHERE source_id = ?", sourceId)
					.one();
				const metadata = JSON.parse(source.metadata_json);
				expect(source.source_title).toBe(weeks[i].title);
				expect(metadata.file_id).toBe(weeks[i].id);
				expect(metadata.source_url).toBe(canonicalGoogleUrl(weeks[i].id, "DOC"));
				expect(metadata.rotation.selected.period.end).toBe(weeks[i].date);
			}
			const history = state.storage.sql
				.exec<any>(
					"SELECT context_date FROM source_context_history WHERE source_id = ?",
					sourceId,
				)
				.toArray();
			expect(history.map((r) => r.context_date)).toEqual(
				expect.arrayContaining(["2026-08-28", "2026-09-04"]),
			);
			const context = repository.phase4Context(
				"2026-09-07",
				"2026-09-11",
				"2026-09-07",
				new Date("2026-09-07T12:00:00Z"),
			).context;
			expect(JSON.stringify(context)).toContain("2026-09-11");
			const active = state.storage.sql
				.exec<any>(
					"SELECT * FROM source_context WHERE active = 1 AND source_id = ?",
					sourceId,
				)
				.toArray();
			for (const [day, fail] of [
				["2026-09-14", true],
				["2026-09-15", false],
			] as const) {
				failure = fail;
				empty = !fail;
				await runConfiguredCollectors(
					runtime as any,
					new Set(["SCHOOL_GOOGLE_BRIDGE"]),
					false,
					new Date(`${day}T12:00:00Z`),
				);
				expect(
					state.storage.sql
						.exec<any>(
							"SELECT * FROM source_context WHERE active = 1 AND source_id = ?",
							sourceId,
						)
						.toArray(),
				).toEqual(active);
				const health = state.storage.sql
					.exec<any>("SELECT * FROM source_health WHERE source_id = ?", sourceId)
					.one();
				expect(health.status).toBe("DEGRADED");
				expect(JSON.parse(health.metadata_json).rotation.outcome).toBe(
					fail ? "FAILED" : "NO_CONFIDENT_CANDIDATE",
				);
			}
			const snapshot = repository.diagnosticSnapshot(
				{} as any,
				null,
				new Date("2026-09-15T12:00:00Z"),
			);
			expect(
				JSON.parse(
					String(
						snapshot.source_health.find((row) => row.source_id === sourceId)!
							.metadata_json,
					),
				).rotation.outcome,
			).toBe("NO_CONFIDENT_CANDIDATE");
			expect(
				snapshot.source_coverage!.find((row) => row.source_id === sourceId),
			).toMatchObject({ through_date: "2026-09-11" });
			for (const file_id of [null, "invalid id"]) {
				state.storage.sql.exec(
					"UPDATE sources SET metadata_json = ? WHERE source_id = ?",
					JSON.stringify({ file_id, source_url: canonicalGoogleUrl(weeks[0].id, "DOC") }),
					sourceId,
				);
				const before = targets.length;
				await runConfiguredCollectors(
					runtime as any,
					new Set(["SCHOOL_GOOGLE_BRIDGE"]),
					true,
					new Date("2026-09-16T12:00:00Z"),
				);
				expect(targets.length).toBe(before);
			}
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

it("rolls the selected BC source from Week 4 to Week 5 when the new week begins", async () => {
	const week4 = "calc-week-four";
	const week5 = "calc-week-five";
	const result = await discoverRotatingSource({
		source: {
			owner: "SCHOOL",
			metadata_json: JSON.stringify({
				rotation: {
					enabled: true,
					timezone: "America/New_York",
					attempted_at: "2026-09-07T12:00:00.000Z",
					outcome: "SELECTED",
					selected: {
						file_id: week4,
						period: { start: "2026-09-07", end: "2026-09-11" },
					},
				},
			}),
		},
		course: { timezone: "America/New_York" },
		fileId: week4,
		sectionId: "1000000003",
		now: new Date("2026-09-14T12:00:00.000Z"),
		key: "key",
		secret: "secret",
		fetch_impl: async (input) => {
			const path = new URL(String(input)).pathname;
			if (path.endsWith("/documents")) return Response.json({ document: [] });
			if (path.endsWith("/pages")) return Response.json({ page: [] });
			return Response.json({
				"folder-item": [
					{
						id: week4,
						type: "document",
						title: "Week 4: 9/7 - 9/11",
						body: canonicalGoogleUrl(week4, "DOC"),
					},
					{
						id: week5,
						type: "document",
						title: "Week 5: 9/14 - 9/18",
						body: canonicalGoogleUrl(week5, "DOC"),
					},
				],
			});
		},
	});
	expect(result.candidate?.fileId).toBe(week5);
	expect(result.state).toMatchObject({
		candidate_count: 2,
		outcome: "SELECTED",
		currentness: "VALID",
		selected: {
			file_id: week5,
			title: "Week 5: 9/14 - 9/18",
			period: { start: "2026-09-14", end: "2026-09-18" },
		},
	});
});

it("uses New York dates and explicit static/disabled policy", async () => {
	const rotation = {
		enabled: true,
		timezone: "America/New_York",
		attempted_at: "2026-09-05T01:00:00Z",
		outcome: "SELECTED",
		selected: { period: { start: "2026-08-31", end: "2026-09-04" } },
	};
	expect(currentness(rotation, new Date("2026-09-05T01:00:00Z"))).toBe("VALID");
	expect(currentness(rotation, new Date("2026-09-05T04:00:00Z"))).toBe("DISCOVERY_OVERDUE");
	for (const policy of [{ discovery: "DISABLED" }, { teacher_source_mode: "STATIC" }]) {
		const result = await discoverRotatingSource({
			source: { owner: "SCHOOL", metadata_json: JSON.stringify({ source_policy: policy }) },
			fileId: "valid-file",
			sectionId: "calc",
			now: new Date(),
			fetch_impl: () => {
				throw new Error("must not discover");
			},
		});
		expect(result.state.currentness).toBe("NOT_APPLICABLE");
	}
});

it("rejects absent, URL-valued, and invalid file identities without consulting stale URLs", () => {
	for (const file_id of [
		undefined,
		"",
		"bad id",
		"https://docs.google.com/document/d/old-file/edit",
	])
		expect(configuredGoogleFileId(file_id)).toBeNull();
	expect(configuredGoogleFileId("valid-google-file")).toBe("valid-google-file");
});

it("rejects a bridge response identifying a different Google document", async () => {
	await expect(
		parseSchoolBridgePayload(
			{
				ok: true,
				contract_version: 1,
				items: [],
				provider_metadata: { file_id: "wrong-google-file" },
			},
			{
				target: {
					source_id: "calc",
					section_id: "1000000003",
					file_id: "selected-google-file",
					source_type: "DOC",
				},
				observed_at: "2026-09-07T12:00:00Z",
			},
		),
	).rejects.toThrow("malformed_bridge_response");
});

it("keeps only freshly rediscovered adjoining Monday-Friday syllabi current on weekends", () => {
	const state = (at: string) => ({
		enabled: true,
		timezone: "America/New_York",
		outcome: "SELECTED",
		attempted_at: at,
		selected: { period: { start: "2026-09-21", end: "2026-09-25" } },
	});
	for (const at of ["2026-09-26T04:00:00Z", "2026-09-27T14:00:00Z", "2026-09-28T03:59:59Z"]) {
		expect(currentness(state(at), new Date(at))).toBe("VALID");
		expect(currentness({ ...state(at), outcome: "FAILED" }, new Date(at))).toBe("UNKNOWN");
		expect(
			currentness({ ...state(at), attempted_at: "2026-09-25T20:00:00Z" }, new Date(at)),
		).toBe("DISCOVERY_OVERDUE");
	}
	const monday = "2026-09-28T04:00:00Z";
	expect(currentness(state(monday), new Date(monday))).toBe("STALE");
	const nextWeekend = "2026-10-03T14:00:00Z";
	expect(currentness(state(nextWeekend), new Date(nextWeekend))).toBe("STALE");
	const saturday = "2026-09-26T14:00:00Z";
	for (const period of [
		{ start: "2026-09-22", end: "2026-09-25" },
		{ start: "2026-09-14", end: "2026-09-25" },
		{ start: "2026-09-21", end: "2026-09-24" },
	])
		expect(currentness({ ...state(saturday), selected: { period } }, new Date(saturday))).toBe(
			"STALE",
		);
	expect(
		currentness(
			{
				...state(saturday),
				selected: { period: { start: "2026-09-28", end: "2026-10-02" } },
			},
			new Date(saturday),
		),
	).toBe("UPCOMING");
});
