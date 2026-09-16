import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import worker from "../src/index.ts";
import {
	DictationService,
	DICTATION,
	NOVA_OPTIONS,
	SCC_KEYTERMS,
	applyNovaResult,
	quotaFor,
} from "../src/dictation.ts";

function harness(
	storage: DurableObjectStorage,
	clock = { now: Date.parse("2026-09-16T12:00:00Z") },
) {
	let provider: WebSocket;
	const audio: number[] = [];
	const options: unknown[] = [];
	const service = new DictationService(
		storage,
		{
			async run(model, input, config) {
				options.push({ model, input, config });
				const pair = new WebSocketPair();
				provider = pair[1];
				provider.accept();
				provider.binaryType = "arraybuffer";
				provider.addEventListener("message", (event) => {
					if (event.data instanceof ArrayBuffer) audio.push(event.data.byteLength);
					else if (JSON.parse(event.data as string).type === "CloseStream") {
						provider.send(
							JSON.stringify({
								type: "Results",
								start: 0,
								duration: 1,
								is_final: true,
								channel: { alternatives: [{ transcript: "Finish the FRQ." }] },
							}),
						);
						provider.send(JSON.stringify({ type: "Metadata", duration: 1 }));
					}
				});
				return new Response(null, { status: 101, webSocket: pair[0] });
			},
		},
		() => clock.now,
	);
	const request = (action: string, id = "", sequence = 0, size?: number) =>
		service.fetch(
			new Request(`https://test/dictation/${action}?id=${id}&seq=${sequence}`, {
				method: action === "quota" ? "GET" : "POST",
				...(size ? { body: new Uint8Array(size) } : {}),
			}),
		);
	return { service, request, audio, options, clock };
}
async function isolated(fn: (storage: DurableObjectStorage) => Promise<void>) {
	const stub = env.SCC_AUTH_STATE.getByName(crypto.randomUUID());
	await runInDurableObject(stub, async (_, state) => fn(state.storage));
}
it("authenticates every dictation route before accessing a DO", async () => {
	for (const path of ["quota", "start", "audio", "finish", "cancel"]) {
		const response = await worker.fetch(
			new Request(`https://test/dictation/${path}`),
			env as any,
			{} as any,
		);
		expect(response.status).toBe(401);
	}
});
it("forwards all keyterms, meters PCM once, handles replay, and flushes final text", () =>
	isolated(async (storage) => {
		const h = harness(storage);
		const start = await (await h.request("start")).json<any>();
		expect(h.options).toEqual([
			{ model: DICTATION.model, input: NOVA_OPTIONS, config: { websocket: true } },
		]);
		expect(NOVA_OPTIONS.keyterm).toEqual(SCC_KEYTERMS);
		const first = await (await h.request("audio", start.id, 0, 32000)).json<any>();
		expect(first.quota.percent).toBeCloseTo(836.36 / 60 / 100);
		const replay = await (await h.request("audio", start.id, 0, 32000)).json<any>();
		expect(replay.quota).toEqual(first.quota);
		expect((await h.request("audio", start.id, 0, 16000)).status).toBe(409);
		expect((await h.request("audio", start.id, 2, 32000)).status).toBe(409);
		const finished = await (await h.request("finish", start.id)).json<any>();
		expect(finished.state).toBe("finished");
		expect(finished.finalText).toBe("Finish the FRQ.");
		expect(finished.interimText).toBe("");
		expect(h.audio).toEqual([32000]);
		expect(await storage.get("dictation:usage")).toEqual({ day: "2026-09-16", bytes: 32000 });
		expect((await (await h.request("finish", start.id)).json<any>()).finalText).toBe(
			finished.finalText,
		);
	}));
it("serializes simultaneous starts and preserves the original active session", () =>
	isolated(async (storage) => {
		const h = harness(storage);
		const results = await Promise.all([h.request("start"), h.request("start")]);
		expect(results.map((r) => r.status)).toEqual([200, 409]);
		const start = await results[0].json<any>();
		await h.request("cancel", start.id);
		const again = await h.request("start");
		expect(again.status).toBe(200);
		await h.request("cancel", (await again.json<any>()).id);
	}));
it("blocks starts at 95%, lets a started session cross 95%, and stops at 98%", () =>
	isolated(async (storage) => {
		const bytesFor = (fraction: number) =>
			Math.ceil((((10000 * fraction) / 836.36) * 60 * 32000) / 2) * 2;
		await storage.put("dictation:usage", { day: "2026-09-16", bytes: bytesFor(0.95) });
		const h = harness(storage);
		expect((await h.request("start")).status).toBe(429);
		await storage.put("dictation:usage", { day: "2026-09-16", bytes: bytesFor(0.949) });
		const start = await (await h.request("start")).json<any>();
		let update: any;
		for (let i = 0; i < 30; i++) {
			h.clock.now += 1000;
			update = await (await h.request("audio", start.id, i, 32000)).json<any>();
			if (i === 1) {
				expect(update.quota.percent).toBeGreaterThan(95);
				expect(update.state).toBe("listening");
			}
			if (update.state === "finished") break;
		}
		expect(update.state).toBe("finished");
		expect(update.reason).toBe("Daily AI limit reached");
		expect(update.quota.percent).toBeCloseTo(98, 3);
		expect(update.quota.percent).toBeLessThanOrEqual(98);
		expect((await h.request("start")).status).toBe(429);
	}));
it("finalizes at UTC rollover and starts the next day with zero usage", () =>
	isolated(async (storage) => {
		const h = harness(storage);
		const start = await (await h.request("start")).json<any>();
		await h.request("audio", start.id, 0, 32000);
		h.clock.now = Date.parse("2026-09-17T00:00:00Z");
		const update = await (await h.request("audio", start.id, 1, 32000)).json<any>();
		expect(update.state).toBe("finished");
		expect(update.quota).toMatchObject({ day: "2026-09-17", percent: 0, canStart: true });
	}));
it("bounds audio bodies and conservatively retains usage after object restart", () =>
	isolated(async (storage) => {
		const h = harness(storage);
		const start = await (await h.request("start")).json<any>();
		expect((await h.request("audio", start.id, 0, 64002)).status).toBe(413);
		expect((await h.request("audio", start.id, 0, 3)).status).toBe(400);
		await h.request("audio", start.id, 0, 32000);
		const restarted = harness(storage);
		const quota = await (await restarted.request("quota")).json<any>();
		expect(quota.percent).toBeCloseTo((5 * 836.36) / 60 / 100);
		await h.request("cancel", start.id);
	}));
it("replaces interims and ignores repeated final segments without erasing deliberate repeated words", () => {
	const state = { finalText: "", interimText: "", finalEnd: -1 };
	const result = (text: string, final: boolean, start = 0) => ({
		type: "Results",
		start,
		duration: 1,
		is_final: final,
		channel: { alternatives: [{ transcript: text }] },
	});
	applyNovaResult(state, result("do", false));
	applyNovaResult(state, result("do the FRQ", false));
	expect(state.interimText).toBe("do the FRQ");
	applyNovaResult(state, result("Do the FRQ.", true));
	applyNovaResult(state, result("Do the FRQ.", true));
	applyNovaResult(state, result("Do the FRQ.", true, 1));
	expect(state).toMatchObject({ finalText: "Do the FRQ. Do the FRQ.", interimText: "" });
	expect(quotaFor(0, "2026-09-16").resetAt).toBe("2026-09-17T00:00:00.000Z");
});
