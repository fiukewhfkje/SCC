import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const workerDir = fileURLToPath(new URL("../", import.meta.url));
const passed = {
	success: true,
	numTotalTests: 15,
	numPassedTests: 15,
	numFailedTests: 0,
	numPendingTests: 0,
};

function runCertification(report, status = 0) {
	const directory = mkdtempSync(path.join(tmpdir(), "scc-certification-runner-"));
	try {
		const bin = path.join(directory, "bin");
		mkdirSync(bin);
		const reportFile = path.join(directory, "report.json");
		writeFileSync(reportFile, typeof report === "string" ? report : JSON.stringify(report));
		// Simulate CI's colored display. The structured result, not this text,
		// must decide the gate. Rotation still executes its real two fixtures.
		writeFileSync(
			path.join(bin, "npx"),
			`#!/bin/sh
for argument in "$@"; do
  case "$argument" in
    --outputFile.json=*) cp "$SCC_TEST_REPORT" "\${argument#--outputFile.json=}" ;;
  esac
done
printf '\\033[32mTests\\033[0m \\033[32m15 passed\\033[0m (15)\\n'
exit "$SCC_TEST_STATUS"
`,
			{ mode: 0o755 },
		);
		const environment = {
			...process.env,
			PATH: `${bin}${path.delimiter}${process.env.PATH}`,
			SCC_TEST_REPORT: reportFile,
			SCC_TEST_STATUS: String(status),
		};
		// The subprocess starts its own Node test runner for source rotation.
		delete environment.NODE_TEST_CONTEXT;
		return spawnSync("bash", ["scripts/run-certification.sh"], {
			cwd: workerDir,
			env: environment,
			encoding: "utf8",
			timeout: 15_000,
		});
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

test("certification accepts passing structured results even when display output contains ANSI colors", () => {
	const result = runCertification(passed);
	assert.equal(result.status, 0, result.stdout + result.stderr);
	assert.match(result.stdout, /Overall: PASS \(17\/17/);
});

test("certification fails closed on missing cases, skipped/failed tests, invalid reports, or runner failure", () => {
	for (const [report, status] of [
		[{ ...passed, numTotalTests: 14, numPassedTests: 14 }, 0],
		[{ ...passed, success: false, numPassedTests: 14, numFailedTests: 1 }, 0],
		[{ ...passed, numPassedTests: 14, numPendingTests: 1 }, 0],
		["not-json", 0],
		[passed, 1],
	]) {
		const result = runCertification(report, status);
		assert.equal(result.status, 1, result.stdout + result.stderr);
		assert.match(result.stdout, /Overall: FAIL/);
	}
});
