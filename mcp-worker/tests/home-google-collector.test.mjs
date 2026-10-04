import { jsonResponse as json } from "./helpers/http.mjs";
import assert from "node:assert/strict";
import test from "node:test";

import {
	collectHomeGoogle,
	decryptCredential,
	encodeCredentialKeyForTest,
	encryptCredential,
} from "../src/collectors/index.ts";

const OBSERVED_AT = "2026-08-29T12:00:00.000Z";
const KEY = encodeCredentialKeyForTest(new Uint8Array(32).fill(9));

async function grantStore(refreshToken = "fixture-refresh-token") {
	let grant = {
		encrypted_refresh_token: await encryptCredential(refreshToken, KEY),
		account_email: "home@example.test",
		granted_scopes: [],
		updated_at: "2026-08-28T12:00:00.000Z",
	};
	return {
		loadHomeGrant: async () => grant,
		saveHomeGrant: async (next) => {
			grant = next;
		},
		current: () => grant,
	};
}

function baseInput(store, fetchImpl, target = {}) {
	return {
		target: {
			source_id: "source:home:physics",
			section_id: "section:physics",
			file_id: "document-id",
			source_type: "DOC",
			...target,
		},
		grant_store: store,
		client_id: "client-id",
		client_secret: "client-secret",
		token_encryption_key: KEY,
		observed_at: OBSERVED_AT,
		fetch_impl: fetchImpl,
	};
}

test("Google preserves HTTP-date throttling and rejects oversized delays", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(OBSERVED_AT) });
	for (const [header, expected] of [
		["Sat, 29 Aug 2026 12:00:17 GMT", 17],
		["9".repeat(400), null],
	]) {
		const result = await collectHomeGoogle(
			baseInput(await grantStore(), async () =>
				json({ error: "rate_limited" }, 429, { "Retry-After": header }),
			),
		);
		assert.equal(result.complete, false);
		assert.equal(result.disappeared, false);
		assert.equal(result.health.status, "THROTTLED");
		assert.equal(result.health.retry_after_seconds, expected);
	}
});

test("refreshes access, rotates encrypted refresh credentials, and normalizes structured Docs", async () => {
	const store = await grantStore();
	const requests = [];
	const result = await collectHomeGoogle(
		baseInput(store, async (input, init) => {
			const url = new URL(String(input));
			requests.push({ url, init });
			if (url.hostname === "oauth2.googleapis.com") {
				assert.equal(init.method, "POST");
				assert.match(String(init.body), /grant_type=refresh_token/);
				return json({ access_token: "fixture-access", refresh_token: "rotated-refresh" });
			}
			assert.equal(init.method, "GET");
			assert.equal(new Headers(init.headers).get("Authorization"), "Bearer fixture-access");
			if (url.hostname === "www.googleapis.com") {
				assert.equal(url.searchParams.get("supportsAllDrives"), "true");
				return json(
					{
						id: "document-id",
						name: "Physics agenda",
						mimeType: "application/vnd.google-apps.document",
						modifiedTime: "2026-08-29T11:00:00.000Z",
						version: "8",
					},
					200,
					{ ETag: '"drive-v8"' },
				);
			}
			assert.equal(url.hostname, "docs.googleapis.com");
			assert.equal(url.searchParams.get("includeTabsContent"), "true");
			return json({
				documentId: "document-id",
				title: "Physics agenda",
				tabs: [
					{
						documentTab: {
							body: {
								content: [
									{
										startIndex: 1,
										paragraph: {
											elements: [{ textRun: { content: "8/31 — Lab\n" } }],
										},
									},
									{
										startIndex: 20,
										table: {
											tableRows: [
												{
													tableCells: [
														{
															content: [
																{
																	paragraph: {
																		elements: [
																			{
																				textRun: {
																					content: "Date",
																				},
																			},
																		],
																	},
																},
															],
														},
														{
															content: [
																{
																	paragraph: {
																		elements: [
																			{
																				textRun: {
																					content: "Task",
																				},
																			},
																		],
																	},
																},
															],
														},
													],
												},
												{
													tableCells: [
														{
															content: [
																{
																	paragraph: {
																		elements: [
																			{
																				textRun: {
																					content: "9/1",
																				},
																			},
																		],
																	},
																},
															],
														},
														{
															content: [
																{
																	paragraph: {
																		elements: [
																			{
																				textRun: {
																					content:
																						"Homework",
																				},
																			},
																		],
																	},
																},
															],
														},
													],
												},
											],
										},
									},
								],
							},
						},
					},
				],
			});
		}),
	);
	assert.equal(result.health.status, "HEALTHY");
	assert.equal(result.complete, true);
	assert.equal(result.items.length, 3);
	assert.equal(result.provider_metadata.layout, "ROW_PER_DATE_TABLE");
	assert.deepEqual(
		result.items
			.filter((item) => item.content.date)
			.map((item) => item.content.date)
			.sort(),
		["2026-08-31", "2026-09-01"],
	);
	assert.equal(result.health.etag, '"drive-v8"');
	assert.equal(requests.length, 3);
	assert.equal(
		await decryptCredential(store.current().encrypted_refresh_token, KEY),
		"rotated-refresh",
	);
});

test("HOME Google Docs preserve undated body paragraphs and list items outside dated tables", async () => {
	const store = await grantStore();
	const paragraph = (content, startIndex, bullet = false) => ({
		startIndex,
		paragraph: {
			...(bullet ? { bullet: { listId: "fixture-list" } } : {}),
			elements: [{ textRun: { content: `${content}\n` } }],
		},
	});
	const result = await collectHomeGoogle(
		baseInput(store, async (input) => {
			const url = new URL(String(input));
			if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "access" });
			if (url.hostname === "www.googleapis.com")
				return json({
					id: "document-id",
					name: "Physics agenda",
					mimeType: "application/vnd.google-apps.document",
					modifiedTime: OBSERVED_AT,
				});
			return json({
				documentId: "document-id",
				title: "Physics agenda",
				body: {
					content: [
						paragraph("Bring your calculator every day.", 1),
						paragraph("Homework is due before the next class.", 20, true),
						{
							startIndex: 40,
							table: {
								tableRows: [
									{
										tableCells: [
											{ content: [paragraph("Date", 41)] },
											{ content: [paragraph("Task", 42)] },
										],
									},
									{
										tableCells: [
											{ content: [paragraph("9/1", 43)] },
											{ content: [paragraph("Problems 1–10", 44)] },
										],
									},
								],
							},
						},
						paragraph("Extra note after the table.", 80),
					],
				},
			});
		}),
	);
	assert.equal(result.complete, true);
	assert.equal(result.provider_metadata.layout, "ROW_PER_DATE_TABLE");
	assert.deepEqual(
		result.items.map((item) => item.kind),
		["GOOGLE_SOURCE_PARAGRAPHS", "GOOGLE_STRUCTURED_DATE_UNIT"],
	);
	assert.deepEqual(result.items[0].content.structure, {
		kind: "PARAGRAPHS",
		paragraphs: [
			{ index: 0, text: "Bring your calculator every day." },
			{ index: 1, text: "Homework is due before the next class." },
			{
				index: 2,
				text: 'Observed table 2 (cells are in source order; blank dates are not inferred):\nRow 1: ["Date","Task"]\nRow 2: ["9/1","Problems 1–10"] [parsed date: 2026-09-01]',
			},
			{ index: 3, text: "Extra note after the table." },
		],
	});
});

test("normalizes a bounded Sheets ValueRange", async () => {
	const store = await grantStore();
	const result = await collectHomeGoogle(
		baseInput(
			store,
			async (input) => {
				const url = new URL(String(input));
				if (url.hostname === "oauth2.googleapis.com")
					return json({ access_token: "access" });
				if (url.hostname === "www.googleapis.com")
					return json({
						id: "sheet-id",
						name: "Agenda",
						mimeType: "application/vnd.google-apps.spreadsheet",
					});
				if (!url.pathname.includes("/values/"))
					return json({ sheets: [{ properties: { title: "Agenda" } }] });
				assert.match(decodeURIComponent(url.pathname), /Agenda.*!A1:C10/);
				return json({
					range: "Agenda!A1:C3",
					values: [
						["Date", "Classwork", "Homework"],
						["2026-09-01", "HW We Get", "Problems 1–10"],
						["", ""],
					],
				});
			},
			{ file_id: "sheet-id", source_type: "SHEET", sheet_range: "Agenda!A1:C10" },
		),
	);
	assert.equal(result.items.length, 2);
	assert.deepEqual(result.items[1].content.cells, ["2026-09-01", "HW We Get", "Problems 1–10"]);
	assert.deepEqual(result.items[1].content.structure, {
		kind: "TABLE_ROW",
		cells: [
			{ index: 0, header: "Classwork", text: "HW We Get" },
			{ index: 1, header: "Homework", text: "Problems 1–10" },
		],
	});
});

test("missing, expired, and corrupt grants become authentication health, never empty success", async () => {
	for (const store of [
		{ loadHomeGrant: async () => null, saveHomeGrant: async () => {} },
		{
			loadHomeGrant: async () => ({
				encrypted_refresh_token: "bad",
				account_email: "x",
				granted_scopes: [],
				updated_at: OBSERVED_AT,
			}),
			saveHomeGrant: async () => {},
		},
	]) {
		const result = await collectHomeGoogle(
			baseInput(store, async () => assert.fail("provider must not be called")),
		);
		assert.equal(result.complete, false);
		assert.equal(result.items.length, 0);
		assert.equal(result.health.status, "AUTHENTICATION_UNAVAILABLE");
	}

	const store = await grantStore();
	const expired = await collectHomeGoogle(
		baseInput(store, async () =>
			json({ error: "invalid_grant", error_description: "secret detail" }, 400),
		),
	);
	assert.equal(expired.health.status, "AUTHENTICATION_UNAVAILABLE");
	assert.equal(expired.health.errors[0].code, "invalid_grant");
	assert.doesNotMatch(JSON.stringify(expired), /secret detail|fixture-refresh-token/);
});

test("malformed Google responses are degraded and do not erase prior content", async () => {
	const store = await grantStore();
	let count = 0;
	const result = await collectHomeGoogle(
		baseInput(store, async () => {
			count += 1;
			if (count === 1) return json({ access_token: "access" });
			return new Response("not-json", { status: 502 });
		}),
	);
	assert.equal(result.complete, false);
	assert.equal(result.disappeared, false);
	assert.equal(result.health.status, "MALFORMED_RESPONSE");
	assert.equal(result.health.errors[0].status, 502);
});

test("HOME refuses truncated-sized documents and excessive tab counts, but accepts empty tabs", async () => {
	for (const mode of ["huge-doc", "many-tabs", "empty-tab"]) {
		const store = await grantStore();
		const result = await collectHomeGoogle(
			baseInput(
				store,
				async (input) => {
					const url = new URL(String(input));
					if (url.hostname === "oauth2.googleapis.com")
						return json({ access_token: "fixture" });
					if (url.hostname === "www.googleapis.com")
						return json({ id: "document-id", name: "Fixture" });
					if (mode === "huge-doc")
						return json({
							documentId: "document-id",
							title: "Fixture",
							body: {
								content: [
									{
										paragraph: {
											elements: [
												{ textRun: { content: "x".repeat(200001) } },
											],
										},
									},
								],
							},
						});
					if (!url.pathname.includes("/values/"))
						return json({
							sheets: Array.from(
								{ length: mode === "many-tabs" ? 101 : 1 },
								(_, index) => ({ properties: { title: `Tab ${index}` } }),
							),
						});
					return json({ range: "'Tab 0'!A:ZZ" });
				},
				mode === "huge-doc" ? {} : { source_type: "SHEET", sheet_range: "A:ZZ" },
			),
		);
		assert.equal(result.complete, mode === "empty-tab");
		if (mode !== "empty-tab") assert.equal(result.health.status, "MALFORMED_RESPONSE");
	}
});

test("HOME Doc text preserves hyperlink destinations and keeps tabs with identical indexes separate", async () => {
	const store = await grantStore();
	const result = await collectHomeGoogle(
		baseInput(store, async (input) => {
			const url = new URL(String(input));
			if (url.hostname === "oauth2.googleapis.com") return json({ access_token: "fixture" });
			if (url.hostname === "www.googleapis.com")
				return json({ id: "document-id", name: "Fixture" });
			return json({
				documentId: "document-id",
				title: "Fixture",
				tabs: ["First", "Second"].map((label) => ({
					documentTab: {
						body: {
							content: [
								{
									startIndex: 1,
									paragraph: {
										elements: [
											{
												textRun: {
													content: label + " Notes",
													textStyle: {
														link: {
															url: `https://example.test/${label}`,
														},
													},
												},
											},
										],
									},
								},
								{
									startIndex: 10,
									table: {
										tableRows: [
											["Date", "Task"],
											["9/1", label + " task"],
										].map((cells) => ({
											tableCells: cells.map((content) => ({
												content: [
													{
														paragraph: {
															elements: [{ textRun: { content } }],
														},
													},
												],
											})),
										})),
									},
								},
							],
						},
					},
				})),
			});
		}),
	);
	assert.equal(result.complete, true);
	const document = result.items.find((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS").content
		.text;
	for (const label of ["First", "Second"]) {
		assert.ok(document.includes(`https://example.test/${label}`));
		assert.ok(document.includes(label + " task"));
	}
	assert.equal(result.items.filter((item) => item.content.date).length, 2);
	assert.equal(new Set(result.items.map((item) => item.item_id)).size, result.items.length);
});
