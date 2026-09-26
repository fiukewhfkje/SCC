import assert from "node:assert/strict";
import test from "node:test";

import { filterIcsEvents, icsDateKey, parseBlackboardIcs } from "../src/lms.ts";
import { refreshBlackboardIcs } from "../src/index.ts";

const feed = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-PUBLISHED-TTL:PT4H\r\nBEGIN:VEVENT\r\nUID:gradebook:ch1-smartbook\r\nDTSTART;TZID=America/New_York:20260907T235900\r\nDTEND;TZID=America/New_York:20260908T005900\r\nSUMMARY:Chapter 1 SmartBook\r\nDESCRIPTION:Read chapter 1 and join https://example.test/meeting?password=secret\r\nLOCATION:https://example.test/zoom?pwd=abc123\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:discussion:db1\r\nDTSTART:20260910T180000Z\r\nSUMMARY:DB #1 Introductions\r\nDESCRIPTION:Post your introduction.\r\nEND:VEVENT\r\nBEGIN:VEVENT\r\nUID:calendar:exam-window\r\nDTSTART;VALUE=DATE:20261011\r\nSUMMARY:Exam 1\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;

test("parses Blackboard ICS into safe structured evidence", () => {
	const parsed = parseBlackboardIcs(feed);
	assert.equal(parsed.ttl_seconds, 4 * 60 * 60);
	assert.equal(parsed.events.length, 3);
	const gradebook = parsed.events.find((event) => event.uid === "gradebook:ch1-smartbook");
	assert.equal(gradebook.uid_family, "GRADEBOOK");
	assert.equal(gradebook.due_at, "2026-09-08T03:59:00.000Z");
	assert.match(gradebook.description, /\[URL redacted\]/);
	assert.doesNotMatch(gradebook.description, /password=secret/);
	assert.equal(gradebook.location, "[location redacted]");
	assert.equal(parsed.events.find((event) => event.uid === "calendar:exam-window").all_day, true);
	assert.equal(icsDateKey(gradebook.due_at), "2026-09-08");
	assert.equal(filterIcsEvents(parsed.events, "2026-09-08", "2026-09-10").length, 2);
});

test("rejects malformed and conflicting feeds before storage mutation", () => {
	assert.throws(
		() =>
			parseBlackboardIcs(
				"BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:missing-fields\nEND:VEVENT\nEND:VCALENDAR",
			),
		/missing UID, SUMMARY, or DTSTART/i,
	);
	assert.throws(
		() =>
			parseBlackboardIcs(
				feed.replace(
					"END:VCALENDAR",
					"BEGIN:VEVENT\r\nUID:calendar:exam-window\r\nDTSTART;VALUE=DATE:20261011\r\nSUMMARY:Exam 1 changed\r\nEND:VEVENT\r\nEND:VCALENDAR",
				),
			),
		/conflicting duplicate UIDs/i,
	);
});

test("retains only bounded explicit course metadata as structured hints", () => {
	const parsed = parseBlackboardIcs(
		`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:gradebook:hinted\r\nDTSTART:20260907T235900Z\r\nSUMMARY:Chapter 1 SmartBook\r\nCATEGORIES:PSY 1100\r\nX-BLACKBOARD-COURSE-ID:college:psy1100:au26\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`,
	);
	assert.deepEqual(parsed.events[0].course_hints, [
		"CATEGORIES=PSY 1100",
		"X-BLACKBOARD-COURSE-ID=college:psy1100:au26",
	]);
});

function json(value, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json" },
	});
}

test("refresh uses canonical SQLite ingestion and sends only structured events", async () => {
	const requests = [];
	let ingested;
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const url = new URL(String(input));
		requests.push({ url, init });
		if (url.hostname === "private.example")
			return new Response(feed, { headers: { "content-type": "text/calendar" } });
		throw new Error(`Unexpected fetch ${url}`);
	};
	try {
		const result = await refreshBlackboardIcs({
			COLLEGE_BLACKBOARD_ICS_URL: "https://private.example/blackboard.ics",
			SCC_SQLITE: {
				getByName(name) {
					assert.equal(name, "authoritative-google-backfill-v1");
					return {
						async fetch(input, init) {
							const path = new URL(String(input)).pathname;
							if (path === "/collectors/config")
								return json({
									sources: [
										{
											source_id: "src:college:psy1100:au26:blackboard-ics",
											course_id: "college:psy1100:au26",
											source_type: "BLACKBOARD_ICS",
											owner: "COLLEGE",
											refresh_mode: "PT4H",
											metadata_json: "{}",
										},
									],
									courses: [],
									state: [],
									health: [],
									write_budget: {
										profile: "PAID_MIGRATION",
										period: "2026-08",
										used_rows: 100,
										mode: "NORMAL",
									},
								});
							if (path === "/collectors/ingest") {
								ingested = JSON.parse(String(init.body)).result;
								return json({ ok: true, status: "APPLIED" });
							}
							throw new Error(`Unexpected SQLite path ${path}`);
						},
					};
				},
			},
		});
		assert.equal(result.status, "OK");
		assert.equal(requests.length, 1);
		assert.equal(ingested.items.length, 3);
		assert.equal(ingested.items[0].content.location, "");
		assert.equal(ingested.items[0].content.description.includes("password=secret"), false);
		assert.equal(ingested.items[0].content.course_hints, undefined);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("refresh distinguishes no configured source from a healthy TTL skip", async () => {
	const makeEnv = (sources) => ({
		COLLEGE_BLACKBOARD_ICS_URL: "https://example.invalid/feed",
		SCC_SQLITE: {
			getByName: () => ({
				fetch: async () =>
					json({
						sources,
						courses: [],
						state: sources.map((row) => ({
							source_id: row.source_id,
							last_observed_at: new Date().toISOString(),
							last_complete_at: new Date().toISOString(),
						})),
						health: [],
						write_budget: { mode: "NORMAL" },
					}),
			}),
		},
	});
	const absent = await refreshBlackboardIcs(makeEnv([]));
	assert.equal(absent.refresh_result, "FAILED");
	assert.equal(absent.configuration_state, "NOT_CONFIGURED");
	const skipped = await refreshBlackboardIcs(
		makeEnv([{ source_id: "ics", source_type: "BLACKBOARD_ICS" }]),
	);
	assert.equal(skipped.refresh_result, "SKIPPED_TTL");
	assert.equal(skipped.ok, true);
	assert.ok(skipped.next_eligible_refresh_at);
});

test("local ICS times preserve DST transition and RFC repeated/missing-hour semantics", () => {
	for (const [local, expected] of [
		["20260308T033000", "2026-03-08T07:30:00.000Z"],
		["20261101T033000", "2026-11-01T08:30:00.000Z"],
		["20261101T013000", "2026-11-01T05:30:00.000Z"],
		["20260308T023000", "2026-03-08T07:30:00.000Z"],
	]) {
		const parsed = parseBlackboardIcs(
			`BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:dst\nSUMMARY:Test\nDTSTART;TZID=America/New_York:${local}\nEND:VEVENT\nEND:VCALENDAR`,
		);
		assert.equal(parsed.events[0].due_at, expected, local);
	}
});
