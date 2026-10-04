/** Provisional questions are not classification or completion authority. */
type Row = Record<string, unknown>;
export const classificationValues = ["ASSESSMENT", "NOT_ASSESSMENT", "UNCLASSIFIED"] as const;
export function assessmentClock(now = new Date()) {
	const parts = Object.fromEntries(
		new Intl.DateTimeFormat("en-US", {
			timeZone: "America/New_York",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			hourCycle: "h23",
		})
			.formatToParts(now)
			.map((p) => [p.type, p.value]),
	);
	return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}
export function suggestsAssessment(title: unknown) {
	return (
		typeof title === "string" &&
		/\b(quiz|test|exam|midterm|final)\b/i.test(title) &&
		!/\b(practice|review|guide|make[ -]?up|re[ -]?test|corrections?|reflection|online|take[ -]?home|readiness|system check|certificate|respondus|final (?:draft|paper|project|essay))\b/i.test(
			title,
		)
	);
}
export function provisionalAssessment(
	item: Row,
	date: string,
	today: string,
	now: Date,
	prompted = false,
): Row {
	if (
		!item.work_id ||
		!date ||
		item.assessment_kind ||
		item.assessment_classification === "NOT_ASSESSMENT" ||
		item.completion_state === "DONE" ||
		item.manual_completion_state === "NOT_DONE" ||
		item.requirement === "OPTIONAL" ||
		(!prompted && !suggestsAssessment(item.title))
	)
		return item;
	const clock = assessmentClock(now);
	const expired = date < today || (date === today && clock.day === today && clock.hour >= 15);
	return {
		...item,
		completion_state: "UNKNOWN",
		actionability: "INFORMATIONAL",
		planning_status: "INFORMATIONAL",
		resolution_basis: "UNRESOLVED_ASSESSMENT_CLASSIFICATION",
		assessment_candidate: {
			date,
			state: expired
				? "UNRESOLVED"
				: date === today
					? "AWAITING_CLASSIFICATION"
					: "UPCOMING_CANDIDATE",
			prompt_eligible: date === today && !expired && !prompted,
			prompted,
			expires_at_local: `${date}T15:00:00`,
			timezone: "America/New_York",
			priority: expired ? "LOW" : "NORMAL",
		},
	};
}
