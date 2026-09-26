import assert from "node:assert/strict";
import test from "node:test";
import { readBoundedText } from "../src/collectors/response-body.ts";
import { runConfiguredCollectors } from "../src/index.ts";

test("streamed response limits preserve split UTF-8 and cancel oversized bodies", async () => {
	const encoded = new TextEncoder().encode("a😀b");
	const stream = new ReadableStream({
		start(c) {
			c.enqueue(encoded.slice(0, 3));
			c.enqueue(encoded.slice(3));
			c.close();
		},
	});
	assert.equal(await readBoundedText(new Response(stream), 4), "a😀b");
	let cancelled = false;
	const oversized = new ReadableStream({
		pull(c) {
			c.enqueue(new TextEncoder().encode("12345"));
		},
		cancel() {
			cancelled = true;
		},
	});
	await assert.rejects(readBoundedText(new Response(oversized), 4), /response_too_large/);
	assert.equal(cancelled, true);
});

for (const budgetBlocked of [false, true])
	test(`source failures are isolated; global budget stop=${budgetBlocked}`, async () => {
		const ingested = [];
		const originalFetch = globalThis.fetch;
		globalThis.fetch = async () => new Response("BEGIN:VCALENDAR\nEND:VCALENDAR");
		try {
			const env = {
				COLLEGE_BLACKBOARD_ICS_URL: "https://example.test/feed",
				SCC_SQLITE: {
					getByName: () => ({
						fetch: async (url, init) => {
							if (new URL(url).pathname === "/collectors/config")
								return Response.json({
									sources: ["first", "second"].map((source_id) => ({
										source_id,
										course_id: source_id,
										source_type: "BLACKBOARD_ICS",
									})),
									courses: [],
									state: [],
									health: [],
									write_budget: { mode: "NORMAL" },
								});
							const result = JSON.parse(init.body).result;
							ingested.push(result.source.source_id);
							return Response.json(
								{
									ok: result.source.source_id !== "first",
									error: budgetBlocked
										? "WRITE_BUDGET_EXHAUSTED"
										: "injected failure",
								},
								{ status: result.source.source_id === "first" ? 400 : 200 },
							);
						},
					}),
				},
			};
			if (budgetBlocked) {
				await assert.rejects(
					runConfiguredCollectors(env, new Set(["BLACKBOARD_ICS"])),
					/WRITE_BUDGET_EXHAUSTED/,
				);
				assert.deepEqual(ingested, ["first"]);
				return;
			}
			const outcome = await runConfiguredCollectors(env, new Set(["BLACKBOARD_ICS"]));
			assert.deepEqual(ingested, ["first", "second"]);
			assert.equal(outcome.ok, false);
			assert.equal(outcome.results[0].code, "COLLECTOR_SOURCE_FAILED");
			assert.equal(outcome.results[1].ok, true);
			assert.equal(outcome.selection[0].last_success_at, null);
			assert.ok(outcome.selection[1].last_success_at);
		} finally {
			globalThis.fetch = originalFetch;
		}
	});
