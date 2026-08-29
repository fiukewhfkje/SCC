import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { getProductionContext } from "../src/index.ts";

const googleContext = {
	target: { today: "2026-08-27", requested_range: { from: "2026-08-20", to: "2026-09-03" } },
	source_context: [
		{
			source_ref: "SCCSRC1|HOME|physics|2026-08-27",
			section_id: "physics",
			course_name: "Physics",
			date: "2026-08-27",
			source_title: "Plan",
			source_url: "",
			text: "Google authority",
			manual_note: "",
			last_success_at: "2026-08-27T16:00:00.000Z",
		},
	],
	source_health: [],
	source_system: {},
	manual_done: [],
	configured_courses: [{ section_id: "physics", course_id: "course-1", course_name: "Physics" }],
	college: {
		target: { today: "2026-08-27", requested_range: { from: "2026-08-20", to: "2026-09-03" } },
		courses: [],
		sources: [],
		work_items: [],
		reconciliation: [],
		reconciliation_summary: { unresolved_count: 0, returned_count: 0, omitted_count: 0 },
		upcoming_fallbacks: [],
		selection_policy: {
			requested_range_items: true,
			nearest_upcoming_when_course_empty: 3,
			full_evidence_only_for_conflicts: true,
		},
		integrity: { ok: true },
		blackboard_ics: {},
		source_precedence: [
			"MANUAL_STATE",
			"BLACKBOARD_ICS",
			"COURSE_PLAN_PDF",
			"BLACKBOARD_REST",
			"WORK_ITEM",
		],
	},
	timing_ms: {},
};

const env = {
	SCHOOLOGY_CONSUMER_KEY: "key",
	SCHOOLOGY_CONSUMER_SECRET: "secret",
	SCC_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test/exec",
	SCC_APPS_SCRIPT_SHARED_SECRET: "shared",
	SCC_PHASE4_SHADOW: "true",
	SCC_SQLITE: {
		getByName() {
			return {
				fetch: async () =>
					Response.json({
						context: {
							...structuredClone(googleContext),
							source_context: [
								{
									...googleContext.source_context[0],
									text: "SQLite must stay hidden",
								},
							],
						},
						snapshot: { hash: "a".repeat(64), captured_at: "2026-08-27T16:00:00.000Z" },
						timing_ms: { total_sqlite_shadow: 1 },
					}),
			};
		},
	},
};

test("Phase 4 shadow divergence cannot replace the Google-authoritative return value", async () => {
	const originalFetch = globalThis.fetch;
	const originalLog = console.log;
	const logs = [];
	const scheduled = [];
	console.log = (...args) => logs.push(args);
	globalThis.fetch = async (input) => {
		const url = new URL(String(input));
		if (url.hostname === "script.google.com") {
			if (url.searchParams.get("op") === "context")
				return Response.json({ ok: true, context: structuredClone(googleContext) });
			if (url.searchParams.get("op") === "sqlite_mirror_snapshot")
				return Response.json({
					ok: true,
					snapshot: {
						version: 1,
						source_hash: "a".repeat(64),
						captured_at: "2026-08-27T16:00:00.000Z",
						consistency: "DOUBLE_READ_MATCH",
						data: {},
					},
				});
			throw new Error(`Unexpected Apps Script operation ${url.searchParams.get("op")}`);
		}
		if (url.hostname === "api.schoology.com") {
			if (url.pathname.includes("assignments"))
				return Response.json({ assignment: [], total: 0 });
			if (url.pathname.includes("events")) return Response.json({ event: [], total: 0 });
		}
		throw new Error(`Unexpected request ${url}`);
	};
	try {
		const result = await getProductionContext(env, "2026-08-20", "2026-09-03", (promise) =>
			scheduled.push(promise),
		);
		assert.equal(result.source_context[0].text, "Google authority");
		assert.equal(Object.hasOwn(result, "shadow"), false);
		assert.equal(Object.hasOwn(result, "sqlite"), false);
		await Promise.all(scheduled);
		assert.equal(
			logs.some(
				(entry) =>
					entry[0] === "Phase 4 SQLite get_context shadow" &&
					entry[1].status === "DIVERGED",
			),
			true,
		);
	} finally {
		globalThis.fetch = originalFetch;
		console.log = originalLog;
	}
});

test("Phase 4 has no default read cutover or SQLite-first mutation surface", () => {
	const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	const durableObject = readFileSync(new URL("../src/scc-sqlite.ts", import.meta.url), "utf8");
	const wrangler = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
	assert.match(wrangler, /"SCC_PHASE4_SHADOW": "true"/);
	assert.match(worker, /SCC_PHASE4_SHADOW === "true"/);
	assert.doesNotMatch(worker, /SCC_PHASE5|SQLITE_FIRST|return sqlite\.context/);
	assert.match(durableObject, /path === "\/phase4\/context" && request\.method === "POST"/);
	assert.doesNotMatch(durableObject, /phase4\/(?:write|mutate|cutover)/i);
});
