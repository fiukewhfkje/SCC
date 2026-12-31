import {
	BIO_ASSESSMENT_CATEGORY_ID,
	BIO_SECTION_ID,
	CALC_ASSESSMENT_CATEGORY_ID,
	CALC_SECTION_ID,
} from "./instance-ids.ts";

/** Reviewed source configuration, not title classification. See the dated audit.
 * A category ID only has meaning in its exact section and reviewed school term.
 * Unknown/new categories and expired policies remain model-owned evidence.
 */
export const assessmentSourcePolicies = [
	{
		section_id: CALC_SECTION_ID,
		category_id: CALC_ASSESSMENT_CATEGORY_ID,
		valid_from: "2026-08-19",
		valid_to: "2026-12-31",
		reviewed_at: "2026-09-27",
		evidence: "Calc teacher schedules 8/31, 9/10, 9/24 and live grade items/category",
		confidence: "HIGH",
	},
	{
		section_id: BIO_SECTION_ID,
		category_id: BIO_ASSESSMENT_CATEGORY_ID,
		valid_from: "2026-08-19",
		valid_to: "2026-12-31",
		reviewed_at: "2026-09-27",
		evidence: "Biology teacher schedules 9/9, 9/10, 9/18, 9/25 and live grade items/category",
		confidence: "HIGH",
	},
] as const;
type Row = Record<string, unknown>;
export function inClassAssessmentPolicy(item: Row, section: string, date: string) {
	const metadata = (item.provider_metadata ?? item) as Row;
	return assessmentSourcePolicies.find(
		(p) =>
			p.section_id === section &&
			p.category_id === String(metadata.grading_category ?? item.grading_category) &&
			date >= p.valid_from &&
			date <= p.valid_to,
	);
}
export function trustedCourseAssessment(item: Row) {
	return (
		Boolean(item.assessment_date) &&
		["QUIZ", "TEST", "MIDTERM", "EXAM", "FINAL_EXAM"].includes(String(item.work_type))
	);
}
export function assessmentLifecycle(item: Row, section: string, today: string, date: string): Row {
	const classification = item.assessment_classification ?? "UNCLASSIFIED";
	// Lifecycle/candidate fields are projections, never stored classification authority.
	const {
		assessment_candidate: _candidate,
		assessment_kind: _kind,
		assessment_basis: _basis,
		...base
	} = item;
	if (classification === "NOT_ASSESSMENT") return base;
	const user = classification === "ASSESSMENT";
	const trusted =
		user ||
		Boolean(item.trusted_assessment) ||
		Boolean(inClassAssessmentPolicy(item, section, date));
	if (!trusted || !date) return item;
	const blocked =
		item.manual_completion_state === "NOT_DONE" ||
		item.action_required === true ||
		item.makeup_required === true ||
		item.postponed === true;
	const completed = item.completion_state === "DONE";
	return {
		...base,
		assessment_kind: "IN_CLASS",
		assessment_basis: user
			? "USER_CLASSIFICATION"
			: item.trusted_assessment
				? "TRUSTED_COURSE_PLAN"
				: "REVIEWED_PROVIDER_CATEGORY",
		assessment_date: date,
		completion_state: completed ? "DONE" : blocked ? "NOT_DONE" : "UNKNOWN",
		actionability: completed ? "COMPLETED" : blocked ? "ACTIONABLE" : "INFORMATIONAL",
		planning_status: completed
			? "COMPLETED"
			: blocked
				? "ACTION_REQUIRED"
				: date < today
					? "HISTORICAL"
					: date === today
						? "TODAY"
						: "UPCOMING",
		resolution_basis: completed
			? item.resolution_basis
			: blocked
				? item.resolution_basis
				: date < today
					? "PAST_IN_CLASS_ASSESSMENT"
					: "ASSESSMENT_LIFECYCLE",
	};
}
