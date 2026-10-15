import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { selectRotatingGoogleSource } from "../../src/collectors/schoology-google-discovery.ts";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = JSON.parse(
	fs.readFileSync(path.join(here, "fixtures/import-regression-fixtures.json"), "utf8"),
);

function loadHooks() {
	return {
		selectSource(candidates, previous, now) {
			const configured = /\/d\/([A-Za-z0-9_-]+)/.exec(previous.source_url)?.[1] || "";
			const selected = selectRotatingGoogleSource(
				candidates.map((c) => ({
					fileId: c.google_file_id,
					sourceType: c.google_type,
					title: c.title,
					path: c.schoology_path,
					url: c.google_url,
					order: c.order,
				})),
				configured,
				now,
			);
			return {
				candidate: selected && {
					google_file_id: selected.fileId,
					google_type: selected.sourceType,
				},
			};
		},
	};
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
