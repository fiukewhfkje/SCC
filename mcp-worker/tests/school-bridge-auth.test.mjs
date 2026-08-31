import assert from "node:assert/strict";
import test from "node:test";

import {
	collectSchoolGoogleBridge,
	probeSchoolBridgeAuthentication,
} from "../src/collectors/school-google-bridge.ts";
import { handleSchoolBridgeAuthProbe, signOAuthPayload } from "../src/index.ts";
import {
	candidateConfigurationProblems,
	validateProbeResponse,
	zeroTrafficVersionSpecs,
} from "../scripts/pretraffic-school-bridge-gate.mjs";

const SECRET = "fixture-school-bridge-secret";
const VERSION = "11111111-2222-4333-8444-555555555555";
const TARGET = {
	source_id: "source:school:fixture",
	section_id: "section:fixture",
	file_id: "fixture-document-id",
	source_type: "DOC",
};

function json(value, status = 200) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "content-type": "application/json" },
	});
}

test("SCHOOL auth probe fails clearly for missing and mismatched bindings without leaking secrets", async () => {
	let calls = 0;
	const missing = await probeSchoolBridgeAuthentication({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: "",
		fetch_impl: async () => {
			calls += 1;
			return json({ ok: true });
		},
	});
	assert.deepEqual(missing, { ok: false, code: "SCHOOL_BRIDGE_SECRET_MISSING" });
	assert.equal(calls, 0);

	const mismatched = await probeSchoolBridgeAuthentication({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		fetch_impl: async () =>
			json({ ok: false, contract_version: 1, code: "BRIDGE_AUTHENTICATION_FAILED" }),
	});
	assert.deepEqual(mismatched, {
		ok: false,
		code: "SCHOOL_BRIDGE_AUTHENTICATION_FAILED",
	});
	assert.doesNotMatch(JSON.stringify(mismatched), new RegExp(SECRET));

	const unavailable = await probeSchoolBridgeAuthentication({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		fetch_impl: async () => {
			throw new Error(SECRET);
		},
	});
	assert.deepEqual(unavailable, { ok: false, code: "SCHOOL_BRIDGE_UNAVAILABLE" });
	assert.doesNotMatch(JSON.stringify(unavailable), new RegExp(SECRET));
});

test("correct SCHOOL binding follows the authenticated no-data probe path", async () => {
	let requestBody;
	const result = await probeSchoolBridgeAuthentication({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		fetch_impl: async (_input, init) => {
			requestBody = JSON.parse(String(init.body));
			return json({
				ok: true,
				contract_version: 1,
				probe: "SCHOOL_BRIDGE_AUTHENTICATED",
			});
		},
	});
	assert.deepEqual(requestBody, {
		secret: SECRET,
		action: "probe_auth",
		contract_version: 1,
	});
	assert.deepEqual(result, { ok: true, code: "SCHOOL_BRIDGE_AUTHENTICATED" });
	assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
});

test("collector auth failures are explicit, incomplete, and secret-safe", async () => {
	const mismatched = await collectSchoolGoogleBridge({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		target: TARGET,
		previous_item_count: 3,
		fetch_impl: async () =>
			json({ ok: false, contract_version: 1, code: "BRIDGE_AUTHENTICATION_FAILED" }),
	});
	assert.equal(mismatched.complete, false);
	assert.equal(mismatched.disappeared, false);
	assert.equal(mismatched.health.status, "AUTHENTICATION_UNAVAILABLE");
	assert.equal(mismatched.health.errors[0].code, "bridge_authentication_failed");
	assert.doesNotMatch(JSON.stringify(mismatched), new RegExp(SECRET));

	const injected = await collectSchoolGoogleBridge({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		target: TARGET,
		fetch_impl: async () => {
			throw new Error(SECRET);
		},
	});
	assert.equal(injected.health.errors[0].code, "bridge_unavailable");
	assert.doesNotMatch(JSON.stringify(injected), new RegExp(SECRET));
});

async function token(signingSecret, scope = "scc:read") {
	return signOAuthPayload(
		{
			typ: "access",
			sub: "guard-test",
			aud: "https://worker.example/mcp",
			scope,
			exp: Math.floor(Date.now() / 1000) + 300,
			jti: crypto.randomUUID(),
		},
		signingSecret,
	);
}

test("OAuth-protected candidate endpoint proves the invoked version and never returns the secret", async () => {
	const signingSecret = "fixture-oauth-signing-secret";
	const accessToken = await token(signingSecret);
	let bridgeBody;
	const response = await handleSchoolBridgeAuthProbe(
		new Request("https://worker.example/internal/school-bridge-auth-probe", {
			method: "POST",
			headers: { authorization: `Bearer ${accessToken}` },
		}),
		{
			SCC_MCP_RESOURCE_URL: "https://worker.example/mcp",
			SCC_OAUTH_SIGNING_SECRET: signingSecret,
			SCHOOL_BRIDGE_URL: "https://bridge.example/exec",
			SCHOOL_BRIDGE_SECRET: SECRET,
			CF_VERSION_METADATA: { id: VERSION },
		},
		async (_input, init) => {
			bridgeBody = JSON.parse(String(init.body));
			return json({
				ok: true,
				contract_version: 1,
				probe: "SCHOOL_BRIDGE_AUTHENTICATED",
			});
		},
	);
	assert.equal(response.status, 200);
	assert.equal(bridgeBody.secret, SECRET);
	const payload = await response.json();
	assert.deepEqual(payload, {
		ok: true,
		code: "SCHOOL_BRIDGE_AUTHENTICATED",
		candidate_version_id: VERSION,
	});
	assert.doesNotMatch(JSON.stringify(payload), new RegExp(SECRET));
});

function version(bindings) {
	return {
		resources: {
			bindings,
			script: { handlers: ["fetch", "scheduled"], placement: { mode: "targeted" } },
			script_runtime: {
				compatibility_date: "2026-07-02",
				compatibility_flags: ["nodejs_compat"],
			},
		},
	};
}

const preservedBindings = [
	{ name: "SCC_AUTH_STATE", type: "durable_object_namespace", namespace_id: "auth" },
	{ name: "SCC_SQLITE", type: "durable_object_namespace", namespace_id: "sqlite" },
	{ name: "SCHOOL_BRIDGE_URL", type: "plain_text", text: "https://bridge.example/exec" },
	{ name: "SCHOOL_BRIDGE_SECRET", type: "secret_text" },
	{ name: "SCC_MCP_LOGIN_SECRET", type: "secret_text" },
	{ name: "SCC_OAUTH_SIGNING_SECRET", type: "secret_text" },
];

test("deployment gate requires preserved configuration and pins the candidate at zero traffic", () => {
	const current = version(preservedBindings);
	const candidate = version([
		...preservedBindings,
		{ name: "CF_VERSION_METADATA", type: "version_metadata" },
	]);
	assert.deepEqual(candidateConfigurationProblems(current, candidate), []);
	assert.deepEqual(zeroTrafficVersionSpecs("current", "candidate"), [
		"candidate@0%",
		"current@100%",
	]);
	assert.doesNotThrow(() =>
		validateProbeResponse(
			200,
			{
				ok: true,
				code: "SCHOOL_BRIDGE_AUTHENTICATED",
				candidate_version_id: "candidate",
			},
			"candidate",
		),
	);

	const missingSecret = version([
		...preservedBindings.filter((binding) => binding.name !== "SCHOOL_BRIDGE_SECRET"),
		{ name: "CF_VERSION_METADATA", type: "version_metadata" },
	]);
	assert.equal(
		candidateConfigurationProblems(current, missingSecret).includes(
			"required binding SCHOOL_BRIDGE_SECRET",
		),
		true,
	);
	assert.throws(
		() =>
			validateProbeResponse(
				503,
				{ ok: false, code: "SCHOOL_BRIDGE_AUTHENTICATION_FAILED" },
				"candidate",
			),
		/traffic remains closed/,
	);
});
