import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { getProductionContext, readAuthorityMode } from "../src/index.ts";
import { summarizeSourceHealth } from "../src/sqlite-context.ts";

function todayInNewYork() {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone: "America/New_York",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
		})
			.formatToParts(new Date())
			.map((part) => [part.type, part.value]),
	);
	return `${parts.year}-${parts.month}-${parts.day}`;
}

function sqliteContext() {
	return {
		context: {
			target: {
				today: todayInNewYork(),
				requested_range: { from: "2026-08-22", to: "2026-09-05" },
			},
			schoology: { courses: [], timing_ms: { source: "SQLITE_COLLECTOR_CACHE" } },
			source_context: [],
			source_health: [],
			source_system: {},
			manual_done: [],
			configured_courses: [
				{ course_name: "Physics", section_id: "physics", course_id: "course-1" },
			],
			college: {
				courses: [],
				sources: [],
				work_items: [],
				reconciliation: [],
				integrity: { ok: true },
			},
		},
		snapshot: {},
	};
}

test("Phase 8A healthy reads use only canonical SQLite", async () => {
	const originalFetch = globalThis.fetch;
	let providerCalls = 0;
	globalThis.fetch = async () => {
		providerCalls += 1;
		throw new Error("provider I/O is forbidden during get_context");
	};
	try {
		const result = await getProductionContext(
			{
				SCC_SQLITE: {
					getByName() {
						return { fetch: async () => Response.json(sqliteContext()) };
					},
				},
			},
			"2026-08-22",
			"2026-09-05",
		);
		assert.equal(result.timing_ms.course_config_source, "sqlite");
		assert.equal(result.schoology.timing_ms.source, "SQLITE_COLLECTOR_CACHE");
		assert.equal(providerCalls, 0);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("source health summary prioritizes the current collector over historical failures", () => {
	const summary = summarizeSourceHealth(
		[
			{
				section_id: "calculus",
				course_name: "AP Calculus BC",
				status: "REFRESH_FAILED",
				warning_code: "legacy_refresh_failed",
				last_attempt_at: "2026-09-03T05:01:00.000Z",
			},
			{
				section_id: "calculus",
				course_name: "AP Calculus BC",
				status: "HEALTHY",
				warning_code: "",
				health_role: "CURRENT_COLLECTOR",
				provider: "SCHOOL_GOOGLE_BRIDGE",
				last_attempt_at: "2026-09-03T05:00:00.000Z",
				last_success_at: "2026-09-03T05:00:00.000Z",
				has_last_known_good: true,
				ttl_seconds: 600,
			},
		],
		[{ course_name: "AP Calculus BC", section_id: "calculus" }],
		new Date("2026-09-03T05:05:00.000Z"),
	);
	assert.deepEqual(summary, { status: "HEALTHY", warnings: [] });
});

test("source health summary makes failed refresh with last-known-good data explicit", () => {
	const summary = summarizeSourceHealth(
		[
			{
				section_id: "calculus",
				course_name: "AP Calculus BC",
				status: "INCOMPLETE",
				warning_code: "bridge_authentication_failed",
				health_role: "CURRENT_COLLECTOR",
				provider: "SCHOOL_GOOGLE_BRIDGE",
				last_attempt_at: "2026-09-03T05:00:00.000Z",
				last_success_at: "2026-09-02T16:50:49.938Z",
				has_last_known_good: true,
				ttl_seconds: 600,
			},
		],
		[{ course_name: "AP Calculus BC", section_id: "calculus" }],
		new Date("2026-09-03T05:05:00.000Z"),
	);
	assert.equal(summary.status, "DEGRADED");
	assert.deepEqual(summary.warnings[0], {
		course_name: "AP Calculus BC",
		section_id: "calculus",
		status: "INCOMPLETE",
		warning_code: "bridge_authentication_failed",
		using_last_known_good: true,
		last_success_at: "2026-09-02T16:50:49.938Z",
		message:
			"AP Calculus BC source refresh is currently incomplete (bridge_authentication_failed); returned source data is last-known-good from 2026-09-02T16:50:49.938Z.",
	});
});

test("source health summary does not mislabel a missing source as stale", () => {
	const summary = summarizeSourceHealth(
		[
			{
				section_id: "statistics",
				course_name: "AP Statistics",
				status: "NO_SOURCE",
				health_role: "CURRENT_COLLECTOR",
				provider: "SCHOOL_GOOGLE_BRIDGE",
				last_attempt_at: "2026-09-03T05:00:00.000Z",
				last_success_at: "",
				has_last_known_good: false,
				ttl_seconds: 600,
			},
		],
		[{ course_name: "AP Statistics", section_id: "statistics" }],
		new Date("2026-09-03T05:05:00.000Z"),
	);
	assert.equal(summary.status, "DEGRADED");
	assert.equal(summary.warnings[0].status, "NO_SOURCE");
	assert.equal(summary.warnings[0].warning_code, "source_not_configured");
	assert.equal(summary.warnings[0].using_last_known_good, false);
});

test("Phase 8A authority configuration cannot restore Phase 4/5 modes", () => {
	for (const value of [
		undefined,
		"GOOGLE_PRIMARY",
		"SHADOW",
		"SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
		"typo",
	])
		assert.equal(readAuthorityMode(value), "SQLITE_PRIMARY");

	const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	const wranglerUrl = existsSync(new URL("../wrangler.jsonc", import.meta.url))
		? new URL("../wrangler.jsonc", import.meta.url)
		: new URL("../wrangler.example.jsonc", import.meta.url);
	const wrangler = readFileSync(wranglerUrl, "utf8");
	assert.doesNotMatch(wrangler, /SCC_PHASE4_SHADOW|SCC_READ_AUTHORITY_MODE/);
	assert.doesNotMatch(wrangler, /SCC_COLD_RECOVERY_ENABLED/);
	assert.match(
		wrangler,
		/"SCHOOL_BRIDGE_RELAY_URL": "https:\/\/scc-mcp\.(?:[a-z0-9-]+)\.workers\.dev\/internal\/school-collector-relay"/,
	);
	assert.match(worker, /return "SQLITE_PRIMARY"/);
});
