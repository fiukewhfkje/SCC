import assert from "node:assert/strict";
import test from "node:test";

import { routineSchoologyEventWindow } from "../src/index.ts";
import {
	classifyGoogleStructure,
	parseStructuralDate,
} from "../src/collectors/google-structure.ts";
import {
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
	assert.deepEqual(parsed.items.map((item) => item.content.date).sort(), [
		"2026-08-31",
		"2026-09-01",
	]);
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
