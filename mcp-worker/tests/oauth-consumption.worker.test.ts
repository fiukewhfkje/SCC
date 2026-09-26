import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

it("real Durable Object storage consumes overlapping authorization codes once", async () => {
	const stub = env.SCC_AUTH_STATE.getByName("oauth-concurrent-consume");
	const request = () =>
		stub.fetch("https://test/consume", {
			method: "POST",
			body: JSON.stringify({ code: "concurrent-worker-code" }),
		});
	const responses = await Promise.all([request(), request()]);
	expect(responses.map((r) => r.status).sort()).toEqual([204, 409]);
	expect((await request()).status).toBe(409);
});

it("real Durable Object storage consumes overlapping Google flows once", async () => {
	const stub = env.SCC_AUTH_STATE.getByName("google-concurrent-consume");
	const created = await stub.fetch("https://test/collector/google-flow", {
		method: "PUT",
		body: JSON.stringify({
			state_hash: "flow",
			verifier: "test",
			redirect_uri: "https://example.test/callback",
			created_at: Date.now(),
		}),
	});
	expect(created.status).toBe(204);
	const request = () =>
		stub.fetch("https://test/collector/google-flow/consume", {
			method: "POST",
			body: JSON.stringify({ state_hash: "flow" }),
		});
	const responses = await Promise.all([request(), request()]);
	expect(responses.map((r) => r.status).sort()).toEqual([200, 404]);
});
