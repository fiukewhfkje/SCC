#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ENDPOINT = "https://scc-mcp.example.workers.dev/mcp";
const WORKER_NAME = "scc-lite-mcp";
const REQUEST_TIMEOUT_MS = 30_000;
const SCHOOL_BRIDGE_RELAY_URL =
	"https://scc-mcp.example.workers.dev/internal/school-collector-relay";
const REQUIRED_BINDINGS = new Map([
	["SCC_AUTH_STATE", "durable_object_namespace"],
	["SCC_SQLITE", "durable_object_namespace"],
	["SCHOOL_BRIDGE_URL", "plain_text"],
	["SCHOOL_BRIDGE_SECRET", "secret_text"],
	["SCHOOL_BRIDGE_RELAY_URL", "plain_text"],
	["SCC_MCP_LOGIN_SECRET", "secret_text"],
	["SCC_OAUTH_SIGNING_SECRET", "secret_text"],
]);
const RETIRED_BINDINGS = new Set([
	"AI",
	"SCC_COLD_RECOVERY_ENABLED",
	"SCC_APPS_SCRIPT_URL",
	"SCC_APPS_SCRIPT_SHARED_SECRET",
]);

function stable(value) {
	if (Array.isArray(value)) return value.map(stable);
	if (value && typeof value === "object")
		return Object.fromEntries(
			Object.entries(value)
				.sort(([left], [right]) => left.localeCompare(right))
				.map(([key, nested]) => [key, stable(nested)]),
		);
	return value;
}

function same(left, right) {
	return JSON.stringify(stable(left)) === JSON.stringify(stable(right));
}

function bindingMap(version) {
	return new Map((version?.resources?.bindings ?? []).map((binding) => [binding.name, binding]));
}

export function candidateConfigurationProblems(current, candidate, expectedCommit) {
	const problems = [];
	const currentBindings = bindingMap(current);
	const candidateBindings = bindingMap(candidate);
	for (const [name, type] of REQUIRED_BINDINGS) {
		if (candidateBindings.get(name)?.type !== type) problems.push(`required binding ${name}`);
	}
	if (candidateBindings.get("SCHOOL_BRIDGE_RELAY_URL")?.text !== SCHOOL_BRIDGE_RELAY_URL)
		problems.push("SCHOOL bridge relay URL");
	for (const [name, binding] of currentBindings) {
		if (RETIRED_BINDINGS.has(name)) {
			if (candidateBindings.has(name)) problems.push(`retired binding still present ${name}`);
			continue;
		}
		const next = candidateBindings.get(name);
		if (!next) {
			problems.push(`preserved binding ${name}`);
			continue;
		}
		if (
			name === "SCC_BUILD_COMMIT" &&
			/^[a-f0-9]{40}$/.test(expectedCommit ?? "") &&
			next.type === "plain_text" &&
			next.text === expectedCommit
		)
			continue;
		if (binding.type === "secret_text") {
			if (next.type !== "secret_text") problems.push(`secret binding type ${name}`);
		} else if (!same(binding, next)) {
			problems.push(`binding configuration ${name}`);
		}
	}
	for (const name of candidateBindings.keys()) {
		if (
			!currentBindings.has(name) &&
			!(
				name === "SCC_BUILD_COMMIT" &&
				/^[a-f0-9]{40}$/.test(expectedCommit ?? "") &&
				candidateBindings.get(name)?.type === "plain_text" &&
				candidateBindings.get(name)?.text === expectedCommit
			) &&
			name !== "CF_VERSION_METADATA" &&
			name !== "SCHOOL_BRIDGE_RELAY_URL" &&
			!(
				name === "SCC_AGENT_READ_TOKEN" &&
				candidateBindings.get(name)?.type === "secret_text"
			) &&
			!(
				name === "SCC_AGENT_RATE_LIMIT" &&
				candidateBindings.get(name)?.type === "ratelimit" &&
				candidateBindings.get(name)?.namespace_id === "1001" &&
				same(candidateBindings.get(name)?.simple, { limit: 60, period: 60 })
			)
		)
			problems.push(`unexpected binding ${name}`);
		if (RETIRED_BINDINGS.has(name) && !currentBindings.has(name))
			problems.push(`retired binding still present ${name}`);
	}
	if (!candidateBindings.has("CF_VERSION_METADATA"))
		problems.push("candidate version metadata binding");
	if (!same(current?.resources?.script_runtime, candidate?.resources?.script_runtime))
		problems.push("script runtime configuration");
	if (!same(current?.resources?.script?.placement, candidate?.resources?.script?.placement))
		problems.push("placement configuration");
	const currentHandlers = current?.resources?.script?.handlers ?? [];
	const candidateHandlers = new Set(candidate?.resources?.script?.handlers ?? []);
	for (const handler of currentHandlers) {
		if (!candidateHandlers.has(handler)) problems.push(`script handler ${handler}`);
	}
	return problems;
}

export function pretrafficDeploymentPlan(
	current,
	candidate,
	currentVersion,
	candidateVersion,
	expectedCommit,
) {
	const problems = candidateConfigurationProblems(current, candidate, expectedCommit);
	return {
		problems,
		versionSpecs:
			problems.length === 0
				? zeroTrafficVersionSpecs(currentVersion, candidateVersion)
				: null,
	};
}

export function zeroTrafficVersionSpecs(currentVersion, candidateVersion) {
	return [`${candidateVersion}@0%`, `${currentVersion}@100%`];
}

export function validateProbeResponse(status, payload, candidateVersion) {
	if (
		status !== 200 ||
		payload?.ok !== true ||
		payload?.code !== "SCHOOL_BRIDGE_AUTHENTICATED" ||
		payload?.candidate_version_id !== candidateVersion
	)
		throw new Error(
			"Candidate SCHOOL bridge authentication was not proven; traffic remains closed",
		);
}

export function validateSourceProbeResponse(status, payload, candidateVersion) {
	if (
		status !== 200 ||
		payload?.ok !== true ||
		payload?.code !== "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE" ||
		payload?.candidate_version_id !== candidateVersion ||
		!Array.isArray(payload?.checked_source_ids) ||
		payload.checked_source_ids.length === 0
	)
		throw new Error(
			"Candidate SCHOOL bridge source access was not proven; traffic remains closed",
		);
}

export function validatePushReadinessResponse(status, payload, candidateVersion) {
	if (
		status !== 200 ||
		payload?.ok !== true ||
		payload?.code !== "SCHOOL_PUSH_READY" ||
		payload?.candidate_version_id !== candidateVersion ||
		!Array.isArray(payload?.configured_source_ids) ||
		payload.configured_source_ids.length === 0
	)
		throw new Error(
			"Candidate SCHOOL outbound collector was not ready; traffic remains closed",
		);
}

function argument(name) {
	const index = process.argv.indexOf(name);
	return index === -1 ? "" : String(process.argv[index + 1] || "");
}

function uuid(value, label) {
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
		throw new Error(`${label} must be a version UUID`);
	return value;
}

function wranglerBinary() {
	const directory = path.dirname(fileURLToPath(import.meta.url));
	return path.resolve(directory, "../node_modules/.bin/wrangler");
}

function runWrangler(args) {
	const result = spawnSync(wranglerBinary(), args, {
		cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
		encoding: "utf8",
	});
	if (result.status !== 0) throw new Error("Wrangler candidate inspection failed");
	return result.stdout;
}

function wranglerJson(args) {
	try {
		return JSON.parse(runWrangler(args));
	} catch (error) {
		if (error instanceof SyntaxError)
			throw new Error("Wrangler returned invalid candidate metadata", { cause: error });
		throw error;
	}
}

function assertSingleCurrentDeployment(deployment, currentVersion, candidateVersion) {
	const percentages = new Map(
		(deployment?.versions ?? []).map((version) => [
			version.version_id,
			Number(version.percentage),
		]),
	);
	const allowed = new Set([currentVersion, candidateVersion]);
	if (
		percentages.get(currentVersion) !== 100 ||
		[...percentages].some(
			([id, percentage]) => !allowed.has(id) || (id === candidateVersion && percentage !== 0),
		)
	)
		throw new Error("Active deployment is not the expected fail-closed 100/0 baseline");
	return percentages.has(candidateVersion);
}

function attachCandidateAtZero(currentVersion, candidateVersion) {
	const before = wranglerJson(["deployments", "status", "--json"]);
	if (!assertSingleCurrentDeployment(before, currentVersion, candidateVersion)) {
		runWrangler([
			"versions",
			"deploy",
			...zeroTrafficVersionSpecs(currentVersion, candidateVersion),
			"--yes",
			"--message",
			`Pre-traffic SCHOOL auth gate for ${candidateVersion}`,
		]);
	}
	const after = wranglerJson(["deployments", "status", "--json"]);
	if (!assertSingleCurrentDeployment(after, currentVersion, candidateVersion))
		throw new Error("Candidate was not attached at zero traffic");
}

export function localLoginSecret(environment = process.env) {
	if (environment.SCC_MCP_LOGIN_SECRET) return environment.SCC_MCP_LOGIN_SECRET;
	const credentialsPath = path.join(os.homedir(), ".scc-lite", "credentials.json");
	const metadata = fs.lstatSync(credentialsPath);
	if (!metadata.isFile() || metadata.isSymbolicLink())
		throw new Error("SCC credential store must be a regular file");
	if (process.platform !== "win32" && (metadata.mode & 0o077) !== 0)
		throw new Error("SCC credential store permissions are too broad");
	const parsed = JSON.parse(fs.readFileSync(credentialsPath, "utf8"));
	if (typeof parsed.mcp_login_secret !== "string" || !parsed.mcp_login_secret)
		throw new Error("SCC login credential is unavailable");
	return parsed.mcp_login_secret;
}

function base64Url(bytes) {
	return Buffer.from(bytes).toString("base64url");
}

function trustedEndpoint(endpoint) {
	const url = new URL(endpoint);
	if (
		url.origin !== new URL(DEFAULT_ENDPOINT).origin ||
		url.pathname !== "/mcp" ||
		url.username ||
		url.password
	)
		throw new Error("--endpoint must be an /mcp URL on the production Worker origin");
	return url.origin;
}

export async function accessToken(endpoint) {
	const origin = trustedEndpoint(endpoint);
	const clientId = "https://chatgpt.com";
	const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
	const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
	const challenge = base64Url(
		await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
	);
	const state = crypto.randomUUID();
	const authorization = await fetch(`${origin}/oauth/authorize`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			client_id: clientId,
			redirect_uri: redirectUri,
			response_type: "code",
			state,
			scope: "scc:read scc:write",
			resource: endpoint,
			code_challenge: challenge,
			code_challenge_method: "S256",
			login_secret: localLoginSecret(),
		}),
		redirect: "manual",
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	if (authorization.status !== 302) throw new Error("SCC OAuth authorization failed");
	const redirect = new URL(authorization.headers.get("location") || "", redirectUri);
	if (
		redirect.origin !== new URL(redirectUri).origin ||
		redirect.searchParams.get("state") !== state
	)
		throw new Error("SCC OAuth redirect validation failed");
	const code = redirect.searchParams.get("code");
	if (!code) throw new Error("SCC OAuth authorization code is unavailable");
	const tokenResponse = await fetch(`${origin}/oauth/token`, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams({
			grant_type: "authorization_code",
			code,
			client_id: clientId,
			redirect_uri: redirectUri,
			resource: endpoint,
			code_verifier: verifier,
		}),
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	if (!tokenResponse.ok)
		throw new Error(`SCC OAuth token exchange failed (HTTP ${tokenResponse.status})`);
	const payload = await tokenResponse.json();
	if (typeof payload.access_token !== "string" || !payload.access_token)
		throw new Error("SCC OAuth token response was invalid");
	return payload.access_token;
}

export async function probeCandidate(endpoint, workerName, candidateVersion) {
	const token = await accessToken(endpoint);
	const origin = new URL(endpoint).origin;
	const headers = {
		authorization: `Bearer ${token}`,
		"Cloudflare-Workers-Version-Overrides": `${workerName}="${candidateVersion}"`,
	};
	async function probe(pathname, validate, failureMessage) {
		for (let attempt = 0; attempt < 3; attempt += 1) {
			try {
				const response = await fetch(`${origin}${pathname}`, {
					method: "POST",
					headers,
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				});
				const payload = await response.json().catch(() => null);
				try {
					validate(response.status, payload, candidateVersion);
					return;
				} catch {
					// Retry eventual version-routing and cold-start failures before failing closed.
				}
			} catch {
				// Retry transient network failures before failing closed.
			}
			if (attempt === 2) throw new Error(failureMessage);
			await new Promise((resolve) => setTimeout(resolve, 2_000));
		}
	}
	await probe(
		"/internal/school-bridge-auth-probe",
		validateProbeResponse,
		"Candidate SCHOOL bridge authentication was not proven; traffic remains closed",
	);
	await probe(
		"/internal/school-bridge-source-probe",
		validateSourceProbeResponse,
		"Candidate SCHOOL bridge source access was not proven; traffic remains closed",
	);
}

export async function main() {
	const candidateVersion = uuid(argument("--candidate"), "--candidate");
	const currentVersion = uuid(argument("--current"), "--current");
	if (candidateVersion === currentVersion)
		throw new Error("Candidate and current versions must differ");
	const endpoint = argument("--endpoint") || DEFAULT_ENDPOINT;
	trustedEndpoint(endpoint);
	const current = wranglerJson(["versions", "view", currentVersion, "--json"]);
	const candidate = wranglerJson(["versions", "view", candidateVersion, "--json"]);
	const expectedCommit = argument("--expected-commit");
	if (
		expectedCommit &&
		(!/^[a-f0-9]{40}$/.test(expectedCommit) ||
			bindingMap(candidate).get("SCC_BUILD_COMMIT")?.text !== expectedCommit)
	)
		throw new Error("Candidate build commit does not match --expected-commit");
	const plan = pretrafficDeploymentPlan(
		current,
		candidate,
		currentVersion,
		candidateVersion,
		expectedCommit,
	);
	if (plan.problems.length)
		throw new Error(`Candidate configuration is incomplete: ${plan.problems.join(", ")}`);
	attachCandidateAtZero(currentVersion, candidateVersion);
	await probeCandidate(endpoint, WORKER_NAME, candidateVersion);
	console.log(`SCHOOL bridge pre-traffic gate: PASS (${candidateVersion} remains at 0% traffic)`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(
			error instanceof Error ? error.message : "SCHOOL bridge pre-traffic gate failed",
		);
		process.exitCode = 1;
	});
}
