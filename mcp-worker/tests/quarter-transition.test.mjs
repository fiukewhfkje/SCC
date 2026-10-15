import assert from "node:assert/strict";
import test from "node:test";
import {
	collectFixture,
	csaDocument,
	physicsSheets,
	tab,
	table,
	paragraph,
	headers,
} from "./fixtures/quarter-transition.ts";

const dated = (result) => result.items.filter((item) => item.content.date);
const literal = (result) =>
	result.items
		.filter((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS")
		.map((item) => item.content.text)
		.join("\n");

test("Physics reads all four out-of-order quarter tabs and keeps academic-year dates across January", async () => {
	const { result, requests } = await collectFixture({ sheets: physicsSheets() });
	assert.equal(result.complete, true);
	assert.equal(result.provider_metadata.tab_count, 4);
	assert.equal(requests.length, 7); // token, Drive, workbook, one read per visible tab
	assert.deepEqual(
		dated(result)
			.map((item) => item.content.date)
			.sort(),
		[
			"2026-10-15",
			"2026-10-16",
			"2026-10-19",
			"2026-10-20",
			"2026-12-18",
			"2027-01-04",
			"2027-01-05",
			"2027-03-15",
			"2027-04-01",
		],
	);
	assert.match(literal(result), /Finish questions 1–10; bring calculations/);
	const january = await collectFixture({
		sheets: physicsSheets(),
		observed: "2027-01-05T17:00:00.000Z",
	});
	assert.equal(january.result.semantic_fingerprint, result.semantic_fingerprint);
	for (const item of dated(result)) assert.equal(item.content.due_at, undefined);
});

test("CSA preserves quarter tab provenance and distinct table identities with repeated Docs indexes", async () => {
	const { result, requests } = await collectFixture();
	assert.equal(result.complete, true);
	assert.equal(requests.length, 3);
	const q2 = dated(result).filter((item) => item.provider_metadata.tab_id === "t.q2");
	assert.equal(q2.length, 3);
	assert.equal(q2[0].provider_metadata.tab_title, "Quarter #2");
	assert.equal(q2[0].content.date, "2026-10-19");
	assert.match(q2[0].content.text, /No late submissions/);
	assert.equal(new Set(result.items.map((item) => item.item_id)).size, result.items.length);
	assert.equal(new Set(dated(result).map((item) => item.provider_metadata.table_id)).size, 2);
	assert.match(literal(result), /Quarter #1/);
	assert.match(literal(result), /Quarter #2/);
	assert.deepEqual(
		q2[0].content.structure.cells.map((cell) => cell.header),
		["Day", "Lesson & Activities", "Exit Ticket/Homework"],
	);
});

test("a new nested quarter tab is discovered; duplicate dates keep both instructions and source order", async () => {
	const document = csaDocument();
	document.tabs[1].childTabs = [
		tab("t.q3", "Quarter #3", [
			table([headers, ["M", "1/4", "New quarter lab", "No deadline specified"]]),
		]),
	];
	document.tabs[1].documentTab.body.content.push(
		table([headers, ["M", "10/19", "Another table, same date", "Bring notebook."]]),
	);
	const { result, requests } = await collectFixture({ document });
	assert.equal(result.complete, true);
	assert.equal(requests.length, 3);
	assert.deepEqual(
		dated(result)
			.filter((item) => item.content.date === "2026-10-19")
			.map((item) => item.content.text.includes("Another table")),
		[false, true],
	);
	assert.equal(
		dated(result).find((item) => item.content.date === "2027-01-04").provider_metadata.tab_id,
		"t.q3",
	);
	assert.match(literal(result), /Quarter #3/);
});

test("calendar month/year context cannot leak from a sibling or parent Docs tab", async () => {
	const document = csaDocument();
	const grid = (tasks) => table([["Monday", "Tuesday", "Wednesday"], ["1", "2", "3"], tasks]);
	document.tabs = [
		tab("old", "Quarter #1", [paragraph("October 2026"), grid(["Old A", "Old B", "Old C"])]),
		tab("new", "Quarter #2", [grid(["Undated A", "Undated B", "Undated C"])]),
	];
	document.tabs[1].childTabs = [
		tab("nested", "New tab", [grid(["Nested A", "Nested B", "Nested C"])]),
	];
	const { result } = await collectFixture({ document });
	assert.equal(result.complete, true);
	assert.equal(dated(result).length, 3);
	assert.ok(dated(result).every((item) => item.content.text.startsWith("Old")));
	assert.match(literal(result), /Undated A/);
	assert.match(literal(result), /Nested A/);
});

test("malformed Docs tabs fail the whole collection instead of accepting partial coverage", async () => {
	for (const bad of [
		null,
		{},
		{ documentTab: { body: {} } },
		{ ...tab("bad", "Bad", []), childTabs: {} },
	]) {
		const document = csaDocument();
		document.tabs.push(bad);
		const { result } = await collectFixture({ document });
		assert.equal(result.complete, false);
		assert.equal(result.disappeared, false);
		assert.equal(result.items.length, 0);
		assert.equal(result.health.status, "MALFORMED_RESPONSE");
	}
});

test("malformed Sheets tab metadata cannot silently omit a quarter", async () => {
	for (const bad of [null, {}, { properties: {} }]) {
		const { result } = await collectFixture({
			sheets: physicsSheets(),
			response: (url) =>
				url.pathname.includes("/values/")
					? {
							range: "'1st Quarter'!A1:D2",
							values: [
								["Date", "Task"],
								["10/15", "Old task"],
							],
						}
					: { sheets: [{ properties: { title: "1st Quarter" } }, bad] },
		});
		assert.equal(result.complete, false);
		assert.equal(result.items.length, 0);
		assert.equal(result.health.status, "MALFORMED_RESPONSE");
	}
});

test("an empty new tab is valid and a failed quarter read never yields a complete snapshot", async () => {
	const document = csaDocument();
	document.tabs.push(tab("empty", "Quarter #4", []));
	assert.equal((await collectFixture({ document })).result.complete, true);
	const { result } = await collectFixture({
		sheets: physicsSheets(),
		response: (url) => {
			if (!url.pathname.includes("/values/"))
				return {
					sheets: [
						{ properties: { title: "1st Quarter" } },
						{ properties: { title: "2nd Quarter" } },
					],
				};
			if (decodeURIComponent(url.pathname).includes("2nd Quarter"))
				return new Response('{"error":{"status":"UNAVAILABLE"}}', { status: 503 });
			return {
				range: "'1st Quarter'!A1:D2",
				values: [
					["Date", "Task"],
					["10/15", "Old task"],
				],
			};
		},
	});
	assert.equal(result.complete, false);
	assert.equal(result.items.length, 0);
	assert.equal(result.disappeared, false);
});
