export type CollectorCadence = {
	minimum_interval_seconds: number;
	freshness_target_seconds: number;
	provider_ttl_seconds: number | null;
};

export type RetryPolicy = {
	max_attempts: number;
	base_delay_ms: number;
	max_delay_ms: number;
	jitter_ratio: number;
};

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
	max_attempts: 3,
	base_delay_ms: 500,
	max_delay_ms: 30_000,
	jitter_ratio: 0.2,
};

export function retryAfterSeconds(value: string | null, nowMs = Date.now()): number | null {
	if (!value) return null;
	if (/^\d+$/.test(value.trim())) {
		const seconds = Number(value.trim());
		return Number.isSafeInteger(seconds) &&
			Number.isFinite(new Date(nowMs + seconds * 1000).getTime())
			? seconds
			: null;
	}
	const at = Date.parse(value);
	return Number.isNaN(at) ? null : Math.max(0, Math.ceil((at - nowMs) / 1000));
}
export function retryDelayMs(
	attempt: number,
	policy: RetryPolicy = DEFAULT_RETRY_POLICY,
	random = Math.random,
	retryAfter: number | null = null,
): number {
	if (!Number.isInteger(attempt) || attempt < 1) throw new Error("attempt_must_be_positive");
	if (retryAfter !== null) return Math.min(policy.max_delay_ms, retryAfter * 1000);
	const exponential = Math.min(policy.max_delay_ms, policy.base_delay_ms * 2 ** (attempt - 1));
	const jitter = exponential * policy.jitter_ratio * (random() * 2 - 1);
	return Math.max(0, Math.round(exponential + jitter));
}

export function conditionalHeaders(input: {
	etag?: string | null;
	last_modified?: string | null;
}): Headers {
	const headers = new Headers({ Accept: "application/json" });
	if (input.etag) headers.set("If-None-Match", input.etag);
	if (input.last_modified) headers.set("If-Modified-Since", input.last_modified);
	return headers;
}
