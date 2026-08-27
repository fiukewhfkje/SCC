import assert from "node:assert/strict";
import test from "node:test";

import {
	filterIcsEvents,
	icsDateKey,
	parseBlackboardIcs,
} from "../src/lms.ts";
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
	assert.throws(() => parseBlackboardIcs("BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:missing-fields\nEND:VEVENT\nEND:VCALENDAR"), /missing UID, SUMMARY, or DTSTART/i);
	assert.throws(
		() => parseBlackboardIcs(feed.replace("END:VCALENDAR", "BEGIN:VEVENT\r\nUID:calendar:exam-window\r\nDTSTART;VALUE=DATE:20261011\r\nSUMMARY:Exam 1 changed\r\nEND:VEVENT\r\nEND:VCALENDAR")),
		/conflicting duplicate UIDs/i,
	);
});

test("retains only bounded explicit course metadata as structured hints", () => {
	const parsed = parseBlackboardIcs(`BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:gradebook:hinted\r\nDTSTART:20260907T235900Z\r\nSUMMARY:Chapter 1 SmartBook\r\nCATEGORIES:PSY 1100\r\nX-BLACKBOARD-COURSE-ID:college:psy1100:au26\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
	assert.deepEqual(parsed.events[0].course_hints, [
		"CATEGORIES=PSY 1100",
		"X-BLACKBOARD-COURSE-ID=college:psy1100:au26",
	]);
});

function json(value, status = 200) {
	return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

test("refresh respects the Apps Script TTL and sends only structured events", async () => {
	const requests = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const url = new URL(String(input));
		requests.push({ url, init });
		if (url.hostname === "script.google.com" && url.searchParams.get("op") === "lms_status") {
			return json({
				ok: true,
				result: {
					sources: [{ source_id: "src:college:psy1100:au26:blackboard-ics", course_id: "college:psy1100:au26", source_type: "BLACKBOARD_ICS", refresh_mode: "PT4H" }],
					blackboard_ics: {},
				},
			});
		}
		if (url.hostname === "private.example") return new Response(feed, { headers: { "content-type": "text/calendar" } });
		if (url.hostname === "script.google.com" && url.searchParams.get("op") === "sync_ics") {
				const body = JSON.parse(String(init?.body || "{}"));
				assert.equal(body.events[0].location, "[location redacted]");
				assert.equal(body.events[0].description.includes("password=secret"), false);
				assert.deepEqual(body.events[0].course_hints, []);
				return json({ ok: true, result: { operation: "sync_ics", event_count: body.events.length } });
		}
		throw new Error(`Unexpected fetch ${url}`);
	};
	try {
		const result = await refreshBlackboardIcs({
			SCC_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test/exec",
			SCC_APPS_SCRIPT_SHARED_SECRET: "test-secret",
			COLLEGE_BLACKBOARD_ICS_URL: "https://private.example/blackboard.ics",
		});
		assert.equal(result.status, "OK");
		assert.equal(result.event_count, 3);
		assert.equal(requests.length, 3);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
