import assert from "node:assert/strict";
import test from "node:test";
import { collectHomeGoogle } from "../src/collectors/home-google.ts";
import { readFileSync } from "node:fs";
import { runConfiguredCollectors } from "../src/index.ts";
import { collectFixture } from "./fixtures/teacher-source/collect.ts";
import {
	biologyDocument,
	collectorInput,
	collectDocument,
	streamedText,
	compactFailures,
	TARGET,
} from "./fixtures/home-google-transport/fixture.ts";

test("oversized indented Docs response retries losslessly as compact JSON", async () => {
	const document = biologyDocument();
	const pretty = JSON.stringify(document, null, 2);
	const compact = JSON.stringify(document);
	assert.ok(pretty.length > 2_000_000);
	assert.ok(compact.length < 2_000_000);
	assert.deepEqual(JSON.parse(pretty), JSON.parse(compact));
	const requests = [];
	let cancelled = false;
	const result = await collectHomeGoogle(
		await collectorInput((url) => {
			requests.push(url.searchParams.get("prettyPrint"));
			assert.equal(url.searchParams.get("includeTabsContent"), "true");
			assert.equal(url.searchParams.get("fields"), null);
			return streamedText(
				url.searchParams.get("prettyPrint") === "false" ? compact : pretty,
				() => {
					cancelled = true;
				},
			);
		}),
	);
	assert.equal(result.complete, true);
	assert.equal(cancelled, true);
	assert.deepEqual(requests, [null, "false"]);
	const reference = await collectDocument(document);
	assert.deepEqual(result.items, reference.items);
	assert.equal(result.semantic_fingerprint, reference.semantic_fingerprint);
	assert.deepEqual(result, reference);
});

test("normal small response uses exactly the existing single-response path", async () => {
	const document = biologyDocument();
	const requests = [];
	const result = await collectHomeGoogle(
		await collectorInput((url, init) => {
			requests.push(url.searchParams.get("prettyPrint"));
			assert.ok(init.signal instanceof AbortSignal);
			return Response.json(document);
		}),
	);
	assert.deepEqual(requests, [null]);
	assert.deepEqual(result, await collectDocument(document));
});

test("a document revised between attempts is accepted only as one complete new response", async () => {
	const older = biologyDocument();
	const newer = biologyDocument();
	newer.tabs[0].documentTab.body.content[0].paragraph.elements[0].textRun.content =
		"New revision instructions.\n";
	const result = await collectHomeGoogle(
		await collectorInput(
			(url) =>
				new Response(
					url.searchParams.get("prettyPrint") === "false"
						? JSON.stringify(newer)
						: JSON.stringify(older, null, 2),
				),
		),
	);
	assert.deepEqual(result, await collectDocument(newer));
});

for (const failure of compactFailures)
	test(`compact ${failure.name} fails closed with no retry loop`, async () => {
		const requests = [];
		const result = await collectHomeGoogle(
			await collectorInput((url) => {
				requests.push(url.searchParams.get("prettyPrint"));
				return url.searchParams.get("prettyPrint") === "false"
					? failure.response()
					: streamedText(" ".repeat(2_000_001));
			}),
		);
		assert.deepEqual(requests, [null, "false"]);
		assert.equal(result.complete, false);
		assert.deepEqual(result.items, []);
		assert.equal(result.semantic_fingerprint, null);
		assert.equal(result.health.errors[0].code, failure.code);
		assert.equal(result.health.fresh_until, null);
	});

test("the existing response cap remains inclusive at exactly 2M characters", async () => {
	const document = biologyDocument();
	const compact = JSON.stringify(document);
	let requests = 0;
	const result = await collectHomeGoogle(
		await collectorInput(() => {
			requests++;
			return streamedText(compact + " ".repeat(2_000_000 - compact.length));
		}),
	);
	assert.equal(result.complete, true);
	assert.equal(requests, 1);
});

test("ordinary malformed/provider failures never initiate compact fallback", async () => {
	for (const response of [
		() => new Response("{"),
		() => Response.json({ error: "forbidden" }, { status: 403 }),
	]) {
		let requests = 0;
		const result = await collectHomeGoogle(
			await collectorInput(() => {
				requests++;
				return response();
			}),
		);
		assert.equal(result.complete, false);
		assert.equal(requests, 1);
	}
});

test("HOME orchestration ingests exactly once, after the complete compact read", async () => {
	const document = biologyDocument();
	const requests = [];
	const input = await collectorInput((url) => {
		requests.push(url.searchParams.get("prettyPrint"));
		return streamedText(
			JSON.stringify(
				document,
				null,
				url.searchParams.get("prettyPrint") === "false" ? undefined : 2,
			),
		);
	});
	const ingested = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = input.fetch_impl;
	try {
		await runConfiguredCollectors(
			{
				GOOGLE_OAUTH_CLIENT_ID: input.client_id,
				GOOGLE_OAUTH_CLIENT_SECRET: input.client_secret,
				GOOGLE_TOKEN_ENCRYPTION_KEY: input.token_encryption_key,
				SCC_AUTH_STATE: {
					getByName: () => ({
						fetch: async () => Response.json(await input.grant_store.loadHomeGrant()),
					}),
				},
				SCC_SQLITE: {
					getByName: () => ({
						fetch: async (url, init) => {
							if (new URL(url).pathname === "/collectors/config")
								return Response.json({
									sources: [
										{
											source_id: TARGET.source_id,
											owner: "HOME",
											source_type: "DOC",
											metadata_json: JSON.stringify({
												file_id: TARGET.file_id,
												collector_scope_id: TARGET.section_id,
											}),
										},
									],
									courses: [],
									state: [],
									health: [],
									write_budget: { mode: "NORMAL" },
								});
							assert.deepEqual(requests, [null, "false"]);
							const result = JSON.parse(init.body).result;
							assert.equal(result.complete, true);
							ingested.push(result);
							return Response.json({ ok: true, status: "APPLIED" });
						},
					}),
				},
			},
			new Set(["HOME_GOOGLE"]),
			true,
		);
		assert.equal(ingested.length, 1);
		const reference = await collectDocument(document);
		assert.deepEqual(ingested[0].items, reference.items);
		assert.deepEqual(ingested[0].provider_metadata, reference.provider_metadata);
		assert.equal(ingested[0].semantic_fingerprint, reference.semantic_fingerprint);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

const corpus = JSON.parse(
	readFileSync(new URL("./fixtures/teacher-source/screenshots.json", import.meta.url)),
);
for (const name of ["Physics", "AP CSA"])
	test(`${name} normalized fixture matches the pre-change fingerprint`, async () => {
		const result = await collectFixture(
			corpus.courses.find((fixture) => fixture.name === name),
		);
		assert.equal(result.health.status, "HEALTHY");
		const expected = {
			Physics: "9b9ac6e0883dfad5a6d00f5b58a6ce90ae916eeb9fb770e197789571ea1b0c56",
			"AP CSA": "3d50920d7bf0da30b98e5331ab80e0f5ac0d6167fe48816fcc6612e59f1de1dd",
		};
		assert.equal(result.semantic_fingerprint, expected[name]);
	});
