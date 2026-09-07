import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DEFAULT_CANVAS_COLLECTOR_CONFIG } from "../src/collectors/canvas.ts";

const worker = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const sqlite = readFileSync(new URL("../src/scc-sqlite.ts", import.meta.url), "utf8");
const home = readFileSync(new URL("../../SCC_Lite_Main.gs", import.meta.url), "utf8");
const school = readFileSync(new URL("../../SCC_Lite_Bridge.gs", import.meta.url), "utf8");
const wrangler = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");

test("Phase 8B removes migration authority and cold Google recovery routes", () => {
	for (const obsolete of [
		"/internal/sqlite-phase2",
		"/internal/sqlite-mirror",
		"/internal/school-refresh",
		"runAppsScriptMutation",
		"getGoogleStorageContext",
		"getSqliteBackfillSnapshot",
		"getSqliteMirrorSnapshot",
		"SCC_COLD_RECOVERY_ENABLED",
	])
		assert.doesNotMatch(worker + wrangler, new RegExp(obsolete.replaceAll("/", "\\/")));
	assert.doesNotMatch(home, /runSccLiteHomeColdRecovery|SCC_COLD_RECOVERY_CONFIRMATION/);
	assert.doesNotMatch(school, /runSccLiteBridgeColdRecovery|SCC_COLD_RECOVERY_CONFIRMATION/);
});

test("Apps Script exposes the outbound SCHOOL reader and downstream compatibility apply", () => {
	assert.match(school, /body\.action === 'probe_auth'/);
	assert.match(school, /body\.action !== 'collect_source'/);
	assert.match(home, /operation !== 'sqlite_manual_apply'/);
	assert.doesNotMatch(home, /operation === 'sqlite_backfill_snapshot'/);
	assert.doesNotMatch(home, /operation === 'sqlite_mirror_snapshot'/);
	assert.doesNotMatch(
		home + school,
		/SQLITE_MIRROR_URL|internal\/sqlite-mirror|notifySqliteMirror/,
	);
	assert.match(school, /collectSccLiteSchoolSources/);
	assert.match(school, /ScriptApp\.newTrigger\('collectSccLiteSchoolSources'\)/);
	assert.match(school, /internal\/school-source-collector/);
	assert.match(school, /DocumentApp\.openById/);
	assert.match(school, /UrlFetchApp\.fetch/);
});

test("production Durable Object dispatch no longer exposes migration writes or comparators", () => {
	for (const obsolete of [
		"/phase2/backfill",
		"/phase2/validate",
		"/phase2/benchmark",
		"/phase2/status",
		"/phase3/mirror",
		"/phase3/degraded",
		"/phase3/status",
		"/phase4/benchmark",
	])
		assert.doesNotMatch(sqlite, new RegExp(obsolete.replaceAll("/", "\\/")));
	assert.match(sqlite, /\/phase4\/context/);
	assert.match(sqlite, /\/phase4\/integrity/);
});

test("final scheduler, outbox, breaker, and dormant Canvas remain intact", () => {
	assert.match(wrangler, /"crons": \["\*\/10 \* \* \* \*"\]/);
	assert.match(wrangler, /"placement": \{ "region": "gcp:us-east4" \}/);
	assert.match(worker, /drainGoogleManualOutbox/);
	assert.match(sqlite, /google_mirror_outbox/);
	assert.deepEqual(DEFAULT_CANVAS_COLLECTOR_CONFIG, {
		provider: "CANVAS",
		enabled: false,
		mode: "NONE",
		schedule: null,
	});
});
