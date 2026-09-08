import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	GET_INBOX_ENTRIES_TOOL_DESCRIPTION,
	IMPORT_CAPTURED_ITEMS_TOOL_DESCRIPTION,
	RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION,
	SCC_TOOL_NAMES,
	getInboxEntries,
	importCapturedItems,
	resolveInboxEntries,
} from "../src/index.ts";

test("the SCC Inbox MCP tools expose preview, explicit import, and resolution contracts", () => {
	assert.equal(SCC_TOOL_NAMES.GET_INBOX_ENTRIES, "get_inbox_entries");
	assert.equal(SCC_TOOL_NAMES.RESOLVE_INBOX_ENTRIES, "resolve_inbox_entries");
	assert.equal(SCC_TOOL_NAMES.IMPORT_CAPTURED_ITEMS, "import_captured_items");
	assert.match(GET_INBOX_ENTRIES_TOOL_DESCRIPTION, /NEW/);
	assert.match(GET_INBOX_ENTRIES_TOOL_DESCRIPTION, /does not parse|without.*interpret/i);
	assert.match(GET_INBOX_ENTRIES_TOOL_DESCRIPTION, /schedule_hint/);
	assert.match(GET_INBOX_ENTRIES_TOOL_DESCRIPTION, /contextual only.*never authoritative/i);
	assert.match(RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION, /APPLIED.*DISMISSED/);
	assert.match(RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION, /mutation_id/i);
	assert.match(RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION, /only inbox_entries/i);
	assert.match(IMPORT_CAPTURED_ITEMS_TOOL_DESCRIPTION, /only when the user explicitly asks/i);
	assert.match(IMPORT_CAPTURED_ITEMS_TOOL_DESCRIPTION, /startup.*schedules.*polling/i);
	assert.match(IMPORT_CAPTURED_ITEMS_TOOL_DESCRIPTION, /mutation_id is required/i);
});

test("Inbox MCP registration preserves bounded read and explicit resolution schemas", () => {
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	const sqlite = readFileSync(new URL("../src/scc-sqlite.ts", import.meta.url), "utf8");
	assert.match(
		source,
		/GET_INBOX_ENTRIES[\s\S]*?limit: z\.number\(\)\.int\(\)\.min\(1\)\.max\(100\)\.optional\(\)/,
	);
	assert.match(
		source,
		/RESOLVE_INBOX_ENTRIES[\s\S]*?entry_ids:[\s\S]*?\.min\(1\)\.max\(100\)[\s\S]*?z\.enum\(\["APPLIED", "DISMISSED"\]\)/,
	);
	assert.match(source, /title: "Get SCC Inbox Entries"[\s\S]*?readOnlyHint: true/);
	assert.match(source, /title: "Resolve SCC Inbox Entries"[\s\S]*?readOnlyHint: false/);
	assert.match(
		source,
		/IMPORT_CAPTURED_ITEMS[\s\S]*?mutation_id: z\.string\(\)\.regex[\s\S]*?limit: z\.number\(\)\.int\(\)\.min\(1\)\.max\(100\)/,
	);
	assert.match(source, /title: "Import Captured Items"[\s\S]*?destructiveHint: true/);
	assert.match(
		sqlite,
		/SELECT id, created_at, captured_at, raw_text, source FROM inbox_entries WHERE status = 'NEW'/,
	);
	assert.match(sqlite, /ALTER TABLE inbox_entries ADD COLUMN captured_at TEXT/);
	assert.match(source, /captured_at\?: unknown/);
	assert.doesNotMatch(
		source.slice(
			source.indexOf("export async function handleInboxCapture"),
			source.indexOf("export async function refreshBlackboardIcs"),
		),
		/schedule_hint|resolveScheduleHint|decorateInboxEntry/,
	);
});

test("Inbox Worker helpers use one local Durable Object call and no provider", async () => {
	const calls = [];
	const fakeEnv = {
		SCC_SQLITE: {
			getByName() {
				return {
					async fetch(url, init) {
						calls.push({ url: String(url), init });
						if (String(url).includes("/inbox/entries"))
							return Response.json({ ok: true, entries: [] });
						return Response.json({
							ok: true,
							result: { changed: true, entries: [{ id: "inbox:test" }] },
						});
					},
				};
			},
		},
	};
	assert.deepEqual(await getInboxEntries(fakeEnv, 12), { entries: [], count: 0, has_more: false });
	await resolveInboxEntries(
		fakeEnv,
		{ entry_ids: ["inbox:test"], status: "APPLIED", mutation_id: "inbox_contract_mutation" },
		"test-user",
	);
	assert.equal(calls.length, 2);
	assert.match(calls[0].url, /\/inbox\/entries\?limit=12$/);
	assert.match(calls[1].url, /\/inbox\/resolve$/);
	assert.deepEqual(JSON.parse(calls[1].init.body), {
		entry_ids: ["inbox:test"],
		status: "APPLIED",
		mutation_id: "inbox_contract_mutation",
		updated_by: "test-user",
	});
});

test("explicit Inbox import uses one atomic Durable Object mutation and a required idempotency key", async () => {
	const calls = [];
	const fakeEnv = {
		SCC_SQLITE: {
			getByName() {
				return {
					async fetch(url, init) {
						calls.push({ url: String(url), init });
						return Response.json({
							ok: true,
							result: {
								entries: [{ id: "inbox:test", raw_text: "raw" }],
								imported_count: 1,
							},
						});
					},
				};
			},
		},
	};
	const result = await importCapturedItems(
		fakeEnv,
		{ mutation_id: "explicit_import_123", limit: 25 },
		"test-user",
	);
	assert.equal(result.imported_count, 1);
	assert.equal(typeof result.timing_ms.worker_total, "number");
	assert.equal(typeof result.timing_ms.sqlite_round_trip, "number");
	assert.equal(calls.length, 1);
	assert.match(calls[0].url, /\/inbox\/import$/);
	assert.deepEqual(JSON.parse(calls[0].init.body), {
		mutation_id: "explicit_import_123",
		limit: 25,
		updated_by: "test-user",
	});
});

test("Inbox read and import responses decorate rows with contextual schedule hints", async () => {
	const calls = [];
	const fakeEnv = {
		SCC_SQLITE: {
			getByName() {
				return {
					async fetch(url) {
						calls.push(String(url));
						if (String(url).includes("/inbox/entries"))
							return Response.json({
								ok: true,
								entries: [
									{
										id: "inbox:preview",
										created_at: "2026-09-01T12:40:00.000Z",
										received_at: "2026-09-01T12:40:00.000Z",
										captured_at: null,
										raw_text: "physics worksheet",
										source: "apple-watch",
										status: "NEW",
									},
								],
							});
						return Response.json({
							ok: true,
							result: {
								entries: [
									{
										id: "inbox:imported",
										created_at: "2026-09-01T12:40:00.000Z",
										received_at: "2026-09-01T12:40:00.000Z",
										captured_at: null,
										raw_text: "physics worksheet",
										source: "apple-watch",
									},
								],
								imported_count: 1,
							},
						});
					},
				};
			},
		},
	};

	const preview = await getInboxEntries(fakeEnv, 10);
	assert.equal(preview.entries[0].schedule_hint.activity, "AP Physics 1");
	assert.equal(preview.entries[0].schedule_hint.basis, "received_timestamp");
	assert.equal(preview.entries[0].schedule_hint.authoritative, false);

	const imported = await importCapturedItems(
		fakeEnv,
		{ mutation_id: "explicit_import_schedule", limit: 1 },
		"test-user",
	);
	assert.equal(imported.entries[0].schedule_hint.activity, "AP Physics 1");
	assert.equal(imported.entries[0].schedule_hint.authoritative, false);
	assert.equal(calls.length, 2);
});

test("Inbox code has no provider, semantic, scheduler, or canonical-task mutation coupling", () => {
	const sqlite = readFileSync(new URL("../src/scc-sqlite.ts", import.meta.url), "utf8");
	const start = sqlite.indexOf("\tprivate inboxEntryResult(");
	const end = sqlite.indexOf("\n\tmutateManual(", start);
	assert.ok(start > 0 && end > start);
	const implementation = sqlite.slice(start, end);
	for (const forbidden of [
		"Schoology",
		"Blackboard",
		"AppsScript",
		"manual_tasks",
		"manual_done",
		"source_context",
		"work_items",
		"reconciliation",
		"setAlarm",
		"fetch\\(",
	]) {
		assert.doesNotMatch(implementation, new RegExp(forbidden, "i"), forbidden);
	}
});

test("no scheduler, startup, collector, or unrelated MCP path invokes explicit capture import", () => {
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
	const scheduledStart = source.indexOf("export async function scheduled(");
	const scheduledEnd = source.indexOf("\nexport default", scheduledStart);
	assert.ok(scheduledStart > 0 && scheduledEnd > scheduledStart);
	assert.doesNotMatch(
		source.slice(scheduledStart, scheduledEnd),
		/importCapturedItems|\/inbox\/import/,
	);
	assert.equal((source.match(/importCapturedItems\(env,/g) || []).length, 1);
});
