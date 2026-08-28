import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function fixture(name) {
	return JSON.parse(fs.readFileSync(path.join(root, "migration-fixtures", name), "utf8"));
}

test("Phase 0 fixtures cover the required behavioral cases and contain no secret feed URL", () => {
	const context = fixture("phase0-get-context.json");
	assert.deepEqual(
		context.cases.map((entry) => entry.name),
		[
			"normal_high_school_context",
			"ap_calculus_school_owned_source",
			"psychology_nearest_upcoming",
			"normal_blackboard_authoritative_psychology_work",
			"historically_resolved_psychology_conflict",
			"manual_state_and_legacy_manual_done",
			"source_health_last_known_good",
		],
	);
	const serialized = JSON.stringify(context);
	assert.equal(context.secrets_present, false);
	assert.equal(context.blackboard_ics_url_present, false);
	assert.doesNotMatch(serialized, /COLLEGE_BLACKBOARD_ICS_URL|webcal:|Bearer\s/i);
});

test("Phase 0 operation fixture freezes canonical counts and separate manual authorities", () => {
	const fixtureData = fixture("phase0-operations.json");
	const integrity = fixtureData.operations.check_integrity.production_snapshot;
	assert.equal(integrity.ok, true);
	assert.equal(integrity.canonical_work_count, 63);
	assert.equal(integrity.evidence_count, 248);
	assert.equal(integrity.unresolved_reconciliation, 0);
	assert.equal(fixtureData.operations.set_work_status.authority, "Google Sheets ManualState");
	assert.equal(fixtureData.operations.mark_done.authority, "Google Sheets ManualDone");
	assert.match(fixtureData.operations.set_manual_note.identity, /^SCCSRC1/);
});
