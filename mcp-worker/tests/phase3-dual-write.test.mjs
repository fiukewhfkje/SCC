import assert from "node:assert/strict";
import test from "node:test";

import {
	drainGoogleManualOutbox,
	runAuthoritativeManualMutation,
	writeAuthorityMode,
} from "../src/index.ts";

const baseEnv = {
	SCC_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test/exec",
	SCC_APPS_SCRIPT_SHARED_SECRET: "home-shared-secret",
};

function fakeSqlite(handler) {
	return { getByName: () => ({ fetch: handler }) };
}

test("final write authority cannot be switched back to Google", () => {
	for (const value of [undefined, "typo", "GOOGLE_PRIMARY", "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX"])
		assert.equal(writeAuthorityMode(value), "SQLITE_PRIMARY_WITH_GOOGLE_OUTBOX");
});

test("SQLite-first mutation returns the durable commit and never calls Google first", async () => {
	const originalFetch = globalThis.fetch;
	let googleCalls = 0;
	let scheduled;
	const paths = [];
	globalThis.fetch = async () => {
		googleCalls += 1;
		return Response.json({ ok: true });
	};
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (url) => {
			const path = new URL(url).pathname;
			paths.push(path);
			if (path === "/phase6/completion-mutate-v3")
				return Response.json({
					ok: true,
					result: {
						authority: "SQLITE",
						changed: true,
						generation: 9,
						entity_version: 3,
					},
				});
			if (path === "/phase6/outbox/next") return Response.json({ ok: true, entries: [] });
			throw new Error(`unexpected SQLite path ${path}`);
		}),
	};
	try {
		const result = await runAuthoritativeManualMutation(
			env,
			"mark_done",
			{ mutation_id: "mutation_worker_0001", item_key: "phase6:item" },
			"principal",
			Date.now(),
			(job) => {
				scheduled = job;
			},
		);
		assert.equal(result.authority, "SQLITE");
		assert.equal(result.google_mirror.status, "QUEUED_DURABLE");
		assert.equal(googleCalls, 0);
		await scheduled;
		assert.equal(googleCalls, 0);
		assert.deepEqual(paths, ["/phase6/completion-mutate-v3", "/phase6/outbox/next"]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("SQLite-first failure never falls back to a Google mutation", async () => {
	const originalFetch = globalThis.fetch;
	let googleCalls = 0;
	globalThis.fetch = async () => {
		googleCalls += 1;
		return Response.json({ ok: true });
	};
	try {
		await assert.rejects(
			runAuthoritativeManualMutation(
				{
					...baseEnv,
					SCC_SQLITE: fakeSqlite(async () =>
						Response.json(
							{ ok: false, error: "injected SQLite outage" },
							{ status: 503 },
						),
					),
				},
				"mark_done",
				{ item_key: "phase6:item" },
				"principal",
			),
			/injected SQLite outage/,
		);
		assert.equal(googleCalls, 0);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("outbox delivery applies downstream state then acknowledges the exact entity generation", async () => {
	const originalFetch = globalThis.fetch;
	const sqliteCalls = [];
	globalThis.fetch = async () => Response.json({ ok: true, status: "APPLIED", generation: 12 });
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (url, init) => {
			const path = new URL(url).pathname;
			sqliteCalls.push([path, init?.body ? JSON.parse(String(init.body)) : null]);
			if (path === "/phase6/outbox/next")
				return Response.json({
					ok: true,
					entries: [
						{
							generation: 11,
							operation: "mark_done",
							payload: {
								generation: 12,
								entity_key: "legacy_manual_done:phase6:item",
								state: { item_key: "phase6:item", done: false },
							},
						},
					],
				});
			if (path === "/phase6/outbox/ack") return Response.json({ ok: true });
			throw new Error(`unexpected SQLite path ${path}`);
		}),
	};
	try {
		assert.deepEqual(await drainGoogleManualOutbox(env, 4), { pending: 1, delivered: 1 });
		assert.deepEqual(sqliteCalls[1], [
			"/phase6/outbox/ack",
			{
				generation: 11,
				delivered_generation: 12,
				entity_key: "legacy_manual_done:phase6:item",
			},
		]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("an older Durable Object rejects linked completion before any legacy write", async () => {
	const paths = [];
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (url) => {
			const path = new URL(url).pathname;
			paths.push(path);
			if (path === "/phase6/mutate") throw new Error("unsafe legacy write");
			return Response.json({ ok: false, error: "Not found" }, { status: 404 });
		}),
	};
	for (const operation of ["mark_done", "unmark_done"]) {
		await assert.rejects(
			runAuthoritativeManualMutation(
				env,
				operation,
				{
					mutation_id: "rolling_completion_0001",
					item_key: "source:canonical",
					linked_item_keys: ["schoology:event:123"],
				},
				"principal",
			),
			/Not found/,
		);
	}
	assert.deepEqual(paths, ["/phase6/completion-mutate-v3", "/phase6/completion-mutate-v3"]);
});
