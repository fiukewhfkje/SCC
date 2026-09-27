/** Reviewed source configuration, not title classification. See the dated audit.
 * A category ID only has meaning in its exact section and reviewed school term.
 * Unknown/new categories and expired policies remain model-owned evidence.
 */
export const assessmentSourcePolicies = [
	{
		section_id: "1000000003",
		category_id: "40000001",
		valid_from: "2026-08-19",
		valid_to: "2026-12-31",
		reviewed_at: "2026-09-27",
		evidence: "Calc teacher schedules 8/31, 9/10, 9/24 and live grade items/category",
		confidence: "HIGH",
	},
	{
		section_id: "1000000005",
		category_id: "40000002",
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
export function assessmentLifecycle(item: Row, section: string, today: string, date: string): Row {
	if (!inClassAssessmentPolicy(item, section, date)) return item;
	const blocked =
		item.manual_completion_state === "NOT_DONE" ||
		item.action_required === true ||
		item.makeup_required === true ||
		item.postponed === true ||
		Boolean(item.manual_note);
	const historical = date < today && !blocked && item.completion_state !== "DONE";
	return {
		...item,
		assessment_kind: "IN_CLASS",
		assessment_basis: "REVIEWED_PROVIDER_CATEGORY",
		assessment_date: date,
		...(historical
			? {
					actionability: "INFORMATIONAL",
					resolution_basis: "PAST_IN_CLASS_ASSESSMENT",
					planning_status: "HISTORICAL",
				}
			: {
					planning_status:
						item.completion_state === "DONE"
							? "COMPLETED"
							: blocked
								? "ACTION_REQUIRED"
								: date === today
									? "TODAY"
									: "UPCOMING",
				}),
	};
}
