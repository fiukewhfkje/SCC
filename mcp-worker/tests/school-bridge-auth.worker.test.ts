import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { collectSchoolGoogleBridge, createCollectorResult } from "../src/collectors/index.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

const SOURCE_ID = "source:school:auth-preservation";
const SECTION_ID = "section:school:auth-preservation";

describe("SCHOOL bridge authentication failure isolation", () => {
	it("preserves last-known-good canonical context on a mismatched secret", async () => {
		const stub = env.SCC_SQLITE.getByName("school-bridge-auth-preservation");
		await stub.fetch("https://test.invalid/not-found");
		await runInDurableObject(stub, async (object: SccDurableObject) => {
			const repository = object.repository as SccRepository;
			repository.insertCourse({
				course_id: "schoology:auth-preservation",
				course_name: "Fixture Course",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: SECTION_ID }),
				created_at: "2026-08-31T12:00:00.000Z",
				updated_at: "2026-08-31T12:00:00.000Z",
			});
			const healthy = await createCollectorResult({
				source: {
					provider: "SCHOOL_GOOGLE_BRIDGE",
					source_id: SOURCE_ID,
					scope_id: SECTION_ID,
					source_type: "DOC",
				},
				observed_at: "2026-08-31T12:00:00.000Z",
				complete: true,
				disappeared: false,
				items: [
					{
						item_id: "fixture-row",
						kind: "GOOGLE_STRUCTURED_DATE_UNIT",
						source_order: [0],
						content: { date: "2026-08-31", text: "Last-known-good work" },
					},
				],
				provider_metadata: { file_id: "fixture-document-id" },
				health: {
					status: "HEALTHY",
					observed_at: "2026-08-31T12:00:00.000Z",
					fresh_until: "2026-08-31T13:00:00.000Z",
					last_modified: null,
					etag: null,
					retry_after_seconds: null,
					errors: [],
				},
			});
			expect(object.collectorIngestor.ingest(healthy).status).toBe("APPLIED");
			const before = repository.queryDatabaseReadonly(
				"SELECT source_ref, context_text, structure_json FROM source_context ORDER BY source_ref",
			).rows;

			const failed = await collectSchoolGoogleBridge({
				bridge_url: "https://bridge.example/exec",
				bridge_secret: "mismatched-secret",
				target: {
					source_id: SOURCE_ID,
					section_id: SECTION_ID,
					file_id: "fixture-document-id",
					source_type: "DOC",
				},
				observed_at: "2026-08-31T12:10:00.000Z",
				previous_fingerprint: healthy.semantic_fingerprint,
				previous_item_count: 1,
				fetch_impl: async () =>
					Response.json({
						ok: false,
						contract_version: 1,
						code: "BRIDGE_AUTHENTICATION_FAILED",
					}),
			});
			expect(object.collectorIngestor.ingest(failed)).toMatchObject({
				status: "HEALTH_ONLY",
				application_rows_written: 0,
				upserted_context: 0,
				inactivated_context: 0,
			});
			expect(
				repository.queryDatabaseReadonly(
					"SELECT source_ref, context_text, structure_json FROM source_context ORDER BY source_ref",
				).rows,
			).toEqual(before);
			expect(repository.count("source_context_history")).toBe(0);

			const blocked = await collectSchoolGoogleBridge({
				bridge_url: "https://bridge.example/exec",
				bridge_secret: "configured-secret",
				target: {
					source_id: SOURCE_ID,
					section_id: SECTION_ID,
					file_id: "fixture-document-id",
					source_type: "DOC",
				},
				observed_at: "2026-08-31T12:20:00.000Z",
				previous_fingerprint: healthy.semantic_fingerprint,
				previous_item_count: 1,
				fetch_impl: async () =>
					new Response("<html><head><title>403 Forbidden</title></head></html>", {
						status: 403,
						headers: { "content-type": "text/html" },
					}),
			});
			expect(blocked.health.status).toBe("AUTHORIZATION_BLOCKED");
			expect(object.collectorIngestor.ingest(blocked)).toMatchObject({
				status: "HEALTH_ONLY",
				application_rows_written: 0,
				upserted_context: 0,
				inactivated_context: 0,
			});
			expect(
				repository.queryDatabaseReadonly(
					"SELECT source_ref, context_text, structure_json FROM source_context ORDER BY source_ref",
				).rows,
			).toEqual(before);
			const failedHealth = repository.queryDatabaseReadonly(
				`SELECT metadata_json FROM source_health WHERE source_id = '${SOURCE_ID}'`,
			).rows[0];
			const failureDiagnostic = JSON.parse(
				String(failedHealth.metadata_json),
			).bridge_request_diagnostic;
			expect(failureDiagnostic.failure_streak).toMatchObject({
				consecutive_failures: 2,
				current_streak_first_at: "2026-08-31T12:10:00.000Z",
				last_failure_at: "2026-08-31T12:20:00.000Z",
				last_failure_code: "bridge_http_403",
				last_failure_status: 403,
			});

			const recovered = await collectSchoolGoogleBridge({
				bridge_url: "https://bridge.example/exec",
				bridge_secret: "configured-secret",
				target: {
					source_id: SOURCE_ID,
					section_id: SECTION_ID,
					file_id: "fixture-document-id",
					source_type: "DOC",
				},
				observed_at: "2026-08-31T12:30:00.000Z",
				previous_fingerprint: healthy.semantic_fingerprint,
				previous_item_count: 1,
				fetch_impl: async () =>
					Response.json({
						ok: true,
						contract_version: 1,
						items: [
							{
								item_id: "fixture-row",
								kind: "GOOGLE_STRUCTURED_DATE_UNIT",
								content: { date: "2026-08-31", text: "Last-known-good work" },
							},
						],
						provider_metadata: { file_id: "fixture-document-id" },
					}),
			});
			expect(object.collectorIngestor.ingest(recovered)).toMatchObject({
				status: "UNCHANGED",
				upserted_context: 0,
				inactivated_context: 0,
			});
			const recoveredHealth = repository.queryDatabaseReadonly(
				`SELECT metadata_json FROM source_health WHERE source_id = '${SOURCE_ID}'`,
			).rows[0];
			expect(
				JSON.parse(String(recoveredHealth.metadata_json)).bridge_request_diagnostic,
			).toMatchObject({
				failure_streak: {
					consecutive_failures: 0,
					current_streak_first_at: null,
					last_failure_at: "2026-08-31T12:20:00.000Z",
					last_failure_code: "bridge_http_403",
					last_failure_status: 403,
				},
			});
		});
	});
});
