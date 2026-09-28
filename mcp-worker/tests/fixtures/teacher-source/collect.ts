import { collectHomeGoogle } from "../../../src/collectors/home-google.ts";
import {
	encryptCredential,
	encodeCredentialKeyForTest,
} from "../../../src/collectors/credentials.ts";
import { parseSchoolBridgePayload } from "../../../src/collectors/school-google-bridge.ts";

export const OBSERVED = "2026-09-28T12:00:00.000Z";
export async function collectFixture(
	fixture: { name: string; type: string; provider: string; rows: string[][] },
	observed = OBSERVED,
) {
	const target = {
		source_id: `source:${fixture.name}`,
		section_id: `section:${fixture.name}`,
		file_id: "teacher-fixture",
		source_type: fixture.type as "DOC" | "SHEET",
		sheet_range: "A:ZZ",
	};
	if (fixture.provider === "SCHOOL_GOOGLE_BRIDGE")
		return parseSchoolBridgePayload(
			{
				ok: true,
				contract_version: 1,
				items: fixture.rows.map((cells, row_index) => ({
					item_id: `row:${row_index}`,
					kind: "GOOGLE_DOC_BLOCK",
					content: { cells },
					source_order: [1, row_index],
					provider_metadata: { table_id: "1", row_index },
				})),
				provider_metadata: { file_id: target.file_id },
			},
			{ target, observed_at: observed },
		);
	const key = encodeCredentialKeyForTest(new Uint8Array(32).fill(8));
	const encrypted_refresh_token = await encryptCredential("fixture-refresh", key);
	return collectHomeGoogle({
		target,
		observed_at: observed,
		client_id: "fixture",
		client_secret: "fixture",
		token_encryption_key: key,
		grant_store: {
			loadHomeGrant: async () => ({
				encrypted_refresh_token,
				account_email: "fixture@example.test",
				granted_scopes: [],
				updated_at: observed,
			}),
			saveHomeGrant: async () => {},
		},
		fetch_impl: async (input) => {
			const url = new URL(String(input));
			let body: unknown;
			if (url.hostname === "oauth2.googleapis.com") body = { access_token: "fixture" };
			else if (url.hostname === "www.googleapis.com")
				body = { id: target.file_id, name: fixture.name };
			else if (url.hostname === "docs.googleapis.com")
				body = {
					documentId: target.file_id,
					title: fixture.name,
					body: {
						content: [
							{
								startIndex: 1,
								table: {
									tableRows: fixture.rows.map((cells) => ({
										tableCells: cells.map((content) => ({
											content: [
												{
													paragraph: {
														elements: [{ textRun: { content } }],
													},
												},
											],
										})),
									})),
								},
							},
						],
					},
				};
			else if (!url.pathname.includes("/values/"))
				body = { sheets: [{ properties: { title: "Schedule" } }] };
			else body = { range: "Schedule!A:ZZ", values: fixture.rows };
			return new Response(JSON.stringify(body), {
				headers: { "Content-Type": "application/json" },
			});
		},
	});
}
