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

function googleReference(
	value: unknown,
): Pick<GoogleSourceCandidate, "fileId" | "sourceType" | "url"> | null {
	const text = String(value ?? "");
	const match =
		/https?:\/\/docs\.google\.com\/(document|spreadsheets)\/d\/([A-Za-z0-9_-]{5,200})/i.exec(
			text,
		);
	if (!match) return null;
	return {
		fileId: match[2],
		sourceType: match[1].toLowerCase() === "document" ? "DOC" : "SHEET",
		url: `https://docs.google.com/${match[1].toLowerCase()}/d/${match[2]}/edit`,
	};
}

function dateAt(year: number, month: number, day: number): string | null {
	const value = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
	const parsed = new Date(`${value}T12:00:00.000Z`);
	return parsed.toISOString().slice(0, 10) === value ? value : null;
}

export function sourceDateRange(value: unknown, now: Date): DateRange | null {
	const match =
		/\b(1[0-2]|0?[1-9])\s*\/\s*([0-3]?\d)\s*(?:-|–|—|to|through)\s*(1[0-2]|0?[1-9])\s*\/\s*([0-3]?\d)\b/i.exec(
			String(value ?? ""),
		);
	if (!match) return null;
	let best: { range: DateRange; distance: number } | null = null;
	for (const year of [now.getUTCFullYear() - 1, now.getUTCFullYear(), now.getUTCFullYear() + 1]) {
		const start = dateAt(year, Number(match[1]), Number(match[2]));
		const endYear = Number(match[3]) < Number(match[1]) ? year + 1 : year;
		const end = dateAt(endYear, Number(match[3]), Number(match[4]));
		if (!start || !end) continue;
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
		range: sourceDateRange(`${candidate.title} ${candidate.path}`, now),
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
	return previous?.candidate ?? null;
}

export async function discoverSchoologyGoogleSources(input: {
	sectionId: string;
	credentials: SchoologyCredentials;
	fetch_impl?: FetchLike;
}): Promise<GoogleSourceCandidate[]> {
	const options = { fetch_impl: input.fetch_impl };
	const paths = [
		{ path: `/v1/courses/${encodeURIComponent(input.sectionId)}/folder/0`, key: "folder-item" },
		{ path: `/v1/sections/${encodeURIComponent(input.sectionId)}/documents`, key: "document" },
		{ path: `/v1/sections/${encodeURIComponent(input.sectionId)}/pages`, key: "page" },
	] as const;
	const payloads = await Promise.all(
		paths.map(async (entry) => ({
			...entry,
			payload: await schoologyGet(entry.path, input.credentials, options),
		})),
	);
	const candidates: GoogleSourceCandidate[] = [];
	let order = 0;
	for (const entry of payloads) {
		for (const row of rows(entry.payload, entry.key).slice(0, 500)) {
			order += 1;
			const title = String(row.title ?? row.name ?? "").slice(0, 500);
			const reference = googleReference(
				[row.body, row.url, row.web_url, row.description, row.attachments]
					.map((value) =>
						typeof value === "string" ? value : JSON.stringify(value ?? ""),
					)
					.join("\n"),
			);
			if (!reference) continue;
			candidates.push({ ...reference, title, path: entry.path, order });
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
