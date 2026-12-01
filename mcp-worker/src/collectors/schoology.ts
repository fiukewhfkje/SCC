import { readBoundedText, ResponseTooLargeError } from "./response-body.ts";
import { retryAfterSeconds } from "./policy.ts";
import {
	collectorError,
	createCollectorResult,
	type CollectorError,
	type CollectorItem,
	type CollectorResult,
} from "./result.ts";

const DEFAULT_BASE_URL = "https://api.schoology.com";
const MAX_RESPONSE_CHARS = 2_000_000;
const MAX_PAGES = 10;
const MAX_ITEMS = 2_000;
const textEncoder = new TextEncoder();

type FetchLike = typeof fetch;
type JsonRecord = Record<string, unknown>;

export type SchoologyCredentials = {
	consumer_key: string;
	consumer_secret: string;
	base_url?: string;
};

export type SchoologyCollectorInput = SchoologyCredentials & {
	source_id: string;
	scope_id: string;
	section_ids?: string[];
	events_from: string;
	events_to: string;
	observed_at?: string;
	previous_fingerprint?: string | null;
	freshness_target_seconds?: number;
	fetch_impl?: FetchLike;
	nonce?: () => string;
	now_seconds?: () => number;
};

export class SchoologyCollectorError extends Error {
	readonly status: number | null;
	readonly code: string;
	readonly retryAfterSeconds: number | null;
	readonly receivedAt: number;

	constructor(
		status: number | null,
		code: string,
		retryAfterSeconds: number | null = null,
		receivedAt = Date.now(),
	) {
		super(code);
		this.name = "SchoologyCollectorError";
		this.status = status;
		this.code = code;
		this.retryAfterSeconds = retryAfterSeconds;
		this.receivedAt = receivedAt;
	}
}
function isRecord(value: unknown): value is JsonRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function percentEncode(value: string): string {
	return encodeURIComponent(value).replace(
		/[!'()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

function randomNonce(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(18));
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64(value: ArrayBuffer): string {
	let binary = "";
	for (const byte of new Uint8Array(value)) binary += String.fromCharCode(byte);
	return btoa(binary);
}

const compareAscii = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function normalizedParameters(url: URL, oauth: Record<string, string>): string {
	const pairs = [...url.searchParams.entries(), ...Object.entries(oauth)].map(
		([key, value]) => [percentEncode(key), percentEncode(value)] as const,
	);
	pairs.sort(([leftKey, leftValue], [rightKey, rightValue]) =>
		leftKey === rightKey
			? compareAscii(leftValue, rightValue)
			: compareAscii(leftKey, rightKey),
	);
	return pairs.map(([key, value]) => `${key}=${value}`).join("&");
}

export async function buildSchoologyAuthorizationHeader(
	url: URL,
	credentials: SchoologyCredentials,
	options: { nonce?: string; timestamp?: number } = {},
): Promise<string> {
	const oauth: Record<string, string> = {
		oauth_consumer_key: credentials.consumer_key,
		oauth_nonce: options.nonce ?? randomNonce(),
		oauth_signature_method: "HMAC-SHA1",
		oauth_timestamp: String(options.timestamp ?? Math.floor(Date.now() / 1_000)),
		oauth_token: "",
		oauth_version: "1.0",
	};
	const baseString = [
		"GET",
		percentEncode(url.origin + url.pathname),
		percentEncode(normalizedParameters(url, oauth)),
	].join("&");
	const key = await crypto.subtle.importKey(
		"raw",
		textEncoder.encode(`${percentEncode(credentials.consumer_secret)}&`),
		{ name: "HMAC", hash: "SHA-1" },
		false,
		["sign"],
	);
	const signature = base64(await crypto.subtle.sign("HMAC", key, textEncoder.encode(baseString)));
	return `OAuth ${[
		["realm", "Schoology API"],
		...Object.entries(oauth).sort(([left], [right]) => compareAscii(left, right)),
		["oauth_signature", signature],
	]
		.map(([name, value]) => `${name}="${percentEncode(value)}"`)
		.join(", ")}`;
}

function baseUrl(value?: string): URL {
	let url: URL;
	try {
		url = new URL(value ?? DEFAULT_BASE_URL);
	} catch {
		throw new SchoologyCollectorError(null, "invalid_base_url");
	}
	if (url.protocol !== "https:")
		throw new SchoologyCollectorError(null, "base_url_must_use_https");
	url.pathname = url.pathname.replace(/\/$/, "");
	return url;
}

function safeCode(value: unknown): string {
	return typeof value === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(value)
		? value
		: "provider_error";
}

async function parseResponse(response: Response): Promise<JsonRecord> {
	const receivedAt = Date.now();
	const retryAfter = retryAfterSeconds(response.headers.get("Retry-After"), receivedAt);
	let body: string;
	try {
		body = await readBoundedText(response, MAX_RESPONSE_CHARS);
	} catch (error) {
		throw new SchoologyCollectorError(
			response.status,
			error instanceof ResponseTooLargeError ? "response_too_large" : "network_error",
			retryAfter,
			receivedAt,
		);
	}
	let value: unknown;
	try {
		value = JSON.parse(body);
	} catch {
		throw new SchoologyCollectorError(
			response.status,
			"malformed_response",
			retryAfter,
			receivedAt,
		);
	}
	if (!isRecord(value))
		throw new SchoologyCollectorError(
			response.status,
			"malformed_response",
			retryAfter,
			receivedAt,
		);
	if (!response.ok)
		throw new SchoologyCollectorError(
			response.status,
			safeCode(value.error ?? value.code),
			retryAfter,
			receivedAt,
		);
	return value;
}

export async function schoologyGet(
	pathOrUrl: string,
	credentials: SchoologyCredentials,
	options: {
		fetch_impl?: FetchLike;
		nonce?: () => string;
		now_seconds?: () => number;
	} = {},
	redirectCount = 0,
): Promise<JsonRecord> {
	const allowedBase = baseUrl(credentials.base_url);
	const url = new URL(pathOrUrl, allowedBase);
	if (url.protocol !== "https:" || url.origin !== allowedBase.origin)
		throw new SchoologyCollectorError(null, "request_origin_not_allowed");
	const authorization = await buildSchoologyAuthorizationHeader(url, credentials, {
		nonce: options.nonce?.(),
		timestamp: options.now_seconds?.(),
	});
	let response: Response;
	try {
		response = await (options.fetch_impl ?? fetch)(url.toString(), {
			method: "GET",
			redirect: "manual",
			signal: AbortSignal.timeout(30_000),
			headers: { Accept: "application/json", Authorization: authorization },
		});
	} catch {
		throw new SchoologyCollectorError(null, "network_error");
	}
	if ([301, 302, 303, 307, 308].includes(response.status)) {
		if (redirectCount >= 3)
			throw new SchoologyCollectorError(response.status, "too_many_redirects");
		const location = response.headers.get("Location");
		if (!location)
			throw new SchoologyCollectorError(response.status, "redirect_missing_location");
		return schoologyGet(
			new URL(location, url).toString(),
			credentials,
			options,
			redirectCount + 1,
		);
	}
	return parseResponse(response);
}

function collection(payload: JsonRecord, key: string): JsonRecord[] {
	const value = payload[key];
	if (value === undefined || value === null) return [];
	const rows = Array.isArray(value) ? value : [value];
	if (!rows.every(isRecord)) throw new SchoologyCollectorError(200, "malformed_collection");
	return rows;
}

async function getAll(
	path: string,
	key: string,
	input: SchoologyCollectorInput,
): Promise<JsonRecord[]> {
	let next: string | null = path;
	const visited = new Set<string>();
	const rows: JsonRecord[] = [];
	for (let page = 0; next && page < MAX_PAGES; page += 1) {
		const url: URL = new URL(next, baseUrl(input.base_url));
		if (!url.searchParams.has("limit")) url.searchParams.set("limit", "200");
		if (visited.has(url.toString())) throw new SchoologyCollectorError(200, "pagination_loop");
		visited.add(url.toString());
		const payload = await schoologyGet(url.toString(), input, input);
		const pageRows = collection(payload, key);
		const total = Number(payload.total ?? 0);
		const siblingKeys =
			key === "assignment" ? ["discussion", "assessment", "external_tool", "grade_item"] : [];
		const hasExpectedKey =
			Object.prototype.hasOwnProperty.call(payload, key) ||
			siblingKeys.some((candidate) =>
				Object.prototype.hasOwnProperty.call(payload, candidate),
			);
		if (total > 0 && !pageRows.length && !hasExpectedKey)
			throw new SchoologyCollectorError(200, "malformed_collection");
		rows.push(...pageRows);
		if (rows.length > MAX_ITEMS) throw new SchoologyCollectorError(200, "collection_too_large");
		const links = isRecord(payload.links) ? payload.links : {};
		const linkedNext =
			typeof links.next === "string"
				? links.next
				: typeof links.next_page === "string"
					? links.next_page
					: null;
		if (linkedNext) next = linkedNext;
		else if (
			key !== "assignment" &&
			total > rows.length &&
			pageRows.length > 0 &&
			pageRows.length >= Number(url.searchParams.get("limit") || 200)
		) {
			url.searchParams.set("start", String(rows.length));
			next = url.toString();
		} else next = null;
	}
	if (next) throw new SchoologyCollectorError(200, "pagination_limit_exceeded");
	return rows;
}

function identifier(value: unknown): string | null {
	if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
		return String(value);
	return typeof value === "string" && /^[A-Za-z0-9:_-]{1,120}$/.test(value) ? value : null;
}

function boundedContent(row: JsonRecord, keys: string[]): Record<string, unknown> {
	const content: Record<string, unknown> = {};
	for (const key of keys) {
		const value = row[key];
		if (typeof value === "string") content[key] = value.slice(0, 4_000);
		else if (typeof value === "number" || typeof value === "boolean" || value === null)
			content[key] = value;
	}
	return content;
}

function normalizedItem(
	prefix: string,
	row: JsonRecord,
	keys: string[],
	fallbackScope?: string,
): CollectorItem {
	const id =
		identifier(row.id) ??
		identifier(row.uid) ??
		identifier(row.assignment_id) ??
		(prefix === "section" ? identifier(row.section_id) : null);
	if (!id) throw new SchoologyCollectorError(200, `${prefix}_missing_id`);
	if (prefix === "assignment" || prefix === "event") {
		const date = prefix === "assignment" ? row.due : row.start;
		if (
			typeof row.title !== "string" ||
			!row.title.trim() ||
			(date !== undefined &&
				date !== null &&
				typeof date !== "string" &&
				typeof date !== "number" &&
				typeof date !== "boolean")
		)
			throw new SchoologyCollectorError(200, `malformed_${prefix}`);
	}
	return {
		item_id: `schoology:${prefix}:${fallbackScope ? `${fallbackScope}:` : ""}${id}`,
		kind: `SCHOOLOGY_${prefix.toUpperCase()}`,
		content: boundedContent(row, keys),
		provider_metadata: {
			provider_id: id,
			...(fallbackScope ? { section_id: fallbackScope } : {}),
		},
	};
}

function asCollectorError(error: unknown): SchoologyCollectorError {
	return error instanceof SchoologyCollectorError
		? error
		: new SchoologyCollectorError(null, "unexpected_error");
}

function healthFromError(error: SchoologyCollectorError) {
	if (error.status === 401) return "AUTHENTICATION_UNAVAILABLE" as const;
	if (error.status === 403) return "AUTHORIZATION_BLOCKED" as const;
	if (error.status === 429) return "THROTTLED" as const;
	if (/malformed|missing_id|too_large|pagination/.test(error.code))
		return "MALFORMED_RESPONSE" as const;
	return "PROVIDER_UNAVAILABLE" as const;
}

function errorRecord(error: SchoologyCollectorError): CollectorError {
	return collectorError(
		error.code,
		error.status,
		error.status === null || error.status === 429 || error.status >= 500,
	);
}

export async function collectSchoology(input: SchoologyCollectorInput): Promise<CollectorResult> {
	const startedAt = Date.now();
	const observedAt = input.observed_at ?? new Date(startedAt).toISOString();
	const source = {
		provider: "SCHOOLOGY" as const,
		source_id: input.source_id,
		scope_id: input.scope_id,
		source_type: "SCHOOLOGY_API",
	};
	if (!input.consumer_key || !input.consumer_secret) {
		const error = new SchoologyCollectorError(null, "credentials_not_configured");
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {},
			health: {
				status: "AUTHENTICATION_UNAVAILABLE",
				observed_at: observedAt,
				fresh_until: null,
				last_modified: null,
				etag: null,
				retry_after_seconds: null,
				errors: [errorRecord(error)],
			},
		});
	}

	try {
		const currentUser = await schoologyGet("/v1/users/me", input, input);
		const userId = identifier(currentUser.uid) ?? identifier(currentUser.id);
		if (!userId) throw new SchoologyCollectorError(200, "identity_missing_id");
		const sections = await getAll(
			`/v1/users/${encodeURIComponent(userId)}/sections`,
			"section",
			input,
		);
		const sectionIds = input.section_ids?.length
			? input.section_ids
			: sections
					.map((section) => identifier(section.id) ?? identifier(section.section_id))
					.filter((value): value is string => Boolean(value));
		const items: CollectorItem[] = [
			normalizedItem("user", currentUser, ["id", "uid", "name", "username", "school_id"]),
			...sections.map((section) =>
				normalizedItem("section", section, [
					"id",
					"section_id",
					"course_id",
					"section_title",
					"course_title",
					"active",
				]),
			),
		];
		const errors: CollectorError[] = [];
		const uniqueSections = [...new Set(sectionIds)];
		if (uniqueSections.length > 50)
			errors.push(collectorError("section_limit_exceeded", 200, false));
		let retryAfter: number | null = null;
		const addError = (error: unknown) => {
			const providerError = asCollectorError(error);
			errors.push(errorRecord(providerError));
			if (providerError.retryAfterSeconds !== null)
				retryAfter = Math.max(
					retryAfter ?? 0,
					providerError.retryAfterSeconds +
						Math.floor((providerError.receivedAt - startedAt) / 1000),
				);
		};
		for (const sectionId of uniqueSections.slice(0, 50)) {
			try {
				const assignments = await getAll(
					`/v1/sections/${encodeURIComponent(sectionId)}/grade_items`,
					"assignment",
					input,
				);
				items.push(
					...assignments.map((assignment) =>
						normalizedItem(
							"assignment",
							assignment,
							[
								"id",
								"title",
								"description",
								"due",
								"grade_item_id",
								"assignment_type",
								"completed",
								"completion_status",
								"web_url",
								"grading_category",
								"grading_period",
								"grading_scale",
								"max_points",
								"factor",
								"is_final",
								"count_in_grade",
								"allow_dropbox",
								"type",
								"published",
								"available",
								"dropbox_locked",
							],
							sectionId,
						),
					),
				);
			} catch (error) {
				addError(error);
			}
		}
		try {
			const events = await getAll(
				`/v1/users/${encodeURIComponent(userId)}/events?start_date=${encodeURIComponent(input.events_from)}&end_date=${encodeURIComponent(input.events_to)}`,
				"event",
				input,
			);
			items.push(
				...events.map((event) =>
					normalizedItem("event", event, [
						"id",
						"assignment_id",
						"title",
						"start",
						"end",
						"description",
						"has_end",
						"all_day",
						"type",
						"course_id",
						"section_id",
					]),
				),
			);
		} catch (error) {
			addError(error);
		}
		const freshnessSeconds = Math.max(60, input.freshness_target_seconds ?? 1_800);
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: errors.length === 0,
			disappeared: false,
			items,
			provider_metadata: {
				user_id: userId,
				section_count: sections.length,
				assignment_scope_count: sectionIds.length,
				events_from: input.events_from,
				events_to: input.events_to,
			},
			health: {
				status: errors.length ? "PARTIAL" : "HEALTHY",
				observed_at: observedAt,
				fresh_until: new Date(
					Date.parse(observedAt) + freshnessSeconds * 1_000,
				).toISOString(),
				last_modified: null,
				etag: null,
				retry_after_seconds: retryAfter,
				errors,
			},
			previous_fingerprint: input.previous_fingerprint,
		});
	} catch (error) {
		const providerError = asCollectorError(error);
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {},
			health: {
				status: healthFromError(providerError),
				observed_at: observedAt,
				fresh_until: null,
				last_modified: null,
				etag: null,
				retry_after_seconds:
					providerError.retryAfterSeconds === null
						? null
						: providerError.retryAfterSeconds +
							Math.floor((providerError.receivedAt - startedAt) / 1000),
				errors: [errorRecord(providerError)],
			},
		});
	}
}
