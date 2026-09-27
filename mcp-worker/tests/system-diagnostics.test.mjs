import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { buildSystemDiagnostic } from "../src/diagnostics.ts";
import { getSystemDiagnostic, SCC_TOOL_NAMES } from "../src/index.ts";

const NOW = new Date("2026-08-29T16:00:00.000Z");

function runtime(overrides = {}) {
	return {
		worker_version: "2.0.0",
		build_commit: "test-commit",
		cron: "*/10 * * * *",
		placement: "gcp:us-east4",
		write_budget_profile: "PAID_MIGRATION",
		cold_recovery_enabled: false,
		recovery_endpoint_configured: true,
		school_bridge_configured: true,
		school_bridge_authenticated_relay_configured: true,
		apps_script_configured: true,
		blackboard_configured: true,
		schoology_configured: true,
		home_google_client_configured: true,
		home_google_encryption_configured: true,
		...overrides,
	};
}

function healthySnapshot() {
	return {
		schema: { version: 6, migrations: [{ version: 1 }, { version: 6 }] },
		counts: {
			work_items: 25,
			work_evidence: 30,
			active_work_evidence: 28,
			manual_state: 0,
			legacy_manual_done: 16,
		},
		integrity: {
			ok: true,
			duplicate_candidates: 0,
			duplicate_work_ids: [],
			duplicate_evidence_ids: [],
			orphaned_manual_state: [],
			orphaned_evidence: [],
			invalid_course_references: [],
			unlinked_ics_events: [],
			source_conflicts: 0,
			resolved_source_conflicts: 2,
			stale_ics_sources: [],
			source_structure: { ok: true, invalid_current: [], invalid_history: [] },
		},
		invariants: {
			ok: true,
			items: [
				{ title: "MM #3", ok: true },
				{ title: "MM #5", ok: true },
			],
		},
		sources: [],
		collector_state: [],
		source_health: [],
		reconciliation: {
			unresolved: 0,
			resolved: 2,
			critical_unresolved: 0,
			ambiguous_identity: 0,
			source_disappearance: 0,
			oldest_unresolved_at: null,
		},
		outbox: {
			authority_generation: 12,
			google_generation: 12,
			pending: 0,
			oldest_pending_at: null,
			failed: 0,
			max_attempts: 0,
			next_attempt_at: null,
			last_success_at: "2026-08-29T15:00:00.000Z",
			last_attempt_at: "2026-08-29T15:00:00.000Z",
			last_error: "",
		},
		system_state: {},
		alarm_at: null,
		write_budget: {
			profile: "PAID_MIGRATION",
			period: "2026-08",
			used_rows: 1000,
			warning_limit: 5_000_000,
			degraded_limit: 10_000_000,
			hard_limit: 20_000_000,
			mode: "NORMAL",
			initialized_at: "2026-08-01T00:00:00.000Z",
			updated_at: "2026-08-29T15:00:00.000Z",
			last_recovery_at: null,
			last_recovery_reason: "",
			last_recovery_actor: "",
			state_valid: true,
		},
		write_amplification: {
			semantic_result: null,
			application_rows: null,
			sql_rows_written: null,
			accounting_rows: null,
		},
	};
}

function diagnose(snapshot = healthySnapshot(), runtimeOverrides = {}, auth = null) {
	return buildSystemDiagnostic({
		now: NOW,
		sqlite: snapshot,
		sqlite_round_trip_ms: 3,
		auth,
		runtime: runtime(runtimeOverrides),
	});
}

test("healthy canonical system is HEALTHY and resolved history is expected", () => {
	const report = diagnose();
	assert.equal(report.overall.status, "HEALTHY");
	assert.equal(report.reconciliation.resolved, 2);
	assert.equal(report.collectors.canvas.status, "EXPECTED_DISABLED");
});

test("two valid ManualDone additions above the certified baseline stay healthy", () => {
	const snapshot = healthySnapshot();
	snapshot.counts.legacy_manual_done += 2;
	const report = diagnose(snapshot);
	assert.equal(report.overall.status, "HEALTHY");
	assert.deepEqual(report.integrity.authority_count_telemetry.legacy_manual_done, {
		actual: 18,
		mutable: true,
		health_policy: "MIGRATION_MINIMUM",
	});
	assert.deepEqual(report.integrity.migration_baselines.legacy_manual_done, {
		minimum: 16,
		actual: 18,
		satisfied: true,
	});
});

test("mutable ManualState and additive ManualDone counts are informational", () => {
	for (const [manualState, manualDone] of [
		[1, 17],
		[4, 24],
	]) {
		const snapshot = healthySnapshot();
		snapshot.counts.manual_state = manualState;
		snapshot.counts.legacy_manual_done = manualDone;
		const report = diagnose(snapshot);
		assert.equal(report.overall.status, "HEALTHY");
		assert.deepEqual(report.integrity.authority_count_telemetry.manual_state, {
			actual: manualState,
			mutable: true,
			health_policy: "INFORMATIONAL",
		});
	}
});

test("loss below the certified ManualDone migration baseline needs action", () => {
	const snapshot = healthySnapshot();
	snapshot.counts.legacy_manual_done = 15;
	const report = diagnose(snapshot);
	assert.equal(report.overall.status, "ACTION_REQUIRED");
	assert.equal(report.integrity.migration_baselines.legacy_manual_done.satisfied, false);
	assert.match(report.overall.summary, /migration baseline is incomplete/);
});

function addCollector(snapshot, provider, sourceId, source = {}) {
	snapshot.sources.push({
		source_id: sourceId,
		source_type: provider === "BLACKBOARD_ICS" ? "BLACKBOARD_ICS" : "GOOGLE_DOC",
		source_title: sourceId,
		owner:
			provider === "HOME_GOOGLE"
				? "HOME"
				: provider === "SCHOOL_GOOGLE_BRIDGE"
					? "SCHOOL"
					: "COLLEGE",
		refresh_mode: "PT10M",
		active: 1,
		...source,
	});
}

test("stale retired telemetry remains visible but does not degrade healthy active collectors", () => {
	const snapshot = healthySnapshot();
	addCollector(snapshot, "HOME_GOOGLE", "home:physics");
	snapshot.collector_state.push({
		source_id: "home:physics",
		provider: "HOME_GOOGLE",
		last_observed_at: "2026-08-29T15:55:00.000Z",
		last_complete_at: "2026-08-29T15:55:00.000Z",
		result_json: JSON.stringify({
			complete: true,
			changed: false,
			health: { status: "UNCHANGED" },
		}),
	});
	snapshot.source_health.push(
		{
			source_id: "home:physics",
			status: "UNCHANGED",
			last_attempt_at: "2026-08-29T15:55:00.000Z",
			last_success_at: "2026-08-29T15:55:00.000Z",
			has_last_known_good: 1,
			ttl_seconds: 600,
			updated_at: "2026-08-29T15:55:00.000Z",
		},
		{
			source_id: "home:physics",
			status: "REFRESH_FAILED",
			last_attempt_at: "2026-08-28T12:00:00.000Z",
			last_success_at: "2026-08-28T11:00:00.000Z",
			last_error: "retired path failed",
			has_last_known_good: 1,
			ttl_seconds: 3600,
			updated_at: "2026-08-28T12:00:00.000Z",
		},
	);
	const report = diagnose(snapshot);
	assert.equal(report.overall.status, "HEALTHY");
	const evidence = report.collectors.home_google.sources[0].health_evidence;
	assert.equal(evidence.active.source, "COLLECTOR_STATE");
	assert.equal(evidence.active.affects_verdict, true);
	assert.equal(evidence.historical.length, 1);
	assert.equal(evidence.historical[0].role, "RETIRED_HISTORICAL");
	assert.equal(evidence.historical[0].affects_verdict, false);
});

for (const [provider, sourceId] of [
	["HOME_GOOGLE", "home:stale"],
	["SCHOOL_GOOGLE_BRIDGE", "school:stale"],
	["SCHOOLOGY", "collector:schoology"],
	["BLACKBOARD_ICS", "blackboard:stale"],
]) {
	test(`stale active ${provider} collector is DEGRADED`, () => {
		const snapshot = healthySnapshot();
		addCollector(snapshot, provider, sourceId);
		snapshot.collector_state.push({
			source_id: sourceId,
			provider,
			last_observed_at: "2026-08-29T12:00:00.000Z",
			last_complete_at: "2026-08-29T12:00:00.000Z",
			result_json: JSON.stringify({
				complete: true,
				changed: false,
				health: { status: "UNCHANGED" },
			}),
		});
		snapshot.source_health.push({
			source_id: sourceId,
			status: "UNCHANGED",
			last_attempt_at: "2026-08-29T12:00:00.000Z",
			last_success_at: "2026-08-29T12:00:00.000Z",
			has_last_known_good: 1,
			ttl_seconds: 600,
			updated_at: "2026-08-29T12:00:00.000Z",
		});
		assert.equal(diagnose(snapshot).overall.status, "DEGRADED");
	});
}

test("structural integrity failure is ACTION_REQUIRED", () => {
	const snapshot = healthySnapshot();
	snapshot.integrity.ok = false;
	snapshot.integrity.duplicate_work_ids = ["duplicate"];
	assert.equal(diagnose(snapshot).overall.status, "ACTION_REQUIRED");
});

test("malformed canonical source structure is an explicit structural failure", () => {
	const snapshot = healthySnapshot();
	snapshot.integrity.ok = false;
	snapshot.integrity.source_structure = {
		ok: false,
		invalid_current: [{ source_context_id: "context:bad", source_ref: "source:bad" }],
		invalid_history: [],
	};
	const report = diagnose(snapshot);
	assert.equal(report.overall.status, "ACTION_REQUIRED");
	assert.match(report.overall.summary, /structural integrity/i);
	assert.equal(report.integrity.source_structure.ok, false);
});

for (const [mode, status] of [
	["WARNING", "DEGRADED"],
	["DEGRADED", "DEGRADED"],
	["HARD_STOP", "ACTION_REQUIRED"],
]) {
	test(`breaker ${mode} yields ${status}`, () => {
		const snapshot = healthySnapshot();
		snapshot.write_budget.mode = mode;
		assert.equal(diagnose(snapshot).overall.status, status);
	});
}

test("corrupt breaker state is ACTION_REQUIRED", () => {
	const snapshot = healthySnapshot();
	snapshot.write_budget = {
		profile: "PAID_MIGRATION",
		period: null,
		used_rows: null,
		warning_limit: null,
		degraded_limit: null,
		hard_limit: null,
		mode: "INVALID",
		state_valid: false,
		error: "WRITE_BUDGET_STATE_INVALID",
	};
	const report = diagnose(snapshot);
	assert.equal(report.overall.status, "ACTION_REQUIRED");
	assert.equal(report.write_budget.state_valid, false);
});

test("recent pending outbox is degraded while an old obligation needs action", () => {
	const recent = healthySnapshot();
	recent.outbox.pending = 1;
	recent.outbox.oldest_pending_at = "2026-08-29T15:55:00.000Z";
	assert.equal(diagnose(recent).overall.status, "DEGRADED");
	const stuck = structuredClone(recent);
	stuck.outbox.oldest_pending_at = "2026-08-27T15:55:00.000Z";
	assert.equal(diagnose(stuck).overall.status, "ACTION_REQUIRED");
});

test("critical unresolved reconciliation needs action", () => {
	const snapshot = healthySnapshot();
	snapshot.integrity.ok = false;
	snapshot.reconciliation.unresolved = 1;
	snapshot.reconciliation.critical_unresolved = 1;
	assert.equal(diagnose(snapshot).overall.status, "ACTION_REQUIRED");
});

test("SCHOOL bridge failure with last-known-good data is degraded", () => {
	const snapshot = healthySnapshot();
	snapshot.sources.push({
		source_id: "school:math",
		source_type: "GOOGLE_DOC",
		source_title: "Math",
		owner: "SCHOOL",
		active: 1,
	});
	snapshot.collector_state.push({
		source_id: "school:math",
		provider: "SCHOOL_GOOGLE_BRIDGE",
		last_observed_at: "2026-08-29T15:00:00.000Z",
		last_complete_at: "2026-08-29T14:00:00.000Z",
		result_json: JSON.stringify({
			complete: false,
			health: { status: "PROVIDER_UNAVAILABLE" },
		}),
	});
	snapshot.source_health.push({
		source_id: "school:math",
		status: "PROVIDER_UNAVAILABLE",
		last_attempt_at: "2026-08-29T15:00:00.000Z",
		last_success_at: "2026-08-29T14:00:00.000Z",
		last_error: "relay unavailable",
		has_last_known_good: 1,
		ttl_seconds: 3600,
	});
	const report = diagnose(snapshot);
	assert.equal(report.overall.status, "DEGRADED");
	assert.equal(report.school_bridge.last_known_good_available, true);
	assert.equal(report.school_bridge.live_probe_performed, false);
});

test("runaway unchanged write amplification and legacy fallback need action", () => {
	const amplified = healthySnapshot();
	amplified.write_amplification = {
		semantic_result: "UNCHANGED",
		application_rows: 500,
		sql_rows_written: 1500,
		accounting_rows: 2,
	};
	assert.equal(diagnose(amplified).overall.status, "ACTION_REQUIRED");
	assert.equal(
		diagnose(healthySnapshot(), { cold_recovery_enabled: true }).overall.status,
		"ACTION_REQUIRED",
	);
});

test("unavailable optional metadata does not fail healthy canonical state", () => {
	const report = diagnose(healthySnapshot(), {}, null);
	assert.equal(report.overall.status, "HEALTHY");
	assert.equal(report.auth.home_google.available, false);
});

test("canonical unavailability still returns a comprehensive partial report", () => {
	const report = buildSystemDiagnostic({
		now: NOW,
		sqlite: null,
		sqlite_error: "database unavailable",
		sqlite_round_trip_ms: 5,
		auth: null,
		runtime: runtime(),
	});
	assert.equal(report.overall.status, "ACTION_REQUIRED");
	for (const section of [
		"authority",
		"integrity",
		"collectors",
		"school_bridge",
		"scheduler",
		"write_budget",
		"alerts",
		"outbox",
		"reconciliation",
		"auth",
		"deployment",
		"performance",
		"write_amplification",
	])
		assert.ok(section in report, `missing ${section}`);
});

test("worker diagnostic performs only internal GET reads and no provider fetch", async () => {
	const calls = [];
	const env = {
		SCC_SQLITE: {
			getByName() {
				return {
					fetch: async (_url, init) => {
						calls.push(["sqlite", init?.method ?? "GET"]);
						return Response.json(healthySnapshot());
					},
				};
			},
		},
		SCC_AUTH_STATE: {
			getByName() {
				return {
					fetch: async (_url, init) => {
						calls.push(["auth", init?.method ?? "GET"]);
						return Response.json({
							available: true,
							grant_present: false,
							encrypted_credential_healthy: null,
							expected_scopes_valid: null,
							grant_updated_at: null,
							error: null,
						});
					},
				};
			},
		},
		WRITE_BUDGET_PROFILE: "PAID_MIGRATION",
		SCC_COLD_RECOVERY_ENABLED: "false",
	};
	const originalFetch = globalThis.fetch;
	let providerCalls = 0;
	globalThis.fetch = async () => {
		providerCalls += 1;
		throw new Error("provider call forbidden");
	};
	try {
		const report = await getSystemDiagnostic(env, NOW);
		assert.equal(report.overall.status, "HEALTHY");
		assert.deepEqual(calls, [
			["sqlite", "GET"],
			["auth", "GET"],
		]);
		assert.equal(providerCalls, 0);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("serialized output contains no configured secrets or sensitive field names", () => {
	const snapshot = healthySnapshot();
	snapshot.sources.push({
		source_id: "college:blackboard",
		source_type: "BLACKBOARD_ICS",
		source_title: "Blackboard",
		owner: "COLLEGE",
		active: 1,
	});
	snapshot.collector_state.push({
		source_id: "college:blackboard",
		provider: "BLACKBOARD_ICS",
		result_json: JSON.stringify({
			complete: false,
			health: { status: "PROVIDER_UNAVAILABLE" },
		}),
	});
	snapshot.source_health.push({
		source_id: "college:blackboard",
		status: "PROVIDER_UNAVAILABLE",
		last_error: "failed https://example.test/calendar.ics?token=super-secret-value",
		has_last_known_good: 1,
	});
	const serialized = JSON.stringify(diagnose(snapshot));
	assert.doesNotMatch(serialized, /super-secret-value/);
	assert.match(serialized, /REDACTED_URL/);
	for (const forbidden of [
		"refresh_token",
		"client_secret",
		"consumer_secret",
		"bridge_secret",
		"ics_url",
		"feed_url",
	])
		assert.doesNotMatch(serialized, new RegExp(forbidden, "i"));
});

test("MCP registration exposes exactly one comprehensive read-only diagnostic tool", () => {
	assert.equal(SCC_TOOL_NAMES.DIAGNOSE_SYSTEM, "diagnose_system");
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	assert.match(source, /SCC_TOOL_NAMES\.DIAGNOSE_SYSTEM/);
	assert.match(source, /title: "Diagnose SCC Lite System"[\s\S]*?readOnlyHint: true/);
	assert.match(
		source,
		/domainResult\(view === "detailed" \? report : fastDiagnostic\(report\)\)/,
	);
});

test("diagnostics expose an absent optional Stats document without adding an operational warning", () => {
	const snapshot = healthySnapshot();
	snapshot.courses = [
		{
			course_id: "stats",
			course_name: "AP Statistics",
			metadata_json: JSON.stringify({ section_id: "1000000004" }),
		},
	];
	snapshot.collector_state.push({
		source_id: "collector:schoology",
		provider: "SCHOOLOGY",
		last_observed_at: NOW.toISOString(),
		last_complete_at: NOW.toISOString(),
		result_json: JSON.stringify({ complete: true, health: { status: "HEALTHY" } }),
	});
	snapshot.source_health.push({
		source_id: "collector:schoology",
		status: "HEALTHY",
		last_success_at: NOW.toISOString(),
		last_attempt_at: NOW.toISOString(),
		ttl_seconds: 600,
	});
	const report = diagnose(snapshot);
	assert.deepEqual(report.course_coverage[0].teacher_source, {
		expectation: "OPTIONAL",
		status: "NOT_CONFIGURED",
	});
	assert.equal(report.course_coverage[0].coverage_state, "COMPLETE");
	assert.equal(
		report.overall.reasons.some((reason) => /stats|source_not_configured/i.test(reason)),
		false,
	);
	snapshot.source_health[0].status = "INCOMPLETE";
	assert.equal(diagnose(snapshot).course_coverage[0].coverage_state, "INCOMPLETE");
});

test("a failed latest attempt cannot inherit HEALTHY from retained last-known-good content", () => {
	const snapshot = healthySnapshot();
	snapshot.collector_state.push({
		source_id: "collector:schoology",
		provider: "SCHOOLOGY",
		last_observed_at: NOW.toISOString(),
		last_complete_at: "2026-08-29T15:59:00.000Z",
		result_json: JSON.stringify({
			complete: true,
			changed: true,
			observed_at: "2026-08-29T15:59:00.000Z",
			health: { status: "HEALTHY" },
		}),
	});
	snapshot.source_health.push({
		source_id: "collector:schoology",
		status: "INCOMPLETE",
		last_attempt_at: NOW.toISOString(),
		last_success_at: "2026-08-29T15:59:00.000Z",
		ttl_seconds: 600,
		has_last_known_good: 1,
		last_error: "provider unavailable",
	});
	const report = diagnose(snapshot);
	assert.equal(report.collectors.schoology.sources[0].status, "FAILING");
	assert.equal(report.collectors.schoology.sources[0].semantic_result, "FAILED");
	assert.equal(report.collectors.schoology.sources[0].last_known_good_available, true);
	assert.notEqual(report.overall.status, "HEALTHY");
});

test("rotating diagnostics separate successful collection from stale currentness", () => {
	const snapshot = healthySnapshot();
	snapshot.sources.push({
		source_id: "calc",
		course_id: "calc",
		owner: "SCHOOL",
		source_type: "DOC",
		source_title: "BC Week 3",
		active: 1,
	});
	snapshot.source_health.push({
		source_id: "calc",
		status: "DEGRADED",
		last_attempt_at: NOW.toISOString(),
		last_success_at: NOW.toISOString(),
		ttl_seconds: 600,
		metadata_json: JSON.stringify({
			collection_status: "UNCHANGED",
			bridge_request_diagnostic: {
				attempt_count: 2,
				transient_404_retry_occurred: true,
				transient_404_retry_outcome: "SUCCEEDED",
				final_host: "script.googleusercontent.com",
				final_status: 200,
				final_content_type: "application/json",
				final_response_kind: "JSON",
				failure_streak: {
					consecutive_failures: 0,
					current_streak_first_at: null,
					last_failure_at: "2026-08-29T14:00:00.000Z",
					last_failure_code: "bridge_http_404",
					last_failure_status: 404,
				},
			},
			rotation: {
				enabled: true,
				timezone: "America/New_York",
				outcome: "FAILED",
				attempted_at: NOW.toISOString(),
				selected: {
					file_id: "old-document",
					period: { start: "2026-08-17", end: "2026-08-21" },
				},
			},
		}),
	});
	snapshot.source_coverage = [{ source_id: "calc", through_date: "2026-08-21", row_count: 5 }];
	const source = diagnose(snapshot).collectors.school_google_bridge.sources.find(
		(row) => row.source_id === "calc",
	);
	assert.equal(source.status, "STALE_DEGRADED");
	assert.equal(source.rotation.currentness, "STALE");
	assert.equal(source.rotation.active_coverage.through_date, "2026-08-21");
	assert.equal(source.bridge_request_diagnostic.attempt_count, 2);
	assert.equal(source.bridge_request_diagnostic.transient_404_retry_outcome, "SUCCEEDED");
	assert.equal(source.bridge_request_diagnostic.final_host, "script.googleusercontent.com");
	assert.equal(source.bridge_request_diagnostic.failure_streak.consecutive_failures, 0);
	assert.notEqual(source.semantic_result, "FAILED");
	for (const source_policy of [{ discovery: "DISABLED" }, { teacher_source_mode: "STATIC" }]) {
		snapshot.sources.at(-1).metadata_json = JSON.stringify({ source_policy });
		snapshot.source_health.at(-1).metadata_json = "{}";
		snapshot.source_health.at(-1).status = "UNCHANGED";
		const staticSource = diagnose(snapshot).collectors.school_google_bridge.sources.find(
			(row) => row.source_id === "calc",
		);
		assert.equal(staticSource.rotation.currentness, "NOT_APPLICABLE");
		assert.equal(staticSource.status, "HEALTHY");
	}
});

test("agent diagnostic reuses real active diagnostic shape for quiet Google 404 classification", async () => {
	const { agentDiagnostics } = await import("../src/agent-diagnostics.ts");
	const snapshot = healthySnapshot();
	const sourceId = "legacy-source:SCHOOL:1000000003";
	snapshot.sources.push({ source_id: sourceId, owner: "SCHOOL", source_type: "DOC", active: 1 });
	snapshot.collector_state.push({
		source_id: sourceId,
		provider: "SCHOOL_GOOGLE_BRIDGE",
		last_observed_at: NOW.toISOString(),
		last_complete_at: NOW.toISOString(),
		result_json: JSON.stringify({
			complete: true,
			changed: false,
			health: { status: "UNCHANGED" },
		}),
	});
	snapshot.source_health.push({
		source_id: sourceId,
		status: "INCOMPLETE",
		last_attempt_at: NOW.toISOString(),
		last_success_at: NOW.toISOString(),
		ttl_seconds: 600,
		has_last_known_good: 1,
		metadata_json: JSON.stringify({
			collection_status: "PROVIDER_UNAVAILABLE",
			bridge_request_diagnostic: {
				attempt_count: 2,
				transient_404_retry_occurred: true,
				transient_404_retry_outcome: "FAILED",
				final_host: "script.googleusercontent.com",
				final_status: 404,
				final_response_kind: "HTML",
				final_redirected: true,
				failure_streak: {
					consecutive_failures: 1,
					last_failure_code: "bridge_http_404",
					last_failure_status: 404,
					last_failure_at: NOW.toISOString(),
				},
			},
		}),
	});
	const context = {
		coverage_state: "INCOMPLETE",
		coverage_warnings: [
			{
				section_id: "1000000003",
				course_name: "AP Calculus BC",
				warning_code: "bridge_http_404",
				using_last_known_good: true,
				last_success_at: NOW.toISOString(),
			},
		],
	};
	const result = await agentDiagnostics(
		async () => context,
		async () => diagnose(snapshot),
	);
	assert.equal(result.notification, "QUIET_RECHECK");
	assert.deepEqual(
		result.issues.map((i) => i.issue_id),
		["GOOGLE_BRIDGE_REDIRECT_HTML_404"],
	);
});

test("agent projection does not turn expected not-run and unconfigured collectors into failures", async () => {
	const { agentDiagnostics } = await import("../src/agent-diagnostics.ts");
	const result = await agentDiagnostics(
		async () => ({ coverage_state: "COMPLETE" }),
		async () => diagnose(),
	);
	assert.equal(result.overall, "HEALTHY");
	assert.equal(result.notification, "QUIET");
});

test("Google convergence follows sink obligations, including older pending failures, not unrelated mutations", () => {
	const snapshot = healthySnapshot();
	Object.assign(snapshot.outbox, {
		authority_generation: 156,
		google_generation: 155,
		google_required_generation: 156,
		pending: 1,
		failed: 1,
		oldest_pending_at: NOW.toISOString(),
		last_error: "mirror failed",
	});
	assert.equal(diagnose(snapshot).overall.status, "DEGRADED");
	Object.assign(snapshot.outbox, {
		google_generation: 156,
		pending: 0,
		failed: 0,
		oldest_pending_at: null,
		last_error: "",
	});
	assert.equal(diagnose(snapshot).overall.status, "HEALTHY");
	snapshot.outbox.authority_generation = 164;
	assert.equal(diagnose(snapshot).overall.status, "HEALTHY");
	assert.equal(diagnose(snapshot).outbox.converged, true);
	// A newer delivery cannot conceal an older outstanding obligation.
	Object.assign(snapshot.outbox, { pending: 1, failed: 1, oldest_pending_at: NOW.toISOString() });
	assert.equal(diagnose(snapshot).overall.status, "DEGRADED");
});
