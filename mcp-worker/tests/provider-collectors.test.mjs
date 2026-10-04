import { jsonResponse as json } from "./helpers/http.mjs";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
	buildSchoolBridgeRequest,
	buildSchoologyAuthorizationHeader,
	collectBlackboardIcs,
	collectSchoolGoogleBridge,
	collectSchoology,
	parseSchoolBridgePayload,
	schoologyGet,
} from "../src/collectors/index.ts";

const OBSERVED_AT = "2026-08-29T12:00:00.000Z";
const fixtureUrl = new URL("./fixtures/blackboard-collector.ics", import.meta.url);

function oauthDecode(header) {
	return Object.fromEntries(
		header
			.replace(/^OAuth /, "")
			.split(/,\s*/)
			.map((pair) => {
				const match = /^([^=]+)="(.*)"$/.exec(pair);
				return [match[1], decodeURIComponent(match[2])];
			}),
	);
}

function oauthEncode(value) {
	return encodeURIComponent(value).replace(
		/[!'()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

test("Schoology builds the canonical HMAC-SHA1 signature", async () => {
	const url = new URL("https://api.schoology.test/v1/users/me?limit=25&start=0");
	const header = await buildSchoologyAuthorizationHeader(
		url,
		{ consumer_key: "key", consumer_secret: "secret" },
		{ nonce: "fixed-nonce", timestamp: 1_788_000_000 },
	);
	const values = oauthDecode(header);
	assert.equal(values.oauth_signature_method, "HMAC-SHA1");
	assert.equal(values.oauth_nonce, "fixed-nonce");
	const oauth = Object.fromEntries(
		Object.entries(values).filter(
			([key]) => key.startsWith("oauth_") && key !== "oauth_signature",
		),
	);
	const pairs = [...url.searchParams.entries(), ...Object.entries(oauth)]
		.map(([key, value]) => [oauthEncode(key), oauthEncode(value)])
		.sort(([leftKey, leftValue], [rightKey, rightValue]) =>
			leftKey === rightKey
				? leftValue.localeCompare(rightValue)
				: leftKey.localeCompare(rightKey),
		);
	const baseString = [
		"GET",
		oauthEncode(url.origin + url.pathname),
		oauthEncode(pairs.map(([key, value]) => `${key}=${value}`).join("&")),
	].join("&");
	const expected = createHmac("sha1", `${oauthEncode("secret")}&`)
		.update(baseString)
		.digest("base64");
	assert.equal(values.oauth_signature, expected);
	assert.doesNotMatch(header, /secret/);
});

test("Schoology redirects are GET-only and receive fresh signatures", async () => {
	const headers = [];
	let nonce = 0;
	const result = await schoologyGet(
		"/v1/users/me",
		{ consumer_key: "key", consumer_secret: "secret", base_url: "https://api.schoology.test" },
		{
			nonce: () => `nonce-${++nonce}`,
			now_seconds: () => 1_788_000_000 + nonce,
			fetch_impl: async (_input, init) => {
				assert.equal(init.method, "GET");
				headers.push(new Headers(init.headers).get("Authorization"));
				return headers.length === 1
					? new Response(null, { status: 303, headers: { Location: "/v1/users/42" } })
					: json({ id: "42", name: "Fixture User" });
			},
		},
	);
	assert.equal(result.id, "42");
	assert.notEqual(headers[0], headers[1]);
	assert.match(headers[0], /nonce-1/);
	assert.match(headers[1], /nonce-2/);
	await assert.rejects(
		schoologyGet("https://attacker.example/v1/users/me", {
			consumer_key: "key",
			consumer_secret: "secret",
			base_url: "https://api.schoology.test",
		}),
		/request_origin_not_allowed/,
	);
});

test("Schoology normalizes users, sections, assignments, and events", async () => {
	const calls = [];
	const result = await collectSchoology({
		consumer_key: "key",
		consumer_secret: "secret",
		base_url: "https://api.schoology.test",
		source_id: "source:schoology",
		scope_id: "student:42",
		section_ids: ["101"],
		events_from: "2026-08-29",
		events_to: "2026-09-30",
		observed_at: OBSERVED_AT,
		fetch_impl: async (input, init) => {
			const url = new URL(String(input));
			calls.push(url.pathname);
			assert.equal(init.method, "GET");
			if (url.pathname === "/v1/users/me") return json({ uid: "42", name: "Fixture User" });
			if (url.pathname === "/v1/users/42/sections")
				return json({
					section: [{ id: "101", course_id: "11", section_title: "Physics" }],
				});
			if (url.pathname === "/v1/sections/101/grade_items")
				return json({
					assignment: [{ id: "501", title: "Lab", due: "2026-09-01 23:59:00" }],
				});
			if (url.pathname === "/v1/users/42/events")
				return json({
					event: [
						{
							id: "601",
							assignment_id: "501",
							type: "assignment",
							title: "Exam",
							start: "2026-09-02 10:00:00",
							section_id: "101",
						},
					],
				});
			assert.fail(`Unexpected Schoology URL ${url}`);
		},
		nonce: () => "fixture-nonce",
		now_seconds: () => 1_788_000_000,
	});
	assert.equal(result.complete, true);
	assert.equal(result.health.status, "HEALTHY");
	assert.deepEqual(result.items.map((item) => item.kind).sort(), [
		"SCHOOLOGY_ASSIGNMENT",
		"SCHOOLOGY_EVENT",
		"SCHOOLOGY_SECTION",
		"SCHOOLOGY_USER",
	]);
	assert.equal(calls.length, 4);
	assert.equal(
		result.items.find((item) => item.kind === "SCHOOLOGY_EVENT").content.assignment_id,
		"501",
	);
});

test("Schoology throttling is structured and one failed subroute yields PARTIAL", async () => {
	const throttled = await collectSchoology({
		consumer_key: "key",
		consumer_secret: "secret",
		base_url: "https://api.schoology.test",
		source_id: "source:schoology",
		scope_id: "student:42",
		events_from: "2026-08-29",
		events_to: "2026-09-30",
		observed_at: OBSERVED_AT,
		fetch_impl: async () => json({ error: "rate_limited" }, 429, { "Retry-After": "17" }),
	});
	assert.equal(throttled.complete, false);
	assert.equal(throttled.health.status, "THROTTLED");
	assert.equal(throttled.health.retry_after_seconds, 17);

	const partial = await collectSchoology({
		consumer_key: "key",
		consumer_secret: "secret",
		base_url: "https://api.schoology.test",
		source_id: "source:schoology",
		scope_id: "student:42",
		section_ids: ["101"],
		events_from: "2026-08-29",
		events_to: "2026-09-30",
		observed_at: OBSERVED_AT,
		fetch_impl: async (input) => {
			const url = new URL(String(input));
			if (url.pathname === "/v1/users/me") return json({ uid: "42", name: "Fixture User" });
			if (url.pathname.endsWith("/sections")) return json({ section: [{ id: "101" }] });
			if (url.pathname.endsWith("/grade_items"))
				return json({ error: "temporarily_unavailable" }, 503);
			return json({ event: [] });
		},
	});
	assert.equal(partial.complete, false);
	assert.equal(partial.health.status, "PARTIAL");
	assert.equal(
		partial.items.some((item) => item.kind === "SCHOOLOGY_USER"),
		true,
	);
	assert.equal(partial.health.errors[0].status, 503);
});

test("Schoology and Blackboard preserve HTTP-date throttling and reject oversized delays", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: Date.parse(OBSERVED_AT) });
	for (const [header, expected] of [
		["Sat, 29 Aug 2026 12:00:17 GMT", 17],
		["9".repeat(400), null],
	]) {
		const fetch_impl = async () =>
			json({ error: "rate_limited" }, 429, { "Retry-After": header });
		const schoology = await collectSchoology({
			consumer_key: "key",
			consumer_secret: "secret",
			base_url: "https://api.schoology.test",
			source_id: "source:schoology",
			scope_id: "student:42",
			events_from: "2026-08-29",
			events_to: "2026-09-30",
			observed_at: OBSERVED_AT,
			fetch_impl,
		});
		const blackboard = await collectBlackboardIcs({
			source_id: "source:blackboard",
			course_id: "course:fixture",
			feed_url: "https://blackboard.test/calendar.ics",
			observed_at: OBSERVED_AT,
			fetch_impl,
		});
		for (const result of [schoology, blackboard]) {
			assert.equal(result.complete, false);
			assert.equal(result.disappeared, false);
			assert.equal(result.health.status, "THROTTLED");
			assert.equal(result.health.retry_after_seconds, expected);
		}
	}
});

const schoolTarget = {
	source_id: "source:school:stats",
	section_id: "section:stats",
	file_id: "school-document-id",
	source_type: "DOC",
};

test("SCHOOL bridge request preserves the existing shared-secret body contract", () => {
	const request = buildSchoolBridgeRequest("bridge-secret", schoolTarget);
	assert.equal(request.secret, "bridge-secret");
	assert.equal(request.action, "collect_source");
	assert.equal(request.contract_version, 1);
	assert.equal(request.target.file_id, "school-document-id");
});

test("SCHOOL bridge parses a successful minimal read payload", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{
					item_id: "school-doc:1",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "Sep 2 — Quiz" },
				},
			],
			provider_metadata: { modified_time: "2026-08-29T11:00:00.000Z" },
		},
		{ target: schoolTarget, observed_at: OBSERVED_AT },
	);
	assert.equal(result.complete, true);
	assert.equal(result.health.status, "HEALTHY");
	assert.equal(result.items.find((item) => item.content.date).content.text, "Quiz");
	assert.equal(
		result.items.find((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS").content.text,
		"Sep 2 — Quiz",
	);
});

test("SCHOOL bridge carries generic Doc table headers into canonical row structure", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{
					item_id: "school-doc:header",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["Date", "What we are doing..."] },
					provider_metadata: { table_id: "root|table|1", row_index: 0 },
				},
				{
					item_id: "school-doc:row",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["9/1", "Limits graphically"] },
					provider_metadata: { table_id: "root|table|1", row_index: 1 },
				},
			],
			provider_metadata: {},
		},
		{ target: schoolTarget, observed_at: OBSERVED_AT },
	);
	assert.equal(result.items.length, 2);
	assert.ok(
		result.items
			.find((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS")
			.content.text.includes("Limits graphically"),
	);
	assert.equal(result.items.find((item) => item.content.date).content.text, "Limits graphically");
	assert.deepEqual(result.items.find((item) => item.content.date).content.structure, {
		kind: "TABLE_ROW",
		cells: [{ index: 0, header: "What we are doing...", text: "Limits graphically" }],
	});
});

test("SCHOOL bridge composes table rows with unrelated dated prose in physical order", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{
					item_id: "school-doc:prose",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "8/31 — Read the lab overview" },
					source_order: [0],
					provider_metadata: { anchor: "8/31", block_index: 0 },
				},
				{
					item_id: "school-doc:header",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["Date", "What we are doing..."] },
					source_order: [1],
					provider_metadata: { table_id: "root|table|1", row_index: 0 },
				},
				{
					item_id: "school-doc:row",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["8/31", "Limits graphically"] },
					source_order: [2],
					provider_metadata: { table_id: "root|table|1", row_index: 1 },
				},
			],
			provider_metadata: {},
		},
		{ target: schoolTarget, observed_at: OBSERVED_AT },
	);
	assert.deepEqual(
		result.items.filter((item) => item.content.date).map((item) => item.content.text),
		["Read the lab overview", "Limits graphically"],
	);
});

test("unchanged mixed SCHOOL content has a stable fingerprint", async () => {
	const payload = {
		ok: true,
		contract_version: 1,
		items: [
			{
				item_id: "school-doc:header",
				kind: "GOOGLE_DOC_BLOCK",
				content: { cells: ["Date", "Task"] },
				provider_metadata: { table_id: "root|table|1", row_index: 0 },
			},
			{
				item_id: "school-doc:row",
				kind: "GOOGLE_DOC_BLOCK",
				content: { cells: ["8/31", "Table task"] },
				provider_metadata: { table_id: "root|table|1", row_index: 1 },
			},
			{
				item_id: "school-doc:prose",
				kind: "GOOGLE_DOC_BLOCK",
				content: { text: "8/31 — Prose task" },
				provider_metadata: { anchor: "8/31" },
			},
		],
		provider_metadata: {},
	};
	const first = await parseSchoolBridgePayload(payload, {
		target: schoolTarget,
		observed_at: OBSERVED_AT,
	});
	const repeated = await parseSchoolBridgePayload(payload, {
		target: schoolTarget,
		observed_at: "2026-08-29T12:10:00.000Z",
		previous_fingerprint: first.semantic_fingerprint,
	});
	assert.equal(repeated.semantic_fingerprint, first.semantic_fingerprint);
	assert.equal(repeated.changed, false);
	assert.equal(repeated.health.status, "UNCHANGED");
});

test("SCHOOL bridge does not double emit prose already represented by a table row", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{
					item_id: "school-doc:header",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["Date", "Task"] },
					provider_metadata: { table_id: "root|table|1", row_index: 0 },
				},
				{
					item_id: "school-doc:row",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["8/31", "Limits graphically"] },
					provider_metadata: { table_id: "root|table|1", row_index: 1 },
				},
				{
					item_id: "school-doc:duplicate",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "8/31 — Limits graphically" },
					provider_metadata: { anchor: "8/31" },
				},
			],
			provider_metadata: {},
		},
		{ target: schoolTarget, observed_at: OBSERVED_AT },
	);
	assert.equal(result.items.length, 2);
	assert.ok(
		result.items
			.find((item) => item.kind === "GOOGLE_SOURCE_PARAGRAPHS")
			.content.text.includes("Limits graphically"),
	);
	assert.equal(result.items.find((item) => item.content.date).content.text, "Limits graphically");
	assert.equal(
		result.items.find((item) => item.content.date).content.structure.kind,
		"TABLE_ROW",
	);
});

test("SCHOOL bridge preserves multiple tables and intervening prose without cross-table headers", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{
					item_id: "school-doc:first-header",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["Date", "First heading"] },
					source_order: [0],
					provider_metadata: { table_id: "root|table|1", row_index: 0 },
				},
				{
					item_id: "school-doc:first-row",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["8/31", "First table"] },
					source_order: [1],
					provider_metadata: { table_id: "root|table|1", row_index: 1 },
				},
				{
					item_id: "school-doc:prose",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "8/31 — Between tables" },
					source_order: [2],
					provider_metadata: { anchor: "8/31", block_index: 2 },
				},
				{
					item_id: "school-doc:second-header",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["Date", "Second heading"] },
					source_order: [3],
					provider_metadata: { table_id: "root|table|2", row_index: 0 },
				},
				{
					item_id: "school-doc:second-row",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["8/31", "Second table"] },
					source_order: [4],
					provider_metadata: { table_id: "root|table|2", row_index: 1 },
				},
			],
			provider_metadata: {},
		},
		{ target: schoolTarget, observed_at: OBSERVED_AT },
	);
	assert.deepEqual(
		result.items.filter((item) => item.content.date).map((item) => item.content.text),
		["First table", "Between tables", "Second table"],
	);
	assert.deepEqual(
		result.items
			.filter((item) => item.content.date && item.content.structure)
			.map((item) => item.content.structure),
		[
			{
				kind: "TABLE_ROW",
				cells: [{ index: 0, header: "First heading", text: "First table" }],
			},
			{
				kind: "TABLE_ROW",
				cells: [{ index: 0, header: "Second heading", text: "Second table" }],
			},
		],
	);
});

test("SCHOOL bridge keeps valid prose when a sibling table is unusable", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{
					item_id: "school-doc:bad-table",
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells: ["Topic", "Not a dated row"] },
					provider_metadata: { table_id: "root|table|bad", row_index: 0 },
				},
				{
					item_id: "school-doc:valid-prose",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "8/31 — Valid prose" },
					provider_metadata: { anchor: "8/31" },
				},
			],
			provider_metadata: {},
		},
		{ target: schoolTarget, observed_at: OBSERVED_AT },
	);
	assert.deepEqual(
		result.items.filter((item) => item.content.date).map((item) => item.content.text),
		["Valid prose"],
	);
});

test("SCHOOL bridge isolates one malformed item without masking healthy siblings", async () => {
	const result = await parseSchoolBridgePayload(
		{
			ok: true,
			contract_version: 1,
			items: [
				{ item_id: "broken", kind: "GOOGLE_DOC_BLOCK", content: "not-an-object" },
				{
					item_id: "school-doc:valid-prose",
					kind: "GOOGLE_DOC_BLOCK",
					content: { text: "8/31 — Healthy sibling" },
					provider_metadata: { anchor: "8/31" },
				},
			],
			provider_metadata: {},
		},
		{ target: schoolTarget, observed_at: OBSERVED_AT, previous_item_count: 2 },
	);
	assert.equal(result.complete, false);
	assert.equal(result.disappeared, false);
	assert.equal(result.health.status, "PARTIAL");
	assert.equal(result.health.errors[0].code, "malformed_bridge_item");
	assert.deepEqual(
		result.items.filter((item) => item.content.date).map((item) => item.content.text),
		["Healthy sibling"],
	);
});

test("current trigger-only SCHOOL bridge response is explicitly degraded, not empty success", async () => {
	const bodies = [];
	const result = await collectSchoolGoogleBridge({
		bridge_url: "https://script.google.com/macros/s/fixture/exec",
		bridge_secret: "bridge-secret",
		target: schoolTarget,
		observed_at: OBSERVED_AT,
		fetch_impl: async (_input, init) => {
			bodies.push(JSON.parse(String(init.body)));
			return new Response("OK", { status: 200 });
		},
	});
	assert.equal(bodies[0].secret, "bridge-secret");
	assert.equal(result.complete, false);
	assert.equal(result.health.status, "MALFORMED_RESPONSE");
	assert.equal(result.health.errors[0].code, "malformed_bridge_response");
	assert.equal(result.health.errors[0].status, null);
	assert.match(result.health.errors[0].detail, /HTTP 200/);
	assert.match(result.health.errors[0].detail, /response=NON_JSON/);
	assert.equal(result.provider_metadata.structural_diagnostic.response_kind, "NON_JSON");
	assert.equal(result.provider_metadata.structural_diagnostic.status, 200);
	assert.equal(result.disappeared, false);
});

test("Blackboard collector preserves cross-month events, duplicate identity, scope hints, and stable evidence IDs", async () => {
	const feed = await readFile(fixtureUrl, "utf8");
	const collect = () =>
		collectBlackboardIcs({
			source_id: "source:blackboard:psy",
			course_id: "college:psy1100:au26",
			feed_url: "https://blackboard.example/calendar.ics",
			observed_at: OBSERVED_AT,
			fetch_impl: async (_input, init) => {
				assert.equal(init.method, "GET");
				return new Response(feed, {
					status: 200,
					headers: { "Content-Type": "text/calendar", ETag: '"calendar-v1"' },
				});
			},
		});
	const first = await collect();
	const second = await collect();
	assert.equal(first.complete, true);
	assert.equal(first.items.length, 3);
	assert.deepEqual(
		first.items.map((item) => item.content.due_at).sort(),
		["2026-09-01", "2026-09-02T18:00:00.000Z", "2026-09-01T03:59:00.000Z"].sort(),
	);
	assert.equal(new Set(first.items.map((item) => item.item_id)).size, 3);
	assert.equal(
		first.items.some((item) => item.provider_metadata.course_hints.length === 0),
		true,
	);
	assert.equal(
		first.items.some((item) => item.provider_metadata.course_hints.length === 1),
		true,
	);
	assert.equal(first.semantic_fingerprint, second.semantic_fingerprint);
});

test("Blackboard malformed input does not imply deletion and conditional no-change reuses the baseline", async () => {
	const malformed = await collectBlackboardIcs({
		source_id: "source:blackboard:psy",
		course_id: "college:psy1100:au26",
		feed_url: "https://blackboard.example/calendar.ics",
		observed_at: OBSERVED_AT,
		previous_item_count: 5,
		fetch_impl: async () => new Response("BEGIN:VCALENDAR\nBROKEN", { status: 200 }),
	});
	assert.equal(malformed.health.status, "PARSE_FAILURE");
	assert.equal(malformed.complete, false);
	assert.equal(malformed.disappeared, false);

	const unchanged = await collectBlackboardIcs({
		source_id: "source:blackboard:psy",
		course_id: "college:psy1100:au26",
		feed_url: "https://blackboard.example/calendar.ics",
		observed_at: OBSERVED_AT,
		previous_fingerprint: "a".repeat(64),
		previous_etag: '"calendar-v1"',
		fetch_impl: async (_input, init) => {
			assert.equal(new Headers(init.headers).get("If-None-Match"), '"calendar-v1"');
			return new Response(null, { status: 304 });
		},
	});
	assert.equal(unchanged.health.status, "UNCHANGED");
	assert.equal(unchanged.changed, false);
	assert.equal(unchanged.semantic_fingerprint, "a".repeat(64));
});

test("Blackboard body failures return incomplete health and requests have deadlines", async () => {
	const result = await collectBlackboardIcs({
		source_id: "test",
		course_id: "test",
		feed_url: "https://example.test/feed",
		fetch_impl: async (_url, init) => {
			assert.ok(init.signal instanceof AbortSignal);
			return new Response(
				new ReadableStream({
					start(controller) {
						controller.error(new Error("connection reset"));
					},
				}),
			);
		},
	});
	assert.equal(result.complete, false);
	assert.equal(result.health.status, "PROVIDER_UNAVAILABLE");
	assert.equal(result.health.errors[0].code, "network_error");
});

test("Blackboard retains explicit cancellation metadata", async () => {
	const result = await collectBlackboardIcs({
		source_id: "test",
		course_id: "test",
		feed_url: "https://example.test/feed",
		fetch_impl: async () =>
			new Response(
				"BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:test\nSUMMARY:Cancelled work\nDTSTART:20260926T120000Z\nSTATUS:CANCELLED\nEND:VEVENT\nEND:VCALENDAR",
			),
	});
	assert.equal(result.complete, true);
	assert.equal(result.items[0].provider_metadata.cancelled, true);
});

test("Schoology grade columns and external tools retain exact grade identities and raw completion metadata", async () => {
	const result = await collectSchoology({
		source_id: "collector:schoology",
		scope_id: "all",
		consumer_key: "key",
		consumer_secret: "secret",
		section_ids: ["101"],
		events_from: "2026-09-01",
		events_to: "2026-10-01",
		fetch_impl: async (input) => {
			const url = new URL(String(input));
			if (url.pathname === "/v1/users/me") return Response.json({ id: 1 });
			if (url.pathname === "/v1/users/1/sections")
				return Response.json({ section: [{ id: 101, course_title: "Bio" }] });
			if (url.pathname === "/v1/sections/101/grade_items")
				return Response.json({
					assignment: [
						{
							id: 11,
							grade_item_id: 0,
							type: "grade_column",
							title: "Unit 1",
							due: "2026-09-10 23:59:00",
							completed: 1,
							completion_status: "",
							grading_category: "40000002",
						},
						{
							id: 12,
							grade_item_id: 99,
							type: "external_tool",
							title: "Reading",
							due: "2026-10-01 12:00:00",
							completed: 1,
						},
					],
				});
			if (url.pathname === "/v1/users/1/events") return Response.json({ event: [] });
			throw Error("Unexpected URL");
		},
	});
	const items = result.items.filter((i) => i.kind === "SCHOOLOGY_ASSIGNMENT");
	assert.equal(items.length, 2);
	assert.equal(items[0].item_id, "schoology:assignment:101:11");
	assert.equal(items[0].content.type, "grade_column");
	assert.equal(items[1].content.grade_item_id, 99);
	assert.equal(items[1].content.completed, 1);
	assert.equal(items[1].content.submission_state, undefined);
});
