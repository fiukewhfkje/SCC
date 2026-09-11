import assert from "node:assert/strict";
import test from "node:test";

import { handleSchoolSourceCollector } from "../src/index.ts";

const SECRET = "fixture-school-bridge-secret";
const NOW = new Date("2026-09-07T12:00:00.000Z");
const SOURCE_ID = "source:school:calc";
const SECTION_ID = "1000000003";
const OLD_FILE = "old-calc-document-id";
const NEW_FILE = "new-calc-document-id";

function configuration() {
	return {
		sources: [
			{
				source_id: SOURCE_ID,
				owner: "SCHOOL",
				source_type: "DOC",
				source_title: "AP Calculus BC daily plan 8/31-9/4",
				active: 1,
				metadata_json: JSON.stringify({
					file_id: OLD_FILE,
					collector_scope_id: SECTION_ID,
				}),
			},
		],
		courses: [],
		state: [],
		health: [],
		write_budget: {
			profile: "PAID_MIGRATION",
			period: "2026-09",
			used_rows: 0,
			mode: "NORMAL",
		},
	};
}

function request(body, secret = SECRET) {
	return new Request("https://worker.example/internal/school-source-collector", {
		method: "POST",
		headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

function environment(onIngest = null) {
	return {
		SCHOOL_BRIDGE_SECRET: SECRET,
		SCHOOLOGY_CONSUMER_KEY: "fixture-key",
		SCHOOLOGY_CONSUMER_SECRET: "fixture-secret",
		SCC_SQLITE: {
			getByName() {
				return {
					fetch: async (input, init) => {
						const path = new URL(String(input)).pathname;
						if (path === "/collectors/config") return Response.json(configuration());
						if (path === "/collectors/ingest" && init?.method === "POST") {
							const result = JSON.parse(String(init.body)).result;
							onIngest?.(result);
							return Response.json({
								ok: true,
								status: "APPLIED",
								source_id: SOURCE_ID,
								observed_at: result.observed_at,
								application_rows_written: 1,
							});
						}
						return new Response("Not found", { status: 404 });
					},
				};
			},
		},
	};
}

test("outbound SCHOOL target request uses real Schoology discovery to rotate the Calc Doc", async () => {
	const paths = [];
	const response = await handleSchoolSourceCollector(
		request({ action: "targets", contract_version: 1 }),
		environment(),
		async (input) => {
			const url = new URL(String(input));
			paths.push(url.pathname);
			if (url.pathname.endsWith("/folder/0"))
				return Response.json({
					"folder-item": [
						{
							type: "link",
							title: "Calculus notes 9/7 to 9/11",
							description: `https://docs.google.com/document/d/${NEW_FILE}/edit`,
						},
					],
				});
			if (url.pathname.endsWith("/documents")) return Response.json({ document: [] });
			if (url.pathname.endsWith("/pages")) return Response.json({ page: [] });
			throw new Error(`Unexpected Schoology route: ${url.pathname}`);
		},
		NOW,
	);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		ok: true,
		contract_version: 1,
		targets: [
			{ source_id: SOURCE_ID, section_id: SECTION_ID, file_id: NEW_FILE, source_type: "DOC" },
		],
	});
	assert.ok(paths.some((path) => path.endsWith("/folder/0")));
});

test("authenticated Apps Script payload is parsed and ingested with server observation time", async () => {
	let ingested;
	const target = {
		source_id: SOURCE_ID,
		section_id: SECTION_ID,
		file_id: NEW_FILE,
		source_type: "DOC",
	};
	const response = await handleSchoolSourceCollector(
		request({
			action: "ingest",
			contract_version: 1,
			target,
			payload: {
				ok: true,
				contract_version: 1,
				items: [
					{
						item_id: `school-google:${NEW_FILE}:0`,
						kind: "GOOGLE_DOC_BLOCK",
						content: { text: "2026-09-07 Limits practice" },
						source_order: [0],
					},
				],
				provider_metadata: { file_id: NEW_FILE, title: "Calculus notes" },
			},
		}),
		environment((result) => {
			ingested = result;
		}),
		async (input) => {
			const path = new URL(String(input)).pathname;
			if (path.endsWith("/folder/0"))
				return Response.json({
					"folder-item": [
						{
							type: "link",
							title: "Calculus 9/7-9/11",
							description: `https://docs.google.com/document/d/${NEW_FILE}/edit`,
						},
					],
				});
			return Response.json({ document: [], page: [] });
		},
		NOW,
	);
	assert.equal(response.status, 200);
	assert.equal((await response.json()).status, "APPLIED");
	assert.equal(ingested.observed_at, NOW.toISOString());
	assert.equal(ingested.source.source_id, SOURCE_ID);
	assert.equal(ingested.provider_metadata.file_id, NEW_FILE);
	assert.equal(ingested.items[0].content.date, "2026-09-07");
	assert.match(ingested.items[0].content.text, /Limits practice/);
});

test("outbound SCHOOL endpoint rejects the wrong secret and unconfigured source identities", async () => {
	const unauthorized = await handleSchoolSourceCollector(
		request({ action: "targets", contract_version: 1 }, "wrong"),
		environment(),
		fetch,
		NOW,
	);
	assert.equal(unauthorized.status, 401);

	const rejected = await handleSchoolSourceCollector(
		request({
			action: "ingest",
			contract_version: 1,
			target: {
				source_id: "other",
				section_id: SECTION_ID,
				file_id: NEW_FILE,
				source_type: "DOC",
			},
			payload: {
				ok: true,
				contract_version: 1,
				items: [],
				provider_metadata: { file_id: NEW_FILE },
			},
		}),
		environment(),
		fetch,
		NOW,
	);
	assert.equal(rejected.status, 400);
	assert.equal((await rejected.json()).code, "SCHOOL_COLLECTOR_TARGET_INVALID");
});
