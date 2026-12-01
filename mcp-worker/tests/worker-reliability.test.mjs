import { jsonResponse as json } from "./helpers/http.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	addDays,
	dateInNewYork,
	getProductionContext,
	getSqliteIntegrity,
	readAuthorityMode,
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
