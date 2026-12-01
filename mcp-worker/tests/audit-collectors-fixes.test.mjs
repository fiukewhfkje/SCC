import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
	classifyGoogleStructure,
	parseStructuralDate,
} from "../src/collectors/google-structure.ts";
import {
	collectSchoolGoogleBridge,
	parseSchoolBridgePayload,
	probeSchoolBridgeAuthentication,
} from "../src/collectors/school-google-bridge.ts";
import { collectSchoology } from "../src/collectors/schoology.ts";
import {
	selectInitialGoogleSource,
	sourceDateRange,
} from "../src/collectors/schoology-google-discovery.ts";
import { compareCollectorItems } from "../src/collectors/result.ts";
import { parseBlackboardIcs } from "../src/lms.ts";
import { collectHomeGoogle } from "../src/collectors/home-google.ts";
import { encryptCredential, decryptCredential } from "../src/collectors/credentials.ts";

const NOW = "2026-09-12T12:00:00Z";
const bridge = {
	bridge_url: "https://script.google.com/macros/s/bridge/exec",
	bridge_secret: "fixture-secret",
	target: { source_id: "google", section_id: "section", file_id: "document", source_type: "DOC" },
	observed_at: NOW,
};

test("bridge follows Google GET redirects without resending the secret and hashes bounded diagnostic bytes", async () => {
	const payload = new Uint8Array([0xef, 0xbb, 0xbf, 0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e]);
	const calls = [];
	const result = await collectSchoolGoogleBridge({
		...bridge,
		fetch_impl: async (url, init) => {
			calls.push(init);
			assert.equal(init.redirect, "manual");
			if (calls.length === 1) {
				assert.match(init.body, /fixture-secret/);
				return Response.redirect(
					"https://script.googleusercontent.com/macros/echo?id=fixture",
					302,
				);
			}
			assert.equal(new URL(url).hostname, "script.googleusercontent.com");
			assert.equal(init.method, "GET");
			assert.equal(init.body, undefined);
			assert.equal(init.signal, calls[0].signal);
			return new Response(payload, { status: 503, headers: { "Retry-After": "42" } });
		},
	});
	assert.equal(calls.length, 2);
	assert.equal(result.health.retry_after_seconds, 42);
	assert.equal(
		result.provider_metadata.structural_diagnostic.response_body_bytes,
		payload.length,
	);
	assert.equal(
		result.provider_metadata.structural_diagnostic.response_body_sha256,
		createHash("sha256").update(payload).digest("hex"),
	);

	for (const [status, location] of [
		[307, "https://script.googleusercontent.com/"],
		[302, "https://other.example/"],
	]) {
		let requests = 0;
		const probe = await probeSchoolBridgeAuthentication({
			...bridge,
			fetch_impl: async () => {
				requests += 1;
				return Response.redirect(location, status);
			},
		});
		assert.equal(probe.ok, false);
		assert.equal(requests, 1);
	}
});

test("bridge cancels an oversized body and aborts a stalled body at the request deadline", async (t) => {
	let canceled = false;
	const oversized = await collectSchoolGoogleBridge({
		...bridge,
		fetch_impl: async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new Uint8Array(2_000_001));
					},
					cancel() {
						canceled = true;
					},
				}),
			),
	});
	assert.equal(canceled, true);
	assert.equal(oversized.health.errors[0].code, "bridge_response_too_large");
	assert.equal(oversized.provider_metadata.structural_diagnostic.response_body_sha256, null);

	t.mock.timers.enable({ apis: ["setTimeout"] });
	let signal;
	const stalled = probeSchoolBridgeAuthentication({
		...bridge,
		fetch_impl: async (_, init) => {
			signal = init.signal;
			return new Response(new ReadableStream({}));
		},
	});
	await Promise.resolve();
	t.mock.timers.tick(30_000);
	assert.equal((await stalled).ok, false);
	assert.equal(signal.aborted, true);
});

test("HOME token redirects stop at the token endpoint and Sheets validates quoted tab names", async () => {
	const key = Buffer.alloc(32).toString("base64url");
	const ciphertext = await encryptCredential("refresh", key);
	await assert.rejects(
		decryptCredential(ciphertext + ".extra", key),
		/invalid_encrypted_payload/,
	);
	const input = {
		client_id: "client",
		client_secret: "secret",
		token_encryption_key: key,
		grant_store: { loadHomeGrant: async () => ({ encrypted_refresh_token: ciphertext }) },
		target: { ...bridge.target, source_type: "SHEET", sheet_range: "'Tab!1'!A1:Z" },
		observed_at: NOW,
	};
	let calls = 0;
	const rejected = await collectHomeGoogle({
		...input,
		fetch_impl: async (_, init) => {
			calls += 1;
			assert.equal(init.redirect, "manual");
			return Response.redirect("https://other.example/token", 307);
		},
	});
	assert.equal(rejected.complete, false);
	assert.equal(calls, 1);

	for (const [range, complete] of [
		["'Tab!1'!A1:C3", true],
		["'Tab!2'!A1:C3", false],
	]) {
		const result = await collectHomeGoogle({
			...input,
			fetch_impl: async (url) => {
				const target = new URL(url);
				if (target.hostname === "oauth2.googleapis.com")
					return Response.json({ access_token: "access" });
				if (target.pathname.startsWith("/drive/"))
					return Response.json({ id: "document", name: "Calendar" });
				if (!target.pathname.includes("/values/"))
					return Response.json({ sheets: [{ properties: { title: "Tab!1" } }] });
				assert.ok(decodeURIComponent(target.pathname).endsWith("/'Tab!1'!A1:Z"));
				return Response.json({ range, values: [["9/12", "Read chapter"]] });
			},
		});
		assert.equal(result.complete, complete);
	}
});

test("Schoology retains the longest retry delay on partial collection and rejects incomplete collections", async () => {
	const base = {
		source_id: "schoology",
		scope_id: "school",
		consumer_key: "key",
		consumer_secret: "secret",
		events_from: "2026-09-01",
		events_to: "2026-09-30",
		observed_at: NOW,
	};
	const result = await collectSchoology({
		...base,
		fetch_impl: async (input) => {
			const path = new URL(input).pathname;
			if (path.endsWith("/me")) return Response.json({ id: 1 });
			if (path.endsWith("/sections"))
				return Response.json({ section: [{ id: 1 }, { id: 2 }, { id: 3 }] });
			if (path.includes("/1/grade_items"))
				return new Response("<html>", { status: 429, headers: { "Retry-After": "12" } });
			if (path.includes("/2/grade_items"))
				return new Response("<html>", { status: 503, headers: { "Retry-After": "57" } });
			if (path.includes("/3/grade_items"))
				return Response.json({ total: 1, unexpected: [{ id: 1 }] });
			return Response.json({ event: [{ id: 1, start: NOW }] });
		},
	});
	assert.equal(result.complete, false);
	assert.equal(result.health.retry_after_seconds, 57);
	assert.deepEqual(
		result.health.errors.map(({ code }) => code),
		["malformed_response", "malformed_response", "malformed_collection", "malformed_event"],
	);

	const mixed = await collectSchoology({
		...base,
		fetch_impl: async (input) => {
			const path = new URL(input).pathname;
			if (path.endsWith("/me")) return Response.json({ id: 1 });
			if (path.endsWith("/sections")) return Response.json({ section: [{ id: "1" }] });
			if (path.includes("/1/grade_items"))
				return Response.json({
					total: 3,
					assignment: [
						{ id: "1", title: "Read", due: "TBD" },
						{ id: "2", title: "Lab", due: "0000-00-00 00:00:00" },
					],
					discussion: [{ id: "9" }],
				});
			return Response.json({ event: [] });
		},
	});
	assert.equal(mixed.complete, true);
	assert.deepEqual(
		mixed.items
			.filter((item) => item.kind === "SCHOOLOGY_ASSIGNMENT")
			.map((item) => item.content.title)
			.sort(),
		["Lab", "Read"],
	);
});

test("ICS ignores alarm fields, allows VTODO alarms and BOM, and rejects displaced calendar boundaries", () => {
	const data = [
		"\uFEFFBEGIN:VCALENDAR",
		"BEGIN:VTODO",
		"UID:todo1",
		"DTSTART:20260912T120000Z",
		"BEGIN:VALARM",
		"SUMMARY:Todo alert",
		"END:VALARM",
		"END:VTODO",
		"BEGIN:VEVENT",
		"UID:event1",
		"DTSTART:20260912T120000Z",
		"SUMMARY:Read https://example.test/?token=fixture",
		"BEGIN:VALARM",
		"SUMMARY:Alert",
		"END:VALARM",
		"END:VEVENT",
		"END:VCALENDAR",
	];
	assert.equal(parseBlackboardIcs(data.join("\n")).events[0].title, "Read [URL redacted]");
	assert.throws(() => parseBlackboardIcs(data.slice().reverse().join("\n")), /envelope/);
	assert.throws(
		() => parseBlackboardIcs(data.filter((line) => line !== "END:VALARM").join("\n")),
		/envelope/,
	);
});

test("bridge accepts multibyte UTF-8 payloads within 2M UTF-16 chars", async () => {
	const multibytePayload = JSON.stringify({
		ok: true,
		contract_version: 1,
		items: Array.from({ length: 16 }, (_, index) => ({
			item_id: `sheet:${index}`,
			kind: "GOOGLE_SHEET_ROW",
			content: { cells: ["漢".repeat(45_000)] },
			provider_metadata: { sheet_name: `Tab${index}`, row_index: 0 },
		})),
	});
	assert.ok(Buffer.byteLength(multibytePayload, "utf8") > 2_000_000);
	assert.ok(multibytePayload.length < 2_000_000);
	const accepted = await collectSchoolGoogleBridge({
		...bridge,
		fetch_impl: async () => new Response(multibytePayload),
	});
	assert.equal(accepted.complete, true);
});

test("date parsing rejects explicit invalid years and date ranges while retaining compact calendar content", () => {
	for (const value of ["09/12/1999", "09/12/20268", "September 12 1999"])
		assert.equal(parseStructuralDate(value, NOW), null);
	assert.equal(parseStructuralDate("09/12/26", NOW), "2026-09-12");
	assert.equal(parseStructuralDate("9/14-9/18", NOW), "2026-09-14");
	assert.equal(parseStructuralDate("9/14-10/2", NOW), "2026-09-14");
	assert.equal(parseStructuralDate("9/14-18", NOW), "2026-09-14");
	assert.equal(sourceDateRange("Weekly agenda 9/12-9/00", new Date(NOW)), null);
	assert.equal(sourceDateRange("Weekly agenda 10/12-9/12", new Date(NOW)), null);
	assert.deepEqual(sourceDateRange("Semester 1 9/1-1/20", new Date(NOW)), {
		start: "2026-09-01",
		end: "2027-01-20",
	});
	assert.equal(
		selectInitialGoogleSource(
			[
				{
					fileId: "fixture",
					sourceType: "DOC",
					title: "Calendar 9/12–9/00",
					path: "",
					order: 0,
				},
			],
			new Date(NOW),
		),
		null,
	);
	assert.equal(
		selectInitialGoogleSource(
			[
				{
					fileId: "agenda-2526",
					sourceType: "DOC",
					title: "25/26 Weekly Agenda",
					path: "",
					order: 0,
				},
			],
			new Date(NOW),
		)?.fileId,
		"agenda-2526",
	);
	const weeklyTable = classifyGoogleStructure(
		[
			{ tableId: "w", rowIndex: 0, cells: ["Date", "Work"] },
			{ tableId: "w", rowIndex: 1, cells: ["9/14-9/18", "Read pages 10–15"] },
		],
		"weekly",
		NOW,
	);
	assert.equal(weeklyTable.layout, "ROW_PER_DATE_TABLE");
	assert.equal(
		weeklyTable.items.find((item) => item.content.date === "2026-09-14")?.content.text,
		"9/18 | Read pages 10–15",
	);
	const items = classifyGoogleStructure(
		[
			{ tableId: "1", rowIndex: 0, cells: ["September 2026"] },
			{ tableId: "1", rowIndex: 1, cells: ["Monday", "Tuesday", "Wednesday"] },
			{ tableId: "1", rowIndex: 2, cells: ["7-Read", "8–Review", "9—Practice"] },
		],
		"fixture",
		NOW,
	).items;
	assert.deepEqual(
		items.filter((item) => item.content.date).map((item) => item.content.text),
		["Read", "Review", "Practice"],
	);

	const item = (item_id, source_order) => ({ item_id, source_order, content: {} });
	assert.deepEqual(
		[item("a"), item("b", [2]), item("c", [1])]
			.sort(compareCollectorItems)
			.map((i) => i.item_id),
		["c", "b", "a"],
	);
});

test("SCHOOL bridge rejects non-text blocks and preserves tab metadata in dated and literal evidence", async () => {
	const block = {
		item_id: "block",
		kind: "GOOGLE_DOC_BLOCK",
		content: { text: "9/12 Read chapter" },
		provider_metadata: { tab_index: 2, tab_title: "Fall", tab_id: "fall" },
	};
	const payload = { ok: true, contract_version: 1, items: [block] };
	const parsed = await parseSchoolBridgePayload(payload, bridge);
	assert.equal(parsed.items.find((item) => item.content.date).provider_metadata.tab_id, "fall");
	assert.match(
		parsed.items.find((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS").content.text,
		/Observed tab "Fall"/,
	);
	const rejected = await parseSchoolBridgePayload(
		{ ...payload, items: [{ ...block, content: { text: 12 } }] },
		bridge,
	);
	assert.equal(rejected.complete, false);
});
