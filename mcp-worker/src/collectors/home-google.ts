import { decryptCredential, encryptCredential, type GoogleGrantStore } from "./credentials.ts";
import { readBoundedText, ResponseTooLargeError, withRequestDeadline } from "./response-body.ts";
import { retryAfterSeconds } from "./policy.ts";
import {
	collectorError,
	createCollectorResult,
	type CollectorHealthStatus,
	type CollectorItem,
	type CollectorResult,
} from "./result.ts";
import {
	classifyGoogleStructure,
	type StructuralBlock,
	type StructuralRow,
} from "./google-structure.ts";

const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const GOOGLE_DRIVE_ENDPOINT = "https://www.googleapis.com/drive/v3";
const GOOGLE_DOCS_ENDPOINT = "https://docs.googleapis.com/v1";
const GOOGLE_SHEETS_ENDPOINT = "https://sheets.googleapis.com/v4";
const MAX_RESPONSE_CHARS = 2_000_000;
const MAX_DOCUMENT_BLOCKS = 2_000;
const MAX_DOCUMENT_CHARS = 200_000;
const MAX_SHEET_ROWS = 2_000;
const MAX_SHEET_CELLS = 20_000;

export const HOME_GOOGLE_SCOPES = [
	"openid",
	"email",
	"https://www.googleapis.com/auth/drive.metadata.readonly",
	"https://www.googleapis.com/auth/documents.readonly",
	"https://www.googleapis.com/auth/spreadsheets.readonly",
] as const;

type FetchLike = typeof fetch;
type JsonRecord = Record<string, unknown>;

export type HomeGoogleTarget = {
	source_id: string;
	section_id: string;
	file_id: string;
	source_type: "DOC" | "SHEET";
	sheet_range?: string;
};

export type HomeGoogleCollectorInput = {
	target: HomeGoogleTarget;
	grant_store: GoogleGrantStore;
	client_id: string;
	client_secret: string;
	token_encryption_key: string;
	observed_at?: string;
	previous_fingerprint?: string | null;
	previous_item_count?: number;
	freshness_target_seconds?: number;
	fetch_impl?: FetchLike;
};

export class GoogleCollectorError extends Error {
	readonly status: number | null;
	readonly code: string;
	readonly retryAfterSeconds: number | null;

	constructor(status: number | null, code: string, retryAfterSeconds: number | null = null) {
		super(code);
		this.name = "GoogleCollectorError";
		this.status = status;
		this.code = code;
		this.retryAfterSeconds = retryAfterSeconds;
	}
}
function isRecord(value: unknown): value is JsonRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function safeString(value: unknown, maximum = 500): string | null {
	return typeof value === "string" && value.length > 0 ? value.slice(0, maximum) : null;
}

function safeProviderCode(value: unknown): string {
	const candidate =
		typeof value === "string"
			? value
			: isRecord(value)
				? (value.status ?? value.reason ?? value.code)
				: null;
	return typeof candidate === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(candidate)
		? candidate
		: "provider_error";
}

async function readJson(
	response: Response,
	signal: AbortSignal,
): Promise<{ data: JsonRecord; characters: number }> {
	const retryAfter = retryAfterSeconds(response.headers.get("Retry-After"));
	let body: string;
	try {
		body = await readBoundedText(response, MAX_RESPONSE_CHARS, signal);
	} catch (error) {
		throw new GoogleCollectorError(
			response.status,
			error instanceof ResponseTooLargeError
				? "response_too_large"
				: "response_body_read_failed",
			retryAfter,
		);
	}
	let value: unknown;
	try {
		value = JSON.parse(body);
	} catch {
		throw new GoogleCollectorError(response.status, "malformed_response", retryAfter);
	}
	if (!isRecord(value))
		throw new GoogleCollectorError(response.status, "malformed_response", retryAfter);
	if (!response.ok)
		throw new GoogleCollectorError(response.status, safeProviderCode(value.error), retryAfter);
	return { data: value, characters: body.length };
}

async function googleRequest(
	url: string,
	accessToken: string,
	fetchImpl: FetchLike,
	conditional: { etag?: string | null; last_modified?: string | null } = {},
): Promise<{ data: JsonRecord; headers: Headers; characters: number }> {
	const headers = new Headers({
		Accept: "application/json",
		Authorization: `Bearer ${accessToken}`,
	});
	if (conditional.etag) headers.set("If-None-Match", conditional.etag);
	if (conditional.last_modified) headers.set("If-Modified-Since", conditional.last_modified);
	return withRequestDeadline(async (signal) => {
		let response: Response;
		try {
			response = await fetchImpl(url, { method: "GET", headers, redirect: "manual", signal });
		} catch {
			throw new GoogleCollectorError(null, "network_error");
		}
		if (response.status === 304) throw new GoogleCollectorError(304, "not_modified");
		return { ...(await readJson(response, signal)), headers: response.headers };
	});
}

async function refreshAccessToken(
	input: HomeGoogleCollectorInput,
	refreshToken: string,
): Promise<{ accessToken: string; rotatedRefreshToken: string | null }> {
	return withRequestDeadline(async (signal) => {
		let response: Response;
		try {
			response = await (input.fetch_impl ?? fetch)(GOOGLE_TOKEN_ENDPOINT, {
				method: "POST",
				headers: {
					Accept: "application/json",
					"Content-Type": "application/x-www-form-urlencoded",
				},
				body: new URLSearchParams({
					client_id: input.client_id,
					client_secret: input.client_secret,
					refresh_token: refreshToken,
					grant_type: "refresh_token",
				}).toString(),
				redirect: "manual",
				signal,
			});
		} catch {
			throw new GoogleCollectorError(null, "token_network_error");
		}
		const { data } = await readJson(response, signal);
		const accessToken = safeString(data.access_token, 4_000);
		if (!accessToken)
			throw new GoogleCollectorError(response.status, "malformed_token_response");
		return {
			accessToken,
			rotatedRefreshToken: safeString(data.refresh_token, 4_000),
		};
	});
}

function validateTarget(target: HomeGoogleTarget): void {
	if (!target.source_id || !target.section_id) throw new Error("google_source_identity_required");
	if (!/^[A-Za-z0-9_-]{5,200}$/.test(target.file_id)) throw new Error("invalid_google_file_id");
	if (target.source_type === "SHEET") {
		if (
			!target.sheet_range ||
			target.sheet_range.length > 200 ||
			/[\r\n]/.test(target.sheet_range)
		)
			throw new Error("bounded_sheet_range_required");
	}
}

function collectText(value: unknown): string {
	const chunks: string[] = [];
	let length = 0;
	const visit = (node: unknown) => {
		if (Array.isArray(node)) {
			for (const child of node) visit(child);
			return;
		}
		if (!isRecord(node)) return;
		if (isRecord(node.textRun) && typeof node.textRun.content === "string") {
			const style = isRecord(node.textRun.textStyle) ? node.textRun.textStyle : {};
			const link = isRecord(style.link) ? style.link : {};
			const text = node.textRun.content;
			const suffix =
				typeof link.url === "string" && /^https?:\/\//i.test(link.url)
					? ` <${link.url}>`
					: "";
			length += text.length + suffix.length;
			if (length > MAX_DOCUMENT_CHARS)
				throw new GoogleCollectorError(200, "document_content_too_large");
			chunks.push(text, suffix);
		}
		for (const [key, child] of Object.entries(node)) {
			if (key !== "textRun") visit(child);
		}
	};
	visit(value);
	return chunks.join("").replace(/\r\n/g, "\n").trim();
}

function documentContent(data: JsonRecord): Array<{
	element: unknown;
	tabMetadata?: Record<string, unknown>;
}> {
	if (data.tabs !== undefined) {
		if (!Array.isArray(data.tabs) || !data.tabs.length)
			throw new GoogleCollectorError(200, "malformed_document_tabs");
		const content: Array<{ element: unknown; tabMetadata: Record<string, unknown> }> = [];
		let tabCount = 0;
		const tabIds = new Set<string>();
		const visitTabs = (tabs: unknown[]): void => {
			for (const tab of tabs) {
				if (
					!isRecord(tab) ||
					!isRecord(tab.documentTab) ||
					!isRecord(tab.documentTab.body) ||
					!Array.isArray(tab.documentTab.body.content) ||
					(tab.childTabs !== undefined && !Array.isArray(tab.childTabs))
				)
					throw new GoogleCollectorError(200, "malformed_document_tabs");
				const properties = isRecord(tab.tabProperties) ? tab.tabProperties : {};
				const tabId = safeString(properties.tabId, 200);
				if (tabId && tabIds.has(tabId))
					throw new GoogleCollectorError(200, "malformed_document_tabs");
				if (tabId) tabIds.add(tabId);
				const tabMetadata = {
					tab_index: tabCount++,
					...(tabId ? { tab_id: tabId } : {}),
					...(safeString(properties.title)
						? { tab_title: safeString(properties.title) }
						: {}),
				};
				if (
					tabCount > MAX_DOCUMENT_BLOCKS ||
					content.length + tab.documentTab.body.content.length > MAX_DOCUMENT_BLOCKS
				)
					throw new GoogleCollectorError(200, "malformed_document_response");
				for (const element of tab.documentTab.body.content)
					content.push({ element, tabMetadata });
				if (Array.isArray(tab.childTabs)) visitTabs(tab.childTabs);
			}
		};
		visitTabs(data.tabs);
		// Keep existing single-tab evidence and fingerprints byte-identical.
		return tabCount === 1 ? content.map(({ element }) => ({ element })) : content;
	}
	const body = isRecord(data.body) ? data.body : {};
	if (!Array.isArray(body.content))
		throw new GoogleCollectorError(200, "malformed_document_response");
	return body.content.map((element) => ({ element }));
}

function normalizeDocument(
	data: JsonRecord,
	fileId: string,
	observedAt: string,
): {
	items: CollectorItem[];
	title: string;
	layout: string | null;
	structuralDiagnostic: Record<string, unknown>;
} {
	const documentId = safeString(data.documentId, 200);
	const title = safeString(data.title, 500);
	const content = documentContent(data);
	if (documentId !== fileId || !title || content.length > MAX_DOCUMENT_BLOCKS)
		throw new GoogleCollectorError(200, "malformed_document_response");
	let totalChars = 0;
	const rows: StructuralRow[] = [];
	const blocks: StructuralBlock[] = [];
	content.forEach(({ element, tabMetadata }, index) => {
		const startIndex =
			isRecord(element) && typeof element.startIndex === "number"
				? element.startIndex
				: index;
		if (
			isRecord(element) &&
			isRecord(element.table) &&
			Array.isArray(element.table.tableRows)
		) {
			element.table.tableRows.forEach((candidate, rowIndex) => {
				if (!isRecord(candidate) || !Array.isArray(candidate.tableCells))
					throw new GoogleCollectorError(200, "malformed_document_table");
				const cells = candidate.tableCells.map(collectText);
				totalChars += cells.join("").length;
				rows.push({
					cells,
					anchor: cells[0] ?? "",
					rowIndex,
					sourceOrder: [index, rowIndex],
					tableId: String(index),
					providerMetadata: { start_index: startIndex, ...tabMetadata },
				});
			});
			return;
		}
		const text = collectText(element);
		if (!text) return;
		totalChars += text.length;
		blocks.push({
			text,
			anchor: text.split(/\r?\n/, 1)[0] ?? "",
			blockIndex: index,
			sourceOrder: [index],
			...(tabMetadata ? { providerMetadata: tabMetadata } : {}),
		});
	});
	if (totalChars > MAX_DOCUMENT_CHARS)
		throw new GoogleCollectorError(200, "document_content_too_large");
	const parsed = classifyGoogleStructure(rows, fileId, observedAt, blocks);
	return {
		items: parsed.items,
		title,
		layout: parsed.layout,
		structuralDiagnostic: parsed.diagnostic,
	};
}

function normalizeSheet(
	data: JsonRecord,
	fileId: string,
	observedAt: string,
	tabKey = "sheet",
	rowOffset = 0,
	tabOrder = 0,
): { items: CollectorItem[]; returnedRange: string; rowCount: number } {
	const returnedRange = safeString(data.range, 300);
	if (
		!returnedRange ||
		parseSheetRange(returnedRange).title !== tabKey ||
		(data.values !== undefined && !Array.isArray(data.values)) ||
		(Array.isArray(data.values) && data.values.length > MAX_SHEET_ROWS)
	)
		throw new GoogleCollectorError(200, "malformed_sheet_response");
	let cells = 0;
	const structuralRows: StructuralRow[] = [];
	((data.values ?? []) as unknown[]).forEach((row, rowIndex) => {
		if (!Array.isArray(row)) throw new GoogleCollectorError(200, "malformed_sheet_response");
		const values = row.map((value) => {
			cells += 1;
			if (cells > MAX_SHEET_CELLS)
				throw new GoogleCollectorError(200, "sheet_content_too_large");
			if (["string", "number", "boolean"].includes(typeof value) || value === null)
				return value;
			throw new GoogleCollectorError(200, "malformed_sheet_cell");
		});
		if (!values.some((value) => value !== "" && value !== null)) return;
		structuralRows.push({
			cells: values.map((value) => String(value ?? "")),
			rowIndex: rowIndex + rowOffset,
			sourceOrder: [tabOrder, rowIndex + rowOffset],
			tableId: tabKey,
		});
	});
	return {
		items: classifyGoogleStructure(structuralRows, fileId, observedAt).items.map((item) => ({
			...item,
			item_id: `${item.item_id}:${encodeURIComponent(tabKey)}`,
			provider_metadata: { ...item.provider_metadata, range: returnedRange },
		})),
		returnedRange,
		rowCount: structuralRows.length,
	};
}

function quoteSheetTitle(title: string): string {
	return `'${title.replace(/'/g, "''")}'`;
}

function parseSheetRange(range: string): { title: string | null; cells: string } {
	const separator = range.lastIndexOf("!");
	if (separator < 0) return { title: null, cells: range };
	const title = range.slice(0, separator);
	return {
		title:
			title.startsWith("'") && title.endsWith("'")
				? title.slice(1, -1).replace(/''/g, "'")
				: title,
		cells: range.slice(separator + 1),
	};
}

function boundedTabRange(title: string, configuredRange: string): string {
	return `${quoteSheetTitle(title)}!${parseSheetRange(configuredRange).cells}`;
}

function healthStatus(error: GoogleCollectorError): CollectorHealthStatus {
	if (
		error.status === 401 ||
		[
			"invalid_grant",
			"unauthorized_client",
			"grant_not_configured",
			"grant_decryption_failed",
		].includes(error.code)
	)
		return "AUTHENTICATION_UNAVAILABLE";
	if (error.status === 403) return "AUTHORIZATION_BLOCKED";
	if (error.status === 429) return "THROTTLED";
	if (/malformed|too_large/.test(error.code)) return "MALFORMED_RESPONSE";
	return "PROVIDER_UNAVAILABLE";
}

export async function collectHomeGoogle(input: HomeGoogleCollectorInput): Promise<CollectorResult> {
	validateTarget(input.target);
	const observedAt = input.observed_at ?? new Date().toISOString();
	const source = {
		provider: "HOME_GOOGLE" as const,
		source_id: input.target.source_id,
		scope_id: input.target.section_id,
		source_type: input.target.source_type,
	};
	const fetchImpl = input.fetch_impl ?? fetch;
	try {
		const grant = await input.grant_store.loadHomeGrant();
		if (!grant) throw new GoogleCollectorError(null, "grant_not_configured");
		let refreshToken: string;
		try {
			refreshToken = await decryptCredential(
				grant.encrypted_refresh_token,
				input.token_encryption_key,
			);
		} catch {
			throw new GoogleCollectorError(null, "grant_decryption_failed");
		}
		const tokens = await refreshAccessToken(input, refreshToken);
		if (tokens.rotatedRefreshToken) {
			await input.grant_store.saveHomeGrant({
				...grant,
				encrypted_refresh_token: await encryptCredential(
					tokens.rotatedRefreshToken,
					input.token_encryption_key,
				),
				updated_at: observedAt,
			});
		}

		const metadataUrl = new URL(
			`${GOOGLE_DRIVE_ENDPOINT}/files/${encodeURIComponent(input.target.file_id)}`,
		);
		metadataUrl.searchParams.set("fields", "id,name,mimeType,modifiedTime,version,webViewLink");
		metadataUrl.searchParams.set("supportsAllDrives", "true");
		const metadataResponse = await googleRequest(
			metadataUrl.toString(),
			tokens.accessToken,
			fetchImpl,
		);
		const metadata = metadataResponse.data;
		if (safeString(metadata.id, 200) !== input.target.file_id || !safeString(metadata.name))
			throw new GoogleCollectorError(200, "malformed_drive_metadata");

		let normalized: { items: CollectorItem[]; details: Record<string, unknown> };
		if (input.target.source_type === "DOC") {
			const url = new URL(
				`${GOOGLE_DOCS_ENDPOINT}/documents/${encodeURIComponent(input.target.file_id)}`,
			);
			url.searchParams.set("includeTabsContent", "true");
			let response: Awaited<ReturnType<typeof googleRequest>>;
			try {
				response = await googleRequest(url.toString(), tokens.accessToken, fetchImpl);
			} catch (error) {
				if (
					!(error instanceof GoogleCollectorError) ||
					error.status !== 200 ||
					error.code !== "response_too_large"
				)
					throw error;
				// Google's default indentation can dwarf the literal source. Retry the
				// full document once without JSON whitespace; no fields/date filters,
				// limit increase, pagination or combination of separate revisions.
				url.searchParams.set("prettyPrint", "false");
				try {
					response = await googleRequest(url.toString(), tokens.accessToken, fetchImpl);
					console.info("HOME_GOOGLE_COMPACT_TRANSPORT", {
						source_id: source.source_id,
						status: "COMPLETE",
						request_count: 2,
						response_characters: response.characters,
						character_limit: MAX_RESPONSE_CHARS,
					});
				} catch (compactError) {
					console.warn("HOME_GOOGLE_COMPACT_TRANSPORT", {
						source_id: source.source_id,
						status: "FAILED",
						request_count: 2,
						code:
							compactError instanceof GoogleCollectorError
								? compactError.code
								: "malformed_response",
					});
					throw compactError;
				}
			}
			const document = normalizeDocument(response.data, input.target.file_id, observedAt);
			if (!document.layout) {
				return createCollectorResult({
					source,
					observed_at: observedAt,
					complete: false,
					disappeared: false,
					items: [],
					provider_metadata: {
						file_id: input.target.file_id,
						name: safeString(metadata.name),
						title: document.title,
						structural_diagnostic: document.structuralDiagnostic,
					},
					health: {
						status: "PARSE_FAILURE",
						observed_at: observedAt,
						fresh_until: null,
						last_modified: safeString(metadata.modifiedTime, 100),
						etag: metadataResponse.headers.get("ETag"),
						retry_after_seconds: null,
						errors: [collectorError("SOURCE_LAYOUT_UNSUPPORTED", null, false)],
					},
				});
			}
			normalized = {
				items: document.items,
				details: {
					title: document.title,
					layout: document.layout,
					structural_diagnostic: document.structuralDiagnostic,
				},
			};
		} else {
			const workbookUrl = new URL(
				`${GOOGLE_SHEETS_ENDPOINT}/spreadsheets/${encodeURIComponent(input.target.file_id)}`,
			);
			workbookUrl.searchParams.set(
				"fields",
				"sheets.properties(title,index,hidden,sheetType,gridProperties)",
			);
			const workbook = await googleRequest(
				workbookUrl.toString(),
				tokens.accessToken,
				fetchImpl,
			);
			if (
				!Array.isArray(workbook.data.sheets) ||
				workbook.data.sheets.some(
					(candidate) =>
						!isRecord(candidate) ||
						!isRecord(candidate.properties) ||
						!safeString(candidate.properties.title, 200),
				)
			)
				throw new GoogleCollectorError(200, "malformed_spreadsheet_metadata");
			const tabs = Array.isArray(workbook.data.sheets)
				? workbook.data.sheets
						.map((candidate) =>
							isRecord(candidate) && isRecord(candidate.properties)
								? candidate.properties
								: null,
						)
						.filter((properties): properties is JsonRecord =>
							Boolean(
								properties &&
								properties.hidden !== true &&
								(!properties.sheetType || properties.sheetType === "GRID") &&
								safeString(properties.title, 200),
							),
						)
				: [];
			if (!tabs.length) throw new GoogleCollectorError(200, "malformed_spreadsheet_metadata");
			const allItems: CollectorItem[] = [];
			const ranges: string[] = [];
			let totalRows = 0;
			if (tabs.length > 100) throw new GoogleCollectorError(200, "sheet_content_too_large");
			for (const [tabOrder, properties] of tabs.entries()) {
				const title = safeString(properties.title, 200) as string;
				const range = boundedTabRange(title, input.target.sheet_range ?? "A:ZZ");
				const url = new URL(
					`${GOOGLE_SHEETS_ENDPOINT}/spreadsheets/${encodeURIComponent(input.target.file_id)}/values/${encodeURIComponent(range)}`,
				);
				url.searchParams.set("majorDimension", "ROWS");
				url.searchParams.set("valueRenderOption", "FORMATTED_VALUE");
				const response = await googleRequest(url.toString(), tokens.accessToken, fetchImpl);
				const sheet = normalizeSheet(
					response.data,
					input.target.file_id,
					observedAt,
					title,
					0,
					tabOrder,
				);
				allItems.push(...sheet.items);
				totalRows += sheet.rowCount;
				ranges.push(sheet.returnedRange);
				if (totalRows > MAX_SHEET_ROWS)
					throw new GoogleCollectorError(200, "sheet_content_too_large");
			}
			normalized = { items: allItems, details: { ranges, tab_count: tabs.length } };
		}
		const freshnessSeconds = Math.max(60, input.freshness_target_seconds ?? 3_600);
		const lastModified = safeString(metadata.modifiedTime, 100);
		const etag = metadataResponse.headers.get("ETag");
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: true,
			disappeared: (input.previous_item_count ?? 0) > 0 && normalized.items.length === 0,
			items: normalized.items,
			provider_metadata: {
				file_id: input.target.file_id,
				name: safeString(metadata.name),
				mime_type: safeString(metadata.mimeType),
				modified_time: lastModified,
				version: safeString(metadata.version),
				...normalized.details,
			},
			health: {
				status: "HEALTHY",
				observed_at: observedAt,
				fresh_until: new Date(
					Date.parse(observedAt) + freshnessSeconds * 1_000,
				).toISOString(),
				last_modified: lastModified,
				etag,
				retry_after_seconds: null,
				errors: [],
			},
			previous_fingerprint: input.previous_fingerprint,
		});
	} catch (error) {
		const providerError =
			error instanceof GoogleCollectorError
				? error
				: new GoogleCollectorError(null, "unexpected_error");
		return createCollectorResult({
			source,
			observed_at: observedAt,
			complete: false,
			disappeared: false,
			items: [],
			provider_metadata: {},
			health: {
				status: healthStatus(providerError),
				observed_at: observedAt,
				fresh_until: null,
				last_modified: null,
				etag: null,
				retry_after_seconds: providerError.retryAfterSeconds,
				errors: [
					collectorError(
						providerError.code,
						providerError.status,
						providerError.status === null ||
							providerError.status === 429 ||
							providerError.status >= 500,
					),
				],
			},
		});
	}
}
