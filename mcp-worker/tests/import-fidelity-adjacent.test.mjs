import assert from "node:assert/strict";
import test from "node:test";

import { routineSchoologyEventWindow } from "../src/index.ts";
import {
	classifyGoogleStructure,
	parseStructuralDate,
} from "../src/collectors/google-structure.ts";
import {
	discoverSchoologyGoogleSources,
	selectInitialGoogleSource,
	selectRotatingGoogleSource,
	sourceDateRange,
} from "../src/collectors/schoology-google-discovery.ts";
import { mechanicalWorkTitleKey } from "../src/work-identity.ts";

test("routine Schoology collection covers the full accepted school context horizon", () => {
	assert.deepEqual(routineSchoologyEventWindow(new Date("2026-08-30T16:00:00.000Z")), {
		from: "2026-08-23",
		to: "2026-10-31",
	});
});

test("structural dispatch retains explicit dated blocks beside a recognized date table", () => {
	const parsed = classifyGoogleStructure(
		[
			{ tableId: "t", rowIndex: 0, cells: ["Date", "Task"] },
			{ tableId: "t", rowIndex: 1, cells: ["9/1", "Table task"] },
		],
		"fixture-file",
		"2026-08-30T12:00:00.000Z",
		[{ blockIndex: 1, anchor: "8/31", text: "8/31 — Paragraph task" }],
	);
	assert.equal(parsed.layout, "ROW_PER_DATE_TABLE");
	assert.deepEqual(
		parsed.items
			.filter((item) => item.content.date)
			.map((item) => item.content.date)
			.sort(),
		["2026-08-31", "2026-09-01"],
	);
});

test("academic-year anchoring rolls January forward without altering explicit years", () => {
	assert.equal(parseStructuralDate("Monday, 1/11", "2026-08-30T12:00:00.000Z"), "2027-01-11");
	assert.equal(parseStructuralDate("1/11/2025", "2026-08-30T12:00:00.000Z"), "2025-01-11");
});

test("mechanical aliases are narrow and do not merge unrelated same-date work", () => {
	assert.equal(
		mechanicalWorkTitleKey("Chapter 2 LA #1 Evidence and Claims"),
		mechanicalWorkTitleKey("Ch 2 Lab Activity 1: Evidence and Claims"),
	);
	assert.notEqual(
		mechanicalWorkTitleKey("Chapter 2 Reflection"),
		mechanicalWorkTitleKey("Chapter 2 Lab Reflection"),
	);
});

test("weekly rotation rejects noncontiguous future periods", () => {
	const candidates = [
		{
			fileId: "fixture-old",
			sourceType: "DOC",
			title: "Week 2: 8/24-8/28",
			url: "https://docs.google.com/document/d/fixture-old/edit",
			path: "Weekly",
			order: 1,
		},
		{
			fileId: "fixture-far",
			sourceType: "DOC",
			title: "Week 5: 9/21-9/25",
			url: "https://docs.google.com/document/d/fixture-far/edit",
			path: "Weekly",
			order: 2,
		},
	];
	assert.equal(
		sourceDateRange(candidates[0].title, new Date("2026-08-30T16:00:00.000Z"))?.end,
		"2026-08-28",
	);
	assert.equal(
		selectRotatingGoogleSource(candidates, "fixture-old", new Date("2026-08-30T16:00:00.000Z"))
			?.fileId,
		"fixture-old",
	);
});

test("Schoology discovery follows bounded folder recursion and collection pagination", async () => {
	const requested = [];
	const fetch_impl = async (input) => {
		const url = new URL(String(input));
		requested.push(`${url.pathname}${url.search}`);
		let body;
		if (url.pathname.endsWith("/folder/0")) {
			body = {
				"folder-item": [
					{
						id: "folder-weekly",
						type: "folder",
						title: "Weekly schedules",
						location: "/v1/courses/fixture-section/folder/folder-weekly",
					},
				],
			};
		} else if (url.pathname.endsWith("/folder/folder-weekly")) {
			body = {
				"folder-item": [
					{
						id: "nested-source",
						type: "link",
						title: "Week 2: 8/24-8/28",
						url: "https://docs.google.com/document/d/nested-source-file/edit",
					},
				],
			};
		} else if (url.pathname.endsWith("/documents")) {
			body = { document: [] };
		} else if (url.pathname.endsWith("/pages") && !url.searchParams.has("start")) {
			body = {
				page: [],
				links: { next: "/v1/sections/fixture-section/pages?start=1" },
			};
		} else if (url.pathname.endsWith("/pages") && url.searchParams.get("start") === "1") {
			body = {
				page: {
					id: "paged-source",
					title: "Week 3: 8/31-9/4",
					body: "https://docs.google.com/spreadsheets/d/paged-source-file/edit",
				},
			};
		} else {
			throw new Error(`Unexpected Schoology request: ${url}`);
		}
		return new Response(JSON.stringify(body), {
			status: 200,
			headers: { "content-type": "application/json" },
		});
	};

	const candidates = await discoverSchoologyGoogleSources({
		sectionId: "fixture-section",
		credentials: {
			consumer_key: "fixture-key",
			consumer_secret: "fixture-secret",
			base_url: "https://api.schoology.com",
		},
		fetch_impl,
	});

	assert.deepEqual(candidates.map((candidate) => candidate.fileId).sort(), [
		"nested-source-file",
		"paged-source-file",
	]);
	assert.ok(
		candidates
			.find((candidate) => candidate.fileId === "nested-source-file")
			?.path.includes("Weekly schedules"),
	);
	assert.ok(requested.some((path) => path.includes("/folder/folder-weekly")));
	assert.ok(requested.some((path) => path.includes("/pages?start=1")));
});

test("weekly discovery respects explicit years through winter break", () => {
	const now = new Date("2027-01-04T12:00:00Z");
	const breakWeek = { start: "2026-12-28", end: "2027-01-01" };
	for (const title of [
		"12/28/26–1/1/27",
		"12/28–1/1/2027",
		"12/28/2026 through 1/1",
		"12/28–1/1",
	])
		assert.deepEqual(sourceDateRange(title, now), breakWeek, title);
	for (const title of ["12/28/26–1/1/26", "1/4/2027–1/8/2026", "1/4–1/8/20277", "2/29/27–3/1/27"])
		assert.equal(sourceDateRange(title, now), null, title);
	const old = { fileId: "old", title: "Weekly calendar 1/4–1/8/2026", path: "", order: 0 };
	const current = { fileId: "current", title: "Week 1/4/2027–1/8/2027", path: "", order: 1 };
	assert.equal(selectRotatingGoogleSource([old, current], old.fileId, now), current);
	assert.equal(selectInitialGoogleSource([old], now), null);
	assert.equal(sourceDateRange("1/4 - 1/8/2026", now)?.end, "2026-01-08");
});

test("discovery rejects a partial candidate list when a folder row is malformed", async () => {
	await assert.rejects(
		discoverSchoologyGoogleSources({
			sectionId: "fixture-section",
			credentials: { consumer_key: "fixture-key", consumer_secret: "fixture-secret" },
			fetch_impl: async () =>
				Response.json({
					"folder-item": [
						{ url: "https://docs.google.com/document/d/fixture/edit" },
						null,
					],
				}),
		}),
		{ code: "malformed_collection" },
	);
});
