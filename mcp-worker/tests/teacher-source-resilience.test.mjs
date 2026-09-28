/* eslint-disable no-underscore-dangle -- Names exported by the Apps Script runtime under test. */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import {
	classifyGoogleStructure,
	parseStructuralDate,
} from "../src/collectors/google-structure.ts";
import { parseSchoolBridgePayload } from "../src/collectors/school-google-bridge.ts";
import { collectFixture, OBSERVED } from "./fixtures/teacher-source/collect.ts";
const corpus = JSON.parse(
	readFileSync(new URL("./fixtures/teacher-source/screenshots.json", import.meta.url)),
);
const rows = (values, id = "10") =>
	values.map((cells, rowIndex) => ({
		cells,
		rowIndex,
		tableId: id,
		sourceOrder: [Number(id), rowIndex],
	}));
const parse = (values, blocks = []) =>
	classifyGoogleStructure(rows(values), "fixture", OBSERVED, blocks);
const dated = (p) => p.items.filter((i) => i.content.date);
const evidence = (p) => p.items.find((i) => i.kind === "GOOGLE_SOURCE_PARAGRAPHS").content.text;
for (const fixture of corpus.courses)
	test(`${fixture.name}: actual collector preserves every screenshot cell and expected date`, async () => {
		const result = await collectFixture(fixture);
		assert.equal(result.complete, true);
		assert.equal(result.health.status, "HEALTHY");
		assert.deepEqual(
			dated(result).map((i) => i.content.date),
			fixture.dates,
		);
		const literal = evidence(result);
		for (const row of fixture.rows)
			for (const cell of row)
				if (cell) assert.ok(literal.includes(JSON.stringify(cell)), cell);
		const dateColumn = fixture.name === "AP CSA" ? 1 : 0;
		const expectedTexts =
			fixture.name === "AP Biology"
				? [...fixture.rows[1], ...fixture.rows[3]]
				: fixture.rows
						.slice(1)
						.filter((row) => row[dateColumn])
						.map((row) =>
							row.filter((cell, index) => index !== dateColumn && cell).join(" | "),
						);
		assert.deepEqual(
			dated(result).map((entry) => entry.content.text),
			expectedTexts,
		);

		if (fixture.name === "AP Biology") {
			assert.match(
				dated(result).find((i) => i.content.date === "2026-09-29").content.text,
				/Unit 2 Cell Structure and Function Test/,
			);
			assert.match(
				dated(result).find((i) => i.content.date === "2026-10-01").content.text,
				/Intro to Enzymes Activity/,
			);
		}
	});
test("unknown tables and blank-date continuation rows are retained without invented dates", () => {
	const p = parse([
		["Topic", "Instructions"],
		["Lab", "Bring goggles"],
		["", "Submit reflection"],
	]);
	assert.equal(dated(p).length, 0);
	assert.match(evidence(p), /Bring goggles/);
	assert.match(evidence(p), /Submit reflection/);
	const q = parse([
		["Date", "Task"],
		["9/28", "Lab"],
		["", "Submit reflection"],
	]);
	assert.equal(dated(q).length, 1);
	assert.match(evidence(q), /Submit reflection/);
});
test("renamed headers, moved columns and minor dates use the same HOME Sheet parser", async () => {
	const result = await collectFixture({
		name: "Moved",
		type: "SHEET",
		provider: "HOME_GOOGLE",
		rows: [
			["Section", "Unit", "Note", "When", "Task"],
			["A", "1", "", "Sep. 28", "Exam"],
		],
	});
	assert.equal(result.complete, true);
	assert.equal(dated(result)[0].content.date, "2026-09-28");
	assert.match(dated(result)[0].content.text, /Exam/);
	for (const value of ["Due: 9/28", "September 28", "Mon, 9/28", "2026-09-28"])
		assert.equal(parseStructuralDate(value, OBSERVED), "2026-09-28");
});
test("date-cell instructions survive in dated text and literal evidence", () => {
	const p = parse([
		["Date", "Task"],
		["9/28 — Bring goggles", "Lab"],
	]);
	assert.equal(dated(p)[0].content.text, "Bring goggles | Lab");
	assert.match(evidence(p), /9\/28 — Bring goggles/);
});
test("calendar inline instructions never consume the next date row", () => {
	const p = parse(
		[
			["Monday", "Tuesday", "Wednesday"],
			["28 — Quiz", "29 — Lab", "30 — Reading"],
			["1", "2", "3"],
		],
		[{ text: "September 2026", anchor: "September 2026", blockIndex: 0, sourceOrder: [0] }],
	);
	assert.deepEqual(
		dated(p).map((i) => i.content.text),
		["Quiz", "Lab", "Reading"],
	);
	assert.match(evidence(p), /\["1","2","3"\]/);
});
test("calendar and normal date tables coexist; ambiguous unequal-width content stays literal", () => {
	const p = classifyGoogleStructure(
		[
			...rows([
				["Monday", "Tuesday", "Wednesday"],
				["28", "29", "30"],
				["Quiz", "Lab", "Reading"],
			]),
			...rows(
				[
					["Date", "Task"],
					["10/1", "EXAM"],
				],
				"20",
			),
		],
		"fixture",
		OBSERVED,
		[{ text: "September 2026", anchor: "September 2026", blockIndex: 0 }],
	);
	assert.equal(dated(p).length, 4);
	assert.equal(dated(p).at(-1).content.text, "EXAM");
	const q = parse(
		[["Monday", "Tuesday", "Wednesday"], ["28", "29", "30"], ["Merged instructions"]],
		[{ text: "September 2026", anchor: "September 2026", blockIndex: 0 }],
	);
	assert.equal(dated(q).length, 0);
	assert.match(evidence(q), /Merged instructions/);
});
test("bridge incomplete/truncated payload is never an authoritative success", async () => {
	for (const flags of [{ complete: false }, { truncated: true }]) {
		const p = await parseSchoolBridgePayload(
			{
				ok: true,
				contract_version: 1,
				...flags,
				items: [{ item_id: "row", kind: "ROW", content: { cells: ["9/28", "Lab"] } }],
			},
			{
				target: {
					source_id: "fixture",
					section_id: "fixture",
					file_id: "fixture",
					source_type: "DOC",
				},
				observed_at: OBSERVED,
			},
		);
		assert.equal(p.complete, false);
		assert.equal(p.health.status, "PARTIAL");
	}
});
test("Apps Script rejects oversized extraction and retains actual link destinations", () => {
	const context = vm.createContext({});
	vm.runInContext(
		readFileSync(new URL("../../SCC_Lite_Bridge.gs", import.meta.url), "utf8"),
		context,
	);
	const target = {
		source_id: "fixture",
		section_id: "fixture",
		file_id: "fixture",
		source_type: "DOC",
	};
	context.bridgeExtractSource_ = () => ({
		blocks: Array.from({ length: 2001 }, () => ({ text: "Read me" })),
	});
	assert.throws(() => context.bridgeCollectSource_(target), /incomplete extraction/);
	context.bridgeExtractSource_ = () => ({ blocks: [{ cells: Array(201).fill("text") }] });
	assert.throws(() => context.bridgeCollectSource_(target), /incomplete extraction/);
	assert.equal(
		context.bridgeLiteralText_({
			getText: () => "Notes",
			getTextAttributeIndices: () => [0],
			getLinkUrl: () => "https://example.test/notes",
		}),
		"Notes <https://example.test/notes>",
	);
});
