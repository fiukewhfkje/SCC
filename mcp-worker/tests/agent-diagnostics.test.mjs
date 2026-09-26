import { test } from "node:test";
import assert from "node:assert/strict";
import { agentDiagnostics, agentHealth } from "../src/agent-diagnostics.ts";
const time = "2026-09-26T12:00:00.000Z";
const context = () => ({
	coverage_state: "COMPLETE",
	system_health: "HEALTHY",
	timezone: "America/New_York",
	coverage_warnings: [],
});
const system = () => ({
	overall: { status: "HEALTHY", reasons: [] },
	authority: { reachable: true },
	integrity: { ok: true },
	collectors: Object.fromEntries(
		["school_google_bridge", "home_google", "schoology", "blackboard_ics", "canvas"].map(
			(n) => [n, { status: "HEALTHY", sources: [] }],
		),
	),
});
const diagnose = (c = context(), s = system()) =>
	agentDiagnostics(
		async () => c,
		async () => s,
	);
function transient(count = 1) {
	const c = context(),
		s = system();
	c.coverage_state = "INCOMPLETE";
	c.coverage_warnings = [
		{
			section_id: "1000000003",
			course_name: "AP Calculus BC",
			warning_code: "bridge_http_404",
			using_last_known_good: true,
			last_success_at: time,
		},
	];
	s.overall = { status: "DEGRADED", reasons: ["school_google_bridge collector is failing."] };
	s.collectors.school_google_bridge = {
		status: "FAILING",
		sources: [
			{
				source_id: "legacy-source:SCHOOL:1000000003",
				enabled: true,
				status: "FAILING",
				health: "INCOMPLETE",
				semantic_result: "FAILED",
				stale: false,
				last_attempt_at: time,
				last_success_at: time,
				last_known_good_available: true,
				health_evidence: { active: { affects_verdict: true } },
				bridge_request_diagnostic: {
					attempt_count: 2,
					transient_404_retry_occurred: true,
					transient_404_retry_outcome: "FAILED",
					final_host: "script.googleusercontent.com",
					final_status: 404,
					final_response_kind: "HTML",
					final_redirected: true,
					failure_streak: {
						consecutive_failures: count,
						last_failure_code: "bridge_http_404",
						last_failure_status: 404,
						last_failure_at: time,
					},
				},
			},
		],
	};
	return { c, s, source: s.collectors.school_google_bridge.sources[0] };
}
test("healthy health is cheap and healthy diagnostics are quiet", async () => {
	assert.deepEqual(await agentHealth(async () => context()), {
		ok: true,
		overall: "HEALTHY",
		coverage_state: "COMPLETE",
		timezone: "America/New_York",
		diagnostics_recommended: false,
	});
	const d = await diagnose();
	assert.equal(d.overall, "HEALTHY");
	assert.equal(d.notification, "QUIET");
	assert.deepEqual(d.issues, []);
});
test("degraded health recommends diagnostics without misrepresenting read availability", async () => {
	const c = context();
	c.coverage_state = "INCOMPLETE";
	const h = await agentHealth(async () => c);
	assert.equal(h.ok, true);
	assert.equal(h.overall, "DEGRADED");
	assert.equal(h.diagnostics_recommended, true);
});
test("exact isolated redirected Google 404 is recognized and quiet", async () => {
	const { c, s } = transient();
	const d = await diagnose(c, s);
	assert.equal(d.issues.length, 1);
	assert.equal(d.issues[0].issue_id, "GOOGLE_BRIDGE_REDIRECT_HTML_404");
	assert.equal(d.notification, "QUIET_RECHECK");
	assert.equal(d.coverage_state, "INCOMPLETE");
	assert.deepEqual(d.unknown_issues, []);
});
test("recovered transient is absent on recheck and does not create an incident", async () => {
	const { c, s } = transient();
	await diagnose(c, s);
	const healed = system();
	healed.collectors.school_google_bridge.sources = [
		{
			status: "HEALTHY",
			bridge_request_diagnostic: {
				transient_404_retry_occurred: true,
				transient_404_retry_outcome: "SUCCEEDED",
			},
		},
	];
	assert.deepEqual((await diagnose(context(), healed)).issues, []);
});
test("persistent known failures stay visible and notify", async () => {
	const { c, s } = transient(2);
	const d = await diagnose(c, s);
	assert.equal(d.notification, "NOTIFY");
	assert.equal(d.issues[0].known_issue, true);
	assert.equal(d.issues[0].persistence, "PERSISTENT_COLLECTOR_FAILURES");
});
test("currentness is a known coverage condition, not proof of transient HTTP failure", async () => {
	const c = context();
	c.coverage_state = "INCOMPLETE";
	c.coverage_warnings = [
		{
			section_id: "1000000003",
			course_name: "AP Calculus BC",
			warning_code: "SOURCE_CURRENTNESS_STALE",
			using_last_known_good: true,
			last_success_at: time,
		},
	];
	const d = await diagnose(c);
	assert.equal(d.issues[0].known_issue, true);
	assert.equal(d.issues[0].transient_expected, false);
	assert.equal(d.issues[0].affected_layer, "upstream_source");
	assert.equal(d.notification, "NOTIFY");
	assert.equal(d.coverage_state, "INCOMPLETE");
	c.coverage_warnings[0].section_id = "different";
	assert.equal((await diagnose(c)).issues[0].known_issue, false);
});
test("generic 403, JSON/auth failure, wrong host or old retry evidence is never called known transient", async () => {
	for (const patch of [
		{ final_status: 403 },
		{ final_response_kind: "JSON" },
		{ final_host: "evil.test" },
		{ transient_404_retry_outcome: "SUCCEEDED" },
		{ final_redirected: false },
	]) {
		const { c, s, source } = transient();
		Object.assign(source.bridge_request_diagnostic, patch);
		const d = await diagnose(c, s);
		assert.equal(d.notification, "NOTIFY");
		assert.ok(d.issues.every((i) => !i.known_issue));
	}
	const { c, s, source } = transient();
	source.last_attempt_at = "2026-09-26T13:00:00.000Z";
	assert.equal((await diagnose(c, s)).notification, "NOTIFY");
});
test("unrelated unknown or integrity issue prevents quiet transient treatment", async () => {
	for (const failure of ["integrity", "unknown", "context"]) {
		const { c, s } = transient();
		if (failure === "integrity") s.integrity.ok = false;
		else if (failure === "unknown") s.overall.reasons.push("Unexpected secret internal reason");
		else c.coverage_warnings.push({ warning_code: "INTERNAL", section_id: "other" });
		const d = await diagnose(c, s);
		assert.equal(d.notification, "NOTIFY");
		assert.ok(d.unknown_issues.length > 0);
	}
});
test("missing last-known-good, stale data, unknown checks and truncated evidence cannot be quiet", async () => {
	for (const patch of [
		{ stale: true },
		{ stale: undefined },
		{ last_known_good_available: false },
	]) {
		const { c, s, source } = transient();
		Object.assign(source, patch);
		assert.equal((await diagnose(c, s)).notification, "NOTIFY");
	}
	const { c, s } = transient();
	s.collectors.home_google = {};
	assert.equal((await diagnose(c, s)).notification, "NOTIFY");
	c.coverage_warnings = Array.from({ length: 40 }, () => c.coverage_warnings[0]);
	assert.ok((await diagnose(c, s)).issues.some((i) => i.issue_id === "DIAGNOSTICS_TRUNCATED"));
});
test("unknown signals, secrets, paths, SQL and raw errors never escape the projection", async () => {
	const marker =
		"SECRET_CANARY /Users/private/credentials SELECT * FROM secrets https://private.test/token";
	const c = context();
	c.coverage_state = "INCOMPLETE";
	c.coverage_warnings = [
		{
			section_id: marker,
			course_name: marker,
			warning_code: marker,
			last_success_at: marker,
			message: marker,
		},
	];
	const s = system();
	s.raw = marker;
	s.overall = { status: "DEGRADED", reasons: [marker] };
	s.deployment = { worker_version_id: marker };
	const d = await diagnose(c, s);
	assert.ok(d.unknown_issues.length);
	assert.doesNotMatch(JSON.stringify(d), /SECRET_CANARY|\/Users|SELECT|private.test/);
	const failed = await agentDiagnostics(
		async () => {
			throw Error(marker);
		},
		async () => {
			throw Error(marker);
		},
	);
	assert.equal(failed.overall, "ACTION_REQUIRED");
	assert.doesNotMatch(JSON.stringify(failed), /SECRET_CANARY/);
});
test("stable instance identity ignores observation time and arbitrary metadata", async () => {
	const { c, s, source } = transient();
	const a = await diagnose(c, s);
	source.last_success_at = "2026-09-26T11:59:00.000Z";
	c.coverage_warnings[0].last_success_at = source.last_success_at;
	const b = await diagnose(c, s);
	assert.equal(a.issues[0].instance_id, b.issues[0].instance_id);
});
test("retired historical health cannot override healthy active collector verdict", async () => {
	const s = system();
	s.collectors.school_google_bridge.sources = [
		{
			status: "HEALTHY",
			health_evidence: {
				historical: [
					{ role: "RETIRED_HISTORICAL", affects_verdict: false, status: "FAILING" },
				],
			},
		},
	];
	assert.equal((await diagnose(context(), s)).overall, "HEALTHY");
});
test("incomplete coverage without warnings remains unknown, not empty work", async () => {
	const c = context();
	c.coverage_state = "INCOMPLETE";
	const d = await diagnose(c);
	assert.equal(d.overall, "DEGRADED");
	assert.match(d.issues[0].summary, /do not infer no work/);
	assert.equal(d.notification, "NOTIFY");
});
