import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { createCollectorResult } from "../src/collectors/result.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

const T0 = "2026-08-31T12:00:00.000Z";
const T1 = "2026-08-31T12:10:00.000Z";
const T2 = "2026-08-31T12:20:00.000Z";
const T3 = "2026-08-31T12:30:00.000Z";
const SECTION_ID = "section:physics";
const SOURCE_ID = "source:home:physics";

async function inObject<T>(
	name: string,
	callback: (
		object: SccDurableObject,
		repository: SccRepository,
		state: DurableObjectState,
	) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`source-structure-${name}`);
	await stub.fetch("https://test.invalid/not-found");
	return runInDurableObject(stub, (object: SccDurableObject, state) =>
		callback(object, object.repository, state),
	);
}

function seed(repository: SccRepository): void {
	repository.insertCourse({
		course_id: "schoology:physics",
		course_name: "AP Physics 1",
		lms: "SCHOOLOGY",
		timezone: "America/New_York",
		active: true,
		metadata_json: JSON.stringify({ section_id: SECTION_ID }),
		created_at: T0,
		updated_at: T0,
	});
}

async function result(
	structure: Record<string, unknown> | null,
	observedAt: string,
	previousFingerprint?: string | null,
) {
	return createCollectorResult({
		source: {
			provider: "HOME_GOOGLE",
			source_id: SOURCE_ID,
			scope_id: SECTION_ID,
			source_type: "SHEET",
		},
		observed_at: observedAt,
		complete: true,
		disappeared: false,
		items: [
			{
				item_id: "google-sheet:physics:agenda:2",
				kind: "GOOGLE_SHEET_ROW",
				content: {
					cells: ["2026-08-31", "HW We Get", "Problems 1–10"],
					...(structure ? { structure } : {}),
				},
			},
		],
		provider_metadata: { file_id: "physics-sheet", name: "Physics agenda" },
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

describe("canonical source structure", () => {
	it("performs one bounded adoption update from empty structure and then converges", async () => {
		await inObject("adoption", async (object, repository) => {
			seed(repository);
			const beforeFeature = await result(null, T0);
			expect(object.collectorIngestor.ingest(beforeFeature)).toMatchObject({
				status: "APPLIED",
				upserted_context: 1,
			});
			expect(
				repository.queryDatabaseReadonly("SELECT structure_json FROM source_context")
					.rows[0].structure_json,
			).toBe("{}");

			const structure = {
				kind: "TABLE_ROW",
				cells: [
					{ index: 0, header: "Classwork", text: "HW We Get" },
					{ index: 1, header: "Homework", text: "Problems 1–10" },
				],
			};
			const adopted = await result(structure, T1, beforeFeature.semantic_fingerprint);
			expect(object.collectorIngestor.ingest(adopted)).toMatchObject({
				status: "APPLIED",
				application_rows_written: 2,
				upserted_context: 1,
			});
			expect(
				JSON.parse(
					String(
						repository.queryDatabaseReadonly(
							"SELECT structure_json FROM source_context",
						).rows[0].structure_json,
					),
				),
			).toEqual(structure);
			expect(
				repository.queryDatabaseReadonly(
					"SELECT structure_json FROM source_context_history",
				).rows,
			).toEqual([{ structure_json: "{}" }]);

			const unchanged = await result(structure, T2, adopted.semantic_fingerprint);
			expect(object.collectorIngestor.ingest(unchanged)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});
			expect(repository.count("source_context_history")).toBe(1);
		});
	});

	it("adopts structure once, preserves context text and history, and converges without churn", async () => {
		await inObject("history", async (object, repository) => {
			seed(repository);
			const classwork = {
				kind: "TABLE_ROW",
				cells: [
					{ index: 0, header: "Classwork", text: "HW We Get" },
					{ index: 1, header: "Homework", text: "Problems 1–10" },
				],
			};
			const first = await result(classwork, T0);
			expect(object.collectorIngestor.ingest(first)).toMatchObject({
				status: "APPLIED",
				upserted_context: 1,
			});
			const adopted = repository.queryDatabaseReadonly(
				"SELECT context_text, structure_json FROM source_context",
			).rows[0];
			expect(adopted.context_text).toBe("HW We Get | Problems 1–10");
			expect(JSON.parse(String(adopted.structure_json))).toEqual(classwork);

			const reordered = {
				cells: [
					{ text: "HW We Get", header: "Classwork", index: 0 },
					{ header: "Homework", index: 1, text: "Problems 1–10" },
				],
				kind: "TABLE_ROW",
			};
			const identical = await result(reordered, T1, first.semantic_fingerprint);
			expect(identical.semantic_fingerprint).toBe(first.semantic_fingerprint);
			expect(object.collectorIngestor.ingest(identical)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});
			expect(repository.count("source_context_history")).toBe(0);

			const homework = {
				kind: "TABLE_ROW",
				cells: [
					{ index: 0, header: "Homework", text: "HW We Get" },
					{ index: 1, header: "Classwork", text: "Problems 1–10" },
				],
			};
			const changed = await result(homework, T2, identical.semantic_fingerprint);
			expect(changed.semantic_fingerprint).not.toBe(identical.semantic_fingerprint);
			expect(object.collectorIngestor.ingest(changed)).toMatchObject({
				status: "APPLIED",
				upserted_context: 1,
			});
			const current = repository.queryDatabaseReadonly(
				"SELECT context_text, structure_json FROM source_context",
			).rows[0];
			expect(current.context_text).toBe(adopted.context_text);
			expect(JSON.parse(String(current.structure_json))).toEqual(homework);
			const history = repository.queryDatabaseReadonly(
				"SELECT context_text, structure_json FROM source_context_history",
			).rows;
			expect(history).toHaveLength(1);
			expect(history[0].context_text).toBe(adopted.context_text);
			expect(JSON.parse(String(history[0].structure_json))).toEqual(classwork);

			const context = repository.phase4Context(
				"2026-08-31",
				"2026-08-31",
				"2026-08-31",
				new Date(T2),
			).context as any;
			expect(context.source_context[0]).toMatchObject({
				text: "HW We Get | Problems 1–10",
				structure: homework,
			});

			const converged = await result(homework, T3, changed.semantic_fingerprint);
			expect(object.collectorIngestor.ingest(converged)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});
			expect(repository.count("source_context_history")).toBe(1);
		});
	});

	it("preserves numeric same-date source order and treats a real order change as canonical", async () => {
		await inObject("source-order", async (object, repository) => {
			seed(repository);
			const orderedResult = async (
				observedAt: string,
				previousFingerprint?: string | null,
				swap = false,
				reverseInput = false,
			) => {
				const rows = Array.from({ length: 11 }, (_, index) => index + 1);
				if (reverseInput) rows.reverse();
				return createCollectorResult({
					source: {
						provider: "HOME_GOOGLE",
						source_id: SOURCE_ID,
						scope_id: SECTION_ID,
						source_type: "DOC",
					},
					observed_at: observedAt,
					complete: true,
					disappeared: false,
					items: rows.map((row) => ({
						item_id: `row-${row}`,
						kind: "GOOGLE_STRUCTURED_DATE_UNIT",
						content: {
							date: "2026-08-31",
							text: `row ${row}`,
							structure: {
								kind: "TABLE_ROW",
								cells: [{ index: 0, text: `row ${row}` }],
							},
						},
						source_order: [swap ? (row === 2 ? 10 : row === 10 ? 2 : row) : row],
					})),
					provider_metadata: { file_id: "ordered-doc" },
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
			};

			const first = await orderedResult(T0, undefined, false, true);
			expect(object.collectorIngestor.ingest(first).status).toBe("APPLIED");
			const expected = Array.from({ length: 11 }, (_, index) => `row ${index + 1}`);
			const ordered = repository.queryDatabaseReadonly(
				"SELECT context_text, structure_json FROM source_context",
			).rows[0];
			expect(ordered.context_text).toBe(expected.join("\n"));
			expect(JSON.parse(String(ordered.structure_json))).toMatchObject({
				kind: "SOURCE_ITEMS",
				items: expected.map((text) => ({
					kind: "TABLE_ROW",
					cells: [{ index: 0, text }],
				})),
			});

			const repeated = await orderedResult(T1, first.semantic_fingerprint);
			expect(repeated.semantic_fingerprint).toBe(first.semantic_fingerprint);
			expect(object.collectorIngestor.ingest(repeated)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});

			const swapped = await orderedResult(T2, repeated.semantic_fingerprint, true);
			expect(swapped.semantic_fingerprint).not.toBe(repeated.semantic_fingerprint);
			expect(object.collectorIngestor.ingest(swapped).status).toBe("APPLIED");
			const swappedText = [...expected];
			[swappedText[1], swappedText[9]] = [swappedText[9], swappedText[1]];
			expect(
				repository.queryDatabaseReadonly("SELECT context_text FROM source_context").rows[0]
					.context_text,
			).toBe(swappedText.join("\n"));
			expect(repository.count("source_context_history")).toBe(1);

			const converged = await orderedResult(T3, swapped.semantic_fingerprint, true, true);
			expect(object.collectorIngestor.ingest(converged)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
			});
			expect(repository.count("source_context_history")).toBe(1);
		});
	});

	it("isolates malformed stored structure while integrity and diagnostics expose it", async () => {
		await inObject("malformed", (_object, repository, state) => {
			seed(repository);
			repository.insertSourceContext({
				source_context_id: "context:physics:2026-08-31",
				source_ref: "SCCSRC2|HOME|section:physics|2026-08-31",
				section_id: SECTION_ID,
				course_id: "schoology:physics",
				course_name: "AP Physics 1",
				context_date: "2026-08-31",
				context_text: "Literal teacher text",
				structure_json: "{}",
				owner: "HOME",
				active: true,
				created_at: T0,
				updated_at: T0,
			});
			repository.insertSourceContext({
				source_context_id: "context:physics:2026-09-01",
				source_ref: "SCCSRC2|HOME|section:physics|2026-09-01",
				section_id: SECTION_ID,
				course_id: "schoology:physics",
				course_name: "AP Physics 1",
				context_date: "2026-09-01",
				context_text: "Another healthy row",
				structure_json: JSON.stringify({
					kind: "TABLE_ROW",
					cells: [{ index: 0, header: "Classwork", text: "Lab" }],
				}),
				owner: "HOME",
				active: true,
				created_at: T0,
				updated_at: T0,
			});
			state.storage.sql.exec(
				"UPDATE source_context SET structure_json = '{bad-json' WHERE source_context_id = 'context:physics:2026-08-31'",
			);

			const context = repository.phase4Context(
				"2026-08-31",
				"2026-09-01",
				"2026-08-31",
				new Date(T0),
			).context as any;
			expect(context.source_context).toHaveLength(2);
			expect(context.source_context[0]).toMatchObject({
				text: "Literal teacher text",
				structure: {},
			});
			expect(context.source_context[1]).toMatchObject({
				text: "Another healthy row",
				structure: {
					kind: "TABLE_ROW",
					cells: [{ index: 0, header: "Classwork", text: "Lab" }],
				},
			});
			const integrity = repository.currentIntegrity(new Date(T0)) as any;
			expect(integrity).toMatchObject({
				ok: false,
				source_structure: {
					ok: false,
					invalid_current: [
						{
							source_context_id: "context:physics:2026-08-31",
							source_ref: "SCCSRC2|HOME|section:physics|2026-08-31",
						},
					],
				},
			});
			const diagnostic = repository.diagnosticSnapshot(
				{
					profile: "PAID_MIGRATION",
					period: "2026-08",
					used_rows: 0,
					limit_rows: 20_000_000,
					mode: "NORMAL",
					state_valid: true,
				},
				null,
				new Date(T0),
			) as any;
			expect(diagnostic.integrity.source_structure.ok).toBe(false);
		});
	});
});
