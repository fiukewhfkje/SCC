import {
	discoverSchoologyGoogleSources,
	selectRotatingGoogleSource,
	sourceDateRange,
	type GoogleSourceCandidate,
} from "./schoology-google-discovery.ts";

type Row = Record<string, any>;
export function rotatingPolicy(source: Row, course: Row = {}) {
	const metadata =
		typeof source.metadata_json === "string" ? JSON.parse(source.metadata_json) : {};
	const courseMetadata =
		typeof course.metadata_json === "string" ? JSON.parse(course.metadata_json) : {};
	const policy = { ...courseMetadata.source_policy, ...metadata.source_policy };
	return {
		enabled:
			String(source.owner).toUpperCase() === "SCHOOL" &&
			policy.discovery !== "DISABLED" &&
			policy.teacher_source_mode !== "STATIC",
		timezone: String(course.timezone || "America/New_York"),
	};
}
export function configuredGoogleFileId(value: unknown): string | null {
	return typeof value === "string" && /^[A-Za-z0-9_-]{5,200}$/.test(value) ? value : null;
}
export function canonicalGoogleUrl(fileId: string, type: string): string {
	if (!configuredGoogleFileId(fileId)) throw new Error("invalid_school_file_id");
	return `https://docs.google.com/${["SHEET", "GOOGLE_SHEET"].includes(type) ? "spreadsheets" : "document"}/d/${fileId}/edit`;
}
export function courseDate(now: Date, timezone = "America/New_York"): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: timezone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
}
export function currentness(rotation: Row | undefined, now: Date): string {
	if (!rotation?.enabled) return "NOT_APPLICABLE";
	const today = courseDate(now, rotation.timezone);
	const period = rotation.selected?.period;
	// A freshly rediscovered school-week document remains current during its adjoining
	// weekend. This does not extend its evidence dates or promise next-week coverage.
	const start = Date.parse(`${period?.start}T00:00:00Z`);
	const end = Date.parse(`${period?.end}T00:00:00Z`);
	const elapsedDays = (Date.parse(`${today}T00:00:00Z`) - end) / 86400_000;
	const adjoiningWeekend =
		Number.isFinite(start) &&
		Number.isFinite(end) &&
		new Date(start).getUTCDay() === 1 &&
		new Date(end).getUTCDay() === 5 &&
		end - start === 4 * 86400_000 &&
		(elapsedDays === 1 || elapsedDays === 2);
	if (period?.end < today && !adjoiningWeekend) return "STALE";
	if (rotation.outcome !== "SELECTED" || !rotation.selected?.period) return "UNKNOWN";
	if (
		!Number.isFinite(Date.parse(rotation.attempted_at)) ||
		now.getTime() - Date.parse(rotation.attempted_at) > 1200_000
	)
		return "DISCOVERY_OVERDUE";
	return rotation.selected.period.start <= today
		? "VALID"
		: Date.parse(rotation.selected.period.start) - Date.parse(today) <= 2 * 86400_000
			? "UPCOMING"
			: "UNKNOWN";
}
export async function discoverRotatingSource(input: {
	source: Row;
	course?: Row;
	fileId: string;
	sectionId: string;
	now: Date;
	key?: string;
	secret?: string;
	fetch_impl?: typeof fetch;
}) {
	const policy = rotatingPolicy(input.source, input.course);
	const metadata = JSON.parse(String(input.source.metadata_json || "{}"));
	const prior = metadata.rotation?.selected;
	const state: Row = {
		...policy,
		attempted_at: null,
		last_attempt_at:
			metadata.rotation?.last_attempt_at ?? metadata.rotation?.attempted_at ?? null,
		outcome: "SKIPPED",
		skip_reason: policy.enabled ? "MISSING_CREDENTIALS" : "POLICY_DISABLED",
		candidate_count: null,
		selected: prior?.file_id === input.fileId ? prior : null,
	};
	let candidate: GoogleSourceCandidate | null = null;
	if (policy.enabled && input.key && input.secret) {
		state.attempted_at = input.now.toISOString();
		state.last_attempt_at = state.attempted_at;
		state.skip_reason = null;
		try {
			const candidates = await discoverSchoologyGoogleSources({
				sectionId: input.sectionId,
				credentials: { consumer_key: input.key, consumer_secret: input.secret },
				fetch_impl: input.fetch_impl,
			});
			state.candidate_count = candidates.length;
			const localNow = new Date(`${courseDate(input.now, policy.timezone)}T12:00:00Z`);
			candidate = selectRotatingGoogleSource(candidates, input.fileId, localNow);
			state.outcome = candidate ? "SELECTED" : "NO_CONFIDENT_CANDIDATE";
			if (candidate)
				state.selected = {
					file_id: candidate.fileId,
					source_type: candidate.sourceType,
					source_url: canonicalGoogleUrl(candidate.fileId, candidate.sourceType),
					title: candidate.title.slice(0, 300),
					path: candidate.path.slice(0, 1000),
					period: sourceDateRange(`${candidate.title} ${candidate.path}`, localNow),
				};
		} catch {
			state.outcome = "FAILED";
		}
	}
	state.currentness = currentness(state, input.now);
	return { candidate, state };
}
