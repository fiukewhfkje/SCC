import { readFileSync } from "node:fs";

try {
	const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
	const expected = Number(process.argv[3]);
	if (
		!Number.isSafeInteger(expected) ||
		expected < 1 ||
		report.success !== true ||
		report.numTotalTests !== expected ||
		report.numPassedTests !== expected ||
		report.numFailedTests !== 0 ||
		report.numPendingTests !== 0
	)
		process.exitCode = 1;
} catch {
	console.error("Worker certification report is missing or invalid");
	process.exitCode = 1;
}
