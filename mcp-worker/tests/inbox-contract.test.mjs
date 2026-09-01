import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	GET_INBOX_ENTRIES_TOOL_DESCRIPTION,
	RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION,
	SCC_TOOL_NAMES,
	getInboxEntries,
	resolveInboxEntries,
} from "../src/index.ts";

test("the two additive SCC Inbox MCP tools expose the intended contract", () => {
	assert.equal(SCC_TOOL_NAMES.GET_INBOX_ENTRIES, "get_inbox_entries");
	assert.equal(SCC_TOOL_NAMES.RESOLVE_INBOX_ENTRIES, "resolve_inbox_entries");
	assert.match(GET_INBOX_ENTRIES_TOOL_DESCRIPTION, /NEW/);
	assert.match(GET_INBOX_ENTRIES_TOOL_DESCRIPTION, /does not parse|without.*interpret/i);
	assert.match(RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION, /APPLIED.*DISMISSED/);
	assert.match(RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION, /mutation_id/i);
	assert.match(RESOLVE_INBOX_ENTRIES_TOOL_DESCRIPTION, /only inbox_entries/i);
});

test("Inbox MCP registration preserves bounded read and explicit resolution schemas", () => {
	const source = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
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
	assert.deepEqual(await getInboxEntries(fakeEnv, 12), { entries: [] });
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
