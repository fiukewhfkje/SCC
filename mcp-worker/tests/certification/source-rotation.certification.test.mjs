import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const workerRoot = path.resolve(here, "../..");
const repositoryRoot = path.resolve(workerRoot, "..");
const fixtures = JSON.parse(
	fs.readFileSync(path.join(here, "fixtures/import-regression-fixtures.json"), "utf8"),
);

function formatDate(date, timeZone, pattern) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone,
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hourCycle: "h23",
		})
			.formatToParts(date)
			.map((part) => [part.type, part.value]),
	);
	if (pattern === "yyyy") return parts.year;
	if (pattern === "M") return String(Number(parts.month));
	if (pattern === "yyyy-MM-dd") return `${parts.year}-${parts.month}-${parts.day}`;
	if (pattern === "yyyy-MM-dd'T'HH:mm:ss'Z'")
		return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}Z`;
	throw new Error(`Unsupported certification test format: ${pattern}`);
}

function loadHooks() {
	const context = {
		console,
		Utilities: {
			formatDate,
			getUuid: () => "fixture-uuid",
			Charset: { UTF_8: "UTF_8" },
			DigestAlgorithm: { SHA_256: "SHA_256" },
			computeDigest: (_algorithm, value) =>
				Array.from(crypto.createHash("sha256").update(String(value), "utf8").digest()),
		},
	};
	vm.createContext(context);
	vm.runInContext(
		fs.readFileSync(path.join(repositoryRoot, "SCC_Lite_Main.gs"), "utf8"),
		context,
		{ filename: "SCC_Lite_Main.gs" },
	);
	return context.SCC_LITE_TEST_HOOKS;
}

test("F3 generic weekly discovery selects the newly authoritative current/next source", () => {
	const fixture = fixtures.rotation;
	const hooks = loadHooks();
	const configured = fixture.candidates.find(
		(candidate) => candidate.google_file_id === fixture.configured_file_id,
	);
	const previous = {
		enabled: true,
		source_url: configured.url,
		source_type: "DOC",
		source_title: configured.name,
		owner: "SCHOOL",
	};
	const candidates = fixture.candidates.map((candidate, index) => ({
		google_url: candidate.url,
		google_file_id: candidate.google_file_id,
		google_type: "DOC",
		title: candidate.name,
		schoology_path: `Weekly materials / ${candidate.name}`,
		order: index + 1,
	}));
	const selected = hooks.selectSource(candidates, previous, new Date(fixture.now));
	assert.equal(selected.candidate.google_file_id, fixture.expected_file_id);
	assert.equal(selected.candidate.google_type, "DOC");
});

test("F3 selector control advances to the same source once its week has begun", () => {
	const fixture = fixtures.rotation;
	const hooks = loadHooks();
	const configured = fixture.candidates.find(
		(candidate) => candidate.google_file_id === fixture.configured_file_id,
	);
	const selected = hooks.selectSource(
		fixture.candidates.map((candidate, index) => ({
			google_url: candidate.url,
			google_file_id: candidate.google_file_id,
			google_type: "DOC",
			title: candidate.name,
			schoology_path: `Weekly materials / ${candidate.name}`,
			order: index + 1,
		})),
		{
			enabled: true,
			source_url: configured.url,
			source_type: "DOC",
			source_title: configured.name,
			owner: "SCHOOL",
		},
		new Date("2026-08-31T16:00:00.000Z"),
	);
	assert.equal(selected.candidate.google_file_id, fixture.expected_file_id);
});
