import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleQuickCapture } from "../src/index.ts";
describe("direct capture HTTP", () => {
	it("authenticates the public capture route and inserts exactly once", async () => {
		const namespace = env.SCC_SQLITE;
		const captureEnv = {
			SCC_SQLITE: namespace,
			SCC_INBOX_CAPTURE_SECRET: "capture-secret",
		} as any;
		const unauthorized = await handleQuickCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: { authorization: "Bearer wrong", "content-type": "application/json" },
				body: JSON.stringify({ raw_text: "csa packet tonight" }),
			}),
			captureEnv,
		);
		expect(unauthorized.status).toBe(401);
		const empty = await handleQuickCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({ raw_text: "   " }),
			}),
			captureEnv,
		);
		expect(empty.status).toBe(400);
		const invalidTimestamp = await handleQuickCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({ raw_text: "valid", captured_at: 42 }),
			}),
			captureEnv,
		);
		expect(invalidTimestamp.status).toBe(400);

		const mutationId = `inbox_http_${crypto.randomUUID()}`;
		const request = () =>
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({
					raw_text: "csa packet tonight",
					source: "apps-script",
					mutation_id: mutationId,
				}),
			});
		const accepted = await handleQuickCapture(request(), captureEnv);
		expect(accepted.status).toBe(201);
		expect(await accepted.json()).toMatchObject({
			ok: true,
			task: {
				title: "csa packet tonight",
				status: "ACTIVE",
				task_scope: "GENERAL",
				capture: { raw_text: "csa packet tonight", source: "apps-script" },
			},
			replay: false,
		});
		const replay = await handleQuickCapture(request(), captureEnv);
		expect(replay.status).toBe(200);
		expect(await replay.json()).toMatchObject({ ok: true, replay: true });

		const capturedAt = new Date(Date.now() - 60_000).toISOString();
		const timestamped = await handleQuickCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({
					raw_text: "physics worksheet",
					source: "apple-watch",
					mutation_id: `inbox_http_timestamp_${crypto.randomUUID()}`,
					captured_at: capturedAt,
				}),
			}),
			captureEnv,
		);
		expect(timestamped.status).toBe(201);
		expect(await timestamped.json()).toMatchObject({
			ok: true,
			task: {
				capture: {
					raw_text: "physics worksheet",
					source: "apple-watch",
					captured_at: capturedAt,
				},
			},
		});
	});
});
