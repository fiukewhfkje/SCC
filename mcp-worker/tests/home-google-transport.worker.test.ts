import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { collectHomeGoogle } from "../src/collectors/home-google.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import {
	biologyDocument,
	collectorInput,
	collectDocument,
	compactFailures,
	streamedText,
	TARGET,
	OBSERVED,
	LATER,
} from "./fixtures/home-google-transport/fixture.ts";

const applicationTables = [
	"sources",
	"source_context",
	"source_context_history",
	"source_document_context",
	"source_document_context_history",
];

describe("HOME compact transport retains atomic canonical ingestion", () => {
	for (const failure of compactFailures)
		it(`${failure.name} retains exact last-known-good rows, snapshot, fingerprint and last-success`, async () => {
			const stub = env.SCC_SQLITE.getByName(`home-compact-${failure.name}`);
			await stub.fetch("https://test.invalid/not-found");
			await runInDurableObject(stub, async (object: SccDurableObject) => {
				const repo = object.repository;
				repo.insertCourse({
					course_id: "course:bio",
					course_name: "AP Biology",
					lms: "SCHOOLOGY",
					timezone: "America/New_York",
					active: true,
					metadata_json: JSON.stringify({ section_id: TARGET.section_id }),
					created_at: OBSERVED,
					updated_at: OBSERVED,
				});
				const accepted = await collectDocument(biologyDocument());
				expect(object.collectorIngestor.ingest(accepted).status).toBe("APPLIED");
				const before = applicationTables.map(
					(table) => repo.queryDatabaseReadonly(`SELECT * FROM ${table}`).rows,
				);
				const stateSql =
					"SELECT last_complete_at,semantic_fingerprint,item_count,result_json FROM collector_state";
				const beforeState = repo.queryDatabaseReadonly(stateSql).rows;
				const input = await collectorInput(
					(url) =>
						url.searchParams.get("prettyPrint") === "false"
							? failure.response()
							: streamedText(" ".repeat(2_000_001)),
					LATER,
				);
				input.previous_fingerprint = accepted.semantic_fingerprint;
				const failed = await collectHomeGoogle(input);
				expect(failed.complete).toBe(false);
				expect(failed.health.errors[0].code).toBe(failure.code);
				expect(object.collectorIngestor.ingest(failed)).toMatchObject({
					status: "HEALTH_ONLY",
					application_rows_written: 0,
					google_outbox_entries: 0,
				});
				expect(
					applicationTables.map(
						(table) => repo.queryDatabaseReadonly(`SELECT * FROM ${table}`).rows,
					),
				).toEqual(before);
				expect(repo.queryDatabaseReadonly(stateSql).rows).toEqual(beforeState);
				expect(
					repo.queryDatabaseReadonly(
						"SELECT status,last_success_at,has_last_known_good,last_error FROM source_health",
					).rows[0],
				).toMatchObject({
					status: "INCOMPLETE",
					last_success_at: OBSERVED,
					has_last_known_good: 1,
					last_error: failure.code,
				});
				const context = repo.phase4Context(
					"2026-10-01",
					"2026-10-03",
					"2026-10-01",
					new Date(LATER),
				).context as any;
				expect(context.source_document_context[0].text).toBe(before[3][0].context_text);
			});
		});

	it("complete compact refresh clears degradation and advances success; repeat writes no application rows", async () => {
		const stub = env.SCC_SQLITE.getByName("home-compact-recovery");
		await stub.fetch("https://test.invalid/not-found");
		await runInDurableObject(stub, async (object: SccDurableObject) => {
			const repo = object.repository;
			repo.insertCourse({
				course_id: "course:bio",
				course_name: "AP Biology",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: TARGET.section_id }),
				created_at: OBSERVED,
				updated_at: OBSERVED,
			});
			const document = biologyDocument();
			const baseline = await collectDocument(document);
			object.collectorIngestor.ingest(baseline);
			const failedInput = await collectorInput(
				() => streamedText(" ".repeat(2_000_001)),
				"2026-10-01T17:05:00.000Z",
			);
			object.collectorIngestor.ingest(await collectHomeGoogle(failedInput));
			expect(
				repo.queryDatabaseReadonly("SELECT last_error FROM source_health").rows[0]
					.last_error,
			).toBe("response_too_large");
			// The full raw response includes formatting metadata and every teacher row.
			const read = (url: URL) =>
				streamedText(
					JSON.stringify(
						document,
						null,
						url.searchParams.get("prettyPrint") === "false" ? undefined : 2,
					),
				);
			const input = await collectorInput(read, LATER);
			input.previous_fingerprint = baseline.semantic_fingerprint;
			const recovered = await collectHomeGoogle(input);
			expect(recovered).toMatchObject({
				complete: true,
				health: { status: "UNCHANGED", errors: [] },
			});
			expect(recovered.items).toEqual(baseline.items);
			expect(object.collectorIngestor.ingest(recovered)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
				google_outbox_entries: 0,
			});
			expect(
				repo.queryDatabaseReadonly(
					"SELECT status,last_error,last_success_at FROM source_health",
				).rows[0],
			).toEqual({
				status: "UNCHANGED",
				last_error: "",
				last_success_at: LATER,
			});
			const context = repo.phase4Context(
				"2026-10-01",
				"2026-10-03",
				"2026-10-01",
				new Date(LATER),
			).context as any;
			const literal = baseline.items.find((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS")!
				.content.text;
			expect(context.source_document_context[0].text).toBe(literal);
			expect(literal).toContain("https://example.test/resource?a=1&b=2");
			const nextInput = await collectorInput(read, "2026-10-01T17:20:00.000Z");
			nextInput.previous_fingerprint = recovered.semantic_fingerprint;
			expect(
				object.collectorIngestor.ingest(await collectHomeGoogle(nextInput)),
			).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
				google_outbox_entries: 0,
			});
			expect(repo.count("source_context_history")).toBe(0);
			expect(repo.count("source_document_context_history")).toBe(0);
		});
	});
});
