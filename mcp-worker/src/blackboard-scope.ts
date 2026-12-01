import { mechanicalWorkTitleKey } from "./work-identity.ts";
type Row = Record<string, unknown>;
const text = (v: unknown) => String(v ?? "");
const normalized = (v: unknown) =>
	text(v)
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^a-z0-9]/g, "");
const json = (v: unknown): Row => {
	try {
		const parsed = typeof v === "string" ? JSON.parse(v) : v;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as Row)
			: {};
	} catch {
		return {};
	}
};
const active = (row: Row) => row.active === 1 || row.active === true || row.active === "1";
const day = (v: unknown) => Date.parse(text(v).slice(0, 10));

export type BlackboardScope = "VERIFIED" | "OTHER_COURSE" | "UNVERIFIED";
/** Compile independent identities once per course/feed, not once per event or evidence row. */
export function createBlackboardScopeResolver(
	course: Row,
	trustedWorks: Row[],
	knownUids: Set<string> = new Set(),
) {
	const metadata = json(course.metadata_json);
	const identities = new Set(
		[course.course_id, course.course_code, course.course_name, metadata.lms_course_id]
			.map(normalized)
			.filter(Boolean),
	);
	const datesByTitle = new Map<string, number[]>();
	for (const work of trustedWorks) {
		const key = mechanicalWorkTitleKey(work.title),
			date = day(work.due_at);
		if (key && Number.isFinite(date)) {
			const dates = datesByTitle.get(key) ?? [];
			dates.push(date);
			datesByTitle.set(key, dates);
		}
	}
	return (observation: Row): BlackboardScope => {
		const hints = Array.isArray(observation.course_hints)
			? observation.course_hints.map(text)
			: [];
		const explicit = hints.filter((h) => /^(?:X-.*COURSE|URL_COURSE_ID)/.test(h));
		if (explicit.length)
			return explicit.every((h) => identities.has(normalized(h.slice(h.indexOf("=") + 1))))
				? "VERIFIED"
				: "OTHER_COURSE";
		if (knownUids.has(text(observation.uid))) return "VERIFIED";
		const date = day(observation.due_at),
			dates = datesByTitle.get(mechanicalWorkTitleKey(observation.title)) ?? [];
		return dates.filter((d) => Math.abs(d - date) <= 7 * 86400000).length === 1
			? "VERIFIED"
			: "UNVERIFIED";
	};
}

/** Account feeds are not course authority. Only independent course evidence may bootstrap membership. */
export function blackboardScope(
	course: Row,
	observation: Row,
	trustedWorks: Row[],
	knownUids: Set<string> = new Set(),
): BlackboardScope {
	return createBlackboardScopeResolver(course, trustedWorks, knownUids)(observation);
}

export function trustedBlackboardWorks(works: Row[], evidence: Row[], sources: Row[]): Row[] {
	const independent = new Set(
		sources
			.filter(
				(s) => s.source_type !== "BLACKBOARD_ICS" && (s.active === undefined || active(s)),
			)
			.map((s) => text(s.source_id)),
	);
	const ids = new Set(
		evidence
			.filter((e) => active(e) && independent.has(text(e.source_id)))
			.map((e) => text(e.work_id)),
	);
	return works.filter((w) => ids.has(text(w.work_id)) && w.canonical_status !== "ARCHIVED");
}

/** Preserve pre-collector, independently linked UID membership; never bootstrap from
 * evidence created by the over-broad generic collector itself. */
export function trustedBlackboardUids(
	trustedWorks: Row[],
	evidence: Row[],
	sourceId: string,
): Set<string> {
	const ids = new Set(trustedWorks.map((w) => text(w.work_id)));
	return new Set(
		evidence
			.filter(
				(e) =>
					e.source_id === sourceId &&
					ids.has(text(e.work_id)) &&
					!text(e.evidence_id).startsWith("evidence:collector:") &&
					!text(e.source_item_id).startsWith("blackboard:"),
			)
			.map((e) => text(e.source_item_id))
			.filter(Boolean),
	);
}

export function blackboardWorkScope(
	course: Row,
	work: Row,
	evidence: Row[],
	sources: Row[],
	trustedWorks: Row[],
	resolve?: (observation: Row, sourceId: string) => BlackboardScope,
) {
	const bb = new Set(
		sources.filter((s) => s.source_type === "BLACKBOARD_ICS").map((s) => text(s.source_id)),
	);

	if (
		!bb.has(text(work.primary_source_id)) ||
		trustedWorks.some((w) => w.work_id === work.work_id)
	)
		return "VERIFIED";
	const activeFeeds = new Set(
		sources
			.filter((source) => active(source) && bb.has(text(source.source_id)))
			.map((source) => text(source.source_id)),
	);
	const claims = evidence.filter(
		(e) => e.work_id === work.work_id && active(e) && activeFeeds.has(text(e.source_id)),
	);
	return claims.some((e) => {
		const observation = {
			title: e.observed_title,
			due_at: e.observed_due_at,
			course_hints: json(e.source_anchor).course_hints,
			uid: text(e.source_item_id).replace(`blackboard:${text(e.source_id)}:`, ""),
		};
		return (
			(resolve
				? resolve(observation, text(e.source_id))
				: blackboardScope(
						course,
						observation,
						trustedWorks,
						trustedBlackboardUids(trustedWorks, evidence, text(e.source_id)),
					)) === "VERIFIED"
		);
	})
		? "VERIFIED"
		: "UNVERIFIED";
}
