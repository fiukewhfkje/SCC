import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
	handleSchoolBridgeRelay,
	handleSqliteMirrorNotification,
	runAppsScriptMutation,
} from "../src/index.ts";

const baseEnv = {
	SCC_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test/exec",
	SCC_APPS_SCRIPT_SHARED_SECRET: "home-shared-secret",
	SCHOOL_BRIDGE_SECRET: "school-shared-secret",
};

function fakeSqlite(handler) {
	return { getByName: () => ({ fetch: handler }) };
}

test("all Google mutation categories mirror only after an authoritative success", async () => {
	const originalFetch = globalThis.fetch;
	const mirrored = [];
	globalThis.fetch = async (input) => {
		const url = new URL(String(input));
		if (url.hostname === "script.google.com") {
			return Response.json({
				ok: true,
				result: { operation: url.searchParams.get("op"), timing_ms: { backend_total: 7 } },
				mirror_snapshot: { exact: "authoritative-result" },
			});
		}
		throw new Error(`unexpected fetch ${url}`);
	};
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (_url, init) => {
			const body = JSON.parse(String(init.body));
			mirrored.push(body.category);
			assert.deepEqual(body.snapshot, { exact: "authoritative-result" });
			return Response.json({
				ok: true,
				accepted: true,
				status: "COMPLETED",
				source_hash: "a".repeat(64),
			});
		}),
	};
	try {
		const cases = [
			["mark_done", "legacy_manual_done"],
			["unmark_done", "legacy_manual_done"],
			["set_manual_note", "manual_note"],
			["set_work_status", "manual_state"],
			["import_course_plan", "course_plan_import"],
			["resolve_blackboard_due_conflict", "reconciliation"],
			["sync_ics", "blackboard_ics"],
			["record_ics_health", "blackboard_ics"],
		];
		for (const [operation, category] of cases) {
			const result = await runAppsScriptMutation(env, operation, { fixture: true });
			assert.equal(result.mirror.in_sync, true);
			assert.equal(result.mirror.category, category);
		}
		assert.deepEqual(
			mirrored,
			cases.map((entry) => entry[1]),
		);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("foreground writes queue a reliable post-response snapshot mirror", async () => {
	const originalFetch = globalThis.fetch;
	let scheduled;
	const appsOperations = [];
	globalThis.fetch = async (input) => {
		const url = new URL(String(input));
		appsOperations.push([url.searchParams.get("op"), url.searchParams.get("to")]);
		if (url.searchParams.get("op") === "sqlite_mirror_snapshot") {
			return Response.json({ ok: true, snapshot: { exact: "post-write-google-state" } });
		}
		return Response.json({
			ok: true,
			result: { operation: "set_manual_note", changed: false },
			mirror_delivery: "WORKER_WAIT_UNTIL",
		});
	};
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (_url, init) => {
			assert.deepEqual(JSON.parse(String(init.body)).snapshot, {
				exact: "post-write-google-state",
			});
			return Response.json({
				ok: true,
				accepted: true,
				status: "COMPLETED",
				source_hash: "b".repeat(64),
			});
		}),
	};
	try {
		const result = await runAppsScriptMutation(
			env,
			"set_manual_note",
			{},
			Date.now(),
			(promise) => {
				scheduled = promise;
			},
		);
		assert.deepEqual(result.mirror, {
			status: "QUEUED",
			in_sync: null,
			category: "manual_note",
		});
		assert.deepEqual(appsOperations[0], ["set_manual_note", "deferred_sqlite_mirror"]);
		await scheduled;
		assert.deepEqual(appsOperations[1], ["sqlite_mirror_snapshot", ""]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("a SQLite failure preserves the confirmed Google result and records degradation", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () =>
		Response.json({
			ok: true,
			result: { operation: "set_work_status", status: "DONE", changed: true },
			mirror_snapshot: { exact: "saved-google-state" },
		});
	const paths = [];
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (url) => {
			paths.push(new URL(url).pathname);
			if (String(url).endsWith("/phase3/mirror"))
				return Response.json(
					{ ok: false, error: "injected storage failure" },
					{ status: 500 },
				);
			return Response.json({ ok: true });
		}),
	};
	try {
		const result = await runAppsScriptMutation(env, "set_work_status", {});
		assert.equal(result.status, "DONE");
		assert.equal(result.changed, true);
		assert.deepEqual(result.mirror, {
			status: "DEGRADED",
			in_sync: false,
			category: "manual_state",
			error: "injected storage failure",
		});
		assert.deepEqual(paths, ["/phase3/mirror", "/phase3/degraded"]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("a stale SQLite mirror rejection fails the foreground read-after-write barrier", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () =>
		Response.json({
			ok: true,
			result: { operation: "set_work_status", status: "DONE", changed: true },
			mirror_snapshot: { exact: "saved-google-state" },
		});
	const paths = [];
	const env = {
		...baseEnv,
		SCC_READ_AUTHORITY_MODE: "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
		SCC_SQLITE: fakeSqlite(async (url) => {
			paths.push(new URL(url).pathname);
			if (String(url).endsWith("/phase3/mirror"))
				return Response.json({
					ok: true,
					accepted: false,
					status: "STALE_REJECTED",
				});
			return Response.json({ ok: true });
		}),
	};
	try {
		const result = await runAppsScriptMutation(env, "set_work_status", {});
		assert.equal(result.status, "DONE");
		assert.equal(result.mirror.status, "DEGRADED");
		assert.equal(result.mirror.in_sync, false);
		assert.deepEqual(paths, ["/phase3/mirror", "/phase3/degraded"]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("a deferred SQLite failure preserves Google success and records degradation", async () => {
	const originalFetch = globalThis.fetch;
	let scheduled;
	const paths = [];
	globalThis.fetch = async (input) => {
		const url = new URL(String(input));
		if (url.searchParams.get("op") === "sqlite_mirror_snapshot")
			return Response.json({ ok: true, snapshot: { exact: "saved-google-state" } });
		return Response.json({
			ok: true,
			result: { operation: "set_work_status", status: "DONE", changed: true },
			mirror_delivery: "WORKER_WAIT_UNTIL",
		});
	};
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (url) => {
			paths.push(new URL(url).pathname);
			if (String(url).endsWith("/phase3/mirror"))
				return Response.json({ ok: false, error: "deferred outage" }, { status: 500 });
			return Response.json({ ok: true });
		}),
	};
	try {
		const result = await runAppsScriptMutation(
			env,
			"set_work_status",
			{},
			Date.now(),
			(job) => {
				scheduled = job;
			},
		);
		assert.equal(result.status, "DONE");
		assert.equal(result.changed, true);
		assert.equal(result.mirror.status, "QUEUED");
		await scheduled;
		assert.deepEqual(paths, ["/phase3/mirror", "/phase3/degraded"]);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("an authoritative Google failure causes no SQLite mutation", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async () => Response.json({ ok: false, error: "Google rejected write" });
	let sqliteCalls = 0;
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async () => {
			sqliteCalls += 1;
			return Response.json({ ok: true });
		}),
	};
	try {
		await assert.rejects(
			runAppsScriptMutation(env, "set_manual_note", {}),
			/Google rejected write/,
		);
		assert.equal(sqliteCalls, 0);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("HOME collector notifications require a valid HMAC and mirror the supplied snapshot", async () => {
	const category = "home_refresh";
	const body = JSON.stringify({ category, snapshot: { normalized: true } });
	const timestamp = String(Math.floor(Date.now() / 1000));
	const nonce = "1234567890abcdef1234567890abcdef";
	const digest = createHash("sha256").update(body).digest("hex");
	const canonical = ["POST", "sqlite_mirror_notify", category, "", timestamp, nonce, digest].join(
		"\n",
	);
	const signature = createHmac("sha256", baseEnv.SCC_APPS_SCRIPT_SHARED_SECRET)
		.update(canonical)
		.digest("base64url");
	const requestUrl = new URL("https://worker.example/internal/sqlite-mirror");
	for (const [key, value] of Object.entries({
		op: "sqlite_mirror_notify",
		from: category,
		to: "",
		ts: timestamp,
		nonce,
		sig: signature,
	}))
		requestUrl.searchParams.set(key, value);
	let mirrored;
	const env = {
		...baseEnv,
		SCC_SQLITE: fakeSqlite(async (_url, init) => {
			mirrored = JSON.parse(String(init.body));
			return Response.json({ ok: true, accepted: true, status: "COMPLETED" });
		}),
	};
	const response = await handleSqliteMirrorNotification(
		new Request(requestUrl, { method: "POST", body }),
		env,
	);
	assert.equal(response.status, 200);
	assert.equal(mirrored.category, category);
	assert.deepEqual(mirrored.snapshot, { normalized: true });

	requestUrl.searchParams.set("sig", "invalid-signature");
	const unauthorized = await handleSqliteMirrorNotification(
		new Request(requestUrl, { method: "POST", body }),
		env,
	);
	assert.equal(unauthorized.status, 401);
});

test("the authenticated SCHOOL relay mirrors only after the Google bridge succeeds", async () => {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input) => {
		const url = new URL(String(input));
		if (url.pathname === "/bridge/exec") return new Response("OK");
		assert.equal(url.hostname, "script.google.com");
		assert.equal(url.searchParams.get("op"), "sqlite_mirror_snapshot");
		return Response.json({ ok: true, snapshot: { normalized: "school" } });
	};
	let category;
	const env = {
		...baseEnv,
		SCHOOL_BRIDGE_URL: "https://script.google.com/bridge/exec",
		SCC_SQLITE: fakeSqlite(async (_url, init) => {
			category = JSON.parse(String(init.body)).category;
			return Response.json({ ok: true, accepted: true, status: "COMPLETED" });
		}),
	};
	try {
		const response = await handleSchoolBridgeRelay(
			new Request("https://worker.example/internal/school-refresh", {
				method: "POST",
				headers: { authorization: `Bearer ${baseEnv.SCHOOL_BRIDGE_SECRET}` },
			}),
			env,
		);
		assert.equal(response.status, 204);
		assert.equal(category, "school_refresh");
		const unauthorized = await handleSchoolBridgeRelay(
			new Request("https://worker.example/internal/school-refresh", {
				method: "POST",
				headers: { authorization: "Bearer wrong" },
			}),
			env,
		);
		assert.equal(unauthorized.status, 401);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test("routine Phase 3 mirror code cannot regress to full-table replacement", () => {
	const source = readFileSync(new URL("../src/scc-sqlite.ts", import.meta.url), "utf8");
	const routineMirror = source.slice(
		source.indexOf("\n\tmirror("),
		source.indexOf("\n\trecordMirrorFailure("),
	);
	assert.ok(routineMirror.includes("this.syncDataset(dataset)"));
	assert.doesNotMatch(routineMirror, /DELETE FROM \$\{table\}`/);
	assert.doesNotMatch(routineMirror, /insertDataset\(dataset\)/);
	const fullReplacement = source.match(/DELETE FROM \$\{table\}`/g) || [];
	assert.equal(
		fullReplacement.length,
		1,
		"only explicit Phase 2 operator backfill may clear tables",
	);
});
