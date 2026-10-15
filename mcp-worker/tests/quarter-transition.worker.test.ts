import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
import {
	collectFixture,
	csaDocument,
	tab,
	table,
	headers,
	OBSERVED,
	LATER,
} from "./fixtures/quarter-transition.ts";

const authorityTables = [
	"work_items",
	"work_evidence",
	"manual_state",
	"manual_notes",
	"legacy_manual_done",
	"completion_aliases",
	"completion_provenance",
];
const evidenceTables = [
	"sources",
	"source_context",
	"source_context_history",
	"source_document_context",
	"source_document_context_history",
];

describe("quarter transitions preserve canonical authority and last-known-good evidence", () => {
	it("Q1 → Q2 → nested Q3 keeps source references, user state and history; repeat refreshes converge", async () => {
		const stub = env.SCC_SQLITE.getByName("quarter-transition-state");
		await stub.fetch("https://test.invalid/not-found");
		await runInDurableObject(stub, async (object: SccDurableObject, state) => {
			const repo = object.repository;
			repo.insertCourse({
				course_id: "course:quarter",
				course_name: "AP CSA",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: '{"section_id":"section:quarter"}',
				created_at: OBSERVED,
				updated_at: OBSERVED,
			});
			const document = csaDocument();
			document.tabs = document.tabs.slice(0, 1);
			object.collectorIngestor.ingest((await collectFixture({ document })).result);
			const oldRows = repo.queryDatabaseReadonly(
				"SELECT * FROM source_context ORDER BY context_date",
			).rows;
			const sourceRef = String(oldRows[0].source_ref);
			repo.setManualNote({
				source_ref: sourceRef,
				note: "Confirmed plan: finish Wednesday night.",
				created_at: OBSERVED,
				updated_at: OBSERVED,
				updated_by: "test",
			});
			repo.setLegacyManualDone({
				item_key: "fixture:done",
				done: true,
				title: "Fourth program",
				marked_at: OBSERVED,
				updated_at: OBSERVED,
			});
			state.storage.sql.exec(
				"INSERT INTO completion_aliases VALUES (?, ?, ?)",
				"fixture:equivalent",
				"fixture:done",
				OBSERVED,
			);
			repo.insertWorkItem({
				work_id: "fixture:work",
				course_id: "course:quarter",
				title: "Fourth program",
				canonical_status: "ACTIVE",
				created_at: OBSERVED,
				updated_at: OBSERVED,
			});
			repo.setManualState({
				work_id: "fixture:work",
				status: "DONE",
				status_set_at: OBSERVED,
				manual_note: "Finished",
				updated_at: OBSERVED,
				updated_by: "test",
			});
			const authority = authorityTables.map(
				(name) => repo.queryDatabaseReadonly(`SELECT * FROM ${name}`).rows,
			);
			const { result: q2 } = await collectFixture({ observed: LATER });
			expect(object.collectorIngestor.ingest(q2)).toMatchObject({
				status: "APPLIED",
				created_work_items: 0,
				updated_work_items: 0,
				inactivated_context: 0,
				google_outbox_entries: 0,
			});
			expect(
				repo.queryDatabaseReadonly(
					"SELECT * FROM source_context WHERE context_date < '2026-10-19' ORDER BY context_date",
				).rows,
			).toEqual(oldRows);
			expect(repo.count("source_context_history")).toBe(0);
			expect(repo.count("source_document_context_history")).toBe(1);
			const withQ3 = csaDocument();
			withQ3.tabs[1]!.childTabs = [
				tab("q3", "Quarter #3", [
					table([headers, ["M", "1/4", "New lab", "Bring notebook."]]),
				]),
			];
			const { result: q3 } = await collectFixture({
				document: withQ3,
				observed: "2026-10-15T17:20:00.000Z",
			});
			object.collectorIngestor.ingest(q3);
			const beforeRepeat = [...authorityTables, ...evidenceTables].map(
				(name) => repo.queryDatabaseReadonly(`SELECT * FROM ${name}`).rows,
			);
			const { result: repeat } = await collectFixture({
				document: withQ3,
				observed: "2026-10-15T17:30:00.000Z",
			});
			expect(object.collectorIngestor.ingest(repeat)).toMatchObject({
				status: "UNCHANGED",
				application_rows_written: 0,
				google_outbox_entries: 0,
			});
			expect(
				[...authorityTables, ...evidenceTables].map(
					(name) => repo.queryDatabaseReadonly(`SELECT * FROM ${name}`).rows,
				),
			).toEqual(beforeRepeat);
			expect(
				authorityTables.map(
					(name) => repo.queryDatabaseReadonly(`SELECT * FROM ${name}`).rows,
				),
			).toEqual(authority);
			const context = repo.phase4Context(
				"2026-10-15",
				"2027-01-05",
				"2026-10-15",
				new Date(repeat.observed_at),
			).context as any;
			expect(context.source_document_context[0].text).toContain("Quarter #3");
			expect(
				context.source_context.find((row: any) => row.source_ref === sourceRef).manual_note,
			).toBe("Confirmed plan: finish Wednesday night.");
			expect(context.source_context.map((row: any) => row.date)).toEqual([
				"2026-10-15",
				"2026-10-16",
				"2026-10-19",
				"2026-10-20",
				"2026-12-16",
				"2027-01-04",
			]);
		});
	});

	for (const failure of ["malformed-tab", "missing-quarter-body", "provider-failure"])
		it(`${failure}: accepted evidence, history, snapshot and last-success survive unchanged`, async () => {
			const stub = env.SCC_SQLITE.getByName(`quarter-retention-${failure}`);
			await stub.fetch("https://test.invalid/not-found");
			await runInDurableObject(stub, async (object: SccDurableObject) => {
				const repo = object.repository;
				repo.insertCourse({
					course_id: "course:quarter",
					course_name: "AP CSA",
					lms: "SCHOOLOGY",
					timezone: "America/New_York",
					active: true,
					metadata_json: '{"section_id":"section:quarter"}',
					created_at: OBSERVED,
					updated_at: OBSERVED,
				});
				const { result } = await collectFixture();
				object.collectorIngestor.ingest(result);
				const snapshot = () =>
					[...authorityTables, ...evidenceTables].map(
						(name) => repo.queryDatabaseReadonly(`SELECT * FROM ${name}`).rows,
					);
				const before = snapshot();
				const stateSql =
					"SELECT last_complete_at,semantic_fingerprint,item_count,result_json FROM collector_state";
				const beforeState = repo.queryDatabaseReadonly(stateSql).rows;
				const document: any = csaDocument();
				if (failure === "malformed-tab") document.tabs.push(null);
				else document.tabs[1].documentTab = {};
				const { result: failed } = await collectFixture({
					document,
					observed: LATER,
					...(failure === "provider-failure"
						? {
								response: () =>
									new Response('{"error":{"status":"UNAVAILABLE"}}', {
										status: 503,
									}),
							}
						: {}),
				});
				expect(failed.complete).toBe(false);
				expect(object.collectorIngestor.ingest(failed)).toMatchObject({
					status: "HEALTH_ONLY",
					application_rows_written: 0,
					google_outbox_entries: 0,
				});
				expect(snapshot()).toEqual(before);
				expect(repo.queryDatabaseReadonly(stateSql).rows).toEqual(beforeState);
				expect(
					repo.queryDatabaseReadonly(
						"SELECT last_success_at,has_last_known_good FROM source_health",
					).rows[0],
				).toMatchObject({ last_success_at: OBSERVED, has_last_known_good: 1 });
			});
		});
});
