import assert from "node:assert/strict";
import test from "node:test";

import { sqliteSnapshotsMatch } from "../src/index.ts";

test("Phase 2 post-backfill validation rejects a changed Google source snapshot", () => {
	const first = { source_hash: "a".repeat(64) };
	assert.equal(sqliteSnapshotsMatch(first, { source_hash: "a".repeat(64) }), true);
	assert.equal(sqliteSnapshotsMatch(first, { source_hash: "b".repeat(64) }), false);
	assert.equal(sqliteSnapshotsMatch(first, {}), false);
});
