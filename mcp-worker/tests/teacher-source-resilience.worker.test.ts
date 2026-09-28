import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import corpus from "./fixtures/teacher-source/screenshots.json";
import { collectFixture, OBSERVED } from "./fixtures/teacher-source/collect.ts";

describe("teacher screenshot evidence → collectors → canonical storage → get_context projection", () => {
	for (const fixture of corpus.courses)
		it(`${fixture.name}: complete literal evidence, date associations and cross-window obligations`, async () => {
			const stub = env.SCC_SQLITE.getByName(`teacher-corpus-${fixture.name}`);
			await stub.fetch("https://test.invalid/not-found");
			await runInDurableObject(stub, async (object: SccDurableObject) => {
				const repo = object.repository;
				repo.insertCourse({
					course_id: `course:${fixture.name}`,
					course_name: fixture.name,
					lms: "SCHOOLOGY",
					timezone: "America/New_York",
					active: true,
					metadata_json: JSON.stringify({ section_id: `section:${fixture.name}` }),
					created_at: OBSERVED,
					updated_at: OBSERVED,
				});
				const first = await collectFixture(fixture);
				expect(first.complete).toBe(true);
				expect(object.collectorIngestor.ingest(first)).toMatchObject({
					status: "APPLIED",
					upserted_context: fixture.dates.length,
					upserted_document_context: 1,
				});
				const stored = repo.queryDatabaseReadonly(
					"SELECT context_text FROM source_document_context WHERE active = 1",
				).rows[0];
				for (const row of fixture.rows)
					for (const cell of row)
						if (cell) expect(stored.context_text).toContain(JSON.stringify(cell));
				for (const [from, to] of [
					["2026-09-28", "2026-09-29"],
					["2026-10-01", "2026-10-03"],
					["2026-10-09", "2026-10-09"],
				]) {
					const context = repo.phase4Context(from, to, "2026-09-28", new Date(OBSERVED))
						.context as any;
					expect(context.source_document_context[0].text).toBe(stored.context_text);
					const items = first.items.filter(
						(item) => item.content.date && String(item.content.date) <= to,
					);
					for (const item of items)
						expect(
							context.source_context.find(
								(row: any) => row.date === item.content.date,
							),
						).toMatchObject({
							text: item.content.text,
							structure: item.content.structure,
						});
					if (fixture.name === "AP CSA")
						expect(context.source_document_context[0].text).toContain("Oct. 9th");
					if (fixture.name === "AP Calculus BC")
						expect(context.source_document_context[0].text).toContain(
							"Due 10/3 at 8 PM",
						);
				}
				// An identical refresh must converge without creating snapshot/history churn.
				const repeat = await collectFixture(fixture, "2026-09-28T12:10:00.000Z");
				expect(object.collectorIngestor.ingest(repeat)).toMatchObject({
					status: "UNCHANGED",
					application_rows_written: 0,
				});
				expect(repo.count("source_context_history")).toBe(0);
				expect(repo.count("source_document_context_history")).toBe(0);
				// Incomplete evidence cannot remove current rows or advance the accepted snapshot.
				const partial = {
					...repeat,
					observed_at: "2026-09-28T12:20:00.000Z",
					complete: false,
					items: [],
				};
				expect(object.collectorIngestor.ingest(partial).status).toBe("HEALTH_ONLY");
				expect(
					repo.queryDatabaseReadonly(
						"SELECT context_text FROM source_document_context WHERE active = 1",
					).rows[0],
				).toEqual(stored);
				expect(
					repo.queryDatabaseReadonly(
						"SELECT context_date FROM source_context WHERE active = 1",
					).rows,
				).toHaveLength(fixture.dates.length);
				// Valid literal text survives missing or contradictory optional metadata.
				const fallback = {
					...first,
					observed_at: "2026-09-28T12:30:00.000Z",
					semantic_fingerprint: null,
					changed: true,
					items: [
						{
							item_id: "literal",
							kind: "GOOGLE_SOURCE_PARAGRAPHS",
							content: {
								text: "Bring goggles. Due October 3.",
								structure: {
									kind: "PARAGRAPHS",
									paragraphs: [{ index: 0, text: "Wrong metadata" }],
								},
							},
						},
					],
				};
				object.collectorIngestor.ingest(fallback);
				expect(
					repo.queryDatabaseReadonly(
						"SELECT context_text FROM source_document_context WHERE active = 1",
					).rows[0].context_text,
				).toBe("Bring goggles. Due October 3.");
				expect(repo.count("source_document_context_history")).toBe(1);
				for (const [index, structure] of [undefined, { kind: "UNKNOWN" }].entries()) {
					const literal = `Literal fallback ${index}`;
					object.collectorIngestor.ingest({
						...fallback,
						observed_at: `2026-09-28T12:${40 + index}:00.000Z`,
						items: [
							{
								item_id: "literal",
								kind: "GOOGLE_SOURCE_PARAGRAPHS",
								content: { text: literal, structure },
							},
						],
					});
					expect(
						repo.queryDatabaseReadonly(
							"SELECT context_text FROM source_document_context WHERE active = 1",
						).rows[0].context_text,
					).toBe(literal);
				}
			});
		});
});
