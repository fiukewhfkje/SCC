import {
	readBoundedText,
	readBoundedUtf8,
	ResponseTooLargeError,
	withRequestDeadline,
} from "./response-body.ts";
import { retryAfterSeconds } from "./policy.ts";
import {
	collectorError,
	compareCollectorItems,
	createCollectorResult,
	type CollectorItem,
	type CollectorResult,
} from "./result.ts";
import {
	classifyGoogleStructure,
	type StructuralBlock,
	type StructuralRow,
} from "./google-structure.ts";

const MAX_BRIDGE_RESPONSE_CHARS = 2_000_000;
const MAX_HTML_DIAGNOSTIC_SCAN_CHARS = 64_000;
const MAX_BRIDGE_ITEMS = 2_000;
const SCHOOL_BRIDGE_MAX_ATTEMPTS = 2;
const SCHOOL_BRIDGE_RETRY_BASE_DELAY_MS = 250;
const SCHOOL_BRIDGE_RETRY_JITTER_MS = 250;
const SAFE_CORRELATION_HEADERS = [
	"x-request-id",
	"x-google-request-id",
	"x-cloud-trace-context",
	"x-apps-script-execution-id",
] as const;
type FetchLike = typeof fetch;
type JsonRecord = Record<string, unknown>;
type SchoolBridgeResponseKind = "JSON" | "HTML" | "NON_JSON" | "OVERSIZED" | null;
type SchoolBridgeHtmlTitleCategory =
	| "ERROR"
	| "PAGE_NOT_FOUND"
	| "SIGN_IN"
	| "AUTHORIZATION"
	| "SERVICE_UNAVAILABLE"
	| "APPS_SCRIPT"
	| "UNRECOGNIZED"
	| null;
type SchoolBridgeGooglePageMarker =
	| "HTML_DOCUMENT"
	| "GOOGLE_APPS_SCRIPT"
	| "GOOGLE_SCRIPT_ERROR"
	| "GOOGLE_PAGE_NOT_FOUND"
	| "GOOGLE_SIGN_IN"
	| "GOOGLE_AUTHORIZATION"
	| "GOOGLE_SERVICE_UNAVAILABLE";

export type SchoolBridgeAuthProbeResult =
	| { ok: true; code: "SCHOOL_BRIDGE_AUTHENTICATED" }
	| {
			ok: false;
			code:
				| "SCHOOL_BRIDGE_SECRET_MISSING"
				| "SCHOOL_BRIDGE_AUTHENTICATION_FAILED"
				| "SCHOOL_BRIDGE_AUTHORIZATION_BLOCKED"
				| "SCHOOL_BRIDGE_CONFIGURATION_INVALID"
				| "SCHOOL_BRIDGE_UNAVAILABLE";
	  };

export type SchoolBridgeSourceProbeResult =
	| { ok: true; code: "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE" }
	| {
			ok: false;
			code:
				| "SCHOOL_BRIDGE_SECRET_MISSING"
				| "SCHOOL_BRIDGE_AUTHENTICATION_FAILED"
				| "SCHOOL_BRIDGE_SOURCE_AUTHORIZATION_BLOCKED"
				| "SCHOOL_BRIDGE_SOURCE_UNAVAILABLE"
				| "SCHOOL_BRIDGE_CONFIGURATION_INVALID";
	  };

export type SchoolBridgeTarget = {
	source_id: string;
	section_id: string;
	file_id: string;
	source_type: "DOC" | "SHEET";
	sheet_range?: string;
};

export type SchoolBridgeRequest = {
	secret: string;
	action: "collect_source";
	contract_version: 1;
	target: {
		source_id: string;
		section_id: string;
		file_id: string;
		source_type: "DOC" | "SHEET";
		sheet_range?: string;
	};
};

export type SchoolBridgeCollectorInput = {
	bridge_url: string;
	bridge_secret: string;
	target: SchoolBridgeTarget;
	observed_at?: string;
	previous_fingerprint?: string | null;
	previous_item_count?: number;
	freshness_target_seconds?: number;
	fetch_impl?: FetchLike;
	retry_sleep_impl?: (delayMilliseconds: number) => Promise<void>;
};

function isRecord(value: unknown): value is JsonRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

type SchoolBridgeResponseDiagnostic = {
	attempt_at: string | null;
	status: number | null;
	redirected: boolean | null;
	content_type: string | null;
	final_host: string | null;
	response_kind: SchoolBridgeResponseKind;
	response_code: string | null;
	response_body_bytes: number | null;
	response_body_sha256: string | null;
	html_title_category: SchoolBridgeHtmlTitleCategory;
	google_page_markers: SchoolBridgeGooglePageMarker[];
	correlation_headers_present: string[];
};

type SchoolBridgeRequestDiagnostic = {
	attempt_count: number;
	transient_404_retry_occurred: boolean;
	transient_404_retry_outcome: "NOT_ATTEMPTED" | "SUCCEEDED" | "FAILED";
	final_attempt_at: string | null;
	final_host: string | null;
	final_status: number | null;
	final_content_type: string | null;
	final_response_kind: SchoolBridgeResponseKind;
	final_redirected: boolean | null;
	final_response_body_bytes?: number | null;
	final_response_body_sha256?: string | null;
	final_html_title_category?: SchoolBridgeHtmlTitleCategory;
	final_google_page_markers?: SchoolBridgeGooglePageMarker[];
	final_correlation_headers_present?: string[];
	retry_trigger?: {
		status: 404;
		final_host: "script.googleusercontent.com";
		content_type: string | null;
		response_kind: "HTML";
		response_body_bytes: number | null;
		response_body_sha256: string | null;
		html_title_category: SchoolBridgeHtmlTitleCategory;
		google_page_markers: SchoolBridgeGooglePageMarker[];
	};
};

function finalResponseFingerprintDiagnostic(
	diagnostic: SchoolBridgeResponseDiagnostic,
): Partial<SchoolBridgeRequestDiagnostic> {
	if (diagnostic.response_kind === null || diagnostic.response_kind === "JSON") return {};
	return {
		final_response_body_bytes: diagnostic.response_body_bytes,
		final_response_body_sha256: diagnostic.response_body_sha256,
		final_html_title_category: diagnostic.html_title_category,
		final_google_page_markers: diagnostic.google_page_markers,
		final_correlation_headers_present: diagnostic.correlation_headers_present,
	};
}

function emptyResponseDiagnostic(): SchoolBridgeResponseDiagnostic {
	return {
		attempt_at: null,
		status: null,
		redirected: null,
		content_type: null,
		final_host: null,
		response_kind: null,
		response_code: null,
		response_body_bytes: null,
		response_body_sha256: null,
		html_title_category: null,
		google_page_markers: [],
		correlation_headers_present: [],
	};
}

function responseFinalHost(response: Response): string | null {
	try {
		return new URL(response.url).host.toLowerCase() || null;
	} catch {
		return null;
	}
}

async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
	try {
		const digest = await crypto.subtle.digest("SHA-256", bytes);
		return Array.from(new Uint8Array(digest), (byte) =>
			byte.toString(16).padStart(2, "0"),
		).join("");
	} catch {
		return null;
	}
}

function correlationHeadersPresent(headers: Headers): string[] {
	return SAFE_CORRELATION_HEADERS.filter((name) => Boolean(headers.get(name)?.trim()));
}

function htmlTitleCategory(body: string): SchoolBridgeHtmlTitleCategory {
	const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i
		.exec(body.slice(0, MAX_HTML_DIAGNOSTIC_SCAN_CHARS))?.[1]
		.replace(/<[^>]*>/g, " ")
		.replace(/&(?:amp|lt|gt|quot|#39|#x27);/gi, " ")
		.replace(/\s+/g, " ")
		.trim()
		.toLowerCase();
	if (!title) return null;
	if (/\berror\b/.test(title)) return "ERROR";
	if (/page not found|\bnot found\b/.test(title)) return "PAGE_NOT_FOUND";
	if (/\bsign\s*in\b|\blog\s*in\b/.test(title)) return "SIGN_IN";
	if (/authorization|access denied|permission denied|forbidden/.test(title))
		return "AUTHORIZATION";
	if (/service unavailable|temporarily unavailable|try again later/.test(title))
		return "SERVICE_UNAVAILABLE";
	if (/apps script|script\.google/.test(title)) return "APPS_SCRIPT";
	return "UNRECOGNIZED";
}

function googlePageMarkers(body: string): SchoolBridgeGooglePageMarker[] {
	const scan = body.slice(0, MAX_HTML_DIAGNOSTIC_SCAN_CHARS);
	const markers: Array<[SchoolBridgeGooglePageMarker, RegExp]> = [
		["HTML_DOCUMENT", /<!doctype\s+html|<html\b/i],
		["GOOGLE_APPS_SCRIPT", /(?:script\.google(?:usercontent)?\.com|apps\s+script)/i],
		["GOOGLE_SCRIPT_ERROR", /script function not found|script error/i],
		["GOOGLE_PAGE_NOT_FOUND", /page not found|\bnot found\b/i],
		["GOOGLE_SIGN_IN", /\bsign\s*in\b|accounts\.google\.com/i],
		[
			"GOOGLE_AUTHORIZATION",
			/authorization required|access denied|permission denied|forbidden/i,
		],
		[
			"GOOGLE_SERVICE_UNAVAILABLE",
			/service unavailable|temporarily unavailable|try again later|internal error/i,
		],
	];
	return markers.filter(([, pattern]) => pattern.test(scan)).map(([marker]) => marker);
}

async function inspectBridgeResponse(
	response: Response,
	attemptAt: string,
	signal: AbortSignal,
	redirectedTo?: URL,
): Promise<{
	diagnostic: SchoolBridgeResponseDiagnostic;
	payload: unknown;
	parsedJson: boolean;
}> {
	const diagnostic: SchoolBridgeResponseDiagnostic = {
		attempt_at: attemptAt,
		status: response.status,
		redirected: Boolean(redirectedTo) || response.redirected,
		content_type: response.headers.get("content-type"),
		final_host: redirectedTo?.hostname ?? responseFinalHost(response),
		response_kind: null,
		response_code: null,
		response_body_bytes: null,
		response_body_sha256: null,
		html_title_category: null,
		google_page_markers: [],
		correlation_headers_present: correlationHeadersPresent(response.headers),
	};
	let bodyBytes: Uint8Array;
	let body: string;
	try {
		({ bytes: bodyBytes, text: body } = await readBoundedUtf8(
			response,
			MAX_BRIDGE_RESPONSE_CHARS,
			signal,
		));
	} catch (error) {
		if (!(error instanceof ResponseTooLargeError)) throw error;
		diagnostic.response_kind = "OVERSIZED";
		return { diagnostic, payload: null, parsedJson: false };
	}
	let payload: unknown;
	let parsedJson = false;
	try {
		payload = JSON.parse(body);
		parsedJson = true;
	} catch {
		payload = null;
	}
	diagnostic.response_kind = parsedJson
		? "JSON"
		: /html/i.test(diagnostic.content_type || "") || /<html|<!doctype/i.test(body)
			? "HTML"
			: "NON_JSON";
	if (diagnostic.response_kind !== "JSON") {
		diagnostic.response_body_bytes = bodyBytes.byteLength;
		diagnostic.response_body_sha256 = await sha256Hex(bodyBytes);
		if (diagnostic.response_kind === "HTML") {
			diagnostic.html_title_category = htmlTitleCategory(body);
			diagnostic.google_page_markers = googlePageMarkers(body);
		}
	}
	diagnostic.response_code =
		isRecord(payload) &&
		(payload.code === "BRIDGE_AUTHENTICATION_FAILED" ||
			payload.code === "COLLECT_SOURCE_FAILED")
			? payload.code
			: null;
	return { diagnostic, payload, parsedJson };
}

function isTransientGoogle404(diagnostic: SchoolBridgeResponseDiagnostic): boolean {
	return (
		diagnostic.redirected === true &&
		diagnostic.status === 404 &&
		diagnostic.final_host === "script.googleusercontent.com" &&
		diagnostic.response_kind === "HTML"
	);
}

function bridgeRetryDelayMs(): number {
	return (
		SCHOOL_BRIDGE_RETRY_BASE_DELAY_MS +
		Math.floor(Math.random() * (SCHOOL_BRIDGE_RETRY_JITTER_MS + 1))
	);
}

function defaultRetrySleep(delayMilliseconds: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, delayMilliseconds));
}

function bridgeRequestDiagnostic(
	attemptCount: number,
	retryOccurred: boolean,
	retryOutcome: SchoolBridgeRequestDiagnostic["transient_404_retry_outcome"],
	responseDiagnostic: SchoolBridgeResponseDiagnostic,
	retryTrigger: SchoolBridgeRequestDiagnostic["retry_trigger"] | null,
): SchoolBridgeRequestDiagnostic {
	return {
		attempt_count: attemptCount,
		transient_404_retry_occurred: retryOccurred,
		transient_404_retry_outcome: retryOutcome,
		final_attempt_at: responseDiagnostic.attempt_at,
		final_host: responseDiagnostic.final_host,
		final_status: responseDiagnostic.status,
		final_content_type: responseDiagnostic.content_type,
		final_response_kind: responseDiagnostic.response_kind,
		final_redirected: responseDiagnostic.redirected,
		...finalResponseFingerprintDiagnostic(responseDiagnostic),
		...(retryTrigger ? { retry_trigger: retryTrigger } : {}),
	};
}

function responseDetail(diagnostic: SchoolBridgeResponseDiagnostic): string | undefined {
	const parts = [
		diagnostic.status === null ? "" : `HTTP ${diagnostic.status}`,
		diagnostic.final_host ? `from ${diagnostic.final_host}` : "",
		diagnostic.response_kind ? `response=${diagnostic.response_kind}` : "",
		diagnostic.response_code ? `bridge_code=${diagnostic.response_code}` : "",
	].filter(Boolean);
	return parts.length ? parts.join("; ") : undefined;
}

function validateTarget(target: SchoolBridgeTarget): void {
	if (!target.source_id || !target.section_id) throw new Error("school_bridge_identity_required");
	if (!/^[A-Za-z0-9_-]{5,200}$/.test(target.file_id)) throw new Error("invalid_school_file_id");
	if (
		target.source_type === "SHEET" &&
		(!target.sheet_range ||
			target.sheet_range.length > 200 ||
			/[\r\n]/.test(target.sheet_range))
	)
		throw new Error("bounded_school_sheet_range_required");
}

export function buildSchoolBridgeRequest(
	secret: string,
	target: SchoolBridgeTarget,
): SchoolBridgeRequest {
	validateTarget(target);
	if (!secret) throw new Error("school_bridge_secret_required");
	return {
		secret,
		action: "collect_source",
		contract_version: 1,
		target: { ...target },
	};
}

async function requestBridge(
	fetchImpl: FetchLike,
	url: string,
	body: string,
	signal: AbortSignal,
): Promise<{ response: Response; redirectedTo?: URL }> {
	const response = await fetchImpl(url, {
		method: "POST",
		redirect: "manual",
		headers: { Accept: "application/json", "Content-Type": "application/json" },
		body,
		signal,
	});
	const location = response.headers.get("Location");
	if (![302, 303].includes(response.status) || !location) return { response };
	const redirectedTo = new URL(location, url);
	if (
		redirectedTo.origin !== "https://script.googleusercontent.com" ||
		redirectedTo.username ||
		redirectedTo.password
	)
		return { response };
	void response.body?.cancel().catch(() => {});
	return {
		response: await fetchImpl(redirectedTo.toString(), {
			method: "GET",
			redirect: "manual",
			headers: { Accept: "application/json" },
			signal,
		}),
		redirectedTo,
	};
}

export async function probeSchoolBridgeAuthentication(input: {
	bridge_url: string;
	bridge_secret?: string;
	fetch_impl?: FetchLike;
}): Promise<SchoolBridgeAuthProbeResult> {
	if (!input.bridge_secret) return { ok: false, code: "SCHOOL_BRIDGE_SECRET_MISSING" };
	let url: URL;
	try {
		url = new URL(input.bridge_url);
		if (url.protocol !== "https:") throw new Error("invalid_protocol");
	} catch {
		return { ok: false, code: "SCHOOL_BRIDGE_CONFIGURATION_INVALID" };
	}
	try {
		const { response, payload } = await withRequestDeadline(async (signal) => {
			const { response } = await requestBridge(
				input.fetch_impl ?? fetch,
				url.toString(),
				JSON.stringify({
					secret: input.bridge_secret,
					action: "probe_auth",
					contract_version: 1,
				}),
				signal,
			);
			const body = await readBoundedText(response, MAX_BRIDGE_RESPONSE_CHARS, signal);
			let payload: unknown = null;
			try {
				payload = JSON.parse(body);
			} catch {
				// HTTP authentication statuses also apply to non-JSON responses.
			}
			return { response, payload };
		});
		if (isRecord(payload) && payload.code === "BRIDGE_AUTHENTICATION_FAILED")
			return { ok: false, code: "SCHOOL_BRIDGE_AUTHENTICATION_FAILED" };
		if (!response.ok) {
			if (response.status === 401)
				return { ok: false, code: "SCHOOL_BRIDGE_AUTHENTICATION_FAILED" };
			if (response.status === 403)
				return { ok: false, code: "SCHOOL_BRIDGE_AUTHORIZATION_BLOCKED" };
			return { ok: false, code: "SCHOOL_BRIDGE_UNAVAILABLE" };
		}
		return isRecord(payload) &&
			payload.ok === true &&
			payload.contract_version === 1 &&
			payload.probe === "SCHOOL_BRIDGE_AUTHENTICATED"
			? { ok: true, code: "SCHOOL_BRIDGE_AUTHENTICATED" }
			: { ok: false, code: "SCHOOL_BRIDGE_AUTHENTICATION_FAILED" };
	} catch {
		return { ok: false, code: "SCHOOL_BRIDGE_UNAVAILABLE" };
	}
}

function safeItems(value: unknown): { items: CollectorItem[]; rejected: number } {
	if (!Array.isArray(value) || value.length > MAX_BRIDGE_ITEMS)
		throw new Error("malformed_bridge_items");
	let rejected = 0;
	const items = value.flatMap((item, index) => {
		if (
			!isRecord(item) ||
			typeof item.item_id !== "string" ||
			!item.item_id ||
			typeof item.kind !== "string" ||
			!isRecord(item.content) ||
			((!Array.isArray(item.content.cells) || "text" in item.content) &&
				typeof item.content.text !== "string")
		) {
			rejected += 1;
			return [];
		}
		return [
			{
				item_id: item.item_id.slice(0, 500),
				kind: item.kind.slice(0, 100),
				content: item.content,
				source_order:
					Array.isArray(item.source_order) &&
					item.source_order.length > 0 &&
					item.source_order.length <= 8 &&
					item.source_order.every(
						(part) => Number.isSafeInteger(part) && Number(part) >= 0,
					)
						? item.source_order.map(Number)
						: [index],
				...(isRecord(item.provider_metadata)
					? { provider_metadata: item.provider_metadata }
					: {}),
			},
		];
	});
	return { items, rejected };
}

export async function parseSchoolBridgePayload(
	payload: unknown,
	input: Omit<SchoolBridgeCollectorInput, "bridge_url" | "bridge_secret" | "fetch_impl">,
): Promise<CollectorResult> {
	const observedAt = input.observed_at ?? new Date().toISOString();
	const source = {
		provider: "SCHOOL_GOOGLE_BRIDGE" as const,
		source_id: input.target.source_id,
		scope_id: input.target.section_id,
		source_type: input.target.source_type,
	};
	if (!isRecord(payload) || payload.ok !== true || payload.contract_version !== 1)
		throw new Error("malformed_bridge_response");
	const safe = safeItems(payload.items);
	const incomplete =
		safe.rejected > 0 || payload.complete === false || payload.truncated === true;
	let items = safe.items;
	const metadata = isRecord(payload.provider_metadata) ? payload.provider_metadata : {};
	if (metadata.file_id !== undefined && metadata.file_id !== input.target.file_id)
		throw new Error("malformed_bridge_response");
	const structuralRows: StructuralRow[] = items.flatMap((item, index) => {
		const cells = Array.isArray(item.content.cells)
			? item.content.cells.map((cell) => String(cell ?? ""))
			: [];
		if (!cells.length || item.content.date) return [];
		return [
			{
				cells,
				anchor: String(item.provider_metadata?.anchor ?? cells[0] ?? ""),
				rowIndex: Number(item.provider_metadata?.row_index ?? index),
				sourceOrder: item.source_order,
				tableId: String(
					item.provider_metadata?.table_id ??
						item.provider_metadata?.sheet_name ??
						"bridge-table",
				),
				providerMetadata: item.provider_metadata,
			},
		];
	});
	const structuralBlocks: StructuralBlock[] = items.flatMap((item, index) => {
		if (Array.isArray(item.content.cells) || item.content.date) return [];
		const text = typeof item.content.text === "string" ? item.content.text : "";
		if (!text.trim()) return [];
		return [
			{
				text,
				anchor: String(item.provider_metadata?.anchor ?? text.split(/\r?\n/, 1)[0] ?? ""),
				blockIndex: Number(
					item.provider_metadata?.block_index ?? item.source_order?.[0] ?? index,
				),
				sourceOrder: item.source_order,
				providerMetadata: item.provider_metadata,
			},
		];
	});
	if (structuralRows.length || structuralBlocks.length) {
		const parsed = classifyGoogleStructure(
			structuralRows,
			input.target.file_id,
			observedAt,
			structuralBlocks,
		);
		if (parsed.items.length) {
			const representedContent = new Set(
				parsed.items.map(
					(item) =>
						`${String(item.content.date)}\u0000${String(item.content.text).trim()}`,
				),
			);
			const passthrough = items.filter(
				(item) =>
					item.content.date &&
					!representedContent.has(
						`${String(item.content.date)}\u0000${String(item.content.text).trim()}`,
					),
			);
			items = [...parsed.items, ...passthrough].sort(compareCollectorItems);
		}
	}
	const freshnessSeconds = Math.max(60, input.freshness_target_seconds ?? 3_600);
	return createCollectorResult({
		source,
		observed_at: observedAt,
		complete: !incomplete,
		disappeared: !incomplete && (input.previous_item_count ?? 0) > 0 && items.length === 0,
		items,
		provider_metadata: {
			bridge_contract_version: 1,
			file_id: input.target.file_id,
			...metadata,
		},
		health: {
			status: !incomplete ? "HEALTHY" : "PARTIAL",
			observed_at: observedAt,
			fresh_until: new Date(Date.parse(observedAt) + freshnessSeconds * 1_000).toISOString(),
			last_modified:
				typeof metadata.modified_time === "string" ? metadata.modified_time : null,
			etag: typeof metadata.etag === "string" ? metadata.etag : null,
			retry_after_seconds: null,
			errors: !incomplete
				? []
				: [
						collectorError(
							safe.rejected
								? "malformed_bridge_item"
								: "incomplete_bridge_extraction",
							200,
							false,
							`${safe.rejected} bridge item(s) rejected`,
						),
					],
		},
		previous_fingerprint: input.previous_fingerprint,
	});
}

export async function collectSchoolGoogleBridge(
	input: SchoolBridgeCollectorInput,
): Promise<CollectorResult> {
	validateTarget(input.target);
	const observedAt = input.observed_at ?? new Date().toISOString();
	let responseDiagnostic = emptyResponseDiagnostic();
	let attemptCount = 0;
	let retryAfter: number | null = null;
	let retryOccurred = false;
	let retryOutcome: SchoolBridgeRequestDiagnostic["transient_404_retry_outcome"] =
		"NOT_ATTEMPTED";
	let retryTrigger: SchoolBridgeRequestDiagnostic["retry_trigger"] | null = null;
	const source = {
		provider: "SCHOOL_GOOGLE_BRIDGE" as const,
		source_id: input.target.source_id,
		scope_id: input.target.section_id,
		source_type: input.target.source_type,
	};
	try {
		const url = new URL(input.bridge_url);
		if (url.protocol !== "https:") throw new Error("bridge_url_must_use_https");
		const requestUrl = url.toString();
		const requestBody = JSON.stringify(
			buildSchoolBridgeRequest(input.bridge_secret, input.target),
		);
		const fetchImpl = input.fetch_impl ?? fetch;
		while (attemptCount < SCHOOL_BRIDGE_MAX_ATTEMPTS) {
			attemptCount += 1;
			const attemptAt = new Date().toISOString();
			responseDiagnostic = { ...emptyResponseDiagnostic(), attempt_at: attemptAt };
			const { response, inspected } = await withRequestDeadline(async (signal) => {
				const { response, redirectedTo } = await requestBridge(
					fetchImpl,
					requestUrl,
					requestBody,
					signal,
				);
				retryAfter = retryAfterSeconds(response.headers.get("Retry-After"));
				const inspected = await inspectBridgeResponse(
					response,
					attemptAt,
					signal,
					redirectedTo,
				);
				return { response, inspected };
			});
			responseDiagnostic = inspected.diagnostic;
			if (responseDiagnostic.response_kind === "OVERSIZED")
				throw new Error("bridge_response_too_large");
			if (attemptCount === 1 && isTransientGoogle404(responseDiagnostic)) {
				retryOccurred = true;
				retryOutcome = "FAILED";
				retryTrigger = {
					status: 404,
					final_host: "script.googleusercontent.com",
					content_type: responseDiagnostic.content_type,
					response_kind: "HTML",
					response_body_bytes: responseDiagnostic.response_body_bytes,
					response_body_sha256: responseDiagnostic.response_body_sha256,
					html_title_category: responseDiagnostic.html_title_category,
					google_page_markers: responseDiagnostic.google_page_markers,
				};
				await (input.retry_sleep_impl ?? defaultRetrySleep)(bridgeRetryDelayMs());
				continue;
			}

			const payloadCode = inspected.diagnostic.response_code;
			if (payloadCode === "BRIDGE_AUTHENTICATION_FAILED")
				throw Object.assign(new Error("bridge_authentication_failed"), {
					status: response.status,
					detail: "Bridge rejected the shared secret.",
				});
			if (payloadCode === "COLLECT_SOURCE_FAILED")
				throw Object.assign(new Error("bridge_source_collection_failed"), {
					status: response.status,
				});
			if (!response.ok)
				throw Object.assign(new Error(`bridge_http_${response.status}`), {
					status: response.status,
					detail: responseDetail(responseDiagnostic),
				});
			if (!inspected.parsedJson) throw new Error("malformed_bridge_response");
			const result = await parseSchoolBridgePayload(inspected.payload, {
				...input,
				observed_at: observedAt,
			});
			if (retryOccurred) retryOutcome = "SUCCEEDED";
			const requestDiagnostic = bridgeRequestDiagnostic(
				attemptCount,
				retryOccurred,
				retryOutcome,
				responseDiagnostic,
				retryTrigger,
			);
			if (retryOccurred)
				console.info("SCHOOL_BRIDGE_TRANSIENT_404_RETRY", {
					source_id: input.target.source_id,
					...requestDiagnostic,
				});
			return {
				...result,
				provider_metadata: {
					...result.provider_metadata,
					bridge_request_diagnostic: requestDiagnostic,
				},
			};
		}
		throw new Error("bridge_unavailable");
	} catch (error) {
		const status = isRecord(error) && typeof error.status === "number" ? error.status : null;
		const candidateCode = error instanceof Error ? error.message : "";
		const code =
			/^(?:bridge_(?:authentication_failed|source_collection_failed|response_too_large|url_must_use_https|http_\d{3})|malformed_bridge_(?:response|items|item)|school_bridge_(?:identity_required|secret_required)|invalid_school_file_id|bounded_school_sheet_range_required)$/.test(
				candidateCode,
			)
				? candidateCode
				: "bridge_unavailable";
		const healthStatus =
			code === "bridge_authentication_failed" || status === 401
				? ("AUTHENTICATION_UNAVAILABLE" as const)
				: status === 403
					? ("AUTHORIZATION_BLOCKED" as const)
					: status === 429
						? ("THROTTLED" as const)
						: /malformed|too_large/.test(code)
							? ("MALFORMED_RESPONSE" as const)
							: ("PROVIDER_UNAVAILABLE" as const);
		console.warn("SCHOOL_BRIDGE_REQUEST_FAILED", {
			source_id: input.target.source_id,
			code,
			failure_origin:
				code === "bridge_authentication_failed"
					? "BRIDGE_SHARED_SECRET"
					: status === 401
						? "UPSTREAM_HTTP_AUTHENTICATION"
						: status === 403
							? "UPSTREAM_HTTP_AUTHORIZATION"
							: code === "bridge_source_collection_failed"
								? "BRIDGE_SOURCE_EXECUTION"
								: "UPSTREAM_OR_RESPONSE",
			...responseDiagnostic,
			...bridgeRequestDiagnostic(
				attemptCount,
				retryOccurred,
				retryOutcome,
				responseDiagnostic,
				retryTrigger,
			),
		});
		const requestDiagnostic = bridgeRequestDiagnostic(
			attemptCount,
			retryOccurred,
			retryOutcome,
			responseDiagnostic,
			retryTrigger,
		);
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {
				bridge_contract_version: 1,
				bridge_request_diagnostic: requestDiagnostic,
				...(responseDiagnostic.status === null
					? {}
					: { structural_diagnostic: responseDiagnostic }),
			},
			health: {
				status: healthStatus,
				observed_at: observedAt,
				fresh_until: null,
				last_modified: null,
				etag: null,
				retry_after_seconds: retryAfter,
				errors: [
					collectorError(
						code,
						status,
						status === null || status === 429 || status >= 500,
						isRecord(error) && typeof error.detail === "string"
							? error.detail
							: responseDetail(responseDiagnostic),
					),
				],
			},
		});
	}
}

export async function probeSchoolBridgeSourceAccess(input: {
	bridge_url: string;
	bridge_secret?: string;
	target: SchoolBridgeTarget;
	fetch_impl?: FetchLike;
}): Promise<SchoolBridgeSourceProbeResult> {
	if (!input.bridge_secret) return { ok: false, code: "SCHOOL_BRIDGE_SECRET_MISSING" };
	try {
		const result = await collectSchoolGoogleBridge({
			bridge_url: input.bridge_url,
			bridge_secret: input.bridge_secret,
			target: input.target,
			fetch_impl: input.fetch_impl,
		});
		const error = result.health.errors[0];
		if (result.complete && !error) return { ok: true, code: "SCHOOL_BRIDGE_SOURCE_ACCESSIBLE" };
		if (error?.code === "bridge_authentication_failed" || error?.status === 401)
			return { ok: false, code: "SCHOOL_BRIDGE_AUTHENTICATION_FAILED" };
		if (result.health.status === "AUTHORIZATION_BLOCKED" || error?.status === 403)
			return { ok: false, code: "SCHOOL_BRIDGE_SOURCE_AUTHORIZATION_BLOCKED" };
		if (error?.code === "bridge_url_must_use_https")
			return { ok: false, code: "SCHOOL_BRIDGE_CONFIGURATION_INVALID" };
		return { ok: false, code: "SCHOOL_BRIDGE_SOURCE_UNAVAILABLE" };
	} catch {
		return { ok: false, code: "SCHOOL_BRIDGE_CONFIGURATION_INVALID" };
	}
}
