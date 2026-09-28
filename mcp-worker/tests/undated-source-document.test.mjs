import assert from "node:assert/strict";
import test from "node:test";

import { classifyGoogleStructure } from "../src/collectors/google-structure.ts";
import { parseSchoolBridgePayload } from "../src/collectors/school-google-bridge.ts";
import {
	parseSourceDocumentStructureJson,
	serializeSourceDocumentStructure,
} from "../src/source-structure.ts";

const OBSERVED_AT = "2026-08-31T12:00:00.000Z";
const FILE_ID = "fixture-document";

function table(tableId, start, values) {
	return values.map((cells, rowIndex) => ({
		cells,
		rowIndex,
		tableId,
		sourceOrder: [start, rowIndex],
	}));
}

function block(text, blockIndex) {
	return { text, anchor: text, blockIndex, sourceOrder: [blockIndex] };
}

function sourceItem(parsed) {
	return parsed.items.find((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS");
}

test("undated paragraphs before and after a dated table survive in source order", () => {
	const parsed = classifyGoogleStructure(
		table("20", 20, [
			["Date", "Classwork", "Homework"],
			["9/1", "Notes", "Problems 1–10"],
		]),
		FILE_ID,
		OBSERVED_AT,
		[
			block("GENERAL INSTRUCTIONS", 1),
			block("Bring your calculator every day.", 5),
			block("Homework is due before the next class.", 10),
			block("Extra note after the table.", 40),
		],
	);
	assert.equal(parsed.layout, "ROW_PER_DATE_TABLE");
	assert.equal(parsed.items.filter((item) => item.content.date).length, 1);
	assert.deepEqual(sourceItem(parsed)?.content, {
		text: [
			"GENERAL INSTRUCTIONS",
			"Bring your calculator every day.",
			"Homework is due before the next class.",
			'Observed table 20 (cells are in source order; blank dates are not inferred):\nRow 1: ["Date","Classwork","Homework"]\nRow 2: ["9/1","Notes","Problems 1–10"] [parsed date: 2026-09-01]',
			"Extra note after the table.",
		].join("\n"),
		structure: {
			kind: "PARAGRAPHS",
			paragraphs: [
				{ index: 0, text: "GENERAL INSTRUCTIONS" },
				{ index: 1, text: "Bring your calculator every day." },
				{ index: 2, text: "Homework is due before the next class." },
				{
					index: 3,
					text: 'Observed table 20 (cells are in source order; blank dates are not inferred):\nRow 1: ["Date","Classwork","Homework"]\nRow 2: ["9/1","Notes","Problems 1–10"] [parsed date: 2026-09-01]',
				},
				{ index: 4, text: "Extra note after the table." },
			],
		},
	});
});

test("empty prose is ignored and explicit dated paragraphs retain literal source evidence", () => {
	const parsed = classifyGoogleStructure([], FILE_ID, OBSERVED_AT, [
		block("  \n ", 1),
		block("9/1 — Explicitly dated paragraph", 2),
		block("No date carries from the previous paragraph.", 3),
	]);
	assert.equal(parsed.layout, "EXPLICIT_DATED_BLOCKS");
	assert.deepEqual(
		parsed.items.map((item) => [item.kind, item.content.date ?? null, item.content.text]),
		[
			["GOOGLE_STRUCTURED_DATE_UNIT", "2026-09-01", "Explicitly dated paragraph"],
			[
				"GOOGLE_SOURCE_PARAGRAPHS",
				null,
				"9/1 — Explicitly dated paragraph\nNo date carries from the previous paragraph.",
			],
		],
	);
});

test("paragraph-only Docs are represented truthfully without a fabricated date", () => {
	const parsed = classifyGoogleStructure([], FILE_ID, OBSERVED_AT, [
		block("Bring a calculator.", 1),
		block("Read all directions.", 2),
	]);
	assert.equal(parsed.layout, "SOURCE_PARAGRAPHS");
	assert.equal(parsed.items.length, 1);
	assert.equal(parsed.items[0].content.date, undefined);
	assert.equal(parsed.items[0].provider_metadata.context_scope, "SOURCE");
});

test("table-only Docs retain the existing dated item shape", () => {
	const parsed = classifyGoogleStructure(
		table("10", 10, [
			["Date", "Task"],
			["9/1", "Table task"],
		]),
		FILE_ID,
		OBSERVED_AT,
	);
	assert.equal(parsed.items.length, 2);
	const dated = parsed.items.find((item) => item.content.date);
	assert.equal(dated.kind, "GOOGLE_STRUCTURED_DATE_UNIT");
	assert.equal(dated.content.text, "Table task");
	assert.equal(dated.content.structure.kind, "TABLE_ROW");
	assert.match(sourceItem(parsed).content.text, /Table task/);
});

test("calendar anchor headings and literal cells survive alongside unrelated prose", () => {
	const parsed = classifyGoogleStructure(
		table("20", 20, [
			["Monday", "Tuesday", "Wednesday"],
			["24", "25", "26"],
			["Draft outline", "Workshop", "Submit outline"],
		]),
		FILE_ID,
		OBSERVED_AT,
		[block("Read the calendar carefully.", 1), block("August 2026", 10)],
	);
	assert.equal(parsed.layout, "PAIRED_ROW_CALENDAR_GRID");
	assert.deepEqual(
		parsed.items.filter((item) => item.content.date).map((item) => item.content.text),
		["Draft outline", "Workshop", "Submit outline"],
	);
	assert.match(
		sourceItem(parsed)?.content.text,
		/^Read the calendar carefully.\nAugust 2026\nObserved table/,
	);
	assert.match(sourceItem(parsed)?.content.text, /Submit outline/);
});

test("multiple tables and unsupported table siblings cannot destroy independent prose", () => {
	const rows = [
		...table("10", 10, [
			["Date", "First"],
			["9/1", "First table"],
		]),
		...table("30", 30, [["Topic", "Unsupported undated table"]]),
		...table("50", 50, [
			["Date", "Second"],
			["9/2", "Second table"],
		]),
	];
	const parsed = classifyGoogleStructure(rows, FILE_ID, OBSERVED_AT, [
		block("Before tables", 1),
		block("Between tables", 20),
		block("After tables", 60),
	]);
	assert.deepEqual(
		parsed.items.filter((item) => item.content.date).map((item) => item.content.text),
		["First table", "Second table"],
	);
	assert.match(
		sourceItem(parsed)?.content.text,
		/^Before tables[\s\S]*Between tables[\s\S]*Unsupported undated table[\s\S]*After tables$/,
	);
});

test("SCHOOL bridge preserves undated prose and dated rows through the shared classifier", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{
					item_id: "before",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "Bring your calculator every day." },
					source_order: [1],
					provider_metadata: {
						anchor: "Bring your calculator every day.",
						block_index: 1,
					},
				},
				{
					item_id: "header",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["Date", "Task"] },
					source_order: [10, 0],
					provider_metadata: { table_id: "table-1", row_index: 0 },
				},
				{
					item_id: "row",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["9/1", "Table task"] },
					source_order: [10, 1],
					provider_metadata: { table_id: "table-1", row_index: 1 },
				},
				{
					item_id: "after",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "Extra note after the table." },
					source_order: [20],
					provider_metadata: { anchor: "Extra note after the table.", block_index: 20 },
				},
			],
			provider_metadata: { title: "Teacher plan" },
		},
		{
			target: {
				source_id: "source:school:fixture",
				section_id: "section:fixture",
				file_id: FILE_ID,
				source_type: "DOC",
			},
			observed_at: OBSERVED_AT,
		},
	);
	assert.equal(result.complete, true);
	assert.deepEqual(
		result.items.map((item) => item.kind),
		["GOOGLE_SOURCE_PARAGRAPHS", "GOOGLE_STRUCTURED_DATE_UNIT"],
	);
	assert.equal(
		result.items[0].content.text,
		'Bring your calculator every day.\nObserved table table-1 (cells are in source order; blank dates are not inferred):\nRow 1: ["Date","Task"]\nRow 2: ["9/1","Table task"] [parsed date: 2026-09-01]\nExtra note after the table.',
	);
});

test("paragraph structure serialization is deterministic and rejects malformed topology", () => {
	const structure = {
		kind: "PARAGRAPHS",
		paragraphs: [
			{ text: "First", index: 0 },
			{ index: 1, text: "Second" },
		],
	};
	assert.equal(
		serializeSourceDocumentStructure(structure),
		'{"kind":"PARAGRAPHS","paragraphs":[{"index":0,"text":"First"},{"index":1,"text":"Second"}]}',
	);
	assert.equal(
		parseSourceDocumentStructureJson('{"kind":"PARAGRAPHS","paragraphs":[]}').valid,
		false,
	);
	assert.equal(
		parseSourceDocumentStructureJson(
			'{"kind":"PARAGRAPHS","paragraphs":[{"index":2,"text":"wrong"}]}',
		).valid,
		false,
	);
});
