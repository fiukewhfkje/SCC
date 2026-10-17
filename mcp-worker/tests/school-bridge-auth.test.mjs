import { jsonResponse as json } from "./helpers/http.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
	collectSchoolGoogleBridge,
	probeSchoolBridgeAuthentication,
	probeSchoolBridgeSourceAccess,
} from "../src/collectors/school-google-bridge.ts";
import {
	handleSchoolBridgeAuthProbe,
	handleSchoolCollectorRelay,
	handleSchoolBridgeSourceProbe,
	handleSchoolPushReadinessProbe,
	invokeSchoolCollectorRelay,
	signOAuthPayload,
} from "../src/index.ts";
import {
	candidateConfigurationProblems,
	pretrafficDeploymentPlan,
	validateProbeResponse,
	validatePushReadinessResponse,
	validateSourceProbeResponse,
	zeroTrafficVersionSpecs,
	localLoginSecret,
} from "../scripts/pretraffic-school-bridge-gate.mjs";

const SECRET = "fixture-school-bridge-secret";

test("pretraffic gate accepts the configured runtime login credential", () => {
	assert.equal(localLoginSecret({ SCC_MCP_LOGIN_SECRET: SECRET }), SECRET);
});
const VERSION = "11111111-2222-4333-8444-555555555555";
const RELAY_URL = "https://scc-mcp.example.workers.dev/internal/school-collector-relay";
const TARGET = {
	source_id: "source:school:fixture",
	section_id: "section:fixture",
	file_id: "fixture-document-id",
	source_type: "DOC",
};

const BRIDGE_URL = "https://script.google.com/macros/s/fixture/exec";
const REDIRECTED_BRIDGE_URL =
	"https://script.googleusercontent.com/macros/echo?user_content_key=fixture";
const REDIRECTED_HTML_404_BODY = "<!doctype html><html><body>Not found</body></html>";

function withResponseDetails(response, { redirected, url }) {
	Object.defineProperties(response, {
		redirected: { value: redirected },
		url: { value: url },
	});
	return response;
}

function redirectedGoogleHtml404() {
	return withResponseDetails(
		new Response(REDIRECTED_HTML_404_BODY, {
			status: 404,
			headers: { "content-type": "text/html; charset=utf-8" },
		}),
		{ redirected: true, url: REDIRECTED_BRIDGE_URL },
	);
}

function redirectedBridgeSuccess() {
	return withResponseDetails(
		json({
			ok: true,
			contract_version: 1,
			items: [],
			provider_metadata: { file_id: TARGET.file_id },
		}),
		{ redirected: true, url: REDIRECTED_BRIDGE_URL },
	);
}

function bridgeCollectorInput(fetch_impl, overrides = {}) {
	return {
		bridge_url: BRIDGE_URL,
		bridge_secret: SECRET,
		target: TARGET,
		observed_at: "2026-09-12T00:50:47.123Z",
		fetch_impl,
		...overrides,
	};
}

function sha256(value) {
	return createHash("sha256").update(value, "utf8").digest("hex");
}

function assertIsoTimestamp(value) {
	assert.equal(typeof value, "string");
	assert.ok(Number.isFinite(Date.parse(value)), `expected ISO timestamp, got ${value}`);
}

test("redirected Google HTML 404 retries the original /exec request and succeeds", async () => {
	const urls = [];
	const bodies = [];
	const delays = [];
	let calls = 0;
	const result = await collectSchoolGoogleBridge(
		bridgeCollectorInput(
			async (input, init) => {
				urls.push(String(input));
				bodies.push(JSON.parse(String(init.body)));
				calls += 1;
				return calls === 1 ? redirectedGoogleHtml404() : redirectedBridgeSuccess();
			},
			{ retry_sleep_impl: async (delay) => delays.push(delay) },
		),
	);
	assert.equal(result.complete, true);
	assert.equal(result.health.status, "HEALTHY");
	assert.equal(calls, 2);
	assert.deepEqual(urls, [BRIDGE_URL, BRIDGE_URL]);
	assert.deepEqual(bodies[0], bodies[1]);
	assert.equal(delays.length, 1);
	assert.ok(delays[0] >= 250 && delays[0] <= 500);
	const diagnostic = result.provider_metadata.bridge_request_diagnostic;
	assertIsoTimestamp(diagnostic.final_attempt_at);
	assert.deepEqual(diagnostic, {
		attempt_count: 2,
		transient_404_retry_occurred: true,
		transient_404_retry_outcome: "SUCCEEDED",
		final_attempt_at: diagnostic.final_attempt_at,
		final_host: "script.googleusercontent.com",
		final_status: 200,
		final_content_type: "application/json",
		final_response_kind: "JSON",
		final_redirected: true,
		retry_trigger: {
			status: 404,
			final_host: "script.googleusercontent.com",
			content_type: "text/html; charset=utf-8",
			response_kind: "HTML",
			response_body_bytes: new TextEncoder().encode(REDIRECTED_HTML_404_BODY).byteLength,
			response_body_sha256: sha256(REDIRECTED_HTML_404_BODY),
			html_title_category: null,
			google_page_markers: ["HTML_DOCUMENT", "GOOGLE_PAGE_NOT_FOUND"],
		},
	});
});

test("redirected Google HTML 404 degrades only after the one retry also fails", async () => {
	const urls = [];
	const delays = [];
	let calls = 0;
	const result = await collectSchoolGoogleBridge(
		bridgeCollectorInput(
			async (input) => {
				urls.push(String(input));
				calls += 1;
				return redirectedGoogleHtml404();
			},
			{ retry_sleep_impl: async (delay) => delays.push(delay) },
		),
	);
	assert.equal(calls, 2);
	assert.deepEqual(urls, [BRIDGE_URL, BRIDGE_URL]);
	assert.equal(delays.length, 1);
	assert.equal(result.complete, false);
	assert.equal(result.health.status, "PROVIDER_UNAVAILABLE");
	assert.equal(result.health.errors[0].code, "bridge_http_404");
	assert.equal(result.health.errors[0].retryable, false);
	const diagnostic = result.provider_metadata.bridge_request_diagnostic;
	assertIsoTimestamp(diagnostic.final_attempt_at);
	assert.deepEqual(diagnostic, {
		attempt_count: 2,
		transient_404_retry_occurred: true,
		transient_404_retry_outcome: "FAILED",
		final_attempt_at: diagnostic.final_attempt_at,
		final_host: "script.googleusercontent.com",
		final_status: 404,
		final_content_type: "text/html; charset=utf-8",
		final_response_kind: "HTML",
		final_redirected: true,
		final_response_body_bytes: new TextEncoder().encode(REDIRECTED_HTML_404_BODY).byteLength,
		final_response_body_sha256: sha256(REDIRECTED_HTML_404_BODY),
		final_html_title_category: null,
		final_google_page_markers: ["HTML_DOCUMENT", "GOOGLE_PAGE_NOT_FOUND"],
		final_correlation_headers_present: [],
		retry_trigger: {
			status: 404,
			final_host: "script.googleusercontent.com",
			content_type: "text/html; charset=utf-8",
			response_kind: "HTML",
			response_body_bytes: new TextEncoder().encode(REDIRECTED_HTML_404_BODY).byteLength,
			response_body_sha256: sha256(REDIRECTED_HTML_404_BODY),
			html_title_category: null,
			google_page_markers: ["HTML_DOCUMENT", "GOOGLE_PAGE_NOT_FOUND"],
		},
	});
});

test("bridge JSON authentication failure is not retried", async () => {
	let calls = 0;
	let sleeps = 0;
	const result = await collectSchoolGoogleBridge(
		bridgeCollectorInput(
			async () => {
				calls += 1;
				return json({
					ok: false,
					contract_version: 1,
					code: "BRIDGE_AUTHENTICATION_FAILED",
				});
			},
			{ retry_sleep_impl: async () => (sleeps += 1) },
		),
	);
	assert.equal(calls, 1);
	assert.equal(sleeps, 0);
	assert.equal(result.health.status, "AUTHENTICATION_UNAVAILABLE");
	assert.equal(result.provider_metadata.bridge_request_diagnostic.attempt_count, 1);
	assert.equal(
		result.provider_metadata.bridge_request_diagnostic.transient_404_retry_occurred,
		false,
	);
	assert.equal(
		result.provider_metadata.bridge_request_diagnostic.transient_404_retry_outcome,
		"NOT_ATTEMPTED",
	);
});

test("401 and 403 responses are not retried", async () => {
	for (const [status, health] of [
		[401, "AUTHENTICATION_UNAVAILABLE"],
		[403, "AUTHORIZATION_BLOCKED"],
	]) {
		let calls = 0;
		const result = await collectSchoolGoogleBridge(
			bridgeCollectorInput(async () => {
				calls += 1;
				return new Response("<!doctype html><html></html>", {
					status,
					headers: { "content-type": "text/html" },
				});
			}),
		);
		assert.equal(calls, 1);
		assert.equal(result.health.status, health);
		assert.equal(result.health.errors[0].code, `bridge_http_${status}`);
		assert.equal(result.provider_metadata.bridge_request_diagnostic.attempt_count, 1);
		assert.equal(
			result.provider_metadata.bridge_request_diagnostic.transient_404_retry_occurred,
			false,
		);
	}
});

test("an initial non-redirected /exec 404 is not retried", async () => {
	let calls = 0;
	const result = await collectSchoolGoogleBridge(
		bridgeCollectorInput(async () => {
			calls += 1;
			return withResponseDetails(
				new Response("<!doctype html><html><body>Not found</body></html>", {
					status: 404,
					headers: { "content-type": "text/html" },
				}),
				{ redirected: false, url: BRIDGE_URL },
			);
		}),
	);
	assert.equal(calls, 1);
	assert.equal(result.health.errors[0].code, "bridge_http_404");
	assert.equal(result.provider_metadata.bridge_request_diagnostic.attempt_count, 1);
	assert.equal(
		result.provider_metadata.bridge_request_diagnostic.final_host,
		"script.google.com",
	);
	assert.equal(
		result.provider_metadata.bridge_request_diagnostic.transient_404_retry_occurred,
		false,
	);
});

test("ordinary successful bridge requests remain single-attempt", async () => {
	let calls = 0;
	let sleepCalls = 0;
	const result = await collectSchoolGoogleBridge(
		bridgeCollectorInput(
			async () => {
				calls += 1;
				return json({
					ok: true,
					contract_version: 1,
					items: [],
					provider_metadata: { file_id: TARGET.file_id },
				});
			},
			{ retry_sleep_impl: async () => (sleepCalls += 1) },
		),
	);
	assert.equal(calls, 1);
	assert.equal(sleepCalls, 0);
	assert.equal(result.complete, true);
	assert.equal(result.health.status, "HEALTHY");
	const diagnostic = result.provider_metadata.bridge_request_diagnostic;
	assertIsoTimestamp(diagnostic.final_attempt_at);
	assert.deepEqual(diagnostic, {
		attempt_count: 1,
		transient_404_retry_occurred: false,
		transient_404_retry_outcome: "NOT_ATTEMPTED",
		final_attempt_at: diagnostic.final_attempt_at,
		final_host: null,
		final_status: 200,
		final_content_type: "application/json",
		final_response_kind: "JSON",
		final_redirected: false,
	});
});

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

	const upstreamAuthorization = await probeSchoolBridgeAuthentication({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		fetch_impl: async () =>
			new Response("<html><head><title>403 Forbidden</title></head></html>", {
				status: 403,
				headers: { "content-type": "text/html" },
			}),
	});
	assert.deepEqual(upstreamAuthorization, {
		ok: false,
		code: "SCHOOL_BRIDGE_AUTHORIZATION_BLOCKED",
	});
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

test("scheduled SCHOOL relay authenticates the same Worker fetch path", async () => {
	let received;
	const response = await invokeSchoolCollectorRelay(
		{ SCHOOL_BRIDGE_RELAY_URL: RELAY_URL, SCHOOL_BRIDGE_SECRET: SECRET },
		async (input, init) => {
			received = {
				input: String(input),
				method: init.method,
				authorization: init.headers.authorization,
			};
			return new Response(null, { status: 200 });
		},
	);
	assert.equal(response.status, 200);
	assert.deepEqual(received, {
		input: RELAY_URL,
		method: "POST",
		authorization: `Bearer ${SECRET}`,
	});

	await assert.rejects(
		() =>
			invokeSchoolCollectorRelay(
				{ SCHOOL_BRIDGE_RELAY_URL: RELAY_URL, SCHOOL_BRIDGE_SECRET: SECRET },
				async () => new Response(null, { status: 503 }),
			),
		/SCHOOL collector relay returned HTTP 503/,
	);
});

test("fetch-side SCHOOL relay rejects bad auth and runs only the SCHOOL collector", async () => {
	let calls = 0;
	const env = { SCHOOL_BRIDGE_SECRET: SECRET };
	const unauthorized = await handleSchoolCollectorRelay(
		new Request(RELAY_URL, { method: "POST", headers: { authorization: "Bearer wrong" } }),
		env,
		async () => {
			calls += 1;
			return { ok: true, results: [] };
		},
	);
	assert.equal(unauthorized.status, 401);
	assert.equal(calls, 0);

	const authorized = await handleSchoolCollectorRelay(
		new Request(RELAY_URL, {
			method: "POST",
			headers: { authorization: `Bearer ${SECRET}` },
		}),
		env,
		async (_env, providers, force) => {
			calls += 1;
			assert.deepEqual([...providers], ["SCHOOL_GOOGLE_BRIDGE"]);
			assert.equal(force, false);
			return { ok: true, results: [{ provider: "SCHOOL_GOOGLE_BRIDGE", ok: true }] };
		},
	);
	assert.equal(authorized.status, 200);
	assert.equal(calls, 1);
	assert.deepEqual(await authorized.json(), {
		ok: true,
		results: [{ provider: "SCHOOL_GOOGLE_BRIDGE", ok: true }],
	});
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

test("an upstream HTML 403 is authorization-blocked, not a shared-secret mismatch", async () => {
	const result = await collectSchoolGoogleBridge({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		target: TARGET,
		previous_item_count: 3,
		fetch_impl: async () =>
			new Response("<!doctype html><html><head><title>403 Forbidden</title></head></html>", {
				status: 403,
				headers: { "content-type": "text/html; charset=utf-8" },
			}),
	});
	assert.equal(result.complete, false);
	assert.equal(result.disappeared, false);
	assert.equal(result.health.status, "AUTHORIZATION_BLOCKED");
	assert.equal(result.health.errors[0].code, "bridge_http_403");
	assert.match(result.health.errors[0].detail, /response=HTML/);
	assert.equal(result.provider_metadata.structural_diagnostic.response_code, null);
	assert.equal(result.provider_metadata.structural_diagnostic.response_kind, "HTML");
	assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
});

test("a followed HTTP 200 HTML response is malformed and preserves last-known-good semantics", async () => {
	const body = `<!doctype html><html><head><title>Sign in</title></head><body>${SECRET} private document content</body></html>`;
	const response = new Response(body, {
		status: 200,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"x-request-id": "opaque-google-request",
		},
	});
	Object.defineProperties(response, {
		redirected: { value: true },
		url: { value: "https://script.google.com/macros/s/fixture/exec" },
	});
	let calls = 0;
	let sleeps = 0;
	const result = await collectSchoolGoogleBridge({
		bridge_url: "https://script.google.com/macros/s/fixture/exec",
		bridge_secret: SECRET,
		target: TARGET,
		previous_item_count: 61,
		fetch_impl: async () => {
			calls += 1;
			return response;
		},
		retry_sleep_impl: async () => (sleeps += 1),
	});
	assert.equal(result.complete, false);
	assert.equal(result.disappeared, false);
	assert.equal(result.items.length, 0);
	assert.equal(result.health.status, "MALFORMED_RESPONSE");
	assert.equal(result.health.errors[0].code, "malformed_bridge_response");
	assert.equal(result.health.errors[0].status, null);
	assert.match(result.health.errors[0].detail, /HTTP 200/);
	assert.match(result.health.errors[0].detail, /from script\.google\.com/);
	assert.match(result.health.errors[0].detail, /response=HTML/);
	assert.equal(calls, 1);
	assert.equal(sleeps, 0);
	const expectedBytes = new TextEncoder().encode(body).byteLength;
	const structural = result.provider_metadata.structural_diagnostic;
	assertIsoTimestamp(structural.attempt_at);
	assert.equal(structural.status, 200);
	assert.equal(structural.redirected, true);
	assert.equal(structural.content_type, "text/html; charset=utf-8");
	assert.equal(structural.final_host, "script.google.com");
	assert.equal(structural.response_kind, "HTML");
	assert.equal(structural.response_code, null);
	assert.equal(structural.response_body_bytes, expectedBytes);
	assert.equal(structural.response_body_sha256, sha256(body));
	assert.equal(structural.html_title_category, "SIGN_IN");
	assert.deepEqual(structural.google_page_markers, ["HTML_DOCUMENT", "GOOGLE_SIGN_IN"]);
	assert.deepEqual(structural.correlation_headers_present, ["x-request-id"]);
	const requestDiagnostic = result.provider_metadata.bridge_request_diagnostic;
	assertIsoTimestamp(requestDiagnostic.final_attempt_at);
	assert.equal(requestDiagnostic.final_response_body_bytes, expectedBytes);
	assert.equal(requestDiagnostic.final_response_body_sha256, sha256(body));
	assert.equal(requestDiagnostic.final_html_title_category, "SIGN_IN");
	assert.deepEqual(requestDiagnostic.final_google_page_markers, [
		"HTML_DOCUMENT",
		"GOOGLE_SIGN_IN",
	]);
	assert.deepEqual(requestDiagnostic.final_correlation_headers_present, ["x-request-id"]);
	assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
	assert.doesNotMatch(JSON.stringify(result), /private document content/);
});

test("HTML diagnostics distinguish safe fingerprints without retaining title or body text", async () => {
	const collectHtml = async (body) =>
		collectSchoolGoogleBridge({
			bridge_url: BRIDGE_URL,
			bridge_secret: SECRET,
			target: TARGET,
			fetch_impl: async () =>
				withResponseDetails(
					new Response(body, {
						status: 200,
						headers: { "content-type": "text/html; charset=utf-8" },
					}),
					{ redirected: true, url: BRIDGE_URL },
				),
		});

	const errorPage = await collectHtml(
		"<!doctype html><html><head><title>Error</title></head><body>Script function not found: doGet</body></html>",
	);
	const unavailablePage = await collectHtml(
		"<!doctype html><html><head><title>Service unavailable</title></head><body>Try again later</body></html>",
	);
	const errorDiagnostic = errorPage.provider_metadata.structural_diagnostic;
	const unavailableDiagnostic = unavailablePage.provider_metadata.structural_diagnostic;
	assert.notEqual(
		errorDiagnostic.response_body_sha256,
		unavailableDiagnostic.response_body_sha256,
	);
	assert.notEqual(errorDiagnostic.response_body_bytes, unavailableDiagnostic.response_body_bytes);
	assert.equal(errorDiagnostic.html_title_category, "ERROR");
	assert.deepEqual(errorDiagnostic.google_page_markers, [
		"HTML_DOCUMENT",
		"GOOGLE_SCRIPT_ERROR",
		"GOOGLE_PAGE_NOT_FOUND",
	]);
	assert.equal(unavailableDiagnostic.html_title_category, "SERVICE_UNAVAILABLE");
	assert.deepEqual(unavailableDiagnostic.google_page_markers, [
		"HTML_DOCUMENT",
		"GOOGLE_SERVICE_UNAVAILABLE",
	]);
	assert.doesNotMatch(JSON.stringify(errorPage), /Script function not found/);
	assert.doesNotMatch(JSON.stringify(unavailablePage), /Try again later/);
});

test("a bridge-side source error remains distinct from transport authorization", async () => {
	const result = await collectSchoolGoogleBridge({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		target: TARGET,
		fetch_impl: async () =>
			json({
				ok: false,
				contract_version: 1,
				code: "COLLECT_SOURCE_FAILED",
				error: "You do not have permission to access https://docs.google.com/document/d/private",
			}),
	});
	assert.equal(result.health.status, "PROVIDER_UNAVAILABLE");
	assert.equal(result.health.errors[0].code, "bridge_source_collection_failed");
	assert.equal(result.health.errors[0].status, 200);
	assert.match(result.health.errors[0].detail, /bridge_code=COLLECT_SOURCE_FAILED/);
	assert.doesNotMatch(result.health.errors[0].detail, /docs\.google\.com/);
	assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET));
});

test("the source probe exercises the real collect_source path without returning source items", async () => {
	const accessible = await probeSchoolBridgeSourceAccess({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		target: TARGET,
		fetch_impl: async () =>
			json({
				ok: true,
				contract_version: 1,
				items: [
					{
						item_id: "private-item",
						kind: "GOOGLE_DOC_BLOCK",
						content: { text: "private source text" },
					},
				],
				provider_metadata: { file_id: TARGET.file_id },
			}),
	});
	assert.deepEqual(accessible, { ok: true, code: "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE" });

	const blocked = await probeSchoolBridgeSourceAccess({
		bridge_url: "https://bridge.example/exec",
		bridge_secret: SECRET,
		target: TARGET,
		fetch_impl: async () =>
			new Response("<html><head><title>403 Forbidden</title></head></html>", {
				status: 403,
				headers: { "content-type": "text/html" },
			}),
	});
	assert.deepEqual(blocked, {
		ok: false,
		code: "SCHOOL_BRIDGE_SOURCE_AUTHORIZATION_BLOCKED",
	});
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

test("OAuth-protected source probe reads configured SCHOOL targets and returns no source content", async () => {
	const signingSecret = "fixture-oauth-signing-secret";
	const accessToken = await token(signingSecret);
	const requests = [];
	const response = await handleSchoolBridgeSourceProbe(
		new Request("https://worker.example/internal/school-bridge-source-probe", {
			method: "POST",
			headers: { authorization: `Bearer ${accessToken}` },
		}),
		{
			SCC_MCP_RESOURCE_URL: "https://worker.example/mcp",
			SCC_OAUTH_SIGNING_SECRET: signingSecret,
			SCHOOL_BRIDGE_URL: "https://bridge.example/exec",
			SCHOOL_BRIDGE_SECRET: SECRET,
			CF_VERSION_METADATA: { id: VERSION },
			SCC_SQLITE: {
				getByName() {
					return {
						fetch: async () =>
							Response.json({
								sources: [
									{
										source_id: TARGET.source_id,
										owner: "SCHOOL",
										source_type: "DOC",
										active: 1,
										metadata_json: JSON.stringify({
											file_id: TARGET.file_id,
											collector_scope_id: TARGET.section_id,
										}),
									},
								],
								courses: [],
								state: [],
								health: [],
								write_budget: {
									profile: "PAID_MIGRATION",
									period: "2026-09",
									used_rows: 0,
									mode: "NORMAL",
								},
							}),
					};
				},
			},
		},
		async (_input, init) => {
			requests.push(JSON.parse(String(init.body)));
			return json({
				ok: true,
				contract_version: 1,
				items: [
					{
						item_id: "private-item",
						kind: "GOOGLE_DOC_BLOCK",
						content: { text: "private" },
					},
				],
				provider_metadata: { file_id: TARGET.file_id },
			});
		},
	);
	assert.equal(response.status, 200);
	const payload = await response.json();
	assert.deepEqual(payload, {
		ok: true,
		code: "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE",
		candidate_version_id: VERSION,
		checked_source_ids: [TARGET.source_id],
	});
	assert.deepEqual(requests[0].target, TARGET);
	assert.equal(Object.hasOwn(payload, "items"), false);
});

test("OAuth-protected source probe fails closed for malformed active SCHOOL Google targets", async () => {
	const signingSecret = "fixture-oauth-signing-secret";
	const accessToken = await token(signingSecret);
	let bridgeCalls = 0;
	const response = await handleSchoolBridgeSourceProbe(
		new Request("https://worker.example/internal/school-bridge-source-probe", {
			method: "POST",
			headers: { authorization: `Bearer ${accessToken}` },
		}),
		{
			SCC_MCP_RESOURCE_URL: "https://worker.example/mcp",
			SCC_OAUTH_SIGNING_SECRET: signingSecret,
			SCHOOL_BRIDGE_URL: "https://bridge.example/exec",
			SCHOOL_BRIDGE_SECRET: SECRET,
			CF_VERSION_METADATA: { id: VERSION },
			SCC_SQLITE: {
				getByName() {
					return {
						fetch: async () =>
							Response.json({
								sources: [
									{
										source_id: TARGET.source_id,
										owner: "SCHOOL",
										source_type: "DOC",
										active: 1,
										metadata_json: JSON.stringify({
											collector_scope_id: TARGET.section_id,
										}),
									},
								],
								courses: [],
								state: [],
								health: [],
								write_budget: {
									profile: "PAID_MIGRATION",
									period: "2026-09",
									used_rows: 0,
									mode: "NORMAL",
								},
							}),
					};
				},
			},
		},
		async () => {
			bridgeCalls += 1;
			return json({ ok: true, contract_version: 1, items: [] });
		},
	);
	assert.equal(response.status, 503);
	assert.deepEqual(await response.json(), {
		ok: false,
		code: "SCHOOL_BRIDGE_SOURCE_CONFIGURATION_INVALID",
		candidate_version_id: VERSION,
	});
	assert.equal(bridgeCalls, 0);
});

test("OAuth-protected push readiness proves the candidate without calling Apps Script", async () => {
	const signingSecret = "fixture-oauth-signing-secret";
	const accessToken = await token(signingSecret);
	const response = await handleSchoolPushReadinessProbe(
		new Request("https://worker.example/internal/school-push-readiness-probe", {
			method: "POST",
			headers: { authorization: `Bearer ${accessToken}` },
		}),
		{
			SCC_MCP_RESOURCE_URL: "https://worker.example/mcp",
			SCC_OAUTH_SIGNING_SECRET: signingSecret,
			SCHOOL_BRIDGE_SECRET: SECRET,
			CF_VERSION_METADATA: { id: VERSION },
			SCC_SQLITE: {
				getByName() {
					return {
						fetch: async () =>
							Response.json({
								sources: [
									{
										source_id: TARGET.source_id,
										owner: "SCHOOL",
										source_type: "DOC",
										active: 1,
										metadata_json: JSON.stringify({
											file_id: TARGET.file_id,
											collector_scope_id: TARGET.section_id,
										}),
									},
								],
								courses: [],
								state: [],
								health: [],
								write_budget: {
									profile: "PAID_MIGRATION",
									period: "2026-09",
									used_rows: 0,
									mode: "NORMAL",
								},
							}),
					};
				},
			},
		},
	);
	assert.equal(response.status, 200);
	assert.deepEqual(await response.json(), {
		ok: true,
		code: "SCHOOL_PUSH_READY",
		candidate_version_id: VERSION,
		configured_source_ids: [TARGET.source_id],
	});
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
const relayBinding = {
	name: "SCHOOL_BRIDGE_RELAY_URL",
	type: "plain_text",
	text: RELAY_URL,
};
const retiredColdBinding = {
	name: "SCC_COLD_RECOVERY_ENABLED",
	type: "plain_text",
	text: "false",
};
const versionMetadata = { name: "CF_VERSION_METADATA", type: "version_metadata" };

test("deployment gate permits explicitly retired storage bindings while preserving the SCHOOL reader", () => {
	const current = version([
		...preservedBindings,
		retiredColdBinding,
		{ name: "SCC_APPS_SCRIPT_URL", type: "secret_text" },
		{ name: "SCC_APPS_SCRIPT_SHARED_SECRET", type: "secret_text" },
	]);
	const candidate = version([...preservedBindings, relayBinding, versionMetadata]);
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
	const candidateBindings = [...preservedBindings, relayBinding, versionMetadata];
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
		relayBinding,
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
		relayBinding,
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
	assert.doesNotThrow(() =>
		validateSourceProbeResponse(
			200,
			{
				ok: true,
				code: "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE",
				candidate_version_id: "candidate",
				checked_source_ids: ["source:school:fixture"],
			},
			"candidate",
		),
	);
	assert.throws(
		() =>
			validateSourceProbeResponse(
				200,
				{
					ok: true,
					code: "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE",
					candidate_version_id: "candidate",
					checked_source_ids: [],
				},
				"candidate",
			),
		/traffic remains closed/,
	);
	assert.doesNotThrow(() =>
		validatePushReadinessResponse(
			200,
			{
				ok: true,
				code: "SCHOOL_PUSH_READY",
				candidate_version_id: "candidate",
				configured_source_ids: ["source:school:fixture"],
			},
			"candidate",
		),
	);
	assert.throws(
		() =>
			validatePushReadinessResponse(
				200,
				{
					ok: true,
					code: "SCHOOL_PUSH_READY",
					candidate_version_id: "candidate",
					configured_source_ids: [],
				},
				"candidate",
			),
		/traffic remains closed/,
	);
});

test("Watch retirement removes AI while preserving shared bindings and blocks its reintroduction", () => {
	const current = version([
		...preservedBindings,
		relayBinding,
		versionMetadata,
		{ name: "AI", type: "ai" },
	]);
	const candidate = version([...preservedBindings, relayBinding, versionMetadata]);
	assert.deepEqual(candidateConfigurationProblems(current, candidate), []);
	assert.ok(
		candidateConfigurationProblems(current, current).includes(
			"retired binding still present AI",
		),
	);
	assert.ok(
		candidateConfigurationProblems(candidate, current).includes(
			"retired binding still present AI",
		),
	);
});

test("agent deployment additions are narrowly typed and preserve all existing bindings", () => {
	const current = version([...preservedBindings, relayBinding, versionMetadata]);
	const additions = [
		{ name: "SCC_AGENT_READ_TOKEN", type: "secret_text" },
		{
			name: "SCC_AGENT_RATE_LIMIT",
			type: "ratelimit",
			namespace_id: "1001",
			simple: { limit: 60, period: 60 },
		},
	];
	assert.deepEqual(
		candidateConfigurationProblems(
			current,
			version([...current.resources.bindings, ...additions]),
		),
		[],
	);
	for (const bad of [
		{ ...additions[0], type: "plain_text" },
		{ ...additions[1], simple: { limit: 100000, period: 60 } },
	]) {
		assert.ok(
			candidateConfigurationProblems(
				current,
				version([...current.resources.bindings, bad]),
			).includes(`unexpected binding ${bad.name}`),
		);
	}
});

test("release identity changes require the exact explicitly expected commit and preserve other binding checks", () => {
	const current = version([
		...preservedBindings,
		relayBinding,
		versionMetadata,
		{ name: "SCC_BUILD_COMMIT", type: "plain_text", text: "a".repeat(40) },
	]);
	const candidate = structuredClone(current);
	const build = candidate.resources.bindings.find((b) => b.name === "SCC_BUILD_COMMIT");
	build.text = "b".repeat(40);
	assert.ok(
		candidateConfigurationProblems(current, candidate).includes(
			"binding configuration SCC_BUILD_COMMIT",
		),
	);
	assert.deepEqual(candidateConfigurationProblems(current, candidate, "b".repeat(40)), []);
	assert.ok(candidateConfigurationProblems(current, candidate, "c".repeat(40)).length);
	build.type = "secret_text";
	assert.ok(candidateConfigurationProblems(current, candidate, "b".repeat(40)).length);
	build.type = "plain_text";
	candidate.resources.bindings.find((b) => b.name === "SCHOOL_BRIDGE_URL").text =
		"https://wrong.example";
	assert.ok(
		candidateConfigurationProblems(current, candidate, "b".repeat(40)).includes(
			"binding configuration SCHOOL_BRIDGE_URL",
		),
	);
});
