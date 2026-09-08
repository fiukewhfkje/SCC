import test from "node:test";
import assert from "node:assert/strict";
import { discoverInitialSchoolSources } from "../src/collectors/initial-source-discovery.ts";
import { selectInitialGoogleSource } from "../src/collectors/schoology-google-discovery.ts";
const candidate = {
	fileId: "statsSchedule",
	sourceType: "DOC",
	title: "AP Statistics syllabus",
	url: "https://docs.google.com/document/d/statsSchedule/edit",
	path: "Resources",
	order: 0,
};
const input = {
	courses: [
		{
			course_id: "stats",
			lms: "SCHOOLOGY",
			active: 1,
			metadata_json: JSON.stringify({ section_id: "1000000004" }),
		},
	],
	sources: [],
	now: new Date("2026-09-07T12:00:00Z"),
	consumer_key: "test",
	consumer_secret: "test",
	bridge_url: "https://example.invalid",
	bridge_secret: "test",
};
test("optional Stats source can be discovered and adopted through the authenticated bridge adapter", async () => {
	let target, adopted;
	const result = await discoverInitialSchoolSources(input, {
		discover: async ({ sectionId }) => {
			assert.equal(sectionId, "1000000004");
			return [candidate];
		},
		collect: async (args) => {
			target = args.target;
			assert.equal(args.bridge_secret, "test");
			return { complete: true, provider_metadata: { file_id: args.target.file_id } };
		},
		ingest: async (result) => {
			adopted = result;
			return { ok: true, status: "APPLIED" };
		},
	});
	assert.equal(result[0].discovery_state, "ADOPTED");
	assert.equal(target.file_id, candidate.fileId);
	assert.equal(target.section_id, "1000000004");
	assert.equal(adopted.provider_metadata.source_url, candidate.url);
});
test("initial adoption is fail closed and respects its daily slot and existing sources", async () => {
	let reads = 0,
		writes = 0;
	const deps = {
		discover: async () => {
			reads++;
			return [candidate];
		},
		collect: async () => ({ complete: false }),
		ingest: async () => {
			writes++;
			return { ok: true };
		},
	};
	assert.deepEqual(
		await discoverInitialSchoolSources(
			{ ...input, now: new Date("2026-09-07T13:00:00Z") },
			deps,
		),
		[],
	);
	assert.deepEqual(
		await discoverInitialSchoolSources(
			{ ...input, sources: [{ course_id: "stats", source_type: "DOC", active: 1 }] },
			deps,
		),
		[],
	);
	assert.equal(reads, 0);
	assert.equal(
		(await discoverInitialSchoolSources(input, deps))[0].discovery_state,
		"CANDIDATE_UNAVAILABLE",
	);
	assert.equal(writes, 0);
});
test("initial source selection rejects ambiguous, weak and future-only evidence", () => {
	assert.equal(
		selectInitialGoogleSource([candidate, { ...candidate, fileId: "second" }], input.now),
		null,
	);
	assert.equal(selectInitialGoogleSource([{ ...candidate, title: "Book HW" }], input.now), null);
	assert.equal(
		selectInitialGoogleSource(
			[{ ...candidate, title: "Weekly Schedule 10/1-10/7" }],
			input.now,
		),
		null,
	);
	assert.equal(
		selectInitialGoogleSource([candidate, candidate], input.now)?.fileId,
		candidate.fileId,
	);
});
