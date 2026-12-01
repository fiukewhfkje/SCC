import { schoologyGet, type SchoologyCredentials } from "./schoology.ts";

type JsonRecord = Record<string, unknown>;
type FetchLike = typeof fetch;

export type GoogleSourceCandidate = {
	fileId: string;
	sourceType: "DOC" | "SHEET";
	title: string;
	url: string;
	path: string;
	order: number;
};

type DateRange = { start: string; end: string };
const MAX_DISCOVERY_REQUESTS = 50;
const MAX_COLLECTION_PAGES = 10;
const MAX_MATERIALS = 2_000;
const MAX_CANDIDATES = 500;

function record(value: unknown): JsonRecord | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as JsonRecord)
		: null;
}

function rows(payload: JsonRecord, key: string): JsonRecord[] {
	const value = payload[key];
	const values = Array.isArray(value) ? value : value == null ? [] : [value];
	return values.map(record).filter((value): value is JsonRecord => Boolean(value));
}

function googleReferences(
	value: unknown,
): Pick<GoogleSourceCandidate, "fileId" | "sourceType" | "url">[] {
	const text = String(value ?? "");
	const matches = text.matchAll(
		/https?:\/\/docs\.google\.com\/(document|spreadsheets)\/d\/([A-Za-z0-9_-]{5,200})/gi,
	);
	const references = new Map<
		string,
		Pick<GoogleSourceCandidate, "fileId" | "sourceType" | "url">
	>();
	for (const match of matches) {
		const kind = match[1].toLowerCase();
		references.set(match[2], {
			fileId: match[2],
			sourceType: kind === "document" ? "DOC" : "SHEET",
			url: `https://docs.google.com/${kind}/d/${match[2]}/edit`,
		});
	}
	return [...references.values()];
}

function dateAt(year: number, month: number, day: number): string | null {
	const value = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
	const parsed = new Date(`${value}T12:00:00.000Z`);
	return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
		? value
		: null;
}

export function sourceDateRange(value: unknown, now: Date): DateRange | null {
	return parseDateRange(value, now) ?? null;
}

// Undefined means no advertised period; null means the advertised period is invalid.
function parseDateRange(value: unknown, now: Date): DateRange | null | undefined {
	const source = String(value ?? "");
	const match =
		/\b(\d{1,2})\s*\/\s*(\d{1,2})\s*(?:-|–|—|to|through)\s*(\d{1,2})\s*\/\s*(\d{1,2})\b/i.exec(
			source,
		);
	if (!match) {
		for (const date of source.matchAll(/(?<![\d/])\b(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/g)) {
			if (!dateAt(2000, Number(date[1]), Number(date[2]))) return null;
		}
		return undefined;
	}
	const [, startMonth, startDay, endMonth, endDay] = match.map(Number);
	const crossesYear = startMonth === 12 && endMonth === 1;
	let best: { range: DateRange; distance: number } | null = null;
	for (const year of [now.getUTCFullYear() - 1, now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
		const start = dateAt(year, startMonth, startDay);
		const endYear = crossesYear ? year + 1 : year;
		const end = dateAt(endYear, endMonth, endDay);
		if (!start || !end || end < start) continue;
		const today = now.toISOString().slice(0, 10);
		const distance =
			today < start
				? Date.parse(start) - Date.parse(today)
				: today > end
					? Date.parse(today) - Date.parse(end)
					: 0;
		if (!best || distance < best.distance) best = { range: { start, end }, distance };
	}
	return best?.range ?? null;
}

function dayDistance(left: string, right: string): number {
	return Math.max(0, Math.round((Date.parse(right) - Date.parse(left)) / 86_400_000));
}

function sourceSignal(candidate: GoogleSourceCandidate): number {
	const text = `${candidate.title} ${candidate.path}`.toLowerCase();
	const weights: Record<string, number> = {
		syllabus: 58,
		calendar: 56,
		schedule: 54,
		agenda: 42,
		daily: 22,
		weekly: 20,
		week: 14,
		quarter: 20,
		plan: 12,
		outline: 10,
	};
	return Object.entries(weights).reduce(
		(score, [word, weight]) => score + (text.includes(word) ? weight : 0),
		0,
	);
}

export function selectRotatingGoogleSource(
	candidates: GoogleSourceCandidate[],
	previousFileId: string,
	now: Date,
): GoogleSourceCandidate | null {
	const today = now.toISOString().slice(0, 10);
	const prepared = candidates.map((candidate) => ({
		candidate,
		range: parseDateRange(`${candidate.title} ${candidate.path}`, now),
		signal: sourceSignal(candidate),
	}));
	const previous = prepared.find((entry) => entry.candidate.fileId === previousFileId);
	if (previous?.range && previous.range.end < today) {
		const rotations = prepared
			.filter(
				(entry) =>
					entry.candidate.fileId !== previousFileId &&
					entry.range &&
					entry.range.start > today &&
					dayDistance(today, entry.range.start) <= 2 &&
					dayDistance(previous.range!.end, entry.range.start) <= 3,
			)
			.sort(
				(left, right) =>
					left.range!.start.localeCompare(right.range!.start) ||
					right.signal - left.signal ||
					left.candidate.order - right.candidate.order,
			);
		if (rotations.length) return rotations[0].candidate;
	}
	const current = prepared
		.filter((entry) => entry.range && entry.range.start <= today && entry.range.end >= today)
		.sort(
			(left, right) =>
				right.signal - left.signal || left.candidate.order - right.candidate.order,
		);
	if (current.length) return current[0].candidate;
	return previous?.range === null ? null : (previous?.candidate ?? null);
}

export async function discoverSchoologyGoogleSources(input: {
	sectionId: string;
	credentials: SchoologyCredentials;
	fetch_impl?: FetchLike;
}): Promise<GoogleSourceCandidate[]> {
	const options = { fetch_impl: input.fetch_impl };
	const candidates: GoogleSourceCandidate[] = [];
	let order = 0;
	let requestCount = 0;
	let materialCount = 0;
	const base = input.credentials.base_url ?? "https://api.schoology.com";

	const collect = (row: JsonRecord, path: string) => {
		materialCount += 1;
		if (materialCount > MAX_MATERIALS)
			throw new Error("Schoology discovery material limit exceeded");
		order += 1;
		const title = String(row.title ?? row.name ?? "").slice(0, 500);
		for (const reference of googleReferences(JSON.stringify(row))) {
			if (candidates.length >= MAX_CANDIDATES)
				throw new Error("Schoology discovery candidate limit exceeded");
			candidates.push({ ...reference, title, path, order });
		}
	};

	const getAll = async (
		path: string,
		key: string,
	): Promise<{ rows: JsonRecord[]; self: JsonRecord[] }> => {
		let next: string | null = path;
		const visited = new Set<string>();
		const found: JsonRecord[] = [];
		const self: JsonRecord[] = [];
		for (let page = 0; next && page < MAX_COLLECTION_PAGES; page += 1) {
			const url: URL = new URL(next, base);
			if (!url.searchParams.has("limit")) url.searchParams.set("limit", "200");
			if (visited.has(url.toString())) throw new Error("Schoology discovery pagination loop");
			visited.add(url.toString());
			requestCount += 1;
			if (requestCount > MAX_DISCOVERY_REQUESTS)
				throw new Error("Schoology discovery request limit exceeded");
			const payload = await schoologyGet(url.toString(), input.credentials, options);
			const pageRows = rows(payload, key);
			found.push(...pageRows);
			const pageSelf = record(payload.self);
			if (pageSelf) self.push(pageSelf);
			if (found.length > MAX_MATERIALS)
				throw new Error("Schoology discovery collection limit exceeded");
			const links = record(payload.links) ?? {};
			const linkedNext =
				typeof links.next === "string"
					? links.next
					: typeof links.next_page === "string"
						? links.next_page
						: null;
			const total = Number(payload.total);
			if (linkedNext) next = linkedNext;
			else if (Number.isFinite(total) && total > found.length) {
				if (!pageRows.length) throw new Error("Schoology discovery pagination ended early");
				url.searchParams.set("start", String(found.length));
				next = url.toString();
			} else next = null;
		}
		if (next) throw new Error("Schoology discovery pagination limit exceeded");
		return { rows: found, self };
	};

	const folderPaths = new Map<string, string>([["0", ""]]);
	const folderQueue: { location: string; path: string }[] = [
		{
			location: `/v1/courses/${encodeURIComponent(input.sectionId)}/folder/0`,
			path: "",
		},
	];
	const visitedFolders = new Set<string>();
	while (folderQueue.length) {
		const folder = folderQueue.shift()!;
		const resolved = new URL(folder.location, base).toString();
		if (visitedFolders.has(resolved)) continue;
		visitedFolders.add(resolved);
		const page = await getAll(folder.location, "folder-item");
		for (const value of page.self) collect(value, folder.path);
		for (const row of page.rows) {
			const title = String(row.title ?? row.name ?? "").slice(0, 500);
			const itemPath = [folder.path, title].filter(Boolean).join(" / ");
			collect(row, itemPath);
			if (String(row.type ?? "").toLowerCase() !== "folder") continue;
			const id = String(row.id ?? "");
			const location = typeof row.location === "string" ? row.location : "";
			if (!location) throw new Error("Schoology discovery folder has no API location");
			if (id) folderPaths.set(id, itemPath);
			folderQueue.push({ location, path: itemPath });
		}
	}

	for (const entry of [
		{ path: `/v1/sections/${encodeURIComponent(input.sectionId)}/documents`, key: "document" },
		{ path: `/v1/sections/${encodeURIComponent(input.sectionId)}/pages`, key: "page" },
	]) {
		const page = await getAll(entry.path, entry.key);
		for (const row of page.rows) {
			const folderId = String(row.folder_id ?? row.course_fid ?? "0");
			const title = String(row.title ?? row.name ?? "").slice(0, 500);
			const path = [folderPaths.get(folderId) ?? "", title].filter(Boolean).join(" / ");
			collect(row, path || entry.path);
		}
	}
	const byFile = new Map<string, GoogleSourceCandidate>();
	for (const candidate of candidates) {
		const prior = byFile.get(candidate.fileId);
		if (!prior || sourceSignal(candidate) > sourceSignal(prior))
			byFile.set(candidate.fileId, candidate);
	}
	return [...byFile.values()].slice(0, 200);
}

// Initial adoption requires a strong existing authority signal and an unambiguous winner.
// This selects a document source, never classifies assignments or calendar events.
export function selectInitialGoogleSource(
	candidates: GoogleSourceCandidate[],
	now: Date,
): GoogleSourceCandidate | null {
	const today = now.toISOString().slice(0, 10);
	const distinct = new Map(candidates.map((candidate) => [candidate.fileId, candidate]));
	const ranked = [...distinct.values()]
		.map((candidate) => ({
			candidate,
			signal: sourceSignal(candidate),
			range: parseDateRange(`${candidate.title} ${candidate.path}`, now),
		}))
		.filter(
			(entry) =>
				entry.signal >= 54 &&
				(entry.range === undefined ||
					(entry.range && entry.range.start <= today && entry.range.end >= today)),
		)
		.sort((a, b) => b.signal - a.signal);
	if (!ranked.length || (ranked[1] && ranked[0].signal === ranked[1].signal)) return null;
	return ranked[0].candidate;
}
