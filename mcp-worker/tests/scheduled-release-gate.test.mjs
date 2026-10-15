import assert from "node:assert/strict";
import test from "node:test";
import { scheduledCollectionGate } from "../scripts/verify-scheduled-collectors.mjs";

const version = "fixture-version";
const commit = "a".repeat(40);
const since = "2026-10-15T20:25:00Z";
const evaluate = () => scheduledCollectionGate({ since, version, commit });
function diagnostic(at, overrides = {}) {
	return {
		deployment: { worker_version_id: version, worker_git_commit: commit },
		overall: { status: "HEALTHY" },
		integrity: { ok: true },
		collectors: Object.fromEntries(
			["home_google", "school_google_bridge", "schoology", "blackboard_ics"].map(
				(provider) => [
					provider,
					{
						enabled: true,
						configured: true,
						sources: [
							{
								source_id: provider,
								enabled: true,
								status: "HEALTHY",
								stale: false,
								last_attempt_at: at,
								last_success_at: at,
								...(overrides[provider] ?? {}),
							},
						],
					},
				],
			),
		),
	};
}

test("cached healthy data and repeated reads cannot pass the scheduled release gate", () => {
	const check = evaluate();
	assert.equal(check(diagnostic("2026-10-15T20:20:30Z")).status, "WAITING");
	for (const at of ["20:30:30", "20:30:30", "20:31:30"])
		assert.equal(check(diagnostic(`2026-10-15T${at}Z`)).status, "WAITING");
	assert.equal(check(diagnostic("2026-10-15T20:40:30Z")).status, "PASS");
});

test("every provider must refresh successfully in consecutive slots", () => {
	const check = evaluate();
	check(diagnostic("2026-10-15T20:30:30Z"));
	assert.equal(
		check(
			diagnostic("2026-10-15T20:40:30Z", {
				schoology: { last_success_at: "2026-10-15T20:30:30Z" },
			}),
		).status,
		"WAITING",
	);
	assert.equal(check(diagnostic("2026-10-15T20:50:30Z")).status, "WAITING");
	assert.equal(check(diagnostic("2026-10-15T21:00:30Z")).status, "PASS");
});

test("wrong deployments, missing providers and invalid integrity cannot pass", () => {
	const check = evaluate();
	const data = diagnostic("2026-10-15T20:30:30Z");
	assert.throws(() => check({ ...data, deployment: {} }), /version mismatch/);
	assert.throws(
		() => check({ ...data, deployment: { ...data.deployment, worker_git_commit: "wrong" } }),
		/commit mismatch/,
	);
	check(data);
	const missing = structuredClone(data);
	delete missing.collectors.schoology;
	assert.throws(() => check(missing), /absent or disabled/);
	const bad = diagnostic("2026-10-15T20:40:30Z");
	bad.integrity.ok = false;
	assert.equal(check(bad).status, "WAITING");
	bad.integrity.ok = true;
	assert.equal(check(bad).status, "PASS");
});
