import { jsonResponse as json } from "./helpers/http.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	addDays,
	dateInNewYork,
	getProductionContext,
	getSqliteIntegrity,
	getSchoologyContext,
	getSubmissionState,
	readAuthorityMode,
	schoologyGet,
	schoologyJson,
	scheduled,
	validateContextRange,
} from "../src/index.ts";

const workerEnv = {
	SCHOOLOGY_CONSUMER_KEY: "consumer-key",
	SCHOOLOGY_CONSUMER_SECRET: "consumer-secret",
};

async function withFetch(mock, callback) {
	const original = globalThis.fetch;
	globalThis.fetch = mock;
	try {
		return await callback();
	} finally {
		globalThis.fetch = original;
	}
}

function sqliteNamespace(handler) {
	return {
		getByName(name) {
			assert.equal(name, "authoritative-google-backfill-v1");
			return { fetch: handler };
		},
	};
}

function currentNewYorkDate() {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: "America/New_York",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).formatToParts(new Date());
	const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
	return `${value.year}-${value.month}-${value.day}`;
}

function eligibleSqliteContext(overrides = {}) {
	return {
		context: {
			target: {
				today: currentNewYorkDate(),
				requested_range: { from: "2026-08-21", to: "2026-09-04" },
			},
			source_context: [
				{ section_id: "section", date: "2026-08-28", text: "SQLite teacher evidence" },
			],
			source_health: [],
			source_system: {},
			manual_done: [{ item_key: "sqlite:item", done: false }],
			configured_courses: [
				{ course_name: "Course", section_id: "section", course_id: "course" },
			],
			college: {
				courses: [],
				sources: [],
				work_items: [],
				reconciliation: [],
				integrity: { ok: true },
			},
			...(overrides.context || {}),
		},
		snapshot: {
			hash: "a".repeat(64),
			generation: "2026-08-29T02:32:42.849Z",
			captured_at: "2026-08-29T02:32:42.849Z",
			in_sync: true,
			last_attempt_status: "COMPLETED",
			...(overrides.snapshot || {}),
		},
		timing_ms: { total_sqlite: 1 },
	};
}

test("the integrity audit reads canonical SQLite without an Apps Script request", async () => {
	const requests = [];
	const result = await getSqliteIntegrity(
		{
			SCC_SQLITE: sqliteNamespace(async (url) => {
				requests.push(String(url));
				return json({ ok: true, canonical_work_count: 64 });
			}),
		},
		"college-course",
	);
	assert.deepEqual(result, {
		ok: true,
		canonical_work_count: 64,
		audit_scope: "DATABASE",
		requested_course_id: "college-course",
		course_id: "college-course",
	});
	assert.deepEqual(
		requests.map((url) => new URL(url).pathname),
		["/phase4/integrity"],
	);
});

test("Schoology redirects never send credentials outside the API origin", async () => {
	const visited = [];
	await withFetch(
		async (url) => {
			visited.push(String(url));
			if (visited.length === 1) {
				return new Response(null, {
					status: 302,
					headers: { location: "https://attacker.example/steal" },
				});
			}
			return json({ stolen: true });
		},
		async () => {
			await assert.rejects(
				schoologyGet(
					"https://api.schoology.com/v1/users/me",
					"consumer-key",
					"consumer-secret",
				),
				/Unsafe Schoology/,
			);
		},
	);
	assert.deepEqual(visited, ["https://api.schoology.com/v1/users/me"]);
});

test("valid Schoology URL boundary forms remain accepted", async () => {
	const visited = [];
	await withFetch(
		async (url) => {
			visited.push(String(url));
			if (visited.length === 1) {
				return new Response(null, { status: 302, headers: { location: "?page=2" } });
			}
			return json({ uid: "student" });
		},
		async () => {
			const response = await schoologyGet(
				"https://API.SCHOOLOGY.COM:443/v1/users/me?page=1",
				"consumer-key",
				"consumer-secret",
			);
			assert.equal(response.status, 200);
		},
	);
	assert.equal(new URL(visited[1]).searchParams.get("page"), "2");

	let fetches = 0;
	await withFetch(
		async () => {
			fetches += 1;
			return json({});
		},
		async () => {
			for (const unsafe of [
				"http://api.schoology.com/v1/users/me",
				"https://api.schoology.com:444/v1/users/me",
				"https://api.schoology.com.attacker.example/v1/users/me",
				"https://api.schoology.com/v10/users/me",
			]) {
				await assert.rejects(
					schoologyGet(unsafe, "consumer-key", "consumer-secret"),
					/Unsafe Schoology/,
				);
			}
		},
	);
	assert.equal(fetches, 0);
});

test("malformed but valid JSON is rejected as a Schoology schema error", async () => {
	await withFetch(
		async () => json([]),
		async () => {
			await assert.rejects(
				schoologyJson("https://api.schoology.com/v1/users/me", workerEnv),
				/Unexpected Schoology response schema/,
			);
		},
	);
});

test("date boundaries are stable across midnight, years, and leap days", () => {
	assert.equal(dateInNewYork(new Date("2026-01-01T04:59:59Z")), "2025-12-31");
	assert.equal(dateInNewYork(new Date("2026-01-01T05:00:00Z")), "2026-01-01");
	assert.equal(dateInNewYork(new Date("2026-07-01T03:59:59Z")), "2026-06-30");
	assert.equal(dateInNewYork(new Date("2026-07-01T04:00:00Z")), "2026-07-01");
	assert.equal(addDays("2027-12-31", 1), "2028-01-01");
	assert.equal(addDays("2028-02-28", 1), "2028-02-29");
	assert.equal(addDays("2028-02-29", 1), "2028-03-01");
	assert.doesNotThrow(() => validateContextRange("2028-02-29", "2028-04-30"));
	assert.doesNotThrow(() => validateContextRange("2026-01-01", "2026-03-04"));
	assert.throws(() => validateContextRange("2026-02-29", "2026-03-01"), /valid ordered/);
	assert.throws(() => validateContextRange("2026-09-01", "2026-08-01"), /valid ordered/);
	assert.throws(() => validateContextRange("2026-01-01", "2026-03-05"), /too large/);
});

test("assignment pagination is complete and duplicate records are checked once", async () => {
	const assignmentPages = [];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) {
				assignmentPages.push(parsed.searchParams.get("start") || "0");
				if (parsed.searchParams.get("start") === "2") {
					return json({
						total: 4,
						assignment: [
							{ id: "b", title: "Repeated", due: "2026-08-25", allow_dropbox: "0" },
							{ id: "c", title: "Third", due: "2026-08-26", allow_dropbox: "0" },
						],
					});
				}
				return json({
					total: 4,
					assignment: [
						{ id: "a", title: "First", due: "2026-08-24", allow_dropbox: "0" },
						{ id: "b", title: "Repeated", due: "2026-08-25", allow_dropbox: "0" },
					],
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "Course", sectionId: "section" }],
				"2026-08-16",
				"2026-08-30",
			);
			assert.deepEqual(
				result.courses[0].assignments.map((assignment) => assignment.assignment_id),
				["a", "b", "c"],
			);
			assert.ok(result.courses[0].warnings.some((warning) => /duplicate/.test(warning)));
		},
	);
	assert.deepEqual(assignmentPages, ["0", "2"]);
});

test("a later pagination failure preserves trustworthy earlier assignments and reports incompleteness", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) {
				if (parsed.searchParams.get("start") === "2")
					return json({ error: "temporary" }, 503);
				return json({
					total: 3,
					assignment: [
						{ id: "a", title: "First", due: "2026-08-24", allow_dropbox: "0" },
						{ id: "b", title: "Second", due: "2026-08-25", allow_dropbox: "0" },
					],
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "Course", sectionId: "section" }],
				"2026-08-16",
				"2026-08-30",
			);
			assert.deepEqual(
				result.courses[0].assignments.map((item) => item.assignment_id),
				["a", "b"],
			);
			assert.match(result.courses[0].error, /503/);
			assert.ok(result.courses[0].warnings.some((warning) => /incomplete/.test(warning)));
		},
	);
});

test("deduplication retains the more complete copy of an assignment", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) {
				return json({
					total: 2,
					assignment: [
						{ id: "same", title: "Incomplete copy", due: "2026-08-24" },
						{
							id: "same",
							grade_item_id: "grade",
							title: "Complete copy",
							due: "2026-08-24",
							allow_dropbox: "1",
						},
					],
				});
			}
			if (parsed.pathname.includes("/submissions/grade/student")) {
				return json({ revision: { draft: "0", created: "1787544000", late: "0" } });
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "Course", sectionId: "section" }],
				"2026-08-16",
				"2026-08-30",
			);
			const assignment = result.courses[0].assignments[0];
			assert.equal(assignment.title, "Complete copy");
			assert.equal(assignment.grade_item_id, "grade");
			assert.equal(assignment.submission_state, "SUBMITTED");
		},
	);
});

test("an unsafe pagination link is never fetched and earlier records remain explicit partial output", async () => {
	const visited = [];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			visited.push(parsed.hostname);
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) {
				return json({
					total: 2,
					assignment: [
						{ id: "safe", title: "Safe page", due: "2026-08-24", allow_dropbox: "0" },
					],
					links: { next: "https://attacker.example/steal" },
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "Course", sectionId: "section" }],
				"2026-08-16",
				"2026-08-30",
			);
			assert.equal(result.courses[0].assignments[0].assignment_id, "safe");
			assert.match(result.courses[0].error, /Unsafe Schoology/);
		},
	);
	assert.equal(visited.includes("attacker.example"), false);
});

test("one course-list failure cannot erase another course's assignments", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.includes("/sections/broken/"))
				return json({ error: "broken" }, 500);
			if (parsed.pathname.includes("/sections/healthy/")) {
				return json({
					total: 1,
					assignment: [
						{
							id: "ok",
							title: "Healthy",
							due: "2026-08-24",
							allow_dropbox: "0",
							published: "0",
							available: "0",
						},
					],
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[
					{ name: "Broken", sectionId: "broken" },
					{ name: "Healthy", sectionId: "healthy" },
				],
				"2026-08-16",
				"2026-08-30",
			);
			assert.match(result.courses[0].error, /500/);
			assert.equal(result.courses[1].error, null);
			assert.equal(result.courses[1].assignments[0].assignment_id, "ok");
			assert.equal(result.courses[1].assignments[0].published, "0");
			assert.equal(result.courses[1].assignments[0].available, "0");
		},
	);
});

test("duplicate-looking Schoology assignments in different sections retain independent keys", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) {
				return json({
					total: 1,
					assignment: [
						{
							id: "shared-id",
							title: "Same title",
							due: "2026-08-24",
							allow_dropbox: "0",
						},
					],
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[
					{ name: "Course A", sectionId: "section-a" },
					{ name: "Course B", sectionId: "section-b" },
				],
				"2026-08-16",
				"2026-08-30",
			);
			assert.notEqual(
				result.courses[0].assignments[0].item_key,
				result.courses[1].assignments[0].item_key,
			);
		},
	);
});

test("section events preserve the AP Stats agenda with exact New York window semantics", async () => {
	const eventRequests = [];
	const records = [
		{
			id: "stats-1",
			title: "CH 1 Intro Pulse Rates day 1-Shape, center, spread, outliers",
			start: "2026-08-24 23:59:59",
			end: "",
			all_day: "1",
			description: "",
			type: "event",
		},
		{
			id: "stats-2",
			title: "Pulse Rates day. 2- stem plots, box plots, outliers",
			start: "2026-08-25 23:59:59",
			all_day: "1",
			type: "event",
		},
		{
			id: "stats-3",
			title: "Pulse Rates Day. 3- add back to back and split stem and leaf plots",
			start: "2026-08-26 23:59:59",
			all_day: "1",
			type: "event",
		},
		{
			id: "stats-4",
			title: "Compare class data for Pulse Rates",
			start: "2026-08-27 23:59:59",
			all_day: "1",
			type: "event",
		},
		{
			id: "stats-2",
			title: "Pulse Rates day. 2- stem plots, box plots, outliers",
			start: "2026-08-25 23:59:59",
			all_day: "1",
			description: "Bring a calculator",
			type: "event",
		},
		{ id: "before", title: "Before", start: "2026-08-23 23:59:59", type: "event" },
		{ id: "after", title: "After", start: "2026-08-28 00:00:00", type: "event" },
		{ id: "assignment", title: "Not agenda", start: "2026-08-25 12:00:00", type: "assignment" },
		{
			id: "discussion",
			title: "Not agenda either",
			start: "2026-08-25 12:00:00",
			type: "discussion",
		},
		{
			id: "timed",
			title: "Timed class event",
			start: "2026-08-25 09:15:00",
			end: "2026-08-25 10:00:00",
			all_day: "0",
			type: "event",
		},
		{
			id: "offset",
			title: "Late UTC, still August 27 in New York",
			start: "2026-08-28T03:30:00Z",
			type: "event",
		},
		{
			id: "optional",
			title: "Good core evidence",
			start: "2026-08-26 12:00:00",
			end: "not-a-date",
			description: { wrong: true },
			all_day: "maybe",
			type: "event",
		},
		{ id: "malformed", title: "", start: "2026-08-26 12:00:00", type: "event" },
	];
	await withFetch(
		async (url, init) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			if (parsed.pathname.endsWith("/events")) {
				eventRequests.push({ parsed, init });
				return json({ total: records.length, event: records });
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "AP Statistics", sectionId: "1000000004" }],
				"2026-08-24",
				"2026-08-27",
			);
			const course = result.courses[0];
			assert.deepEqual(result.event_window, { from: "2026-08-24", to: "2026-08-27" });
			assert.equal(course.events.length, 7);
			for (const title of [
				"CH 1 Intro Pulse Rates day 1-Shape, center, spread, outliers",
				"Pulse Rates day. 2- stem plots, box plots, outliers",
				"Pulse Rates Day. 3- add back to back and split stem and leaf plots",
				"Compare class data for Pulse Rates",
			])
				assert.ok(course.events.some((event) => event.title === title));
			assert.equal(
				course.events.find((event) => event.event_id === "stats-1").start,
				"2026-08-24 23:59:59",
			);
			assert.equal(course.events.find((event) => event.event_id === "stats-1").all_day, true);
			assert.equal(
				course.events.find((event) => event.event_id === "stats-2").description,
				"Bring a calculator",
			);
			assert.equal(course.events.find((event) => event.event_id === "timed").all_day, false);
			assert.ok(course.events.some((event) => event.event_id === "offset"));
			assert.ok(course.events.some((event) => event.event_id === "optional"));
			assert.ok(
				!course.events.some((event) =>
					["before", "after", "assignment", "discussion"].includes(event.event_id),
				),
			);
			assert.ok(
				course.events.every((event) => event.type === "event" && !("item_key" in event)),
			);
			assert.ok(course.event_warnings.some((warning) => /duplicate/.test(warning)));
			assert.ok(course.event_warnings.some((warning) => /malformed event/.test(warning)));
			assert.ok(course.event_warnings.some((warning) => /optional metadata/.test(warning)));
			assert.equal(course.event_error, null);
			assert.equal(typeof result.timing_ms.event_lists, "number");
		},
	);
	assert.equal(eventRequests.length, 1);
	assert.equal(eventRequests[0].parsed.searchParams.get("start_date"), "2026-08-24");
	assert.equal(eventRequests[0].parsed.searchParams.get("end_date"), "2026-08-27");
	assert.equal(eventRequests[0].init.method, "GET");
	assert.ok(eventRequests[0].init.signal instanceof AbortSignal);
});

test("section event pagination is complete and duplicate IDs are returned once", async () => {
	const starts = [];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			if (parsed.pathname.endsWith("/events")) {
				starts.push(parsed.searchParams.get("start"));
				if (parsed.searchParams.get("start") === "1") {
					return json({
						total: 3,
						event: [
							{
								id: "one",
								title: "Repeated",
								start: "2026-08-24 10:00:00",
								type: "event",
							},
							{
								id: "two",
								title: "Second page",
								start: "2026-08-25 10:00:00",
								type: "event",
							},
						],
					});
				}
				return json({
					total: 3,
					event: [
						{
							id: "one",
							title: "Repeated",
							start: "2026-08-24 10:00:00",
							type: "event",
						},
					],
					links: {
						next: "/v1/sections/section/events?start_date=2026-08-24&end_date=2026-08-27&limit=100&start=1",
					},
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "Course", sectionId: "section" }],
				"2026-08-24",
				"2026-08-27",
			);
			assert.deepEqual(
				result.courses[0].events.map((event) => event.event_id),
				["one", "two"],
			);
			assert.ok(
				result.courses[0].event_warnings.some((warning) => /duplicate/.test(warning)),
			);
		},
	);
	assert.deepEqual(starts, ["0", "1"]);
});

test("later and unsafe event pagination failures preserve trustworthy earlier events", async () => {
	for (const failure of ["later-page", "unsafe-link"]) {
		const visited = [];
		await withFetch(
			async (url) => {
				const parsed = new URL(String(url));
				visited.push(parsed.hostname);
				if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
				if (parsed.pathname.endsWith("/assignments"))
					return json({ total: 0, assignment: [] });
				if (parsed.pathname.endsWith("/events")) {
					if (parsed.searchParams.get("start") === "1")
						return json({ error: "temporary" }, 503);
					return json({
						total: 2,
						event: [
							{
								id: "safe",
								title: "Safe first page",
								start: "2026-08-24 10:00:00",
								type: "event",
							},
						],
						links: {
							next:
								failure === "unsafe-link"
									? "https://attacker.example/steal"
									: "/v1/sections/section/events?start=1",
						},
					});
				}
				throw new Error(`Unexpected URL: ${url}`);
			},
			async () => {
				const result = await getSchoologyContext(
					workerEnv,
					[{ name: "Course", sectionId: "section" }],
					"2026-08-24",
					"2026-08-27",
				);
				const course = result.courses[0];
				assert.deepEqual(
					course.events.map((event) => event.event_id),
					["safe"],
				);
				assert.match(
					course.event_error,
					failure === "unsafe-link" ? /Unsafe Schoology/ : /503/,
				);
				assert.ok(course.event_warnings.some((warning) => /incomplete/.test(warning)));
			},
		);
		assert.equal(visited.includes("attacker.example"), false);
	}
});

test("malformed event collections and optional metadata are explicit without erasing core evidence", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			if (parsed.pathname.endsWith("/events"))
				return json({ total: 1, event: "not-an-event-collection" });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "Course", sectionId: "section" }],
				"2026-08-24",
				"2026-08-27",
			);
			assert.deepEqual(result.courses[0].events, []);
			assert.ok(
				result.courses[0].event_warnings.some((warning) => /malformed event/.test(warning)),
			);
		},
	);
});

test("one course event failure cannot erase assignments or another course's events", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/assignments")) {
				return json({
					total: 1,
					assignment: [
						{
							id: parsed.pathname.includes("broken")
								? "broken-assignment"
								: "healthy-assignment",
							title: "Preserved assignment",
							due: "2026-08-24",
							allow_dropbox: "0",
						},
					],
				});
			}
			if (parsed.pathname.endsWith("/events") && parsed.pathname.includes("broken"))
				return json({ error: "event service unavailable" }, 503);
			if (parsed.pathname.endsWith("/events"))
				return json({
					total: 1,
					event: [
						{
							id: "healthy-event",
							title: "Healthy agenda",
							start: "2026-08-24 12:00:00",
							type: "event",
						},
					],
				});
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[
					{ name: "Broken", sectionId: "broken" },
					{ name: "Healthy", sectionId: "healthy" },
				],
				"2026-08-24",
				"2026-08-27",
			);
			assert.equal(result.courses[0].assignments[0].assignment_id, "broken-assignment");
			assert.deepEqual(result.courses[0].events, []);
			assert.match(result.courses[0].event_error, /503/);
			assert.equal(result.courses[1].assignments[0].assignment_id, "healthy-assignment");
			assert.equal(result.courses[1].events[0].event_id, "healthy-event");
		},
	);
});

test("an event timeout is supplemental and preserves assignment and submission output", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events"))
				throw new DOMException("event timed out", "TimeoutError");
			if (parsed.pathname.endsWith("/assignments"))
				return json({
					total: 1,
					assignment: [
						{
							id: "assignment",
							grade_item_id: "grade",
							title: "Still here",
							due: "2026-08-24",
							allow_dropbox: "1",
						},
					],
				});
			if (parsed.pathname.includes("/submissions/grade/student"))
				return json({ revision: { draft: "0", created: "1787544000", late: "0" } });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getSchoologyContext(
				workerEnv,
				[{ name: "Course", sectionId: "section" }],
				"2026-08-24",
				"2026-08-27",
			);
			assert.equal(result.courses[0].assignments[0].submission_state, "SUBMITTED");
			assert.deepEqual(result.courses[0].events, []);
			assert.match(result.courses[0].event_error, /timed out/i);
		},
	);
});

test("assignment and event lists for independent sections start concurrently", async () => {
	const started = new Set();
	let release;
	const gate = new Promise((resolve) => {
		release = resolve;
	});
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/assignments") || parsed.pathname.endsWith("/events")) {
				started.add(
					`${parsed.pathname.split("/").at(-2)}:${parsed.pathname.split("/").at(-1)}`,
				);
				await gate;
				return parsed.pathname.endsWith("/events")
					? json({ total: 0, event: [] })
					: json({ total: 0, assignment: [] });
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const pending = getSchoologyContext(
				workerEnv,
				[
					{ name: "A", sectionId: "a" },
					{ name: "B", sectionId: "b" },
				],
				"2026-08-24",
				"2026-08-27",
			);
			for (let turn = 0; turn < 10 && started.size < 4; turn += 1)
				await new Promise((resolve) => setImmediate(resolve));
			assert.deepEqual([...started].sort(), [
				"a:assignments",
				"a:events",
				"b:assignments",
				"b:events",
			]);
			release();
			await pending;
		},
	);
});

test("submission states distinguish untrackable, none, draft, and submitted metadata", async () => {
	let payload = {};
	let fetches = 0;
	await withFetch(
		async () => {
			fetches += 1;
			return json(payload);
		},
		async () => {
			assert.deepEqual(await getSubmissionState("s", "g", "u", "0", workerEnv), {
				submission_state: "NOT_TRACKABLE",
				submitted_at: null,
				late: null,
			});
			assert.equal(fetches, 0);

			payload = { revision: [] };
			assert.equal(
				(await getSubmissionState("s", "g", "u", "1", workerEnv)).submission_state,
				"NONE",
			);

			payload = { revision: { draft: "1", created: "1" } };
			assert.equal(
				(await getSubmissionState("s", "g", "u", "1", workerEnv)).submission_state,
				"DRAFT",
			);

			payload = { revision: { draft: "0", created: "1787544000" } };
			const submitted = await getSubmissionState("s", "g", "u", "1", workerEnv);
			assert.equal(submitted.submission_state, "SUBMITTED");
			assert.equal(submitted.late, null);

			payload = [];
			assert.equal(
				(await getSubmissionState("s", "g", "u", "1", workerEnv)).submission_state,
				"ERROR",
			);

			payload = { revision: "not-an-object" };
			assert.equal(
				(await getSubmissionState("s", "g", "u", "1", workerEnv)).submission_state,
				"ERROR",
			);

			payload = { revision: { draft: "0", created: "1787544000", late: "unexpected" } };
			const partialSubmitted = await getSubmissionState("s", "g", "u", "1", workerEnv);
			assert.equal(partialSubmitted.submission_state, "SUBMITTED");
			assert.equal(partialSubmitted.late, null);

			payload = { revision: [{ draft: "0" }, null] };
			const missingTimestamp = await getSubmissionState("s", "g", "u", "1", workerEnv);
			assert.equal(missingTimestamp.submission_state, "SUBMITTED");
			assert.equal(missingTimestamp.submitted_at, null);

			payload = {
				revision: [{ draft: "0" }, { draft: "0", created: "1787544000", late: "1" }],
			};
			const completeRevision = await getSubmissionState("s", "g", "u", "1", workerEnv);
			assert.equal(completeRevision.submitted_at, "2026-08-24T04:00:00.000Z");
			assert.equal(completeRevision.late, true);

			payload = { revision: [{ draft: "1" }, null] };
			assert.equal(
				(await getSubmissionState("s", "g", "u", "1", workerEnv)).submission_state,
				"ERROR",
			);
		},
	);
});

test("Schoology requests are GET-only and carry finite timeout signals", async () => {
	const requests = [];
	await withFetch(
		async (url, init) => {
			requests.push({ url: String(url), method: init?.method, signal: init?.signal });
			return json({ uid: "student" });
		},
		async () => {
			await schoologyGet(
				"https://api.schoology.com/v1/users/me",
				"consumer-key",
				"consumer-secret",
			);
		},
	);
	assert.equal(requests[0].method, "GET");
	assert.ok(requests[0].signal instanceof AbortSignal);
});

test("Phase 8A read authority cannot be switched back to Google", () => {
	for (const value of [
		undefined,
		"typo",
		"GOOGLE_PRIMARY",
		"SHADOW",
		"SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
	])
		assert.equal(readAuthorityMode(value), "SQLITE_PRIMARY");
});

test("a healthy canonical SQLite read makes no synchronous provider request", async () => {
	const requested = [];
	await withFetch(
		async (url) => {
			requested.push(String(url));
			throw new Error(`Unexpected provider request: ${url}`);
		},
		async () => {
			const result = await getProductionContext(
				{
					...workerEnv,
					SCC_SQLITE: sqliteNamespace(async () => json(eligibleSqliteContext())),
				},
				"2026-08-21",
				"2026-09-04",
			);
			assert.equal(result.source_context[0].text, "SQLite teacher evidence");
			assert.equal(result.timing_ms.course_config_source, "sqlite");
		},
	);
	assert.deepEqual(requested, []);
});

test("canonical SQLite failure is explicit and never invokes Google or Schoology", async () => {
	let providerCalls = 0;
	await withFetch(
		async () => {
			providerCalls += 1;
			throw new Error("provider request is forbidden");
		},
		() =>
			assert.rejects(
				getProductionContext(
					{
						...workerEnv,
						SCC_SQLITE: sqliteNamespace(async () => {
							throw new Error("DO unavailable");
						}),
					},
					"2026-08-21",
					"2026-09-04",
				),
				/SCC canonical SQLite context is temporarily unavailable/,
			),
	);
	assert.equal(providerCalls, 0);
});

test("scheduled SCHOOL collection must use the authenticated self-relay, never Apps Script directly", async () => {
	let configurationReads = 0;
	const events = [];
	const env = {
		...workerEnv,
		SCHOOL_BRIDGE_RELAY_URL:
			"https://scc-mcp.example.workers.dev/internal/school-collector-relay",
		SCHOOL_BRIDGE_SECRET: "school-secret",
		SCC_SQLITE: sqliteNamespace(async (url) => {
			const path = new URL(String(url)).pathname;
			if (path === "/collectors/config") {
				configurationReads += 1;
				return json({
					sources: [],
					courses: [],
					state: [
						{
							source_id: "collector:schoology",
							last_observed_at: new Date().toISOString(),
							last_complete_at: new Date().toISOString(),
						},
					],
					health: [],
					write_budget: {
						profile: "PAID_MIGRATION",
						period: "2026-08",
						used_rows: 0,
						mode: "NORMAL",
					},
				});
			}
			throw new Error(`Unexpected SQLite request: ${path}`);
		}),
	};
	await scheduled({}, env, {}, async (input, init) => {
		events.push({ input: String(input), authorization: init.headers.authorization });
		return new Response(null, { status: 200 });
	});
	assert.equal(configurationReads, 1, "only direct Worker-owned providers run on cron");
	assert.deepEqual(events, [
		{
			input: env.SCHOOL_BRIDGE_RELAY_URL,
			authorization: `Bearer ${env.SCHOOL_BRIDGE_SECRET}`,
		},
	]);
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	const scheduledBody = source.slice(
		source.indexOf("export async function scheduled("),
		source.indexOf("\nexport default {"),
	);
	assert.match(scheduledBody, /invokeSchoolCollectorRelay/);
	assert.doesNotMatch(
		scheduledBody,
		/SCHOOL_BRIDGE_URL|collectSchoolGoogleBridge|probeSchoolBridge|script\.google\.com/,
	);
	assert.doesNotMatch(scheduledBody, /"SCHOOL_GOOGLE_BRIDGE"/);
	for (const provider of ["HOME_GOOGLE", "SCHOOLOGY", "BLACKBOARD_ICS"])
		assert.equal(scheduledBody.match(new RegExp(`"${provider}"`, "g"))?.length, 1);
});

test("scheduled failures stay visible after both provider groups have been attempted", async () => {
	for (const failure of ["relay", "configuration", "ingestion", "source"]) {
		let directAttempts = 0;
		let relayAttempts = 0;
		const env = {
			SCHOOL_BRIDGE_RELAY_URL: "https://worker.example/internal/school-collector-relay",
			SCHOOL_BRIDGE_SECRET: "fixture-secret",
			SCC_SQLITE: sqliteNamespace(async (url) => {
				const path = new URL(String(url)).pathname;
				if (path === "/collectors/config") {
					directAttempts++;
					if (failure === "configuration") return json({}, 503);
					return json({
						sources:
							failure === "source"
								? [
										{
											source_id: "fixture",
											owner: "HOME",
											source_type: "DOC",
											metadata_json: JSON.stringify({
												file_id: "fixture-file",
												collector_scope_id: "fixture-section",
											}),
										},
									]
								: [],
						courses: [],
						state:
							failure === "ingestion"
								? []
								: [
										{
											source_id: "collector:schoology",
											last_observed_at: new Date().toISOString(),
										},
									],
						health: [],
						write_budget: { mode: "NORMAL" },
					});
				}
				if (path === "/collectors/ingest") return json({ ok: false });
				throw new Error(`Unexpected SQLite request: ${path}`);
			}),
		};
		await assert.rejects(
			scheduled({}, env, {}, async () => {
				relayAttempts++;
				return new Response(null, { status: failure === "relay" ? 503 : 200 });
			}),
			/Scheduled collection failed/,
		);
		assert.equal(relayAttempts, 1, failure);
		assert.equal(directAttempts, 1, failure);
	}
});

test("production assembly preserves canonical SCHOOL ManualState through planning", async () => {
	const canonical = {
		work_id: "stats-book",
		section_id: "section",
		course_name: "Stats",
		title: "Book HW",
		provider_keys: ["schoology:event:book"],
		manual_state: { status: "DONE", status_set_at: "2026-08-29T12:00:00Z" },
	};
	const result = await getProductionContext(
		{
			...workerEnv,
			SCC_SQLITE: sqliteNamespace(async () =>
				json(
					eligibleSqliteContext({
						context: {
							school_work: [canonical],
							schoology: {
								courses: [
									{
										section_id: "section",
										course_name: "Stats",
										assignments: [],
										events: [
											{
												item_key: "schoology:event:book",
												event_id: "book",
												title: "Book HW",
												start: "2026-08-29",
												end: "2026-08-29",
												type: "event",
											},
										],
									},
								],
							},
						},
					}),
				),
			),
		},
		"2026-08-21",
		"2026-09-04",
	);
	assert.equal(result.school_work[0].work_id, "stats-book");
	assert.equal(result.planning_evidence.schoology_events[0].completion_state, "DONE");
});
