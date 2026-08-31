import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { handleSqlitePhase2 } from "../src/index.ts";
import { DEFAULT_CANVAS_COLLECTOR_CONFIG } from "../src/collectors/canvas.ts";

const workerSource = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const mainScript = readFileSync(new URL("../../SCC_Lite_Main.gs", import.meta.url), "utf8");
const bridgeScript = readFileSync(new URL("../../SCC_Lite_Bridge.gs", import.meta.url), "utf8");
const wrangler = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const writeBudget = readFileSync(new URL("../src/write-budget.ts", import.meta.url), "utf8");
const alerts = readFileSync(new URL("../src/write-budget-alerts.ts", import.meta.url), "utf8");
const sqliteSource = readFileSync(new URL("../src/scc-sqlite.ts", import.meta.url), "utf8");

test("cold recovery is disabled by default and mutating actions need two operator gates", async () => {
	const baseEnv = {
		SCC_SQLITE_MIGRATION_SECRET: "migration-secret",
		SCC_SQLITE: {
			getByName() {
				throw new Error("cold recovery must not reach storage without both gates");
			},
		},
	};
	const request = new Request("https://worker.example/internal/sqlite-phase2?action=repair", {
		method: "POST",
		headers: { authorization: "Bearer migration-secret" },
	});
	assert.equal((await handleSqlitePhase2(request, baseEnv)).status, 404);
	assert.equal(
		(
			await handleSqlitePhase2(request, {
				...baseEnv,
				SCC_COLD_RECOVERY_ENABLED: "true",
			})
		).status,
		403,
	);
});

test("Apps Script retains only a minimal read bridge, downstream outbox apply, and cold snapshots", () => {
	assert.doesNotMatch(mainScript, /ScriptApp\.newTrigger/);
	assert.doesNotMatch(bridgeScript, /ScriptApp\.newTrigger/);
	assert.match(mainScript, /LEGACY_OPERATION_RETIRED/);
	assert.match(mainScript, /runSccLiteHomeColdRecovery/);
	assert.match(mainScript, /PHASE8A_OPERATOR_CONFIRMED/);
	assert.match(bridgeScript, /body\.action === 'probe_auth'/);
	assert.match(bridgeScript, /body\.action !== 'collect_source'/);
	assert.match(bridgeScript, /UNSUPPORTED_ACTION/);
	assert.match(bridgeScript, /table_id: String\(block\.tableId \|\| block\.sheetName \|\| ''\)/);
	assert.match(bridgeScript, /runSccLiteBridgeColdRecovery/);
	assert.match(bridgeScript, /PHASE8A_OPERATOR_CONFIRMED/);
});

test("normal configuration has one Worker cron owner and no legacy authority switches", () => {
	assert.match(wrangler, /"crons": \["\*\/10 \* \* \* \*"\]/);
	assert.match(wrangler, /"placement": \{ "region": "gcp:us-east4" \}/);
	assert.match(wrangler, /"SCC_COLD_RECOVERY_ENABLED": "false"/);
	assert.doesNotMatch(
		wrangler,
		/SCC_READ_AUTHORITY_MODE|SCC_WRITE_AUTHORITY_MODE|SCC_PHASE4_SHADOW|SCHOOL_BRIDGE_RELAY_URL/,
	);
	const scheduledBody = workerSource.slice(
		workerSource.indexOf("export async function scheduled("),
		workerSource.indexOf("\nexport default {"),
	);
	assert.doesNotMatch(scheduledBody, /invokeSchoolBridge|mirrorFromGoogle/);
	assert.match(scheduledBody, /SCHOOL_GOOGLE_BRIDGE/);
	assert.match(scheduledBody, /HOME_GOOGLE/);
	assert.match(scheduledBody, /SCHOOLOGY/);
	assert.match(scheduledBody, /BLACKBOARD_ICS/);
});

test("ordinary source freshness cannot become a collector retry gate", () => {
	const runStateBody = workerSource.slice(
		workerSource.indexOf("function collectorRunState("),
		workerSource.indexOf("\nfunction previousCollectorState("),
	);
	assert.match(runStateBody, /state\?\.retry_after_at/);
	assert.doesNotMatch(runStateBody, /health\?\.refresh_after_at/);
});

test("Google is downstream-only and legacy routine mirror routes stay disabled", () => {
	const productionRead = workerSource.slice(
		workerSource.indexOf("export async function getProductionContext("),
		workerSource.indexOf("\nexport function safeErrorMessage"),
	);
	assert.doesNotMatch(
		productionRead,
		/signedAppsScriptRequest|getGoogleStorageContext|schoologyGet/,
	);
	assert.match(workerSource, /LEGACY_ROUTINE_MIRROR_DISABLED/);
	assert.match(sqliteSource, /google_mirror_outbox/);
	assert.match(workerSource, /drainGoogleManualOutbox/);
});

test("breaker profiles, alerts, and dormant Canvas remain unchanged", () => {
	for (const threshold of ["5_000_000", "10_000_000", "20_000_000", "50_000", "65_000", "80_000"])
		assert.match(writeBudget, new RegExp(threshold));
	assert.match(alerts, /WriteBudgetAlertTransport/);
	assert.match(alerts, /transition/);
	assert.deepEqual(DEFAULT_CANVAS_COLLECTOR_CONFIG, {
		provider: "CANVAS",
		enabled: false,
		mode: "NONE",
		schedule: null,
	});
});
