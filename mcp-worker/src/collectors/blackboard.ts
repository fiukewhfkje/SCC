import { readBoundedText, ResponseTooLargeError } from "./response-body.ts";
import { parseBlackboardIcs } from "../lms.ts";
import { collectorError, createCollectorResult, type CollectorResult } from "./result.ts";

const MAX_ICS_CHARS = 5_000_000;
type FetchLike = typeof fetch;

export type BlackboardCollectorInput = {
	source_id: string;
	course_id: string;
	feed_url: string;
	observed_at?: string;
	previous_fingerprint?: string | null;
	previous_item_count?: number;
	previous_etag?: string | null;
	previous_last_modified?: string | null;
	default_time_zone?: string;
	fetch_impl?: FetchLike;
};

function parseRetryAfter(value: string | null): number | null {
	return value && /^\d+$/.test(value.trim()) ? Number(value.trim()) : null;
}
export async function collectBlackboardIcs(
	input: BlackboardCollectorInput,
): Promise<CollectorResult> {
	const observedAt = input.observed_at ?? new Date().toISOString();
	const source = {
		provider: "BLACKBOARD_ICS" as const,
		source_id: input.source_id,
		scope_id: input.course_id,
		source_type: "BLACKBOARD_ICS",
	};
	let response: Response;
	try {
		const url = new URL(input.feed_url);
		if (url.protocol !== "https:") throw new Error("blackboard_feed_must_use_https");
		const headers = new Headers({ Accept: "text/calendar, text/plain;q=0.9" });
		if (input.previous_etag) headers.set("If-None-Match", input.previous_etag);
		if (input.previous_last_modified)
			headers.set("If-Modified-Since", input.previous_last_modified);
		response = await (input.fetch_impl ?? fetch)(url.toString(), {
			method: "GET",
			redirect: "follow",
			signal: AbortSignal.timeout(30_000),
			headers,
		});
	} catch (error) {
		const code =
			error instanceof Error && error.message === "blackboard_feed_must_use_https"
				? error.message
				: "network_error";
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {},
			health: {
				status: "PROVIDER_UNAVAILABLE",
				observed_at: observedAt,
				fresh_until: null,
				last_modified: null,
				etag: null,
				retry_after_seconds: null,
				errors: [collectorError(code, null, code === "network_error")],
			},
		});
	}

	if (response.status === 304) {
		if (!input.previous_fingerprint) {
			return createCollectorResult({
				source,
				observed_at: observedAt,
				complete: false,
				disappeared: false,
				items: [],
				provider_metadata: {},
				health: {
					status: "STALE_DEGRADED",
					observed_at: observedAt,
					fresh_until: null,
					last_modified: input.previous_last_modified ?? null,
					etag: input.previous_etag ?? null,
					retry_after_seconds: null,
					errors: [collectorError("not_modified_without_baseline", 304, false)],
				},
			});
		}
		return {
			schema_version: 1,
			source,
			observed_at: observedAt,
			complete: true,
			disappeared: false,
			items: [],
			provider_metadata: { conditional_not_modified: true },
			health: {
				status: "UNCHANGED",
				observed_at: observedAt,
				fresh_until: null,
				last_modified: input.previous_last_modified ?? null,
				etag: input.previous_etag ?? null,
				retry_after_seconds: null,
				errors: [],
			},
			semantic_fingerprint: input.previous_fingerprint,
			changed: false,
		};
	}

	if (!response.ok) {
		const status = response.status;
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {},
			health: {
				status:
					status === 401
						? "AUTHENTICATION_UNAVAILABLE"
						: status === 403
							? "AUTHORIZATION_BLOCKED"
							: status === 429
								? "THROTTLED"
								: "PROVIDER_UNAVAILABLE",
				observed_at: observedAt,
				fresh_until: null,
				last_modified: response.headers.get("Last-Modified"),
				etag: response.headers.get("ETag"),
				retry_after_seconds: parseRetryAfter(response.headers.get("Retry-After")),
				errors: [
					collectorError(
						`blackboard_http_${status}`,
						status,
						status === 429 || status >= 500,
					),
				],
			},
		});
	}

	let body: string;
	try {
		body = await readBoundedText(response, MAX_ICS_CHARS);
	} catch (error) {
		const oversized = error instanceof ResponseTooLargeError;
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {},
			health: {
				status: oversized ? "MALFORMED_RESPONSE" : "PROVIDER_UNAVAILABLE",
				observed_at: observedAt,
				fresh_until: null,
				last_modified: response.headers.get("Last-Modified"),
				etag: response.headers.get("ETag"),
				retry_after_seconds: null,
				errors: [
					collectorError(
						oversized ? "ics_response_too_large" : "network_error",
						response.status,
						!oversized,
					),
				],
			},
		});
	}

	try {
		const parsed = parseBlackboardIcs(body, input.default_time_zone);
		const items = parsed.events.map((event) => ({
			item_id: `blackboard:${input.source_id}:${event.uid}`,
			kind: "BLACKBOARD_ICS_EVENT",
			content: {
				title: event.title,
				due_at: event.due_at,
				end_at: event.end_at,
				description: event.description,
				location: event.location,
			},
			provider_metadata: {
				uid: event.uid,
				...(event.cancelled ? { cancelled: true } : {}),
				uid_family: event.uid_family,
				source_anchor: event.source_anchor,
				all_day: event.all_day,
				course_hints: event.course_hints,
			},
		}));
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: true,
			disappeared: (input.previous_item_count ?? 0) > 0 && items.length === 0,
			items,
			provider_metadata: { ttl_seconds: parsed.ttl_seconds, warnings: parsed.warnings },
			health: {
				status: "HEALTHY",
				observed_at: observedAt,
				fresh_until: new Date(
					Date.parse(observedAt) + parsed.ttl_seconds * 1_000,
				).toISOString(),
				last_modified: response.headers.get("Last-Modified"),
				etag: response.headers.get("ETag"),
				retry_after_seconds: null,
				errors: [],
			},
			previous_fingerprint: input.previous_fingerprint,
		});
	} catch {
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {},
			health: {
				status: "PARSE_FAILURE",
				observed_at: observedAt,
				fresh_until: null,
				last_modified: response.headers.get("Last-Modified"),
				etag: response.headers.get("ETag"),
				retry_after_seconds: null,
				errors: [collectorError("blackboard_ics_parse_failed", response.status, false)],
			},
		});
	}
}
