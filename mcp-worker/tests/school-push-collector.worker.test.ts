import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { handleSchoolSourceCollector } from "../src/index.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

const SECRET = "fixture-school-push-secret";
const SOURCE_ID = "source:school:calc-push";
const COURSE_ID = "schoology:calc-push";
const SECTION_ID = "section:calc-push";
const FILE_ID = "current-calc-push-document";
const NOW = "2026-09-07T12:00:00.000Z";

function pushRequest(text = "Limits practice") {
	return new Request("https://worker.example/internal/school-source-collector", {
		method: "POST",
		headers: { authorization: `Bearer ${SECRET}`, "content-type": "application/json" },
		body: JSON.stringify({
			action: "ingest",
			contract_version: 1,
			target: {
				source_id: SOURCE_ID,
				section_id: SECTION_ID,
				file_id: FILE_ID,
				source_type: "DOC",
			},
			payload: {
				ok: true,
				contract_version: 1,
				items: [
					{
						item_id: `school-google:${FILE_ID}:0`,
						kind: "GOOGLE_DOC_BLOCK",
						content: { text: `2026-09-07 ${text}` },
						source_order: [0],
					},
				],
				provider_metadata: { file_id: FILE_ID, title: "Current Calc plan" },
			},
		}),
	});
}

describe("outbound SCHOOL collector canonical ingestion", () => {
	it("applies the native Apps Script payload once and replays without application writes", async () => {
		const stub = env.SCC_SQLITE.getByName("school-push-canonical-ingestion");
		await stub.fetch("https://test.invalid/not-found");
		await runInDurableObject(stub, (object: SccDurableObject) => {
			const repository = object.repository as SccRepository;
			repository.insertCourse({
				course_id: COURSE_ID,
				course_name: "AP Calculus BC",
				lms: "SCHOOLOGY",
				timezone: "America/New_York",
				active: true,
				metadata_json: JSON.stringify({ section_id: SECTION_ID }),
				created_at: NOW,
				updated_at: NOW,
			});
			repository.insertSource({
				source_id: SOURCE_ID,
				course_id: COURSE_ID,
				source_type: "DOC",
				source_title: "Current Calc plan",
				owner: "SCHOOL",
				origin: "SCHOOLOGY_DISCOVERY",
				refresh_mode: "PT10M",
				active: true,
				metadata_json: JSON.stringify({ file_id: FILE_ID, collector_scope_id: SECTION_ID }),
				created_at: NOW,
				updated_at: NOW,
			});
		});

		const handlerEnv = {
			...env,
			SCHOOL_BRIDGE_SECRET: SECRET,
			SCC_SQLITE: { getByName: () => stub },
		} as any;
		const first = await handleSchoolSourceCollector(
			pushRequest(),
			handlerEnv,
			fetch,
			new Date(NOW),
		);
		const firstBody = await first.json();
		expect({ status: first.status, body: firstBody }).toMatchObject({
			status: 200,
			body: {
				ok: true,
				status: "APPLIED",
				application_rows_written: 3,
				upserted_document_context: 1,
				upserted_context: 1,
			},
		});

		const replay = await handleSchoolSourceCollector(
			pushRequest(),
			handlerEnv,
			fetch,
			new Date("2026-09-07T12:10:00.000Z"),
		);
		expect(replay.status).toBe(200);
		expect(await replay.json()).toMatchObject({
			ok: true,
			status: "UNCHANGED",
			application_rows_written: 0,
		});

		await runInDurableObject(stub, (object: SccDurableObject) => {
			const rows = (object.repository as SccRepository).queryDatabaseReadonly(
				`SELECT context_date, context_text FROM source_context WHERE source_id = '${SOURCE_ID}' AND active = 1`,
			).rows;
			expect(rows).toEqual([{ context_date: "2026-09-07", context_text: "Limits practice" }]);
			expect(
				object.repository.queryDatabaseReadonly(
					"SELECT context_text FROM source_document_context WHERE active = 1",
				).rows,
			).toEqual([{ context_text: "2026-09-07 Limits practice" }]);
		});
	});
});
