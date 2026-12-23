import assert from "node:assert/strict";
import test from "node:test";

import worker, {
	SccAuthState,
	authenticateRequest,
	safeErrorMessage,
	signOAuthPayload,
	validateAuthorizeParameters,
	verifyOAuthPayload,
} from "../src/index.ts";

function validAuthorizeParameters() {
	return new URLSearchParams({
		client_id: "https://chatgpt.com",
		redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
		response_type: "code",
		resource: "https://scc.example/mcp",
		code_challenge: "challenge",
		code_challenge_method: "S256",
	});
}

test("OAuth authorization accepts only the intended client, redirect, resource, and PKCE", () => {
	const resource = "https://scc.example/mcp";
	assert.equal(validateAuthorizeParameters(validAuthorizeParameters(), resource), null);

	const evilClient = validAuthorizeParameters();
	evilClient.set("client_id", "https://chatgpt.com.attacker.example");
	assert.match(validateAuthorizeParameters(evilClient, resource), /Unsupported OAuth client/);

	const evilRedirect = validAuthorizeParameters();
	evilRedirect.set("redirect_uri", "https://attacker.example/connector_platform_oauth_redirect");
	assert.match(validateAuthorizeParameters(evilRedirect, resource), /Unsupported redirect URI/);

	for (const authority of ["chatgpt.com:8443", "user@chatgpt.com"]) {
		const params = validAuthorizeParameters();
		params.set("redirect_uri", `https://${authority}/connector_platform_oauth_redirect`);
		assert.match(validateAuthorizeParameters(params, resource), /Unsupported redirect URI/);
	}

	const wrongResource = validAuthorizeParameters();
	wrongResource.set("resource", "https://other.example/mcp");
	assert.match(validateAuthorizeParameters(wrongResource, resource), /resource parameter/);

	const noPkce = validAuthorizeParameters();
	noPkce.delete("code_challenge");
	assert.match(validateAuthorizeParameters(noPkce, resource), /PKCE S256/);
});

test("authorization fails closed when the configured login secret is empty", async () => {
	const response = await worker.fetch(
		new Request("https://scc.example/oauth/authorize", {
			method: "POST",
			body: validAuthorizeParameters(),
		}),
		{ SCC_MCP_LOGIN_SECRET: "", SCC_OAUTH_SIGNING_SECRET: "fixture" },
		{},
	);
	assert.equal(response.status, 401);
});

test("signed OAuth payloads reject tampering and the wrong secret", async () => {
	const token = await signOAuthPayload({ typ: "access", sub: "user", exp: 123 }, "secret");
	assert.equal((await verifyOAuthPayload(token, "secret"))?.sub, "user");
	assert.equal(await verifyOAuthPayload(`${token}x`, "secret"), null);
	assert.equal(await verifyOAuthPayload(token, "wrong-secret"), null);
});

test("expired and wrong-audience access tokens cannot authenticate", async () => {
	const resource = "https://scc.example/mcp";
	const env = { SCC_OAUTH_SIGNING_SECRET: "secret", SCC_MCP_RESOURCE_URL: resource };
	const requestWith = (token) =>
		new Request(resource, {
			headers: { authorization: `Bearer ${token}` },
		});
	const now = Math.floor(Date.now() / 1000);
	const valid = await signOAuthPayload(
		{
			typ: "access",
			sub: "user",
			aud: resource,
			scope: "scc:read",
			exp: now + 60,
		},
		"secret",
	);
	assert.equal((await authenticateRequest(requestWith(valid), env))?.sub, "CHATGPT:user");

	for (const exp of [undefined, "invalid", "Infinity"]) {
		const malformed = await signOAuthPayload(
			{ typ: "access", aud: resource, scope: "scc:read", exp },
			"secret",
		);
		assert.equal(await authenticateRequest(requestWith(malformed), env), null);
	}

	const expired = await signOAuthPayload(
		{
			typ: "access",
			sub: "user",
			aud: resource,
			scope: "scc:read",
			exp: now - 1,
		},
		"secret",
	);
	assert.equal(await authenticateRequest(requestWith(expired), env), null);

	const wrongAudience = await signOAuthPayload(
		{
			typ: "access",
			sub: "user",
			aud: "https://other.example/mcp",
			scope: "scc:read",
			exp: now + 60,
		},
		"secret",
	);
	assert.equal(await authenticateRequest(requestWith(wrongAudience), env), null);
});

test("authorization codes are single-use and expired replay keys are cleaned", async () => {
	const values = new Map();
	let alarm = null;
	const state = {
		storage: {
			get: async (key) => values.get(key),
			put: async (key, value) => {
				values.set(key, value);
			},
			delete: async (key) => {
				values.delete(key);
			},
			list: async ({ prefix }) =>
				new Map([...values].filter(([key]) => key.startsWith(prefix))),
			setAlarm: async (value) => {
				alarm = value;
			},
		},
	};
	state.storage.transaction = async (callback) => callback(state.storage);
	const authState = new SccAuthState(state, {
		SCC_SQLITE: {
			getByName: () => ({ fetch: async () => Response.json({ ok: true }) }),
		},
	});
	const request = () =>
		new Request("https://scc-auth/consume", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: "one-time-code" }),
		});
	assert.equal((await authState.fetch(request())).status, 204);
	assert.equal((await authState.fetch(request())).status, 409);
	assert.ok(alarm > Date.now());

	for (const key of values.keys()) values.set(key, Date.now() - 11 * 60 * 1000);
	await authState.alarm();
	assert.equal(values.size, 0);
});

test("sanitized errors do not expose URLs or multiline log content", () => {
	const message = safeErrorMessage(
		new Error(`request failed at https://secret.example/path?token=value\nsecond line`),
	);
	assert.doesNotMatch(message, /secret\.example|token=value|\n/);
	assert.match(message, /\[URL\]/);
	assert.ok(message.length <= 240);
});

for (const flow of [false, true])
	test(`concurrent ${flow ? "Google flow" : "authorization code"} consumption is single-use`, async () => {
		const values = new Map(flow ? [["collector:google-flow:test", { verifier: "test" }]] : []);
		let serial = Promise.resolve();
		const storage = {
			get: async (key) => values.get(key),
			put: async (key, value) => values.set(key, value),
			delete: async (key) => values.delete(key),
			setAlarm: async () => {},
			transaction(callback) {
				const pending = serial.then(() => callback(storage));
				serial = pending.catch(() => {});
				return pending;
			},
		};
		const gates = [];
		const auth = new SccAuthState(
			{ storage },
			{
				SCC_SQLITE: {
					getByName: () => ({
						fetch: () =>
							new Promise((resolve) => {
								gates.push(resolve);
								if (gates.length === 2)
									for (const release of gates)
										release(Response.json({ ok: true }));
							}),
					}),
				},
			},
		);
		const request = () =>
			new Request(`https://test/${flow ? "collector/google-flow/consume" : "consume"}`, {
				method: "POST",
				body: JSON.stringify(flow ? { state_hash: "test" } : { code: "test-code" }),
			});
		const statuses = (await Promise.all([auth.fetch(request()), auth.fetch(request())]))
			.map((r) => r.status)
			.sort();
		assert.deepEqual(statuses, flow ? [200, 404] : [204, 409]);
	});
