import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { createCollectorResult, type CollectorProvider } from "../src/collectors/result.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

const T0 = "2026-08-31T12:00:00.000Z";
const T1 = "2026-08-31T12:10:00.000Z";
const T2 = "2026-08-31T12:20:00.000Z";
const T3 = "2026-08-31T12:30:00.000Z";
const T4 = "2026-08-31T12:40:00.000Z";
const SECTION_ID = "section:undated-physics";
const SOURCE_ID = "source:home:undated-physics";

async function inObject<T>(
	name: string,
	callback: (
		object: SccDurableObject,
		repository: SccRepository,
		state: DurableObjectState,
	) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`undated-source-document-${name}`);
	await stub.fetch("https://test.invalid/not-found");
	return runInDurableObject(stub, (object: SccDurableObject, state) =>
		callback(object, object.repository, state),
	);
}

function seed(repository: SccRepository): void {
	repository.insertCourse({
		course_id: "schoology:undated-physics",
		course_name: "AP Physics 1",
		lms: "SCHOOLOGY",
		timezone: "America/New_York",
		active: true,
		metadata_json: JSON.stringify({ section_id: SECTION_ID }),
		created_at: T0,
		updated_at: T0,
	});
	repository.insertSource({
		source_id: SOURCE_ID,
		course_id: "schoology:undated-physics",
		source_type: "DOC",
		source_title: "Physics teacher plan",
		owner: "HOME",
		origin: "CLOUDFLARE_COLLECTOR",
		active: true,
		metadata_json: "{}",
		created_at: T0,
		updated_at: T0,
	});
}

async function result(input: {
	paragraphs: string[];
	observedAt: string;
	previousFingerprint?: string | null;
	provider?: CollectorProvider;
}) {
	return createCollectorResult({
		source: {
			provider: input.provider ?? "HOME_GOOGLE",
			source_id: SOURCE_ID,
			scope_id: SECTION_ID,
			source_type: "DOC",
		},
		observed_at: input.observedAt,
		complete: true,
		disappeared: false,
		items: [
			...(input.paragraphs.length
				? [
						{
							item_id: "google-structure:physics:source-paragraphs",
							kind: "GOOGLE_SOURCE_PARAGRAPHS",
							content: {
								text: input.paragraphs.join("\n"),
								structure: {
									kind: "PARAGRAPHS",
									paragraphs: input.paragraphs.map((text, index) => ({
										index,
										text,
									})),
								},
							},
							source_order: [1],
						},
					]
				: []),
			{
				item_id: "google-structure:physics:table:1",
				kind: "GOOGLE_STRUCTURED_DATE_UNIT",
				content: {
					date: "2026-09-01",
					text: "Problems 1–10",
					structure: {
						kind: "TABLE_ROW",
						cells: [{ index: 0, header: "Homework", text: "Problems 1–10" }],
					},
				},
				source_order: [10, 1],
			},
		],
		provider_metadata: { file_id: "physics-document", title: "Physics teacher plan" },
		health: {
			status: "HEALTHY",
			observed_at: input.observedAt,
			fresh_until: new Date(Date.parse(input.observedAt) + 600_000).toISOString(),
			last_modified: null,
			etag: null,
			retry_after_seconds: null,
			errors: [],
		},
		previous_fingerprint: input.previousFingerprint,
	});
}

describe("canonical undated source-document context", () => {
	it("persists alongside dated context, converges, and histories bounded changes and removal", async () => {
		await inObject("lifecycle", async (object, repository, state) => {
			seed(repository);
			const first = await result({
				paragraphs: ["Bring your calculator every day.", "Read all directions."],
				observedAt: T0,
			});
			expect(object.collectorIngestor.ingest(first)).toMatchObject({
				status: "APPLIED",
				upserted_context: 1,
				upserted_document_context: 1,
			});
			const current = repository.queryDatabaseReadonly(
				"SELECT source_id, context_text, structure_json, active FROM source_document_context",
			).rows[0];
			expect(current).toMatchObject({
				source_id: SOURCE_ID,
				context_text: "Bring your calculator every day.\nRead all directions.",
				active: 1,
			});
			expect(JSON.parse(String(current.structure_json))).toEqual({
				kind: "PARAGRAPHS",
				paragraphs: [
					{ index: 0, text: "Bring your calculator every day." },
					{ index: 1, text: "Read all directions." },
				],
			});
			expect(
				repository.queryDatabaseReadonly("SELECT context_text FROM source_context").rows,
			).toEqual([{ context_text: "Problems 1–10" }]);

			const identical = await result({
				paragraphs: ["Bring your calculator every day.", "Read all directions."],
				observedAt: T1,
				previousFingerprint: first.semantic_fingerprint,
			});
			expect(object.collectorIngestor.ingest(identical)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
				upserted_document_context: 0,
			});
			expect(
				repository.queryDatabaseReadonly("SELECT * FROM source_document_context_history")
					.rows,
			).toHaveLength(0);

			const changed = await result({
				paragraphs: ["Bring two calculators every day.", "Read all directions."],
				observedAt: T2,
				previousFingerprint: identical.semantic_fingerprint,
			});
			expect(object.collectorIngestor.ingest(changed)).toMatchObject({
				status: "APPLIED",
				application_rows_written: 2,
				upserted_context: 0,
				upserted_document_context: 1,
			});
			expect(
				repository.queryDatabaseReadonly(
					"SELECT context_text FROM source_document_context_history",
				).rows,
			).toEqual([{ context_text: "Bring your calculator every day.\nRead all directions." }]);

			const oneRemoved = await result({
				paragraphs: ["Bring two calculators every day."],
				observedAt: T3,
				previousFingerprint: changed.semantic_fingerprint,
			});
			expect(object.collectorIngestor.ingest(oneRemoved)).toMatchObject({
				status: "APPLIED",
				application_rows_written: 2,
				upserted_document_context: 1,
			});
			expect(
				repository.queryDatabaseReadonly(
					"SELECT context_text FROM source_document_context_history ORDER BY archived_at",
				).rows,
			).toHaveLength(2);

			const removed = await result({
				paragraphs: [],
				observedAt: T4,
				previousFingerprint: oneRemoved.semantic_fingerprint,
			});
			expect(object.collectorIngestor.ingest(removed)).toMatchObject({
				status: "APPLIED",
				application_rows_written: 2,
				inactivated_document_context: 1,
			});
			expect(
				repository.queryDatabaseReadonly("SELECT active FROM source_document_context").rows,
			).toEqual([{ active: 0 }]);
			expect(
				repository.queryDatabaseReadonly(
					"SELECT context_text FROM source_document_context_history ORDER BY archived_at",
				).rows,
			).toHaveLength(3);
			state.storage.sql.exec(
				"UPDATE source_document_context_history SET structure_json = '{bad-json' WHERE archived_at = ?",
				T3,
			);
			expect(
				(repository.currentIntegrity(new Date(T4)) as any).source_structure,
			).toMatchObject({
				ok: false,
				invalid_document_history: [expect.objectContaining({ source_id: SOURCE_ID })],
			});
		});
	});

	it("returns bounded source-level context through SQLite and isolates malformed stored structure", async () => {
		await inObject("read-and-integrity", async (object, repository, state) => {
			seed(repository);
			const school = await result({
				paragraphs: ["Bring your calculator every day."],
				observedAt: T0,
				provider: "SCHOOL_GOOGLE_BRIDGE",
			});
			expect(object.collectorIngestor.ingest(school).status).toBe("APPLIED");
			const context = repository.phase4Context(
				"2026-08-31",
				"2026-09-02",
				"2026-08-31",
				new Date(T0),
			).context as any;
			expect(context.source_document_context).toEqual([
				expect.objectContaining({
					source_id: SOURCE_ID,
					section_id: SECTION_ID,
					context_scope: "SOURCE",
					text: "Bring your calculator every day.",
					structure: {
						kind: "PARAGRAPHS",
						paragraphs: [{ index: 0, text: "Bring your calculator every day." }],
					},
					source_authority: "CURRENT",
				}),
			]);
			expect(context.source_context).toHaveLength(1);

			state.storage.sql.exec(
				"UPDATE source_document_context SET structure_json = '{bad-json' WHERE source_id = ?",
				SOURCE_ID,
			);
			const malformed = repository.phase4Context(
				"2026-08-31",
				"2026-09-02",
				"2026-08-31",
				new Date(T0),
			).context as any;
			expect(malformed.source_document_context[0]).toMatchObject({
				text: "Bring your calculator every day.",
				structure: null,
			});
			expect(
				(repository.currentIntegrity(new Date(T0)) as any).source_structure,
			).toMatchObject({
				ok: false,
				invalid_document_current: [
					{
						source_document_context_id: `document-context:${encodeURIComponent(SOURCE_ID)}`,
						source_id: SOURCE_ID,
					},
				],
			});
		});
	});
});
