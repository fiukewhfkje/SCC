import assert from "node:assert/strict";
import test from "node:test";

import {
	collectSchoolGoogleBridge,
	probeSchoolBridgeAuthentication,
} from "../src/collectors/school-google-bridge.ts";
import { handleSchoolBridgeAuthProbe, signOAuthPayload } from "../src/index.ts";
import {
	candidateConfigurationProblems,
	pretrafficDeploymentPlan,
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
const retiredColdBinding = {
	name: "SCC_COLD_RECOVERY_ENABLED",
	type: "plain_text",
	text: "false",
};
const versionMetadata = { name: "CF_VERSION_METADATA", type: "version_metadata" };

test("deployment gate permits only the exact Phase 8B cold-binding retirement", () => {
	const current = version([...preservedBindings, retiredColdBinding]);
	const candidate = version([...preservedBindings, versionMetadata]);
	assert.deepEqual(candidateConfigurationProblems(current, candidate), []);
	assert.deepEqual(pretrafficDeploymentPlan(current, candidate, "current", "candidate"), {
		problems: [],
		versionSpecs: ["candidate@0%", "current@100%"],
	});
	assert.deepEqual(zeroTrafficVersionSpecs("current", "candidate"), [
		"candidate@0%",
		"current@100%",
	]);
});

test("deployment gate rejects retention, unrelated loss, type changes, and arbitrary additions", () => {
	const current = version([...preservedBindings, retiredColdBinding]);
	const candidateBindings = [...preservedBindings, versionMetadata];
	const retained = version([...candidateBindings, retiredColdBinding]);
	assert.deepEqual(candidateConfigurationProblems(current, retained), [
		"retired binding still present SCC_COLD_RECOVERY_ENABLED",
	]);

	const unrelatedMissing = version(
		candidateBindings.filter((binding) => binding.name !== "SCC_SQLITE"),
	);
	assert.equal(
		candidateConfigurationProblems(current, unrelatedMissing).includes(
			"preserved binding SCC_SQLITE",
		),
		true,
	);

	const changedType = version(
		candidateBindings.map((binding) =>
			binding.name === "SCHOOL_BRIDGE_URL" ? { ...binding, type: "secret_text" } : binding,
		),
	);
	assert.equal(
		candidateConfigurationProblems(current, changedType).includes(
			"binding configuration SCHOOL_BRIDGE_URL",
		),
		true,
	);

	const arbitraryAddition = version([
		...candidateBindings,
		{ name: "UNREVIEWED_BINDING", type: "plain_text", text: "unexpected" },
	]);
	assert.equal(
		candidateConfigurationProblems(current, arbitraryAddition).includes(
			"unexpected binding UNREVIEWED_BINDING",
		),
		true,
	);
});

test("multiple missing bindings cannot hide behind the retirement allowlist and block attachment", () => {
	const current = version([...preservedBindings, retiredColdBinding]);
	const candidate = version([
		...preservedBindings.filter(
			(binding) => !["SCC_AUTH_STATE", "SCHOOL_BRIDGE_URL"].includes(binding.name),
		),
		versionMetadata,
	]);
	const plan = pretrafficDeploymentPlan(current, candidate, "current", "candidate");
	assert.equal(plan.problems.includes("preserved binding SCC_AUTH_STATE"), true);
	assert.equal(plan.problems.includes("preserved binding SCHOOL_BRIDGE_URL"), true);
	assert.equal(plan.versionSpecs, null, "unexpected config must block even a 0% attachment");
});

test("SCHOOL authentication remains mandatory after the Phase 8B retirement", () => {
	const current = version([...preservedBindings, retiredColdBinding]);
	const missingSecret = version([
		...preservedBindings.filter((binding) => binding.name !== "SCHOOL_BRIDGE_SECRET"),
		versionMetadata,
	]);
	const problems = candidateConfigurationProblems(current, missingSecret);
	assert.equal(problems.includes("required binding SCHOOL_BRIDGE_SECRET"), true);
	assert.equal(problems.includes("preserved binding SCHOOL_BRIDGE_SECRET"), true);
	assert.equal(
		pretrafficDeploymentPlan(current, missingSecret, "current", "candidate").versionSpecs,
		null,
	);
});

test("a valid retired-binding candidate still requires exact-version authenticated probe success", () => {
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
