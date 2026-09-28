import assert from "node:assert/strict";
import test from "node:test";

import { classifyGoogleStructure } from "../src/collectors/google-structure.ts";
import { parseSourceStructureJson, serializeSourceStructure } from "../src/source-structure.ts";

const OBSERVED_AT = "2026-08-31T12:00:00.000Z";

function rows(tableId, values) {
	return values.map((cells, rowIndex) => ({ cells, rowIndex, tableId }));
}

test("four-column Doc rows retain literal headers without changing canonical text", () => {
	const parsed = classifyGoogleStructure(
		rows("doc-table", [
			["Day", "Date", "Lesson & Activities", "Exit Ticket/Homework"],
			["Monday", "8/31", "Arrays review", "Problems 1–10"],
			["Tuesday", "9/1", "Linked lists"],
		]),
		"doc-id",
		OBSERVED_AT,
	);
	assert.equal(parsed.layout, "ROW_PER_DATE_TABLE");
	assert.equal(parsed.items[0].content.text, "Monday | Arrays review | Problems 1–10");
	assert.deepEqual(parsed.items[0].content.structure, {
		kind: "TABLE_ROW",
		cells: [
			{ index: 0, header: "Day", text: "Monday" },
			{ index: 1, header: "Lesson & Activities", text: "Arrays review" },
			{ index: 2, header: "Exit Ticket/Homework", text: "Problems 1–10" },
		],
	});
	assert.equal(parsed.items[1].content.text, "Tuesday | Linked lists");
	assert.deepEqual(parsed.items[1].content.structure, {
		kind: "TABLE_ROW",
		cells: [
			{ index: 0, header: "Day", text: "Tuesday" },
			{ index: 1, header: "Lesson & Activities", text: "Linked lists" },
			{ index: 2, header: "Exit Ticket/Homework", text: "" },
		],
	});
});

test("two-column Doc rows retain their literal content-column header", () => {
	const parsed = classifyGoogleStructure(
		rows("doc-table", [
			["Date", "What we are doing..."],
			["9/1", "Limits graphically"],
		]),
		"doc-id",
		OBSERVED_AT,
	);
	assert.equal(parsed.items[0].content.text, "Limits graphically");
	assert.deepEqual(parsed.items[0].content.structure, {
		kind: "TABLE_ROW",
		cells: [{ index: 0, header: "What we are doing...", text: "Limits graphically" }],
	});
});

test("headerless tables preserve cell boundaries without inventing headers", () => {
	const parsed = classifyGoogleStructure(
		rows("headerless", [
			["8/31", "Warmup", "Practice"],
			["9/1", "Lab", "Writeup"],
		]),
		"doc-id",
		OBSERVED_AT,
	);
	assert.equal(parsed.items[0].content.text, "Warmup | Practice");
	assert.deepEqual(parsed.items[0].content.structure, {
		kind: "TABLE_ROW",
		cells: [
			{ index: 0, text: "Warmup" },
			{ index: 1, text: "Practice" },
		],
	});
});

test("calendar grids preserve literal text and never fabricate headers", () => {
	const parsed = classifyGoogleStructure(
		rows("1", [
			["Monday", "Tuesday", "Wednesday"],
			["24", "25", "26"],
			["HW: Genetics", "7", "Lab prep"],
		]),
		"doc-id",
		OBSERVED_AT,
		[{ text: "August 2026", anchor: "August 2026", blockIndex: 0 }],
	);
	assert.equal(parsed.layout, "PAIRED_ROW_CALENDAR_GRID");
	assert.deepEqual(
		parsed.items.filter((item) => item.content.date).map((item) => item.content.text),
		["HW: Genetics", "7", "Lab prep"],
	);
	for (const item of parsed.items.filter((item) => item.content.date))
		assert.deepEqual(item.content.structure, { kind: "CALENDAR_CELL" });
});

test("structure serialization is stable across incidental object key order", () => {
	const left = {
		kind: "TABLE_ROW",
		cells: [{ index: 0, header: "Classwork", text: "HW We Get" }],
	};
	const right = {
		cells: [{ text: "HW We Get", header: "Classwork", index: 0 }],
		kind: "TABLE_ROW",
	};
	assert.equal(serializeSourceStructure(left), serializeSourceStructure(right));
	assert.equal(parseSourceStructureJson("not-json").valid, false);
	assert.equal(parseSourceStructureJson('{"kind":"TABLE_ROW","cells":[]}').valid, true);
});

test("fixed-seed sparse structures round-trip with stable ordering and fingerprints", () => {
	let state = 0x5cc11e;
	const next = () => {
		state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
		return state;
	};
	for (let caseIndex = 0; caseIndex < 64; caseIndex += 1) {
		const cellCount = 1 + (next() % 8);
		const cells = Array.from({ length: cellCount }, (_, index) => {
			const text = next() % 3 === 0 ? "" : ` value ${next() % 17} `;
			return next() % 2 === 0
				? { index, text, header: `Column ${next() % 5}` }
				: { text, index };
		});
		const structure = { kind: "TABLE_ROW", cells };
		const serialized = serializeSourceStructure(structure);
		const parsed = parseSourceStructureJson(serialized);
		assert.equal(parsed.valid, true);
		assert.equal(serializeSourceStructure(parsed.structure), serialized);
		assert.equal(
			serializeSourceStructure({
				cells: cells.map((cell) => ({ ...cell })),
				kind: "TABLE_ROW",
			}),
			serialized,
		);
	}
});
