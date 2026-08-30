import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { getProductionContext, readAuthorityMode } from "../src/index.ts";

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
	const wrangler = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
	assert.doesNotMatch(wrangler, /SCC_PHASE4_SHADOW|SCC_READ_AUTHORITY_MODE/);
	assert.match(wrangler, /"SCC_COLD_RECOVERY_ENABLED": "false"/);
	assert.doesNotMatch(wrangler, /SCHOOL_BRIDGE_RELAY_URL/);
	assert.match(worker, /return "SQLITE_PRIMARY"/);
});
