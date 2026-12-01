import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import type { SccAuthState } from "../src/index.ts";

it("later Auth DO writes preserve the earliest pending cleanup alarm", async () => {
	const stub = env.SCC_AUTH_STATE.getByName("audit-auth-deadline");
	const createdAt = Date.now() - 120_000;
	const create = (stateHash: string, created_at: number) =>
		stub.fetch("https://test/collector/google-flow", {
			method: "PUT",
			body: JSON.stringify({
				state_hash: stateHash,
				verifier: "fixture",
				redirect_uri: "https://example.test/callback",
				created_at,
			}),
		});
	expect((await create("earliest", createdAt)).status).toBe(204);
	expect((await create("later", createdAt + 1000)).status).toBe(204);
	const code = await stub.fetch("https://test/consume", {
		method: "POST",
		body: JSON.stringify({ code: "fixture code" }),
	});
	expect(code.status).toBe(204);
	const alarmAt = await runInDurableObject(stub, (_object: SccAuthState, state) =>
		state.storage.getAlarm(),
	);
	expect(alarmAt).toBe(createdAt + 600_000);
});
