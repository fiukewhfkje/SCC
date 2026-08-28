import assert from "node:assert/strict";
import test from "node:test";

import {
	FutureManualAuthorityModel,
	READ_MODES,
	estimateDailyBudget,
	parseReadMode,
	rollbackReadiness,
	selectReadAuthority,
} from "./helpers/future-phase-model.mjs";

const healthySqlite = {
	available: true,
	resultValid: true,
	mirrorInSync: true,
	mirrorPending: false,
	cutoverCertified: true,
	blockingDivergence: false,
};

test("future read authority is safe-by-default and requires explicit SQLite selection", () => {
	assert.equal(parseReadMode(undefined), READ_MODES.GOOGLE_PRIMARY);
	assert.equal(parseReadMode("typo"), READ_MODES.GOOGLE_PRIMARY);
	assert.deepEqual(
		selectReadAuthority({ mode: undefined, googleAvailable: true, sqlite: healthySqlite }),
		{ authority: "GOOGLE", fallback: false, reason: "GOOGLE_PRIMARY" },
	);
	assert.deepEqual(
		selectReadAuthority({
			mode: READ_MODES.SHADOW,
			googleAvailable: true,
			sqlite: healthySqlite,
		}),
		{ authority: "GOOGLE", fallback: false, reason: "SHADOW" },
	);
});

test("future SQLite-primary reads avoid Google when healthy and fall back on every unsafe SQLite class", () => {
	assert.equal(
		selectReadAuthority({
			mode: READ_MODES.SQLITE_PRIMARY,
			googleAvailable: false,
			sqlite: healthySqlite,
		}).authority,
		"SQLITE",
	);
	for (const unsafe of [
		{ available: false },
		{ resultValid: false },
		{ mirrorInSync: false },
		{ mirrorPending: true },
		{ cutoverCertified: false },
		{ blockingDivergence: true },
	]) {
		const decision = selectReadAuthority({
			mode: READ_MODES.SQLITE_PRIMARY,
			googleAvailable: true,
			sqlite: { ...healthySqlite, ...unsafe },
		});
		assert.deepEqual(decision, {
			authority: "GOOGLE",
			fallback: true,
			reason: "SQLITE_INELIGIBLE",
		});
	}
	assert.equal(
		selectReadAuthority({
			mode: READ_MODES.SQLITE_PRIMARY,
			killSwitch: true,
			googleAvailable: true,
			sqlite: healthySqlite,
		}).authority,
		"GOOGLE",
	);
});

test("future SQLite transaction failure is atomic and validation never reaches storage", () => {
	const model = new FutureManualAuthorityModel();
	assert.throws(
		() => model.setWorkStatus({ mutationId: "invalid", workId: "", status: "DONE" }),
		/VALIDATION_FAILED/,
	);
	assert.throws(
		() =>
			model.setWorkStatus({
				mutationId: "failed",
				workId: "work:1",
				status: "DONE",
				failBeforeCommit: true,
			}),
		/SQLITE_TRANSACTION_FAILED/,
	);
	assert.equal(model.generation, 0);
	assert.equal(model.manualState.size, 0);
	assert.equal(model.receipts.size, 0);
	assert.equal(model.outbox.size, 0);
});

test("future SQLite success remains authoritative through Google failure and crash-safe repair", () => {
	const model = new FutureManualAuthorityModel();
	const saved = model.setWorkStatus({
		mutationId: "status-1",
		workId: "work:1",
		status: "DONE",
		expectedVersion: 0,
	});
	assert.equal(saved.manualState.status, "DONE");
	assert.equal(model.deliverGoogle(saved.generation, { fail: true }).status, "FAILED");
	assert.equal(model.manualState.get("work:1").status, "DONE");
	assert.equal(model.outbox.size, 1, "durable outbox survives a failed/dead deferred task");
	assert.equal(model.deliverGoogle(saved.generation).status, "APPLIED");
	assert.equal(model.outbox.size, 0);
});

test("future idempotency prevents duplicate churn and rejects key reuse with different payload", () => {
	const model = new FutureManualAuthorityModel();
	const request = {
		mutationId: "note-1",
		sourceRef: "SCCSRC1|HOME|physics|2026-08-27",
		note: "Bring goggles.",
	};
	const first = model.setManualNote(request);
	const replay = model.setManualNote(request);
	assert.equal(first.replay, false);
	assert.equal(replay.replay, true);
	assert.equal(replay.generation, first.generation);
	assert.equal(model.manualNotes.get(request.sourceRef).version, 1);
	assert.throws(
		() => model.setManualNote({ ...request, note: "Different" }),
		/IDEMPOTENCY_CONFLICT/,
	);
});

test("future optimistic versions reject stale retries while independent manual domains compose", () => {
	const model = new FutureManualAuthorityModel();
	const done = model.setWorkStatus({
		mutationId: "done",
		workId: "work:1",
		status: "DONE",
		expectedVersion: 0,
	});
	model.setManualNote({
		mutationId: "note",
		sourceRef: "SCCSRC1|SCHOOL|calculus|2026-08-27",
		note: "Calculator",
	});
	const undone = model.setWorkStatus({
		mutationId: "undone",
		workId: "work:1",
		status: "NOT_DONE",
		expectedVersion: done.manualState.version,
	});
	assert.throws(
		() =>
			model.setWorkStatus({
				mutationId: "stale-retry",
				workId: "work:1",
				status: "DONE",
				expectedVersion: done.manualState.version,
			}),
		/STALE_VERSION/,
	);
	assert.equal(model.manualState.get("work:1").status, "NOT_DONE");
	assert.equal(model.manualNotes.size, 1);
	assert.equal(undone.manualState.version, 2);
});

test("future downstream Google delivery rejects stale generations", () => {
	const model = new FutureManualAuthorityModel();
	const first = model.setLegacyManualDone({
		mutationId: "done-1",
		itemKey: "schoology:1",
		done: true,
	});
	const second = model.setLegacyManualDone({
		mutationId: "done-2",
		itemKey: "schoology:1",
		done: false,
	});
	assert.equal(model.deliverGoogle(second.generation).status, "APPLIED");
	assert.equal(model.deliverGoogle(first.generation).status, "STALE_REJECTED");
	assert.equal(model.googleGeneration, second.generation);
});

test("source refresh simulation cannot overwrite any manual authority domain", () => {
	const model = new FutureManualAuthorityModel();
	model.setWorkStatus({ mutationId: "s", workId: "work:1", status: "DONE" });
	model.setManualNote({
		mutationId: "n",
		sourceRef: "SCCSRC1|HOME|physics|2026-08-27",
		note: "Note",
	});
	model.setLegacyManualDone({ mutationId: "d", itemKey: "schoology:1", done: true });
	const before = model.refreshSources();
	const after = model.refreshSources();
	assert.deepEqual(after, before);
});

test("rollback to Google is blocked until writes pause and every newer manual state converges", () => {
	assert.deepEqual(
		rollbackReadiness({
			writesPaused: false,
			pendingOutbox: true,
			sqliteGeneration: 4,
			googleGeneration: 3,
			manualHashesMatch: false,
		}),
		{ safe: false, reason: "WRITES_NOT_PAUSED" },
	);
	assert.equal(
		rollbackReadiness({
			writesPaused: true,
			pendingOutbox: false,
			sqliteGeneration: 4,
			googleGeneration: 3,
			manualHashesMatch: true,
		}).reason,
		"GOOGLE_BEHIND_SQLITE",
	);
	assert.deepEqual(
		rollbackReadiness({
			writesPaused: true,
			pendingOutbox: false,
			sqliteGeneration: 4,
			googleGeneration: 4,
			manualHashesMatch: true,
		}),
		{ safe: true, reason: "CONVERGED" },
	);
});

test("normal modeled rows remain far below current Free-plan read/write limits", () => {
	const normal = estimateDailyBudget({
		getContextCalls: 50,
		rowsPerContext: 985,
		collectorMirrorWrites: 628,
		manualMutations: 10,
		rowsPerManualMutation: 8,
		observabilityWrites: 20,
	});
	assert.deepEqual(normal, {
		rowsRead: 49_250,
		rowsWritten: 728,
		freeReadPercent: 0.985,
		freeWritePercent: 0.728,
	});
	const abusiveTestLoop = estimateDailyBudget({
		getContextCalls: 6_000,
		rowsPerContext: 985,
		collectorMirrorWrites: 0,
		manualMutations: 0,
		rowsPerManualMutation: 0,
	});
	assert.ok(abusiveTestLoop.freeReadPercent > 100, "stress traffic must be budgeted separately");
});
