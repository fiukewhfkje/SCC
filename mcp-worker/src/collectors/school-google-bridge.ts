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
const MAX_BRIDGE_ITEMS = 2_000;
type FetchLike = typeof fetch;
type JsonRecord = Record<string, unknown>;

export type SchoolBridgeAuthProbeResult =
	| { ok: true; code: "SCHOOL_BRIDGE_AUTHENTICATED" }
	| {
			ok: false;
			code:
				| "SCHOOL_BRIDGE_SECRET_MISSING"
				| "SCHOOL_BRIDGE_AUTHENTICATION_FAILED"
				| "SCHOOL_BRIDGE_CONFIGURATION_INVALID"
				| "SCHOOL_BRIDGE_UNAVAILABLE";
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
};

function isRecord(value: unknown): value is JsonRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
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
		const response = await (input.fetch_impl ?? fetch)(url.toString(), {
			method: "POST",
			redirect: "follow",
			headers: { Accept: "application/json", "Content-Type": "application/json" },
			body: JSON.stringify({
				secret: input.bridge_secret,
				action: "probe_auth",
				contract_version: 1,
			}),
		});
		if (!response.ok) return { ok: false, code: "SCHOOL_BRIDGE_AUTHENTICATION_FAILED" };
		const payload: unknown = await response.json().catch(() => null);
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
			!isRecord(item.content)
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
	let items = safe.items;
	const metadata = isRecord(payload.provider_metadata) ? payload.provider_metadata : {};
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
			const represented = new Set(parsed.items.map((item) => item.source_order?.[0]));
			const representedContent = new Set(
				parsed.items.map(
					(item) =>
						`${String(item.content.date)}\u0000${String(item.content.text).trim()}`,
				),
			);
			const passthrough = items.filter(
				(item) =>
					item.content.date &&
					!represented.has(item.source_order?.[0]) &&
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
		complete: safe.rejected === 0,
		disappeared:
			safe.rejected === 0 && (input.previous_item_count ?? 0) > 0 && items.length === 0,
		items,
		provider_metadata: {
			bridge_contract_version: 1,
			file_id: input.target.file_id,
			...metadata,
		},
		health: {
			status: safe.rejected === 0 ? "HEALTHY" : "PARTIAL",
			observed_at: observedAt,
			fresh_until: new Date(Date.parse(observedAt) + freshnessSeconds * 1_000).toISOString(),
			last_modified:
				typeof metadata.modified_time === "string" ? metadata.modified_time : null,
			etag: typeof metadata.etag === "string" ? metadata.etag : null,
			retry_after_seconds: null,
			errors:
				safe.rejected === 0
					? []
					: [
							collectorError(
								"malformed_bridge_item",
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
	let responseDiagnostic: {
		status: number | null;
		redirected: boolean | null;
		content_type: string | null;
		final_host: string | null;
	} = { status: null, redirected: null, content_type: null, final_host: null };
	const source = {
		provider: "SCHOOL_GOOGLE_BRIDGE" as const,
		source_id: input.target.source_id,
		scope_id: input.target.section_id,
		source_type: input.target.source_type,
	};
	try {
		const url = new URL(input.bridge_url);
		if (url.protocol !== "https:") throw new Error("bridge_url_must_use_https");
		const response = await (input.fetch_impl ?? fetch)(url.toString(), {
			method: "POST",
			redirect: "follow",
			headers: { Accept: "application/json", "Content-Type": "application/json" },
			body: JSON.stringify(buildSchoolBridgeRequest(input.bridge_secret, input.target)),
		});
		responseDiagnostic = {
			status: response.status,
			redirected: response.redirected,
			content_type: response.headers.get("content-type"),
			final_host: (() => {
				try {
					return new URL(response.url).host;
				} catch {
					return null;
				}
			})(),
		};
		const body = await response.text();
		if (body.length > MAX_BRIDGE_RESPONSE_CHARS) throw new Error("bridge_response_too_large");
		if (!response.ok) {
			const code =
				response.status === 401 || response.status === 403
					? "bridge_authentication_failed"
					: `bridge_http_${response.status}`;
			throw Object.assign(new Error(code), { status: response.status });
		}
		let payload: unknown;
		try {
			payload = JSON.parse(body);
		} catch {
			throw new Error("malformed_bridge_response");
		}
		if (isRecord(payload) && payload.code === "BRIDGE_AUTHENTICATION_FAILED")
			throw new Error("bridge_authentication_failed");
		return parseSchoolBridgePayload(payload, { ...input, observed_at: observedAt });
	} catch (error) {
		const status = isRecord(error) && typeof error.status === "number" ? error.status : null;
		const candidateCode = error instanceof Error ? error.message : "";
		const code =
			/^(?:bridge_(?:authentication_failed|response_too_large|url_must_use_https|http_\d{3})|malformed_bridge_(?:response|items|item)|school_bridge_(?:identity_required|secret_required)|invalid_school_file_id|bounded_school_sheet_range_required)$/.test(
				candidateCode,
			)
				? candidateCode
				: "bridge_unavailable";
		const healthStatus =
			status === 401 || status === 403 || code === "bridge_authentication_failed"
				? ("AUTHENTICATION_UNAVAILABLE" as const)
				: /malformed|too_large/.test(code)
					? ("MALFORMED_RESPONSE" as const)
					: ("PROVIDER_UNAVAILABLE" as const);
		console.warn("SCHOOL_BRIDGE_REQUEST_FAILED", {
			source_id: input.target.source_id,
			code,
			failure_origin:
				status === 401 || status === 403
					? "UPSTREAM_HTTP_AUTHORIZATION"
					: code === "bridge_authentication_failed"
						? "BRIDGE_SHARED_SECRET"
						: "UPSTREAM_OR_RESPONSE",
			...responseDiagnostic,
		});
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: { bridge_contract_version: 1 },
			health: {
				status: healthStatus,
				observed_at: observedAt,
				fresh_until: null,
				last_modified: null,
				etag: null,
				retry_after_seconds: null,
				errors: [collectorError(code, status, status === null || status >= 500)],
			},
		});
	}
}
