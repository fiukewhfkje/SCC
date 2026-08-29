import assert from "node:assert/strict";
import test from "node:test";

import { handleWriteBudgetOperator, SccAuthState } from "../src/index.ts";

function namespace(onFetch) {
	return { getByName: () => ({ fetch: onFetch }) };
}

test("operator budget status and repair require the dedicated secret and forward narrowly", async () => {
	const calls = [];
	const env = {
		SCC_WRITE_BUDGET_RECOVERY_SECRET: "dedicated-recovery-secret",
		SCC_SQLITE: namespace(async (url, init = {}) => {
			calls.push([String(url), init]);
			return Response.json({ ok: true, write_budget: { profile: "PAID_MIGRATION" } });
		}),
	};
	assert.equal(
		(
			await handleWriteBudgetOperator(
				new Request("https://worker.example/internal/write-budget"),
				{ ...env, SCC_WRITE_BUDGET_RECOVERY_SECRET: undefined },
			)
		).status,
		404,
	);
	assert.equal(
		(
			await handleWriteBudgetOperator(
				new Request("https://worker.example/internal/write-budget", {
					headers: { authorization: "Bearer wrong" },
				}),
				env,
			)
		).status,
		401,
	);
	const headers = { authorization: "Bearer dedicated-recovery-secret" };
	assert.equal(
		(
			await handleWriteBudgetOperator(
				new Request("https://worker.example/internal/write-budget", { headers }),
				env,
			)
		).status,
		200,
	);
	const repair = {
		period: "2026-08",
		used_rows: 123,
		reason: "Root cause fixed after operator review",
		actor: "operator@example.com",
	};
	assert.equal(
		(
			await handleWriteBudgetOperator(
				new Request("https://worker.example/internal/write-budget", {
					method: "POST",
					headers: { ...headers, "content-type": "application/json" },
					body: JSON.stringify(repair),
				}),
				env,
			)
		).status,
		200,
	);
	assert.equal(calls[0][0], "https://scc-sqlite.internal/write-budget/status");
	assert.equal(calls[1][0], "https://scc-sqlite.internal/write-budget/recovery");
	assert.equal(calls[1][1].headers.authorization, headers.authorization);
	assert.deepEqual(JSON.parse(calls[1][1].body), repair);
});

test("auth-state Durable Object fails before writing when the central budget rejects it", async () => {
	let writes = 0;
	const state = {
		storage: {
			get: async () => undefined,
			put: async () => {
				writes += 1;
			},
			setAlarm: async () => {
				writes += 1;
			},
		},
	};
	const auth = new SccAuthState(state, {
		SCC_SQLITE: namespace(async () =>
			Response.json({ ok: false, error: "WRITE_BUDGET_EXHAUSTED" }, { status: 429 }),
		),
	});
	await assert.rejects(
		auth.fetch(
			new Request("https://scc-auth/consume", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ code: "blocked-code" }),
			}),
		),
		/WRITE_BUDGET_EXHAUSTED/,
	);
	assert.equal(writes, 0);
});
