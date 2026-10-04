import {
	collectHomeGoogle,
	type HomeGoogleCollectorInput,
} from "../../../src/collectors/home-google.ts";
import {
	encryptCredential,
	encodeCredentialKeyForTest,
} from "../../../src/collectors/credentials.ts";

export const OBSERVED = "2026-10-01T17:00:00.000Z";
export const LATER = "2026-10-01T17:10:00.000Z";
export const TARGET = {
	source_id: "source:home:bio",
	section_id: "section:bio",
	file_id: "biology-fixture",
	source_type: "DOC" as const,
};

// Realistic raw Docs formatting overhead; literal evidence is still well below
// the existing document-content bound. Includes dates, tables, prose and links.
export function biologyDocument() {
	const suggestedStyle = {
		textStyle: {
			backgroundColor: { color: { rgbColor: { red: 1, green: 1, blue: 1 } } },
			foregroundColor: { color: { rgbColor: { red: 0, green: 0, blue: 0 } } },
			fontSize: { magnitude: 11, unit: "PT" },
			weightedFontFamily: { fontFamily: "Arial", weight: 400 },
		},
		textStyleSuggestionState: { boldSuggested: true, italicSuggested: true },
	};
	const cell = (text: string) => ({
		content: [
			{
				paragraph: {
					elements: [
						{
							textRun: {
								content: text,
								textStyle: {
									bold: false,
									italic: false,
									underline: false,
									strikethrough: false,
									backgroundColor: {
										color: { rgbColor: { red: 1, green: 1, blue: 1 } },
									},
									foregroundColor: {
										color: { rgbColor: { red: 0, green: 0, blue: 0 } },
									},
									fontSize: { magnitude: 11, unit: "PT" },
									weightedFontFamily: { fontFamily: "Arial", weight: 400 },
									baselineOffset: "NORMAL",
								},
							},
							suggestedTextStyleChanges: Object.fromEntries(
								Array.from({ length: 8 }, (_, index) => [
									`edit-${index}`,
									suggestedStyle,
								]),
							),
						},
					],
				},
			},
		],
	});
	const rows = [
		{ tableCells: ["Date", "Classwork", "Homework", "Resources", "Notes"].map(cell) },
		...Array.from({ length: 55 }, (_, index) => ({
			tableCells: [
				new Date(Date.UTC(2026, 7, 1 + index)).toISOString().slice(0, 10),
				...Array.from(
					{ length: 4 },
					(_, column) =>
						`Biology ${index}/${column}: Read, review & bring notebook. 🧬\n`,
				),
			].map(cell),
		})),
	];
	return {
		documentId: TARGET.file_id,
		title: "AP Biology Calendar 26_27",
		tabs: [
			{
				documentTab: {
					body: {
						content: [
							{
								startIndex: 1,
								paragraph: {
									elements: [
										{
											textRun: {
												content:
													"Complete teacher calendar; retain earlier and later months.\n",
												textStyle: {
													link: {
														url: "https://example.test/resource?a=1&b=2",
													},
												},
											},
										},
									],
								},
							},
							{ startIndex: 100, table: { tableRows: rows } },
						],
					},
				},
			},
		],
	};
}

export async function collectorInput(
	documentResponse: (url: URL, init: RequestInit) => Response | Promise<Response>,
	observed = OBSERVED,
): Promise<HomeGoogleCollectorInput> {
	const key = encodeCredentialKeyForTest(new Uint8Array(32).fill(9));
	const encrypted = await encryptCredential("fixture-refresh", key);
	return {
		target: TARGET,
		observed_at: observed,
		grant_store: {
			loadHomeGrant: async () => ({
				encrypted_refresh_token: encrypted,
				account_email: "home@example.test",
				granted_scopes: [],
				updated_at: OBSERVED,
			}),
			saveHomeGrant: async () => {},
		},
		client_id: "fixture-client",
		client_secret: "fixture-secret",
		token_encryption_key: key,
		fetch_impl: async (input, init) => {
			const url = new URL(String(input));
			if (url.hostname === "oauth2.googleapis.com")
				return Response.json({ access_token: "fixture-access" });
			if (url.hostname === "www.googleapis.com")
				return Response.json({
					id: TARGET.file_id,
					name: "AP Biology Calendar 26_27",
					version: "1",
					modifiedTime: OBSERVED,
					mimeType: "application/vnd.google-apps.document",
				});
			return documentResponse(url, init ?? {});
		},
	};
}

export async function collectDocument(document: unknown, observed = OBSERVED) {
	return collectHomeGoogle(await collectorInput(() => Response.json(document), observed));
}

export function streamedText(text: string, cancelled = () => {}) {
	const bytes = new TextEncoder().encode(text);
	let offset = 0;
	return new Response(
		new ReadableStream<Uint8Array>({
			pull(controller) {
				if (offset === bytes.length) {
					controller.close();
					return;
				}
				const end = Math.min(offset + 16_381, bytes.length);
				controller.enqueue(bytes.slice(offset, end));
				offset = end;
			},
			cancel: cancelled,
		}),
	);
}

export const compactFailures: Array<{ name: string; code: string; response: () => Response }> = [
	{
		name: "network failure",
		code: "network_error",
		response: () => {
			throw Error("fixture-network");
		},
	},
	{
		name: "interrupted body",
		code: "response_body_read_failed",
		response: () =>
			new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(new TextEncoder().encode('{"documentId":'));
					},
					pull(controller) {
						controller.error(Error("fixture-body"));
					},
				}),
			),
	},
	{
		name: "truncated JSON",
		code: "malformed_response",
		response: () => new Response('{"documentId":"biology-fixture"'),
	},
	{ name: "non-object JSON", code: "malformed_response", response: () => Response.json([]) },
	{
		name: "wrong document identity",
		code: "malformed_document_response",
		response: () => Response.json({ ...biologyDocument(), documentId: "wrong-document" }),
	},
	{
		name: "invalid table",
		code: "malformed_document_table",
		response: () =>
			Response.json({
				...biologyDocument(),
				tabs: undefined,
				body: { content: [{ table: { tableRows: [{}] } }] },
			}),
	},
	{
		name: "excessive compact response",
		code: "response_too_large",
		response: () => streamedText(" ".repeat(2_000_001)),
	},
	{
		name: "provider failure",
		code: "RESOURCE_EXHAUSTED",
		response: () => Response.json({ error: { status: "RESOURCE_EXHAUSTED" } }, { status: 429 }),
	},
];
