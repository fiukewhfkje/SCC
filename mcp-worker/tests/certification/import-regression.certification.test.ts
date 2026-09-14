import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import {
	collectHomeGoogle,
	collectSchoology,
	encodeCredentialKeyForTest,
	encryptCredential,
	parseSchoolBridgePayload,
} from "../../src/collectors/index.ts";
import { createCollectorResult, type CollectorResult } from "../../src/collectors/result.ts";
import type { CoursePlanProposal } from "../../src/course-plan-import.ts";
import { runConfiguredCollectors } from "../../src/index.ts";
import type { SccDurableObject, SccRepository } from "../../src/scc-sqlite.ts";
import fixtures from "./fixtures/import-regression-fixtures.json";

const NOW = fixtures.observed_at;
const LATER = fixtures.later_at;
const KEY = encodeCredentialKeyForTest(new Uint8Array(32).fill(17));

type FixtureRecord = Record<string, any>;

async function inObject<T>(
	name: string,
	callback: (
		object: SccDurableObject,
		repository: SccRepository,
		state: DurableObjectState,
	) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`import-certification-${name}`);
	await stub.fetch("https://test.invalid/not-found");
	return runInDurableObject(stub, (object: SccDurableObject, state) =>
		callback(object, object.repository, state),
	);
}

function response(value: unknown, status = 200): Response {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json" },
	});
}

async function grantStore() {
	const grant = {
		encrypted_refresh_token: await encryptCredential("fixture-refresh-token", KEY),
		account_email: "fixture@example.test",
		granted_scopes: [],
		updated_at: NOW,
	};
	return {
		loadHomeGrant: async () => grant,
		saveHomeGrant: async () => undefined,
	};
}

function paragraph(value: string): Record<string, unknown> {
	return {
		paragraph: {
			elements: [{ textRun: { content: `${value}\n` } }],
		},
	};
}

function tableElement(rows: string[][], startIndex = 1): Record<string, unknown> {
	return {
		startIndex,
		table: {
			tableRows: rows.map((row) => ({
				tableCells: row.map((cell) => ({ content: [paragraph(cell)] })),
			})),
		},
	};
}

function docPayload(fileId: string, rows?: string[][], paragraphs: string[] = []) {
	return {
		documentId: fileId,
		title: "Sanitized fixture document",
		tabs: [
			{
				documentTab: {
					body: {
						content: [
							...paragraphs.map((value, index) => ({
								startIndex: index + 1,
								...paragraph(value),
							})),
							...(rows ? [tableElement(rows, paragraphs.length + 10)] : []),
						],
					},
				},
			},
		],
	};
}

function googleMetadata(fileId: string, sourceType: "DOC" | "SHEET") {
	return {
		id: fileId,
		name: "Sanitized fixture source",
		mimeType:
			sourceType === "DOC"
				? "application/vnd.google-apps.document"
				: "application/vnd.google-apps.spreadsheet",
		modifiedTime: "2026-08-30T11:00:00.000Z",
		version: "1",
	};
}

async function collectDocument(
	fixture: FixtureRecord,
	options: { observedAt?: string; previousFingerprint?: string | null } = {},
): Promise<CollectorResult> {
	const store = await grantStore();
	return collectHomeGoogle({
		target: {
			source_id: fixture.source_id,
			section_id: fixture.section_id,
			file_id: fixture.file_id,
			source_type: "DOC",
		},
		grant_store: store,
		client_id: "fixture-client",
		client_secret: "fixture-secret",
		token_encryption_key: KEY,
		observed_at: options.observedAt ?? NOW,
		previous_fingerprint: options.previousFingerprint,
		fetch_impl: async (input) => {
			const url = new URL(String(input));
			if (url.hostname === "oauth2.googleapis.com")
				return response({ access_token: "fixture" });
			if (url.hostname === "www.googleapis.com")
				return response(googleMetadata(fixture.file_id, "DOC"));
			return response(docPayload(fixture.file_id, fixture.rows, fixture.paragraphs ?? []));
		},
	});
}

function seedCourseAndSource(
	repository: SccRepository,
	input: {
		courseId: string;
		courseName: string;
		sectionId: string;
		sourceId: string;
		sourceType: string;
		owner: "HOME" | "SCHOOL" | "COLLEGE";
		lms?: string;
	},
): void {
	repository.insertCourse({
		course_id: input.courseId,
		course_name: input.courseName,
		lms: input.lms ?? (input.owner === "COLLEGE" ? "BLACKBOARD" : "SCHOOLOGY"),
		timezone: "America/New_York",
		active: true,
		metadata_json: JSON.stringify({ section_id: input.sectionId }),
		created_at: NOW,
		updated_at: NOW,
	});
	repository.insertSource({
		source_id: input.sourceId,
		course_id: input.courseId,
		source_type: input.sourceType,
		source_title: "Sanitized fixture source",
		owner: input.owner,
		origin: "CERTIFICATION_FIXTURE",
		active: true,
		created_at: NOW,
		updated_at: NOW,
	});
}

function sourceRows(repository: SccRepository, sectionId: string): Array<Record<string, any>> {
	const context = repository.phase4Context(
		"2026-08-01",
		"2027-06-30",
		"2026-08-30",
		new Date(NOW),
	).context as any;
	return context.source_context.filter(
		(row: Record<string, any>) => row.section_id === sectionId,
	);
}

function assertExpectedContext(
	rows: Array<Record<string, any>>,
	expected: Array<{ date: string; text?: string; contains?: string[]; excludes?: string[] }>,
): void {
	for (const unit of expected) {
		const row = rows.find(
			(candidate) => candidate.date === unit.date || candidate.context_date === unit.date,
		);
		expect.soft(row, `missing persisted/read context for ${unit.date}`).toBeDefined();
		if (!row) continue;
		const rendered = String(row.text ?? row.context_text ?? "");
		if (unit.text) expect.soft(rendered).toContain(unit.text);
		for (const value of unit.contains ?? []) expect.soft(rendered).toContain(value);
		for (const value of unit.excludes ?? []) expect.soft(rendered).not.toContain(value);
	}
}

describe("opt-in import discovery/parsing certification regressions", () => {
	it("F2 reads every relevant Sheet tab through normalization, SQLite, and the read model", async () => {
		const fixture = fixtures.multi_tab_sheet;
		const store = await grantStore();
		const sheetRequests: string[] = [];
		const collected = await collectHomeGoogle({
			target: {
				source_id: fixture.source_id,
				section_id: fixture.section_id,
				file_id: fixture.file_id,
				source_type: "SHEET",
				sheet_range: "A:ZZ",
			},
			grant_store: store,
			client_id: "fixture-client",
			client_secret: "fixture-secret",
			token_encryption_key: KEY,
			observed_at: NOW,
			fetch_impl: async (input) => {
				const url = new URL(String(input));
				if (url.hostname === "oauth2.googleapis.com")
					return response({ access_token: "fixture" });
				if (url.hostname === "www.googleapis.com")
					return response(googleMetadata(fixture.file_id, "SHEET"));
				sheetRequests.push(decodeURIComponent(url.pathname));
				if (!url.pathname.includes("/values/"))
					return response({
						sheets: fixture.tabs.map((tab) => ({ properties: { title: tab.title } })),
					});
				const tab =
					fixture.tabs.find((candidate) =>
						decodeURIComponent(url.pathname).includes(candidate.title),
					) ?? fixture.tabs[0];
				return response({ range: `${tab.title}!A:ZZ`, values: tab.values });
			},
		});

		expect
			.soft(new Set(collected.items.map((item) => item.provider_metadata?.range)))
			.toEqual(new Set(fixture.tabs.map((tab) => `${tab.title}!A:ZZ`)));
		expect.soft(sheetRequests.some((path) => path.includes("Term 1"))).toBe(true);
		expect.soft(sheetRequests.some((path) => path.includes("Term 2"))).toBe(true);

		await inObject("multi-tab", async (object, repository) => {
			seedCourseAndSource(repository, {
				courseId: "fixture-course-multi-tab",
				courseName: "Fixture Course A",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "GOOGLE_SHEET",
				owner: "HOME",
			});
			const legacyDate = fixture.expected[0].date;
			repository.insertSourceContext({
				source_context_id: "fixture-context-legacy-multi-tab",
				source_ref: `SCCSRC1|HOME|${fixture.section_id}|${legacyDate}`,
				source_id: fixture.source_id,
				course_id: "fixture-course-multi-tab",
				section_id: fixture.section_id,
				course_name: "Fixture Course A",
				context_date: legacyDate,
				source_title: "Sanitized legacy fixture source",
				source_locator: fixture.file_id,
				context_text: "Stale legacy row that must be replaced in place",
				owner: "HOME",
				origin: "CERTIFICATION_LEGACY_FIXTURE",
				observed_at: NOW,
				last_success_at: NOW,
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.setManualNote({
				source_ref: `SCCSRC1|HOME|${fixture.section_id}|${legacyDate}`,
				source_context_id: "fixture-context-legacy-multi-tab",
				note: "Preserve this user note.",
				created_at: NOW,
				updated_at: NOW,
				updated_by: "fixture-user",
			});
			object.collectorIngestor.ingest(collected);
			const rows = sourceRows(repository, fixture.section_id);
			expect.soft(rows).toHaveLength(fixture.expected.length);
			assertExpectedContext(rows, fixture.expected);
			const adopted = repository.getById(
				"source_context",
				"source_context_id",
				"fixture-context-legacy-multi-tab",
			);
			expect.soft(adopted).toMatchObject({
				source_ref: `SCCSRC1|HOME|${fixture.section_id}|${legacyDate}`,
				source_id: fixture.source_id,
				origin: "CLOUDFLARE_COLLECTOR",
				active: 1,
			});
			expect.soft(String(adopted?.context_text)).not.toContain("Stale legacy row");
			expect
				.soft(rows.find((row) => row.date === legacyDate)?.manual_note)
				.toBe("Preserve this user note.");

			const replay = await createCollectorResult({
				source: collected.source,
				observed_at: LATER,
				complete: true,
				disappeared: false,
				items: collected.items,
				provider_metadata: collected.provider_metadata,
				health: { ...collected.health, observed_at: LATER },
				previous_fingerprint: collected.semantic_fingerprint,
			});
			expect.soft(object.collectorIngestor.ingest(replay)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});

			const revisedItems = structuredClone(collected.items);
			const revisedRow = revisedItems.find(
				(item) =>
					Array.isArray(item.content.cells) &&
					item.content.cells.includes("Practice set"),
			);
			expect.soft(revisedRow).toBeDefined();
			if (revisedRow && Array.isArray(revisedRow.content.cells))
				revisedRow.content.cells[2] = "Practice set — revised once";
			const revised = await createCollectorResult({
				source: collected.source,
				observed_at: "2026-08-30T12:20:00.000Z",
				complete: true,
				disappeared: false,
				items: revisedItems,
				provider_metadata: collected.provider_metadata,
				health: { ...collected.health, observed_at: "2026-08-30T12:20:00.000Z" },
				previous_fingerprint: replay.semantic_fingerprint,
			});
			const revision = object.collectorIngestor.ingest(revised);
			expect.soft(revision.upserted_context).toBe(1);
			expect.soft(repository.count("source_context")).toBe(fixture.expected.length);
			expect
				.soft(
					sourceRows(repository, fixture.section_id).find(
						(row) => row.date === "2026-08-25",
					)?.text,
				)
				.toContain("Practice set — revised once");
		});
	});

	it("F1 keeps row-per-date Doc cells isolated and changes only the affected canonical row", async () => {
		const fixture = structuredClone(fixtures.row_per_date_doc) as FixtureRecord;
		const first = await collectDocument(fixture);
		expect.soft(first.provider_metadata.layout).toBe("ROW_PER_DATE_TABLE");

		await inObject("row-table", async (object, repository) => {
			seedCourseAndSource(repository, {
				courseId: "fixture-course-row-table",
				courseName: "Fixture Course B",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "GOOGLE_DOC",
				owner: "HOME",
			});
			const applied = object.collectorIngestor.ingest(first);
			expect.soft(applied.upserted_context).toBe(fixture.expected.length);
			assertExpectedContext(sourceRows(repository, fixture.section_id), fixture.expected);

			const identical = await collectDocument(fixture, {
				observedAt: LATER,
				previousFingerprint: first.semantic_fingerprint,
			});
			expect.soft(object.collectorIngestor.ingest(identical)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});

			fixture.rows[1][3] = "Submit revised response A by 9 PM";
			const revised = await collectDocument(fixture, {
				observedAt: "2026-08-30T12:20:00.000Z",
				previousFingerprint: identical.semantic_fingerprint,
			});
			const revision = object.collectorIngestor.ingest(revised);
			expect.soft(revision.upserted_context).toBe(1);
			expect.soft(repository.count("source_context")).toBe(fixture.expected.length);
		});
	});

	it("F1 parses paired-row calendar grids with month, spill, and structural-row semantics end to end", async () => {
		const fixture = fixtures.calendar_grid_doc;
		const collected = await collectDocument(fixture);
		expect.soft(collected.provider_metadata.layout).toBe("PAIRED_ROW_CALENDAR_GRID");
		await inObject("calendar-grid", (object, repository) => {
			seedCourseAndSource(repository, {
				courseId: "fixture-course-calendar-grid",
				courseName: "Fixture Course C",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "GOOGLE_DOC",
				owner: "HOME",
			});
			object.collectorIngestor.ingest(collected);
			const rows = sourceRows(repository, fixture.section_id);
			expect.soft(rows).toHaveLength(fixture.expected.length);
			assertExpectedContext(rows, fixture.expected);
		});
	});

	it("F1 carries an external month-heading paragraph into the following calendar table", async () => {
		const fixture = fixtures.calendar_grid_external_month_doc;
		const collected = await collectDocument(fixture);
		expect.soft(collected.provider_metadata.layout).toBe("PAIRED_ROW_CALENDAR_GRID");
		expect.soft(collected.complete).toBe(true);
		await inObject("calendar-grid-external-month", (object, repository) => {
			seedCourseAndSource(repository, {
				courseId: "fixture-course-calendar-grid-external-month",
				courseName: "Fixture Course External Month",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "GOOGLE_DOC",
				owner: "HOME",
			});
			object.collectorIngestor.ingest(collected);
			const rows = sourceRows(repository, fixture.section_id);
			expect.soft(rows).toHaveLength(fixture.expected.length);
			assertExpectedContext(rows, fixture.expected);
		});
	});

	it("F1 honors bridge row anchors for weekday-prefixed dates through SQLite and read output", async () => {
		const fixture = fixtures.weekday_prefixed_doc;
		const collected = await parseSchoolBridgePayload(
			{
				ok: true,
				contract_version: 1,
				items: fixture.rows.map((row, index) => ({
					item_id: `school-google:${fixture.file_id}:${index}`,
					kind: "GOOGLE_DOC_TABLE_ROW",
					content: { cells: row.cells },
					provider_metadata: { anchor: row.anchor, row_index: index },
				})),
				provider_metadata: { file_id: fixture.file_id, layout: "ROW_PER_DATE_TABLE" },
			},
			{
				target: {
					source_id: fixture.source_id,
					section_id: fixture.section_id,
					file_id: fixture.file_id,
					source_type: "DOC",
				},
				observed_at: NOW,
			},
		);
		await inObject("weekday-prefix", (object, repository) => {
			seedCourseAndSource(repository, {
				courseId: "fixture-course-weekday",
				courseName: "Fixture Course D",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "GOOGLE_DOC",
				owner: "SCHOOL",
			});
			const applied = object.collectorIngestor.ingest(collected);
			expect.soft(applied.upserted_context).toBe(fixture.expected.length);
			assertExpectedContext(sourceRows(repository, fixture.section_id), fixture.expected);
		});
	});

	it("F3 routine SCHOOL collection discovers, rotates, fetches, ingests, and idempotently reads the newer week", async () => {
		const fixture = fixtures.routine_rotation;
		await inObject("routine-weekly-rotation", async (object, repository, state) => {
			seedCourseAndSource(repository, {
				courseId: fixture.course_id,
				courseName: "Fixture Weekly Course",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "GOOGLE_DOC",
				owner: "SCHOOL",
			});
			state.storage.sql.exec(
				"UPDATE sources SET source_title = ?, metadata_json = ? WHERE source_id = ?",
				fixture.configured.title,
				JSON.stringify({
					file_id: fixture.configured.file_id,
					source_url: fixture.configured.url,
					collector_scope_id: fixture.section_id,
				}),
				fixture.source_id,
			);

			const providerRequests: Array<{ method: string; url: string; fileId?: string }> = [];
			let failDiscovery = false;
			const bridgePayload = (fileId: string) => {
				const weekly =
					fileId === fixture.published.file_id ? fixture.published : fixture.configured;
				return {
					ok: true,
					contract_version: 1,
					items: weekly.rows.map((row, index) => ({
						item_id: `school-google:${fileId}:${index}`,
						kind: "GOOGLE_DOC_TABLE_ROW",
						content: {
							date: row.date,
							text: row.cells[1],
							cells: row.cells,
						},
						provider_metadata: {
							anchor: row.anchor,
							row_index: index,
							block_kind: "DOC_TABLE_ROW",
						},
					})),
					provider_metadata: {
						file_id: fileId,
						title: "BC Week 3",
						layout: "ROW_PER_DATE_TABLE",
					},
				};
			};

			vi.stubGlobal(
				"fetch",
				vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
					const url = new URL(String(input));
					const method = String(init?.method ?? "GET").toUpperCase();
					if (url.hostname === "school-bridge.fixture.test") {
						const request = JSON.parse(String(init?.body ?? "{}"));
						const fileId = String(request.target?.file_id ?? "");
						providerRequests.push({ method, url: url.toString(), fileId });
						return response(bridgePayload(fileId));
					}
					providerRequests.push({ method, url: url.toString() });
					if (failDiscovery && url.hostname.includes("schoology"))
						return response({ error: "fixture_discovery_unavailable" }, 503);
					if (url.pathname === "/v1/users/me")
						return response({ uid: "fixture-student" });
					if (url.pathname === fixture.schoology.folder_path)
						return response({
							"folder-item": [fixture.configured, fixture.published].map(
								(weekly, index) => ({
									id: `fixture-material-${index}`,
									type: "document",
									title: weekly.title,
									body: weekly.url,
								}),
							),
						});
					if (url.pathname === fixture.schoology.documents_path)
						return response({
							document: [fixture.configured, fixture.published].map(
								(weekly, index) => ({
									id: `fixture-document-${index}`,
									title: weekly.title,
									body: weekly.url,
								}),
							),
							total: 2,
						});
					if (url.pathname === fixture.schoology.pages_path)
						return response({ page: [], total: 0 });
					throw new Error(
						`Unexpected fixture provider request: ${method} ${url.pathname}`,
					);
				}),
			);

			const sqliteBinding = {
				getByName: () => ({
					fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
						const path = new URL(String(input)).pathname;
						if (path === "/collectors/config")
							return response({
								...repository.collectorConfigurations(),
								write_budget: {
									profile: "PAID_MIGRATION",
									period: "2026-08",
									used_rows: 0,
									mode: "NORMAL",
								},
							});
						if (path === "/collectors/ingest" && init?.method === "POST") {
							const body = JSON.parse(String(init.body));
							return response(object.collectorIngestor.ingest(body.result));
						}
						return new Response("Not found", { status: 404 });
					},
				}),
			};
			const collectorEnv = {
				SCC_SQLITE: sqliteBinding,
				SCHOOL_BRIDGE_URL: "https://school-bridge.fixture.test/collect",
				SCHOOL_BRIDGE_SECRET: "fixture-bridge-secret",
				SCHOOLOGY_CONSUMER_KEY: "fixture-key",
				SCHOOLOGY_CONSUMER_SECRET: "fixture-secret",
			};

			try {
				const first = await runConfiguredCollectors(
					collectorEnv as any,
					new Set(["SCHOOL_GOOGLE_BRIDGE"]),
					true,
					new Date(NOW),
				);
				const discoveryRequests = providerRequests.filter((request) =>
					request.url.includes("schoology"),
				);
				const bridgeTargets = providerRequests
					.filter((request) => request.fileId)
					.map((request) => request.fileId);
				expect.soft(discoveryRequests.length).toBeGreaterThan(0);
				expect.soft(bridgeTargets).toContain(fixture.published.file_id);
				expect.soft(bridgeTargets).not.toContain(fixture.configured.file_id);
				expect.soft(first.results[0]).toMatchObject({
					provider: "SCHOOL_GOOGLE_BRIDGE",
					source_id: fixture.source_id,
					status: "APPLIED",
					upserted_context: fixture.published.rows.length,
				});

				const rows = sourceRows(repository, fixture.section_id);
				expect.soft(rows).toHaveLength(fixture.published.rows.length);
				assertExpectedContext(
					rows,
					fixture.published.rows.map((row) => ({ date: row.date, text: row.cells[1] })),
				);
				for (const oldRow of fixture.configured.rows)
					expect.soft(rows.some((row) => row.date === oldRow.date)).toBe(false);

				const persisted = state.storage.sql
					.exec<Record<string, unknown>>(
						"SELECT source_ref, source_id, context_date FROM source_context WHERE section_id = ? AND active = 1 ORDER BY context_date",
						fixture.section_id,
					)
					.toArray();
				expect
					.soft(new Set(persisted.map((row) => row.source_id)))
					.toEqual(new Set([fixture.source_id]));
				expect
					.soft(new Set(persisted.map((row) => row.source_ref)).size)
					.toBe(fixture.published.rows.length);

				await new Promise((resolve) => setTimeout(resolve, 2));
				providerRequests.length = 0;
				const replay = await runConfiguredCollectors(
					collectorEnv as any,
					new Set(["SCHOOL_GOOGLE_BRIDGE"]),
					true,
					new Date(Date.parse(NOW) + 600_000),
				);
				expect.soft(replay.results[0]).toMatchObject({
					status: "UNCHANGED",
					application_rows_written: 1,
				});
				expect.soft(sourceRows(repository, fixture.section_id)).toEqual(rows);

				await new Promise((resolve) => setTimeout(resolve, 2));
				providerRequests.length = 0;
				failDiscovery = true;
				const failedDiscovery = await runConfiguredCollectors(
					collectorEnv as any,
					new Set(["SCHOOL_GOOGLE_BRIDGE"]),
					true,
					new Date(Date.parse(NOW) + 1200_000),
				);
				expect.soft(failedDiscovery.results[0]).toMatchObject({
					status: "UNCHANGED",
					application_rows_written: 1,
				});
				expect.soft(providerRequests.some((request) => request.fileId)).toBe(true);
				const failedHealth = (
					repository.phase4Context(
						"2026-08-01",
						"2027-06-30",
						"2026-08-30",
						new Date(NOW),
					).context as any
				).source_health.find(
					(row: Record<string, any>) => row.section_id === fixture.section_id,
				);
				expect.soft(failedHealth).toMatchObject({
					status: "DEGRADED",
				});
				expect.soft(sourceRows(repository, fixture.section_id)).toEqual(rows);
			} finally {
				vi.unstubAllGlobals();
			}
		});
	});

	it("F4 preserves Schoology details and availability and reports uncollected submission truth as unknown", async () => {
		const fixture = fixtures.schoology;
		const collected = await collectSchoology({
			consumer_key: "fixture-key",
			consumer_secret: "fixture-secret",
			base_url: "https://api.schoology.test",
			source_id: fixture.source_id,
			scope_id: fixture.scope_id,
			section_ids: [fixture.section_id],
			events_from: "2026-08-23",
			events_to: "2026-09-30",
			observed_at: NOW,
			nonce: () => "fixture-nonce",
			now_seconds: () => 1_788_000_000,
			fetch_impl: async (input) => {
				const path = new URL(String(input)).pathname;
				if (path === "/v1/users/me") return response({ uid: "fixture-student" });
				if (path.endsWith("/sections"))
					return response({ section: [{ id: fixture.section_id }] });
				if (path.endsWith("/assignments"))
					return response({ assignment: [fixture.assignment] });
				return response({ event: [] });
			},
		});
		const assignment = collected.items.find((item) => item.kind === "SCHOOLOGY_ASSIGNMENT");
		expect
			.soft(assignment?.item_id)
			.toBe(`schoology:assignment:${fixture.section_id}:${fixture.assignment.id}`);
		expect.soft(assignment?.content.description).toBe(fixture.assignment.description);
		expect.soft(assignment?.content.available).toBe(1);

		await inObject("schoology-fidelity", async (object, repository) => {
			seedCourseAndSource(repository, {
				courseId: "fixture-course-schoology",
				courseName: "Fixture Course E",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "SCHOOLOGY_API",
				owner: "SCHOOL",
			});
			const applied = object.collectorIngestor.ingest(collected);
			expect.soft(applied.created_work_items).toBe(1);
			expect.soft(applied.upserted_evidence).toBe(1);
			const context = repository.phase4Context(
				"2026-08-23",
				"2026-09-30",
				"2026-08-30",
				new Date(NOW),
			).context as any;
			const readAssignment = context.schoology.courses[0].assignments[0];
			expect.soft(readAssignment.description).toBe(fixture.assignment.description);
			expect.soft(readAssignment.available).toBe(1);
			expect.soft(readAssignment.submission_state).toBe("UNKNOWN");
			expect.soft(readAssignment.submission_collected).toBe(false);

			const replay = await createCollectorResult({
				...collected,
				observed_at: LATER,
				health: { ...collected.health, observed_at: LATER },
				previous_fingerprint: collected.semantic_fingerprint,
			});
			expect.soft(object.collectorIngestor.ingest(replay)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});
			expect.soft(repository.count("work_items")).toBe(1);
			expect.soft(repository.count("work_evidence")).toBe(1);
		});
	});

	it("F5 merges mechanically equivalent Blackboard/course-plan aliases and keeps unrelated work separate", async () => {
		const fixture = fixtures.identity_matching;
		await inObject("identity-alias", async (object, repository) => {
			const courseId = "fixture-course-college";
			const blackboardSourceId = "fixture:source:blackboard";
			repository.insertCourse({
				course_id: courseId,
				institution: "Fixture College",
				course_code: "FIX 101",
				course_name: "Fixture Course F",
				term: "2026",
				lms: "BLACKBOARD",
				timezone: "America/New_York",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertSource({
				source_id: blackboardSourceId,
				course_id: courseId,
				source_type: "BLACKBOARD_ICS",
				source_title: "Fixture Blackboard calendar",
				owner: "COLLEGE",
				origin: "CERTIFICATION_FIXTURE",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			const proposal: CoursePlanProposal = {
				course: {
					course_id: courseId,
					institution: "Fixture College",
					course_code: "FIX 101",
					course_name: "Fixture Course F",
					term: "2026",
					lms: "BLACKBOARD",
					timezone: "America/New_York",
				},
				source: {
					logical_source_key: "fixture-plan",
					source_type: "COURSE_PLAN_PDF",
					source_title: "Fixture course plan",
					version: "1",
					revision: "1",
					source_locator: "fixture.pdf",
				},
				items: [
					{
						...fixture.course_plan,
						work_type: "ASSIGNMENT",
						requirement: "REQUIRED",
						source_anchor: "page 1",
						provenance_text: "Sanitized course-plan observation.",
					},
				],
			};
			const preview = await object.coursePlanImporter.preview(proposal, NOW);
			await object.coursePlanImporter.commit(proposal, preview.preview_token, NOW);
			const blackboard = await createCollectorResult({
				source: {
					provider: "BLACKBOARD_ICS",
					source_id: blackboardSourceId,
					scope_id: courseId,
					source_type: "BLACKBOARD_ICS",
				},
				observed_at: LATER,
				complete: true,
				disappeared: false,
				items: [fixture.blackboard, fixture.unrelated].map((item) => ({
					item_id: `blackboard:${item.uid}`,
					kind: "BLACKBOARD_ICS_EVENT",
					content: { title: item.title, due_at: item.due_at },
					provider_metadata: {
						uid: item.uid,
						source_anchor: `VEVENT:${item.uid}`,
						course_hints: [`X-COURSE-ID=${courseId}`],
					},
				})),
				provider_metadata: {},
				health: {
					status: "HEALTHY",
					observed_at: LATER,
					fresh_until: "2026-08-30T16:10:00.000Z",
					last_modified: null,
					etag: null,
					retry_after_seconds: null,
					errors: [],
				},
			});
			object.collectorIngestor.ingest(blackboard);
			expect.soft(repository.count("work_items")).toBe(2);
			expect.soft(repository.count("work_evidence")).toBe(3);
			const context = repository.phase4Context(
				"2026-09-01",
				"2026-09-15",
				"2026-08-30",
				new Date(LATER),
			).context as any;
			const aliasWork = context.college.work_items.filter((item: Record<string, any>) =>
				/claims/i.test(item.title),
			);
			expect.soft(aliasWork).toHaveLength(1);
			expect.soft(aliasWork[0]?.evidence).toHaveLength(2);
		});
	});

	it("F5 duplicate diagnostics recognize the mechanically equivalent alias family", async () => {
		const fixture = fixtures.identity_matching;
		await inObject("identity-diagnostics", (_object, repository) => {
			const courseId = "fixture-course-duplicate-diagnostics";
			seedCourseAndSource(repository, {
				courseId,
				courseName: "Fixture Course G",
				sectionId: courseId,
				sourceId: "fixture:source:diagnostic",
				sourceType: "COURSE_PLAN_PDF",
				owner: "COLLEGE",
			});
			for (const [index, item] of [fixture.course_plan, fixture.blackboard].entries()) {
				repository.insertWorkItem({
					work_id: `fixture:duplicate:${index}`,
					course_id: courseId,
					title: item.title,
					work_type: "ASSIGNMENT",
					due_at: item.due_at,
					canonical_status: "ACTIVE",
					created_at: NOW,
					updated_at: NOW,
				});
			}
			const integrity = repository.currentIntegrity(new Date(NOW)) as any;
			expect.soft(integrity.duplicate_candidates).toBe(1);
			expect.soft(integrity.duplicate_candidate_groups).toEqual([
				expect.objectContaining({
					course_id: courseId,
					work_ids: ["fixture:duplicate:0", "fixture:duplicate:1"],
				}),
			]);
			expect.soft(integrity.ok).toBe(false);
		});
	});

	it("F5 bounded canonical repair preserves evidence and manual history while archiving aliases and synthetic work", async () => {
		await inObject("bounded-canonical-repair", (_object, repository) => {
			const courseId = "fixture-course-bounded-repair";
			const coursePlanSource = "fixture:source:bounded-course-plan";
			const blackboardSource = "fixture:source:bounded-blackboard";
			seedCourseAndSource(repository, {
				courseId,
				courseName: "Fixture Course Bounded Repair",
				sectionId: courseId,
				sourceId: coursePlanSource,
				sourceType: "COURSE_PLAN_PDF",
				owner: "COLLEGE",
			});
			repository.insertSource({
				source_id: blackboardSource,
				course_id: courseId,
				source_type: "BLACKBOARD_ICS",
				source_title: "Sanitized Blackboard fixture",
				owner: "COLLEGE",
				origin: "CERTIFICATION_FIXTURE",
				active: true,
				created_at: NOW,
				updated_at: NOW,
			});
			const targetWorkId = "work:course-plan:bounded-target";
			const aliasWorkId = "work:collector:bounded-alias";
			for (const [workId, sourceId, title] of [
				[targetWorkId, coursePlanSource, "Chapter 2 SmartBook"],
				[aliasWorkId, blackboardSource, "Ch. 2 - SmartBook"],
			] as const) {
				repository.insertWorkItem({
					work_id: workId,
					course_id: courseId,
					title,
					work_type: "ASSIGNMENT",
					due_at: "2026-09-14T03:59:00.000Z",
					canonical_status: "ACTIVE",
					primary_source_id: sourceId,
					created_at: NOW,
					updated_at: NOW,
				});
			}
			for (const [evidenceId, workId, sourceId, itemId, title] of [
				[
					"fixture:evidence:course-plan",
					targetWorkId,
					coursePlanSource,
					"plan:2",
					"Chapter 2 SmartBook",
				],
				[
					"fixture:evidence:blackboard",
					aliasWorkId,
					blackboardSource,
					"ics:2",
					"Ch. 2 - SmartBook",
				],
			] as const) {
				repository.insertWorkEvidence({
					evidence_id: evidenceId,
					work_id: workId,
					course_id: courseId,
					source_id: sourceId,
					source_item_id: itemId,
					observed_title: title,
					observed_due_at: "2026-09-14T03:59:00.000Z",
					source_text: "Sanitized legitimate evidence",
					observed_at: NOW,
					active: true,
				});
			}
			repository.setManualState({
				work_id: aliasWorkId,
				status: "NOT_DONE",
				status_set_at: NOW,
				manual_note: "Preserve this manual state",
				updated_at: NOW,
				updated_by: "fixture-user",
			});
			repository.putReconciliation({
				issue_id: "fixture:issue:bounded-alias",
				course_id: courseId,
				work_id: aliasWorkId,
				source_id: blackboardSource,
				source_item_id: "ics:2",
				issue_type: "AMBIGUOUS_WORK_IDENTITY",
				severity: "WARNING",
				details: "Sanitized resolved history",
				status: "RESOLVED",
				created_at: NOW,
				updated_at: NOW,
				resolved_at: NOW,
			});

			const syntheticWorkId = "work:course-plan:synthetic-bounded";
			repository.insertWorkItem({
				work_id: syntheticWorkId,
				course_id: courseId,
				title: "Synthetic certification-only item",
				work_type: "ASSIGNMENT",
				due_at: "2026-09-15T03:59:00.000Z",
				canonical_status: "ACTIVE",
				primary_source_id: coursePlanSource,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertWorkEvidence({
				evidence_id: "fixture:evidence:synthetic-bounded",
				work_id: syntheticWorkId,
				course_id: courseId,
				source_id: coursePlanSource,
				source_item_id: "fixture:synthetic:certification-only",
				observed_title: "Synthetic certification-only item",
				source_text: "Synthetic certification test fixture; not assigned coursework",
				observed_at: NOW,
				active: true,
			});

			const repairRepository = repository as any;
			const plan = repairRepository.importFidelityRepairPlan();
			expect.soft(plan.blockers).toEqual([]);
			expect.soft(plan.duplicate_groups).toHaveLength(1);
			expect
				.soft(plan.synthetic_evidence_ids)
				.toEqual(["fixture:evidence:synthetic-bounded"]);
			const repaired = repairRepository.applyImportFidelityRepair(plan, LATER);
			expect.soft(repaired).toMatchObject({
				changed: true,
				merged_duplicate_groups: 1,
				quarantined_synthetic_evidence: 1,
			});
			expect.soft(repository.currentIntegrity(new Date(LATER)).ok).toBe(true);
			expect
				.soft(
					repository.getById(
						"work_evidence",
						"evidence_id",
						"fixture:evidence:blackboard",
					)?.work_id,
				)
				.toBe(targetWorkId);
			expect
				.soft(repository.getById("manual_state", "work_id", targetWorkId)?.manual_note)
				.toBe("Preserve this manual state");
			expect
				.soft(
					repository.getById("reconciliation", "issue_id", "fixture:issue:bounded-alias")
						?.work_id,
				)
				.toBe(targetWorkId);
			expect
				.soft(repository.getById("work_items", "work_id", aliasWorkId)?.canonical_status)
				.toBe("ARCHIVED");
			expect
				.soft(
					repository.getById(
						"work_evidence",
						"evidence_id",
						"fixture:evidence:synthetic-bounded",
					)?.active,
				)
				.toBe(0);
			expect
				.soft(
					repository.getById("work_items", "work_id", syntheticWorkId)?.canonical_status,
				)
				.toBe("ARCHIVED");
		});
	});

	it("F1 unsupported layout is an explicit incomplete source state, never valid empty", async () => {
		const fixture = fixtures.unsupported_layout;
		const collected = await collectDocument(fixture);
		expect.soft(collected.complete).toBe(false);
		expect.soft(collected.health.status).toBe("PARSE_FAILURE");
		expect
			.soft(collected.health.errors.map((error) => error.code))
			.toContain(fixture.expected_error);
		expect
			.soft(collected.provider_metadata.structural_diagnostic)
			.toEqual(expect.objectContaining({ block_count: expect.any(Number) }));

		await inObject("unsupported-layout", async (object, repository) => {
			seedCourseAndSource(repository, {
				courseId: "fixture-course-unsupported",
				courseName: "Fixture Course H",
				sectionId: fixture.section_id,
				sourceId: fixture.source_id,
				sourceType: "GOOGLE_DOC",
				owner: "HOME",
			});
			const healthySource = {
				source_id: "fixture:source:healthy-neighbor",
				section_id: "fixture-section-healthy-neighbor",
			};
			seedCourseAndSource(repository, {
				courseId: "fixture-course-healthy-neighbor",
				courseName: "Fixture Course I",
				sectionId: healthySource.section_id,
				sourceId: healthySource.source_id,
				sourceType: "GOOGLE_DOC",
				owner: "HOME",
			});
			const healthy = await createCollectorResult({
				source: {
					provider: "HOME_GOOGLE",
					source_id: healthySource.source_id,
					scope_id: healthySource.section_id,
					source_type: "DOC",
				},
				observed_at: NOW,
				complete: true,
				disappeared: false,
				items: [
					{
						item_id: "fixture:healthy:row",
						kind: "GOOGLE_DOC_TABLE_ROW",
						content: { date: "2026-08-31", text: "Neighbor course remains readable" },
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
			object.collectorIngestor.ingest(healthy);
			object.collectorIngestor.ingest(collected);
			expect.soft(repository.count("work_items")).toBe(0);
			expect.soft(repository.count("work_evidence")).toBe(0);
			expect.soft(sourceRows(repository, fixture.section_id)).toEqual([]);
			const context = repository.phase4Context(
				"2026-08-01",
				"2026-09-30",
				"2026-08-30",
				new Date(NOW),
			).context as any;
			expect
				.soft(
					context.source_context.some(
						(row: Record<string, any>) => row.section_id === healthySource.section_id,
					),
				)
				.toBe(true);
			const failedHealth = context.source_health.find(
				(row: Record<string, any>) => row.section_id === fixture.section_id,
			);
			expect.soft(failedHealth).toMatchObject({
				status: "INCOMPLETE",
				warning_code: fixture.expected_error,
			});
		});
	});

	it("F6 excludes explicitly synthetic certification evidence from ordinary workload context", async () => {
		const fixture = fixtures.synthetic_visibility;
		await inObject("synthetic-visibility", (_object, repository) => {
			const courseId = "fixture-course-synthetic";
			seedCourseAndSource(repository, {
				courseId,
				courseName: "Fixture Course J",
				sectionId: courseId,
				sourceId: fixture.source_id,
				sourceType: "COURSE_PLAN_PDF",
				owner: "COLLEGE",
			});
			repository.insertWorkItem({
				work_id: fixture.work_id,
				course_id: courseId,
				title: fixture.title,
				work_type: "ASSIGNMENT",
				due_at: "2026-09-05T03:59:00.000Z",
				canonical_status: "ACTIVE",
				primary_source_id: fixture.source_id,
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertWorkEvidence({
				evidence_id: "fixture:evidence:certification-only",
				work_id: fixture.work_id,
				course_id: courseId,
				source_id: fixture.source_id,
				source_item_id: "fixture:synthetic:item",
				observed_title: fixture.title,
				observed_due_at: "2026-09-05T03:59:00.000Z",
				source_text: fixture.source_text,
				observed_at: NOW,
				active: true,
			});
			const context = repository.phase4Context(
				"2026-09-01",
				"2026-09-10",
				"2026-08-30",
				new Date(NOW),
			).context as any;
			expect
				.soft(
					context.college.work_items.some(
						(item: Record<string, any>) => item.work_id === fixture.work_id,
					),
				)
				.toBe(false);
			const integrity = repository.currentIntegrity(new Date(NOW)) as any;
			expect
				.soft(integrity.synthetic_evidence_ids)
				.toEqual(["fixture:evidence:certification-only"]);
			expect.soft(integrity.synthetic_work_ids).toEqual([fixture.work_id]);
			expect.soft(integrity.ok).toBe(false);
		});
	});

	it("supported exact-date rows provide a passing stable identity/idempotence control", async () => {
		await inObject("supported-control", async (object, repository) => {
			const sourceId = "fixture:source:supported-control";
			const sectionId = "fixture-section-supported-control";
			seedCourseAndSource(repository, {
				courseId: "fixture-course-supported-control",
				courseName: "Fixture Control Course",
				sectionId,
				sourceId,
				sourceType: "GOOGLE_DOC",
				owner: "HOME",
			});
			const first = await createCollectorResult({
				source: {
					provider: "HOME_GOOGLE",
					source_id: sourceId,
					scope_id: sectionId,
					source_type: "DOC",
				},
				observed_at: NOW,
				complete: true,
				disappeared: false,
				items: [
					{
						item_id: "fixture:supported:1",
						kind: "GOOGLE_DOC_TABLE_ROW",
						content: { date: "2026-08-31", text: "Stable control context" },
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
			const applied = object.collectorIngestor.ingest(first);
			expect(applied).toMatchObject({ status: "APPLIED", upserted_context: 1 });
			const before = sourceRows(repository, sectionId);
			const replay = await createCollectorResult({
				...first,
				observed_at: LATER,
				health: { ...first.health, observed_at: LATER },
				previous_fingerprint: first.semantic_fingerprint,
			});
			expect(object.collectorIngestor.ingest(replay)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});
			expect(sourceRows(repository, sectionId)).toEqual(before);
		});
	});
});
