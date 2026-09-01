import assert from "node:assert/strict";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import test from "node:test";

import { signedAppsScriptRequest } from "../src/apps-script-client.ts";

const workerEnv = {
	SCC_APPS_SCRIPT_URL: "https://script.google.com/macros/s/test/exec",
	SCC_APPS_SCRIPT_SHARED_SECRET: "test-shared-secret",
};

function bodyFixture() {
	return {
		course_id: "college:psy1100:au26",
		source_id: "src:college:psy1100:au26:blackboard-ics",
		feed_fetched_at: "2026-09-01T15:00:00.000Z",
		ttl_seconds: 14400,
		events: Array.from({ length: 600 }, (_, index) => ({
			uid: `gradebook:week-${String((index % 16) + 1).padStart(2, "0")}:item-${index + 1}`,
			title: `Chapter ${index + 1} SmartBook — résumé and review`,
			due_at: `2026-09-${String((index % 28) + 1).padStart(2, "0")}T03:59:00.000Z`,
			uid_family: "GRADEBOOK",
			source_anchor: `UID gradebook item ${index + 1}`,
			description: `Complete the assigned reading, review the examples, and submit the response. Деталь ${index}.`,
			location: "[location redacted]",
		})),
	};
}

function bodyDigest(body) {
	return createHash("sha256").update(body, "utf8").digest("hex");
}

function expectedSignature(url, body, secret) {
	const canonical = [
		"POST",
		url.searchParams.get("op"),
		url.searchParams.get("from") || "",
		url.searchParams.get("to") || "",
		url.searchParams.get("ts"),
		url.searchParams.get("nonce"),
		bodyDigest(body),
	].join("\n");
	return createHmac("sha256", secret).update(canonical, "utf8").digest("base64url");
}

function verifies(url, body, secret) {
	const actual = Buffer.from(url.searchParams.get("sig") || "", "utf8");
	const expected = Buffer.from(expectedSignature(url, body, secret), "utf8");
	return actual.length === expected.length && timingSafeEqual(actual, expected);
}

test("large downstream bodies use a UTF-8 digest in the Apps Script HMAC and reject tampering", async () => {
	const requests = [];
	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		requests.push({ url: new URL(String(input)), init });
		return new Response(
			JSON.stringify({ ok: true, result: { operation: "sync_ics", event_count: 600 } }),
			{
				status: 200,
				headers: { "content-type": "application/json" },
			},
		);
	};
	try {
		const result = await signedAppsScriptRequest(workerEnv, "sqlite_manual_apply", {
			method: "POST",
			body: bodyFixture(),
		});
		assert.equal(result.result.operation, "sync_ics");
		assert.equal(requests.length, 1);
		const body = String(requests[0].init.body);
		assert.ok(
			body.length > 100000,
			"auth fixture must exercise a realistically large sync_ics body",
		);
		assert.equal(
			verifies(requests[0].url, body, workerEnv.SCC_APPS_SCRIPT_SHARED_SECRET),
			true,
		);
		assert.equal(
			verifies(
				requests[0].url,
				body.replace("résumé", "resume"),
				workerEnv.SCC_APPS_SCRIPT_SHARED_SECRET,
			),
			false,
		);
		assert.notEqual(
			requests[0].url.searchParams.get("sig"),
			createHmac("sha256", workerEnv.SCC_APPS_SCRIPT_SHARED_SECRET)
				.update(
					[
						"POST",
						requests[0].url.searchParams.get("op"),
						"",
						"",
						requests[0].url.searchParams.get("ts"),
						requests[0].url.searchParams.get("nonce"),
						body,
					].join("\n"),
					"utf8",
				)
				.digest("base64url"),
			"the raw body must not be part of the HMAC canonical string",
		);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
