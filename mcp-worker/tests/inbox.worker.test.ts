import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import worker, { handleQuickCapture, SccAuthState } from "../src/index.ts";

it("retired Watch dictation routes return 404 without accessing bindings or storage", async () => {
	const unavailable = new Proxy(
		{},
		{
			get() {
				throw new Error("Retired dictation must not access resources");
			},
		},
	);
	const authState = new SccAuthState(unavailable as any, unavailable as any);
	for (const action of ["quota", "start", "audio", "finish", "cancel"]) {
		for (const authorized of [false, true]) {
			const request = () =>
				new Request(`https://worker.test/dictation/${action}`, {
					method: action === "quota" ? "GET" : "POST",
					headers: authorized ? { authorization: "Bearer capture-secret" } : {},
				});
			expect((await worker.fetch(request(), unavailable as any, {} as any)).status).toBe(404);
			expect((await authState.fetch(request())).status).toBe(404);
		}
	}
});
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

describe("direct capture modern-route validation", () => {
	it("rejects invalid timezone and oversized text without committing, and replays a lost acknowledgement", async () => {
		const captureEnv = {
			SCC_SQLITE: env.SCC_SQLITE,
			SCC_INBOX_CAPTURE_SECRET: "isolated-capture-fixture",
		} as any;
		const input = {
			raw_text: "  原文\ncalc 1-10  ".padEnd(4998, "原") + "  ",
			source: "CHROMEBOOK",
			captured_at: "2026-09-15T12:00:00.000Z",
			timezone: "America/New_York",
			mutation_id: `capture_contract_${crypto.randomUUID()}`,
		};
		const request = (patch = {}) =>
			new Request("https://worker.test/capture", {
				method: "POST",
				headers: {
					Authorization: "Bearer isolated-capture-fixture",
					"Content-Type": "application/json",
				},
				body: JSON.stringify({ ...input, ...patch }),
			});
		expect(
			(await handleQuickCapture(request({ timezone: "Not/AZone" }), captureEnv)).status,
		).toBe(400);
		expect(
			(await handleQuickCapture(request({ raw_text: "x".repeat(5001) }), captureEnv)).status,
		).toBe(400);
		for (const patch of [
			{ source: false },
			{ timezone: ["America/New_York"] },
			{ due_at: ["2026-12-22T12:00:00Z"] },
		]) {
			expect((await handleQuickCapture(request(patch), captureEnv)).status).toBe(400);
		}
		expect(
			(await handleQuickCapture(request({ extra: "原".repeat(6200) }), captureEnv)).status,
		).toBe(413);
		const escaped = request({
			raw_text: "\u0001".repeat(4999) + "a",
			mutation_id: crypto.randomUUID(),
		});
		expect((await handleQuickCapture(escaped, captureEnv)).status).toBe(201);
		const initial = request();
		initial.headers.set(
			"content-length",
			String((await initial.clone().arrayBuffer()).byteLength),
		);
		const first = await handleQuickCapture(initial, captureEnv);
		expect(first.status).toBe(201);
		const committed = (await first.json()) as any;
		// Treat first response as lost; retry the identical immutable payload.
		const second = await handleQuickCapture(request(), captureEnv);
		expect(second.status).toBe(200);
		const replay = (await second.json()) as any;
		expect(replay.task.task_id).toBe(committed.task.task_id);
		expect(replay.replay).toBe(true);
		expect(replay.task.capture).toMatchObject({
			raw_text: input.raw_text,
			source: input.source,
			captured_at: input.captured_at,
			timezone: input.timezone,
		});
	});
});
