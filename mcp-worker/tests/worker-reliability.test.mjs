import assert from "node:assert/strict";
import test from "node:test";

import {
	addDays,
	dateInNewYork,
	getProductionContext,
	getSqliteIntegrity,
	getSchoologyContext,
	getSubmissionState,
	handleSchoolBridgeRelay,
	invokeSchoolBridge,
	invokeSchoolBridgeRelay,
	readAuthorityMode,
	runAppsScriptMutation,
	schoologyGet,
	schoologyJson,
	scheduled,
	validateContextRange,
} from "../src/index.ts";

const workerEnv = {
	SCHOOLOGY_CONSUMER_KEY: "consumer-key",
	SCHOOLOGY_CONSUMER_SECRET: "consumer-secret",
	SCC_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test/exec",
	SCC_APPS_SCRIPT_SHARED_SECRET: "shared-secret",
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

function json(value, status = 200, headers = {}) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json", ...headers },
	});
}

function sqliteNamespace(handler) {
	return {
		getByName(name) {
			assert.equal(name, "authoritative-google-backfill-v1");
			return { fetch: handler };
		},
	};
}

function collectorNamespace(configuration, onIngest = () => ({ ok: true, status: "APPLIED" })) {
	return sqliteNamespace(async (url, init) => {
		const path = new URL(String(url)).pathname;
		if (path === "/collectors/config")
			return json({
				...configuration,
				write_budget: configuration.write_budget ?? {
					profile: "PAID_MIGRATION",
					period: "2026-08",
					used_rows: 100,
					mode: "NORMAL",
				},
			});
		if (path === "/collectors/ingest") {
			const body = JSON.parse(String(init?.body || "{}"));
			return json(onIngest(body.result));
		}
		throw new Error(`Unexpected SQLite request: ${path}`);
	});
}

function recentSchoologyState() {
	return {
		source_id: "collector:schoology",
		last_observed_at: new Date().toISOString(),
	};
}

function schoolBridgeConfiguration() {
	return {
		sources: [
			{
				source_id: "school-source",
				course_id: "school-course",
				source_type: "GOOGLE_DOC",
				owner: "SCHOOL",
				refresh_mode: "PT1H",
				metadata_json: JSON.stringify({
					source_url: "https://docs.google.com/document/d/school-file/edit",
					section_id: "school-section",
				}),
			},
		],
		courses: [],
		state: [],
		health: [],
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
		timing_ms: { total_sqlite_shadow: 1 },
	};
}

test("the hourly SCHOOL bridge request posts the configured secret as JSON", async () => {
	const requests = [];
	await withFetch(
		async (url, init) => {
			requests.push({ url: String(url), init });
			return new Response("OK", { status: 200 });
		},
		async () => {
			const response = await invokeSchoolBridge({
				SCHOOL_BRIDGE_URL: "https://script.google.com/macros/s/bridge/exec",
				SCHOOL_BRIDGE_SECRET: "test-only-secret",
			});
			assert.equal(response.status, 200);
		},
	);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, "https://script.google.com/macros/s/bridge/exec");
	assert.equal(requests[0].init.method, "POST");
	assert.equal(requests[0].init.headers["content-type"], "application/json");
	assert.equal(requests[0].init.redirect, "follow");
	assert.deepEqual(JSON.parse(requests[0].init.body), { secret: "test-only-secret" });
});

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
		course_id: "college-course",
	});
	assert.deepEqual(
		requests.map((url) => new URL(url).pathname),
		["/phase4/integrity"],
	);
});

test("one native mutation call returns authoritative state and nested timing without a reread", async () => {
	const requests = [];
	await withFetch(
		async (url, init) => {
			requests.push({ url: new URL(String(url)), init });
			return json({
				ok: true,
				result: {
					source_ref: "SCCSRC1|HOME|physics|2026-08-28",
					manual_note: "Due tomorrow in class.",
					changed: true,
					timing_ms: {
						spreadsheet_open: 200,
						lookup_read: 40,
						write: 30,
						confirmation: 20,
						backend_total: 310,
					},
				},
			});
		},
		async () => {
			const result = await runAppsScriptMutation(workerEnv, "set_manual_note", {
				source_ref: "SCCSRC1|HOME|physics|2026-08-28",
				note: "Due tomorrow in class.",
			});
			assert.equal(result.manual_note, "Due tomorrow in class.");
			assert.equal(result.changed, true);
			assert.equal(result.timing_ms.apps_script_backend.write, 30);
			assert.ok(Number.isFinite(result.timing_ms.worker_total));
			assert.ok(Number.isFinite(result.timing_ms.apps_script_round_trip));
		},
	);
	assert.equal(
		requests.length,
		1,
		"confirmation is part of the authoritative Apps Script mutation",
	);
	assert.equal(requests[0].url.searchParams.get("op"), "set_manual_note");
	assert.equal(requests[0].init.method, "POST");
	assert.deepEqual(JSON.parse(requests[0].init.body), {
		source_ref: "SCCSRC1|HOME|physics|2026-08-28",
		note: "Due tomorrow in class.",
	});
});

test("the scheduled handler completes on a successful bridge response", async () => {
	let calls = 0;
	await withFetch(
		async () => {
			calls += 1;
			return new Response(null, { status: 204 });
		},
		async () => {
			await assert.doesNotReject(
				scheduled(
					{},
					{
						SCHOOL_BRIDGE_RELAY_URL:
							"https://scc-lite-mcp.example/internal/school-refresh",
						SCHOOL_BRIDGE_URL: "https://script.google.com/macros/s/bridge/exec",
						SCHOOL_BRIDGE_SECRET: "test-only-secret",
						SCC_SQLITE: collectorNamespace({
							sources: [],
							courses: [],
							state: [recentSchoologyState()],
							health: [],
						}),
					},
					{},
				),
			);
		},
	);
	assert.equal(calls, 1);
});

test("the scheduled handler finishes the SCHOOL relay before starting Blackboard", async () => {
	const order = [];
	let releaseRelay;
	const relayFinished = new Promise((resolve) => {
		releaseRelay = resolve;
	});
	await withFetch(
		async (url) => {
			const requestUrl = new URL(String(url));
			if (requestUrl.pathname === "/internal/school-refresh") {
				order.push("school-start");
				await relayFinished;
				order.push("school-finish");
				return new Response(null, { status: 204 });
			}
			assert.equal(requestUrl.hostname, "blackboard.example");
			order.push("blackboard-start");
			return new Response(
				"BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//SCC test//EN\r\nEND:VCALENDAR\r\n",
				{ headers: { "content-type": "text/calendar" } },
			);
		},
		async () => {
			const job = scheduled(
				{},
				{
					...workerEnv,
					SCHOOL_BRIDGE_RELAY_URL: "https://scc-lite-mcp.example/internal/school-refresh",
					SCHOOL_BRIDGE_SECRET: "test-only-secret",
					COLLEGE_BLACKBOARD_ICS_URL: "https://blackboard.example/calendar.ics",
					SCC_SQLITE: collectorNamespace({
						sources: [
							{
								source_id: "blackboard-source",
								course_id: "college-course",
								source_type: "BLACKBOARD_ICS",
								owner: "COLLEGE",
								refresh_mode: "PT4H",
								metadata_json: "{}",
							},
						],
						courses: [],
						state: [recentSchoologyState()],
						health: [],
					}),
				},
				{},
			);
			await new Promise((resolve) => setImmediate(resolve));
			assert.deepEqual(order, ["school-start"]);
			releaseRelay();
			await job;
		},
	);
	assert.deepEqual(order, ["school-start", "school-finish", "blackboard-start"]);
});

test("the scheduled collector path performs no provider or ingestion writes when degraded", async () => {
	let relayCalls = 0;
	let ingestions = 0;
	await withFetch(
		async (url) => {
			assert.equal(new URL(String(url)).pathname, "/internal/school-refresh");
			relayCalls += 1;
			return new Response(null, { status: 204 });
		},
		async () => {
			await scheduled(
				{},
				{
					...workerEnv,
					SCHOOL_BRIDGE_RELAY_URL: "https://scc-lite-mcp.example/internal/school-refresh",
					SCHOOL_BRIDGE_SECRET: "test-only-secret",
					COLLEGE_BLACKBOARD_ICS_URL: "https://blackboard.example/calendar.ics",
					SCC_SQLITE: collectorNamespace(
						{
							sources: [
								{
									source_id: "blackboard-source",
									course_id: "college-course",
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
								used_rows: 10_000_000,
								mode: "DEGRADED",
							},
						},
						() => {
							ingestions += 1;
							return { ok: true };
						},
					),
				},
				{},
			);
		},
	);
	assert.equal(relayCalls, 1);
	assert.equal(ingestions, 0);
});

test("the SCHOOL bridge relay authenticates the scheduled request before forwarding", async () => {
	const env = {
		SCHOOL_BRIDGE_URL: "https://script.google.com/macros/s/bridge/exec",
		SCHOOL_BRIDGE_SECRET: "test-only-secret",
		SCC_SQLITE: collectorNamespace(schoolBridgeConfiguration()),
	};
	let calls = 0;
	await withFetch(
		async (_url, init) => {
			calls += 1;
			const body = JSON.parse(String(init.body));
			assert.equal(body.action, "collect_source");
			assert.equal(body.contract_version, 1);
			return json({ ok: true, contract_version: 1, items: [], provider_metadata: {} });
		},
		async () => {
			const rejected = await handleSchoolBridgeRelay(
				new Request("https://scc-lite-mcp.example/internal/school-refresh", {
					method: "POST",
					headers: { authorization: "Bearer wrong-secret" },
				}),
				env,
			);
			assert.equal(rejected.status, 401);
			const accepted = await handleSchoolBridgeRelay(
				new Request("https://scc-lite-mcp.example/internal/school-refresh", {
					method: "POST",
					headers: { authorization: "Bearer test-only-secret" },
				}),
				env,
			);
			assert.equal(accepted.status, 200);
		},
	);
	assert.equal(calls, 1);
});

test("the scheduled SCHOOL relay sends its secret only in an authorization header", async () => {
	const requests = [];
	await withFetch(
		async (url, init) => {
			requests.push({ url: String(url), init });
			return new Response(null, { status: 204 });
		},
		() =>
			invokeSchoolBridgeRelay({
				SCHOOL_BRIDGE_RELAY_URL: "https://scc-lite-mcp.example/internal/school-refresh",
				SCHOOL_BRIDGE_SECRET: "test-only-secret",
			}),
	);
	assert.equal(requests[0].url, "https://scc-lite-mcp.example/internal/school-refresh");
	assert.equal(requests[0].init.method, "POST");
	assert.equal(requests[0].init.headers.authorization, "Bearer test-only-secret");
	assert.equal(requests[0].init.body, undefined);
});

test("a failed bridge response becomes health-only without exposing the secret or body", async () => {
	const errors = [];
	let ingested;
	const originalError = console.error;
	console.error = (...args) => errors.push(args);
	try {
		await withFetch(
			async () =>
				new Response(
					"<html><title>Safe diagnostic title</title>response body must not be logged</html>",
					{ status: 503, headers: { "content-type": "text/html" } },
				),
			async () => {
				const response = await handleSchoolBridgeRelay(
					new Request("https://scc-lite-mcp.example/internal/school-refresh", {
						method: "POST",
						headers: { authorization: "Bearer test-only-secret" },
					}),
					{
						SCHOOL_BRIDGE_URL: "https://script.google.com/macros/s/bridge/exec",
						SCHOOL_BRIDGE_SECRET: "test-only-secret",
						SCC_SQLITE: collectorNamespace(schoolBridgeConfiguration(), (result) => {
							ingested = result;
							return { ok: true, status: "HEALTH_ONLY" };
						}),
					},
				);
				assert.equal(response.status, 200);
			},
		);
	} finally {
		console.error = originalError;
	}
	assert.equal(ingested.complete, false);
	assert.equal(ingested.health.status, "PROVIDER_UNAVAILABLE");
	assert.equal(ingested.health.errors[0].status, 503);
	const logText = JSON.stringify(errors);
	assert.doesNotMatch(logText, /test-only-secret|response body must not be logged/);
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

test("cached Schoology event failure preserves source context and ManualDone without provider I/O", async () => {
	let schoologyRequests = 0;
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [{ course_name: "Course", section_id: "section" }],
					});
				}
				return json({
					ok: true,
					context: {
						source_context: [
							{ section_id: "section", date: "2026-08-24", text: "Teacher evidence" },
						],
						manual_done: [{ item_key: "source:key", done: true }],
						schoology: {
							courses: [
								{
									course_name: "Course",
									section_id: "section",
									assignments: [],
									events: [],
									event_error: "events unavailable (cached collector health)",
								},
							],
						},
					},
				});
			}
			if (parsed.hostname === "api.schoology.com") schoologyRequests += 1;
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-24", "2026-08-27");
			assert.equal(result.source_context[0].text, "Teacher evidence");
			assert.equal(result.manual_done[0].done, true);
			assert.match(result.schoology.courses[0].event_error, /cached collector health/);
			assert.deepEqual(result.upstream_errors, {});
		},
	);
	assert.equal(schoologyRequests, 0);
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

test("read authority mode fails closed to Google", () => {
	assert.equal(readAuthorityMode(undefined), "GOOGLE_PRIMARY");
	assert.equal(readAuthorityMode("typo"), "GOOGLE_PRIMARY");
	assert.equal(readAuthorityMode(" shadow "), "GOOGLE_PRIMARY");
	assert.equal(readAuthorityMode("SHADOW"), "SHADOW");
	assert.equal(readAuthorityMode("sqlite_primary_with_google_fallback"), "GOOGLE_PRIMARY");
	assert.equal(
		readAuthorityMode("SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK"),
		"SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
	);
});

test("a healthy certified SQLite-primary read never calls Google storage", async () => {
	const visited = [];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			visited.push(parsed.hostname);
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(
				{
					...workerEnv,
					SCC_READ_AUTHORITY_MODE: "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
					SCC_SQLITE_CUTOVER_MIN_GENERATION: "2026-08-29T02:32:42.849Z",
					SCC_SQLITE: sqliteNamespace(async () => json(eligibleSqliteContext())),
				},
				"2026-08-21",
				"2026-09-04",
			);
			assert.equal(result.source_context[0].text, "SQLite teacher evidence");
			assert.equal(result.manual_done[0].item_key, "sqlite:item");
			assert.equal(result.timing_ms.course_config_source, "sqlite");
		},
	);
	assert.equal(visited.includes("script.google.com"), false);
});

test("an ineligible SQLite snapshot falls back to Google exactly once", async () => {
	const appsScriptOperations = [];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				appsScriptOperations.push(parsed.searchParams.get("op"));
				return json({
					ok: true,
					context: {
						source_context: [
							{ section_id: "section", date: "2026-08-28", text: "Google fallback" },
						],
						source_health: [],
						manual_done: [],
						configured_courses: [
							{ course_name: "Course", section_id: "section", course_id: "course" },
						],
						college: { courses: [], sources: [], work_items: [], reconciliation: [] },
					},
				});
			}
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(
				{
					...workerEnv,
					SCC_READ_AUTHORITY_MODE: "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
					SCC_SQLITE_CUTOVER_MIN_GENERATION: "2026-08-29T02:32:42.849Z",
					SCC_SQLITE: sqliteNamespace(async () =>
						json(eligibleSqliteContext({ snapshot: { in_sync: false } })),
					),
				},
				"2026-08-21",
				"2026-09-04",
			);
			assert.equal(result.source_context[0].text, "Google fallback");
		},
	);
	assert.deepEqual(appsScriptOperations, ["context"]);
});

test("SQLite-primary reports one explicit error when both authorities are unavailable", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com")
				return json({ ok: false, error: "Google unavailable" }, 503);
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		() =>
			assert.rejects(
				getProductionContext(
					{
						...workerEnv,
						SCC_READ_AUTHORITY_MODE: "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
						SCC_SQLITE_CUTOVER_MIN_GENERATION: "2026-08-29T02:32:42.849Z",
						SCC_SQLITE: sqliteNamespace(async () => {
							throw new Error("DO unavailable");
						}),
					},
					"2026-08-21",
					"2026-09-04",
				),
				/SCC context authorities are temporarily unavailable/,
			),
	);
});

test("SQLite-primary mutations wait for the foreground mirror barrier", async () => {
	let scheduledJobs = 0;
	let mirrorRequests = 0;
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			assert.equal(parsed.searchParams.get("op"), "set_manual_note");
			assert.equal(parsed.searchParams.get("to"), "");
			return json({
				ok: true,
				result: {
					source_ref: "source",
					manual_note: "note",
				},
				mirror_snapshot: eligibleSqliteContext(),
			});
		},
		async () => {
			const result = await runAppsScriptMutation(
				{
					...workerEnv,
					SCC_READ_AUTHORITY_MODE: "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
					SCC_SQLITE: sqliteNamespace(async (url) => {
						assert.equal(new URL(String(url)).pathname, "/phase3/mirror");
						mirrorRequests += 1;
						return json({
							ok: true,
							accepted: true,
							status: "COMPLETED",
							source_hash: "hash",
							changes: { inserted: 0, updated: 1, deleted: 0, unchanged: 981 },
							estimated_rows_written: 16,
						});
					}),
				},
				"set_manual_note",
				{ source_ref: "source", note: "note" },
				Date.now(),
				() => {
					scheduledJobs += 1;
				},
			);
			assert.equal(result.mirror.status, "COMPLETED");
		},
	);
	assert.equal(scheduledJobs, 0);
	assert.equal(mirrorRequests, 1);
});

test("storage failure does not trigger synchronous Schoology fallback", async () => {
	let schoologyRequests = 0;
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com")
				return json({ ok: false, error: "cache unavailable" }, 500);
			if (parsed.hostname === "api.schoology.com") schoologyRequests += 1;
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.equal(result.schoology.courses.length, 0);
			assert.deepEqual(result.source_context, []);
			assert.deepEqual(result.manual_done, []);
			assert.match(result.upstream_errors.apps_script, /cache unavailable/);
		},
	);
	assert.equal(schoologyRequests, 0);
});

test("an unsafe configured Apps Script URL is rejected before any request is sent", async () => {
	const visitedHosts = [];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			visitedHosts.push(parsed.hostname);
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(
				{ ...workerEnv, SCC_APPS_SCRIPT_URL: "https://attacker.example/collect" },
				"2026-08-16",
				"2026-08-30",
			);
			assert.match(result.upstream_errors.apps_script, /unsafe/);
			assert.match(result.upstream_errors.course_config, /unsafe/);
			assert.equal(result.schoology.courses.length, 0);
		},
	);
	assert.equal(visitedHosts.includes("attacker.example"), false);
});

test("a standard production Apps Script URL with safe boundary forms remains accepted", async () => {
	const appsUrls = [];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				appsUrls.push(parsed);
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [{ course_name: "Course", section_id: "section" }],
					});
				}
				return json({
					ok: true,
					context: { source_context: [], manual_done: [] },
				});
			}
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(
				{
					...workerEnv,
					SCC_APPS_SCRIPT_URL:
						"https://SCRIPT.GOOGLE.COM:443/macros/s/Ab_c-9/exec?deployment=prod",
				},
				"2026-08-16",
				"2026-08-30",
			);
			assert.deepEqual(result.upstream_errors, {});
		},
	);
	assert.equal(appsUrls.length, 2);
	assert.ok(appsUrls.every((url) => url.searchParams.get("deployment") === "prod"));
});

test("cached Schoology failure state preserves cached source and ManualDone output", async () => {
	let schoologyRequests = 0;
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				return json({
					ok: true,
					context: {
						target: {
							today: "2026-08-23",
							requested_range: { from: "2026-08-16", to: "2026-08-30" },
						},
						courses: [
							{
								course_name: "AP Biology",
								section_id: "1000000005",
								course_id: "course",
							},
						],
						source_context: [
							{
								section_id: "1000000005",
								date: "2026-08-23",
								text: "Raw teacher evidence",
							},
						],
						manual_done: [{ item_key: "source:key", done: true }],
						schoology: {
							courses: [],
							error: "Schoology HTTP 503 from the background collector",
						},
					},
				});
			}
			if (parsed.hostname === "api.schoology.com") schoologyRequests += 1;
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.equal(result.source_context[0].text, "Raw teacher evidence");
			assert.equal(result.manual_done[0].done, true);
			assert.match(result.schoology.error, /503/);
			assert.equal(result.upstream_errors.schoology, undefined);
		},
	);
	assert.equal(schoologyRequests, 0);
});

test("machine-readable source health survives the Apps Script to Worker boundary", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [{ course_name: "Calculus", section_id: "calc" }],
					});
				}
				return json({
					ok: true,
					context: {
						source_context: [
							{ section_id: "calc", date: "2026-08-21", text: "last known good" },
						],
						source_health: [
							{
								section_id: "calc",
								status: "ROLLOVER_PENDING",
								warning_code: "SOURCE_ROLLOVER_PENDING",
							},
						],
						source_system: { school_cache_status: "RUNNING" },
						manual_done: [],
					},
				});
			}
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.equal(result.source_context[0].text, "last known good");
			assert.equal(result.source_health[0].status, "ROLLOVER_PENDING");
			assert.equal(result.source_health[0].warning_code, "SOURCE_ROLLOVER_PENDING");
			assert.equal(result.source_system.school_cache_status, "RUNNING");
		},
	);
});

test("a healthy cached query never starts a Schoology request", async () => {
	let schoologyRequests = 0;
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [{ course_name: "Course", section_id: "section" }],
					});
				}
				return json({
					ok: true,
					context: {
						source_context: [
							{ section_id: "section", date: "2026-08-23", text: "cached" },
						],
						manual_done: [],
						schoology: {
							courses: [],
							error: "timed out during the prior background attempt",
						},
					},
				});
			}
			if (parsed.hostname === "api.schoology.com") schoologyRequests += 1;
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.equal(result.source_context[0].text, "cached");
			assert.match(result.schoology.error, /timed out/i);
		},
	);
	assert.equal(schoologyRequests, 0);
});

test("malformed Apps Script arrays become an explicit partial failure", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [{ course_name: "Course", section_id: "section" }],
					});
				}
				return json({
					ok: true,
					context: { source_context: { wrong: true }, manual_done: [] },
				});
			}
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.deepEqual(result.source_context, []);
			assert.equal(result.schoology.courses.length, 0);
			assert.match(result.upstream_errors.apps_script, /source_context array was malformed/);
		},
	);
});

test("one malformed Apps Script array does not erase its valid sibling", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [{ course_name: "Course", section_id: "section" }],
					});
				}
				return json({
					ok: true,
					context: {
						source_context: [{ section_id: "section", text: "preserved" }],
						manual_done: { wrong: true },
					},
				});
			}
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.equal(result.source_context[0].text, "preserved");
			assert.deepEqual(result.manual_done, []);
			assert.match(result.upstream_errors.apps_script, /manual_done array was malformed/);
		},
	);
});

test("a partially malformed course response cannot filter cached source as if complete", async () => {
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [
							{ course_name: "Course", section_id: "section" },
							{ course_name: "", section_id: "other" },
						],
					});
				}
				return json({
					ok: true,
					context: {
						source_context: [
							{ section_id: "section", text: "known course" },
							{ section_id: "other", text: "must not be silently erased" },
						],
						manual_done: [],
					},
				});
			}
			if (parsed.pathname === "/v1/users/me") return json({ uid: "student" });
			if (parsed.pathname.endsWith("/events")) return json({ total: 0, event: [] });
			if (parsed.pathname.endsWith("/assignments")) return json({ total: 0, assignment: [] });
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.equal(result.source_context.length, 2);
			assert.match(result.upstream_errors.course_config, /malformed configured course/);
		},
	);
});

test("ManualDone false is preserved separately and never changes a genuine submitted state", async () => {
	const itemKey = "section:section:assignment:assignment";
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [{ course_name: "Course", section_id: "section" }],
					});
				}
				return json({
					ok: true,
					context: {
						source_context: [],
						manual_done: [{ item_key: itemKey, done: false }],
						schoology: {
							courses: [
								{
									course_name: "Course",
									section_id: "section",
									assignments: [
										{
											item_key: itemKey,
											title: "Submitted work",
											submission_state: "SUBMITTED",
										},
									],
									events: [],
								},
							],
						},
					},
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(workerEnv, "2026-08-16", "2026-08-30");
			assert.equal(result.schoology.courses[0].assignments[0].submission_state, "SUBMITTED");
			assert.equal(result.manual_done[0].done, false);
			assert.equal(result.semantics.manual_false_never_overrides_schoology_submitted, true);
		},
	);
});

test("production reuses cached Schoology state when context carries the expected courses", async () => {
	const appsScriptOperations = [];
	const configuredCourses = [
		{ course_name: "AP Physics 1", section_id: "1000000001", course_id: "2000000001" },
		{ course_name: "AP Computer Science A", section_id: "1000000002", course_id: "2000000002" },
		{ course_name: "AP Calculus BC", section_id: "1000000003", course_id: "2000000003" },
		{ course_name: "AP Statistics", section_id: "1000000004", course_id: "2000000004" },
		{ course_name: "AP Biology", section_id: "1000000005", course_id: "2000000005" },
	];
	await withFetch(
		async (url) => {
			const parsed = new URL(String(url));
			if (parsed.hostname === "script.google.com") {
				appsScriptOperations.push(parsed.searchParams.get("op"));
				if (parsed.searchParams.get("op") === "courses") {
					return json({
						ok: true,
						courses: [
							{ course_name: "Course", section_id: "section", course_id: "course" },
						],
						timing_ms: { courses_read: 7, backend_total: 9 },
					});
				}
				return json({
					ok: true,
					context: {
						target: {
							today: "2026-08-23",
							requested_range: { from: "2026-08-16", to: "2026-08-30" },
						},
						source_context: [
							{ section_id: "1000000001", date: "2026-08-23", text: "enabled" },
							{
								section_id: "disabled",
								date: "2026-08-23",
								text: "stale disabled course",
							},
						],
						manual_done: [],
						configured_courses: configuredCourses,
						schoology: {
							courses: configuredCourses.map((course) => ({
								course_name: course.course_name,
								section_id: course.section_id,
								assignments: [],
								events: [],
							})),
						},
						timing_ms: { configured_courses_read: 7 },
					},
				});
			}
			throw new Error(`Unexpected URL: ${url}`);
		},
		async () => {
			const result = await getProductionContext(
				{ ...workerEnv, SCC_SPECULATIVE_SCHOOLOGY: "true" },
				"2026-08-16",
				"2026-08-30",
			);
			assert.deepEqual(
				result.source_context.map((row) => row.section_id),
				["1000000001"],
			);
			assert.deepEqual(result.timing_ms.course_config_backend, {
				courses_read: 7,
			});
			assert.equal(result.timing_ms.course_config_source, "context");
			assert.equal(result.timing_ms.schoology_speculative_reused, false);
			assert.equal(result.schoology.courses.length, 5);
		},
	);
	assert.deepEqual(appsScriptOperations, ["context"]);
});
