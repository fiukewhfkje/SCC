import { STATS_SECTION_ID } from "./instance-ids.ts";

type Row = Record<string, unknown>;
export type CourseSourcePolicy = {
	schoology: "REQUIRED";
	teacher_document: "REQUIRED" | "OPTIONAL";
	discovery: "ENABLED" | "DISABLED";
};
// Deployment configuration keyed by stable Schoology section identity. Course metadata
// may override the document expectation without changing collection or discovery.
export const COURSE_SOURCE_POLICIES: Readonly<Record<string, CourseSourcePolicy>> = {
	[STATS_SECTION_ID]: { schoology: "REQUIRED", teacher_document: "OPTIONAL", discovery: "ENABLED" },
};
export function courseSourcePolicy(sectionId: string, metadata: Row = {}): CourseSourcePolicy {
	const configured = metadata.source_policy as Row | undefined;
	const fallback = COURSE_SOURCE_POLICIES[sectionId]?.teacher_document ?? "REQUIRED";
	return {
		schoology: "REQUIRED",
		teacher_document:
			configured?.teacher_document === "OPTIONAL"
				? "OPTIONAL"
				: configured?.teacher_document === "REQUIRED"
					? "REQUIRED"
					: fallback,
		discovery:
			configured?.discovery === "DISABLED" || configured?.discovery === "ENABLED"
				? configured.discovery
				: (COURSE_SOURCE_POLICIES[sectionId]?.discovery ?? "ENABLED"),
	};
}
export function planningSourceState(health: Row | undefined, now: Date): string {
	if (!health) return "NOT_CONFIGURED";
	const status = String(health.status || "UNKNOWN").toUpperCase();
	const ttl = Number(health.ttl_seconds);
	const last = Date.parse(String(health.last_success_at || ""));
	if (["HEALTHY", "FRESH", "OK", "UNCHANGED"].includes(status))
		return ttl > 0 && (!Number.isFinite(last) || now.getTime() - last > ttl * 1000)
			? "STALE"
			: "HEALTHY";
	return status === "NO_SOURCE" ? "NOT_CONFIGURED" : status;
}

export function courseCoverage(
	course: { section_id: string; course_name: string; source_policy: CourseSourcePolicy },
	teacher: Row | undefined,
	schoology: Row | undefined,
	now: Date,
) {
	const teacherState = planningSourceState(teacher, now);
	const schoologyState = planningSourceState(schoology, now);
	const teacherSatisfied =
		teacherState === "HEALTHY" ||
		(course.source_policy.teacher_document === "OPTIONAL" && teacherState === "NOT_CONFIGURED");
	return {
		...course,
		coverage_state:
			teacherSatisfied && schoologyState === "HEALTHY" ? "COMPLETE" : "INCOMPLETE",
		schoology: { expectation: "REQUIRED", status: schoologyState },
		teacher_source: {
			expectation: course.source_policy.teacher_document,
			status: teacherState,
		},
		discovery: course.source_policy.discovery,
	};
}
