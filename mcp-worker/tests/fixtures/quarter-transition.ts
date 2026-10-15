import {
	collectHomeGoogle,
	type HomeGoogleCollectorInput,
} from "../../src/collectors/home-google.ts";
import { encodeCredentialKeyForTest, encryptCredential } from "../../src/collectors/credentials.ts";

export const OBSERVED = "2026-10-15T17:00:00.000Z";
export const LATER = "2026-10-15T17:10:00.000Z";
export const FILE_ID = "quarter-fixture";
export const headers = ["Day", "Date", "Lesson & Activities", "Exit Ticket/Homework"];
export const paragraph = (content: string) => ({
	paragraph: { elements: [{ textRun: { content } }] },
});
export const table = (rows: string[][]) => ({
	startIndex: 10,
	table: {
		tableRows: rows.map((cells) => ({
			tableCells: cells.map((content) => ({ content: [paragraph(content)] })),
		})),
	},
});
export const tab = (id: string, title: string, content: unknown[]) => ({
	tabProperties: { tabId: id, title },
	documentTab: { body: { content } },
});
export const csaDocument = () => ({
	documentId: FILE_ID,
	// A stale display title must never hide a new quarter tab.
	title: "AP CSA Quarter #1 Syllabus",
	tabs: [
		tab("t.q1", "Quarter #1", [
			paragraph("Java basics"),
			table([
				headers,
				["Th", "10/15", "Finish your fourth program and get it checked off.", ""],
				["F", "10/16", "No School", ""],
			]),
		]),
		tab("t.q2", "Quarter #2", [
			paragraph("Loops"),
			table([
				headers,
				[
					"M",
					"10/19",
					"CATCH UP DAY\nFinish your code and get it checked off.",
					"AP Classroom 2.7 to 2.12 by 10/21 at 11:45 PM.\nNo late submissions.",
				],
				["Tu", "10/20", "Loops Packet", "Pick four labs. Finish the remaining steps."],
				["W", "12/16", "Semester exams", ""],
			]),
		]),
	],
});
export const physicsSheets = () => [
	{
		title: "2nd Quarter",
		values: [
			["", "Date", "Classwork", "Homework", "Quiz/Test"],
			["", "10/19", "Friction Review\nGo over Friction Review"],
			[
				"",
				"10/20",
				"Friction Quiz 1\nNewton's Laws Quiz 2",
				"",
				"Friction 1\nNewton's Laws 2",
			],
			["", "12/18", "Review", "Finish questions 1–10; bring calculations."],
		],
	},
	{
		title: "3rd Quarter",
		values: [
			["", "Date", "Classwork"],
			["", "1/4", "NO SCHOOL: PROFESSIONAL DEVELOPMENT"],
			["", "1/5", "Lab"],
		],
	},
	{
		title: "4th Quarter",
		values: [
			["", "Date", "Classwork"],
			["", "3/15", "Rotational motion"],
			["", "4/1", "NO SCHOOL: SPRING BREAK"],
		],
	},
	{
		title: "1st Quarter",
		values: [
			["", "Date", "Classwork", "Homework"],
			["", "10/15", "Ramp Forces Simulation", "Friction Review"],
			["", "10/16", "NO SCHOOL: PROFESSIONAL DEVELOPMENT"],
		],
	},
];

export async function fixtureInput(
	options: {
		document?: unknown;
		sheets?: ReturnType<typeof physicsSheets>;
		observed?: string;
		response?: (url: URL) => unknown | Response;
	} = {},
) {
	const key = encodeCredentialKeyForTest(new Uint8Array(32).fill(7));
	const encrypted = await encryptCredential("fixture-only", key);
	const requests: string[] = [];
	const input: HomeGoogleCollectorInput = {
		target: {
			source_id: "source:quarter",
			section_id: "section:quarter",
			file_id: FILE_ID,
			source_type: options.sheets ? "SHEET" : "DOC",
			sheet_range: "A:ZZ",
		},
		observed_at: options.observed ?? OBSERVED,
		client_id: "fixture",
		client_secret: "fixture",
		token_encryption_key: key,
		grant_store: {
			loadHomeGrant: async () => ({
				encrypted_refresh_token: encrypted,
				account_email: "fixture@example.test",
				granted_scopes: [],
				updated_at: OBSERVED,
			}),
			saveHomeGrant: async () => {},
		},
		fetch_impl: async (request) => {
			const url = new URL(String(request));
			requests.push(url.hostname + url.pathname);
			let body: unknown;
			if (url.hostname === "oauth2.googleapis.com") body = { access_token: "fixture" };
			else if (url.hostname === "www.googleapis.com")
				body = { id: FILE_ID, name: "Teacher schedule" };
			else if (options.response) body = options.response(url);
			else if (url.hostname === "docs.googleapis.com")
				body = options.document ?? csaDocument();
			else if (!url.pathname.includes("/values/"))
				body = {
					sheets: options.sheets!.map(({ title }) => ({
						properties: { title, sheetType: "GRID" },
					})),
				};
			else {
				const range = decodeURIComponent(url.pathname.split("/values/")[1]);
				const sheet = options.sheets!.find(({ title }) => range.startsWith(`'${title}'!`));
				if (!sheet) throw new Error("unexpected_fixture_range");
				body = { range, values: sheet.values };
			}
			return body instanceof Response
				? body
				: new Response(JSON.stringify(body), {
						headers: { "Content-Type": "application/json" },
					});
		},
	};
	return { input, requests };
}
export async function collectFixture(options: Parameters<typeof fixtureInput>[0] = {}) {
	const { input, requests } = await fixtureInput(options);
	return { result: await collectHomeGoogle(input), requests };
}
