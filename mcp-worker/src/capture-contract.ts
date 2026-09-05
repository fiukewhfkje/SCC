const MAX_CAPTURE_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_CAPTURE_FUTURE_SKEW_MS = 15 * 60 * 1000;

function isoInstant(value: unknown): number | null {
	if (typeof value !== "string") return null;
	const candidate = value.trim();
	if (
		!candidate ||
		candidate.length > 80 ||
		!candidate.includes("T") ||
		!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(candidate)
	)
		return null;
	const parsed = Date.parse(candidate);
	return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Normalize optional client metadata without making it a trusted canonical timestamp.
 * Invalid, timezone-less, or implausibly skewed values become null so the caller can use
 * the server's received timestamp for contextual work.
 */
export function normalizeClientCaptureTimestamp(value: unknown, receivedAt: string): string | null {
	const parsed = isoInstant(value);
	const received = isoInstant(receivedAt);
	if (parsed === null || received === null) return null;
	if (parsed < received - MAX_CAPTURE_AGE_MS || parsed > received + MAX_CAPTURE_FUTURE_SKEW_MS)
		return null;
	return new Date(parsed).toISOString();
}

export function isUsableCaptureTimestamp(value: unknown, receivedAt: unknown): boolean {
	return normalizeClientCaptureTimestamp(value, String(receivedAt ?? "")) !== null;
}
