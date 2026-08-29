export const COLLECTOR_RESULT_SCHEMA_VERSION = 1 as const;

export type CollectorProvider =
	| "HOME_GOOGLE"
	| "SCHOOLOGY"
	| "SCHOOL_GOOGLE_BRIDGE"
	| "BLACKBOARD_ICS";

export type CollectorHealthStatus =
	| "HEALTHY"
	| "UNCHANGED"
	| "PROVIDER_UNAVAILABLE"
	| "AUTHENTICATION_UNAVAILABLE"
	| "AUTHORIZATION_BLOCKED"
	| "THROTTLED"
	| "MALFORMED_RESPONSE"
	| "PARSE_FAILURE"
	| "PARTIAL"
	| "STALE_DEGRADED";

export type CollectorSource = {
	provider: CollectorProvider;
	source_id: string;
	scope_id: string;
	source_type: string;
};

export type CollectorItem = {
	item_id: string;
	kind: string;
	content: Record<string, unknown>;
	provider_metadata?: Record<string, unknown>;
};

export type CollectorError = {
	code: string;
	status: number | null;
	retryable: boolean;
	detail?: string;
};

export type CollectorHealth = {
	status: CollectorHealthStatus;
	observed_at: string;
	fresh_until: string | null;
	last_modified: string | null;
	etag: string | null;
	retry_after_seconds: number | null;
	errors: CollectorError[];
};

export type CollectorResult = {
	schema_version: typeof COLLECTOR_RESULT_SCHEMA_VERSION;
	source: CollectorSource;
	observed_at: string;
	complete: boolean;
	disappeared: boolean;
	items: CollectorItem[];
	provider_metadata: Record<string, unknown>;
	health: CollectorHealth;
	semantic_fingerprint: string | null;
	changed: boolean | null;
};

type CollectorResultInput = Omit<
	CollectorResult,
	"schema_version" | "semantic_fingerprint" | "changed"
> & {
	previous_fingerprint?: string | null;
};

const textEncoder = new TextEncoder();

function asArrayBuffer(value: Uint8Array): ArrayBuffer {
	return value.slice().buffer as ArrayBuffer;
}
function bytesToHex(value: ArrayBuffer): string {
	return [...new Uint8Array(value)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>)
				.filter(([, child]) => child !== undefined)
				.sort(([left], [right]) => left.localeCompare(right))
				.map(([key, child]) => [key, canonicalize(child)]),
		);
	}
	if (typeof value === "number" && !Number.isFinite(value)) return String(value);
	return value;
}

export function stableJson(value: unknown): string {
	return JSON.stringify(canonicalize(value));
}

export async function semanticFingerprint(value: unknown): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		asArrayBuffer(textEncoder.encode(stableJson(value))),
	);
	return bytesToHex(digest);
}

function assertIsoDate(value: string, label: string): void {
	if (!value || Number.isNaN(Date.parse(value))) throw new Error(`${label}_must_be_iso_date`);
}

function normalizeItems(items: CollectorItem[]): CollectorItem[] {
	const sorted = [...items].sort((left, right) => left.item_id.localeCompare(right.item_id));
	for (let index = 0; index < sorted.length; index += 1) {
		if (!sorted[index].item_id || !sorted[index].kind) throw new Error("collector_item_identity_required");
		if (index > 0 && sorted[index - 1].item_id === sorted[index].item_id)
			throw new Error("duplicate_collector_item_id");
	}
	return sorted;
}

export async function createCollectorResult(input: CollectorResultInput): Promise<CollectorResult> {
	assertIsoDate(input.observed_at, "observed_at");
	if (input.health.observed_at !== input.observed_at) throw new Error("health_observation_mismatch");
	if (!input.source.source_id || !input.source.scope_id || !input.source.source_type)
		throw new Error("collector_source_identity_required");
	if (input.disappeared && (!input.complete || input.items.length > 0))
		throw new Error("source_disappearance_requires_complete_empty_result");
	if (
		["HEALTHY", "UNCHANGED"].includes(input.health.status) &&
		(!input.complete || input.health.errors.length > 0)
	)
		throw new Error("successful_collector_result_cannot_hide_errors");
	if (!input.complete && input.health.status === "UNCHANGED")
		throw new Error("unchanged_result_must_be_complete");

	const items = normalizeItems(input.items);
	const fingerprint = input.complete
		? await semanticFingerprint({
				source: input.source,
				disappeared: input.disappeared,
				items,
				provider_metadata: input.provider_metadata,
			})
		: null;
	const changed = fingerprint === null || input.previous_fingerprint === undefined
		? null
		: fingerprint !== input.previous_fingerprint;
	const status = changed === false && input.health.status === "HEALTHY"
		? "UNCHANGED"
		: input.health.status;

	return {
		schema_version: COLLECTOR_RESULT_SCHEMA_VERSION,
		source: input.source,
		observed_at: input.observed_at,
		complete: input.complete,
		disappeared: input.disappeared,
		items,
		provider_metadata: input.provider_metadata,
		health: { ...input.health, status },
		semantic_fingerprint: fingerprint,
		changed,
	};
}

export function collectorError(
	code: string,
	status: number | null,
	retryable: boolean,
	detail?: string,
): CollectorError {
	return {
		code: /^[a-z0-9_.-]{1,80}$/i.test(code) ? code : "provider_error",
		status: status !== null && status >= 100 && status <= 599 ? status : null,
		retryable,
		...(detail ? { detail: detail.replace(/https?:\/\/\S+/gi, "[URL]").slice(0, 240) } : {}),
	};
}
