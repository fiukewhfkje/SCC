import { z } from "zod";

// One vocabulary for both transports and every supported planning/detailed branch.
export const completionState = z
	.enum(["DONE", "NOT_DONE", "UNKNOWN"])
	.describe(
		"Normalized completion authority. DONE excludes clear matches from actionable answers; Required actionable work defaults to NOT_DONE absent positive trusted completion. UNKNOWN is reserved for informational or genuinely unresolved semantics. Preserve independent unfinished actions.",
	);
export const actionability = z
	.enum(["ACTIONABLE", "COMPLETED", "INFORMATIONAL", "AMBIGUOUS"])
	.describe(
		"What to do: ACTIONABLE requires work; COMPLETED excludes completed work; INFORMATIONAL supplies context; AMBIGUOUS requires evidence interpretation, never silent dismissal.",
	);
export const planningStatus = z
	.enum([
		"ACTION_REQUIRED",
		"COMPLETED",
		"AMBIGUOUS",
		"INFORMATIONAL",
		"TODAY",
		"UPCOMING",
		"HISTORICAL",
	])
	.describe(
		"Normalized lifecycle independent of selection_mode. TODAY/UPCOMING are reviewed assessment timing; HISTORICAL is informational and does not assert attendance or completion.",
	);
export const selectionMode = z
	.enum([
		"REQUESTED_RANGE",
		"RECENTLY_OVERDUE",
		"UNDATED_ACTIVE",
		"UNKNOWN_DATE",
		"COLLECTOR_CACHE",
		"PAST_DUE_PROVIDER_EVIDENCE",
		"HISTORICAL_ASSESSMENT",
		"NEAREST_UPCOMING",
		"ASSESSMENT_WINDOW",
		"UNRESOLVED_CONFLICT",
		"OVERDUE_OR_UNDATED",
	])
	.describe(
		"WHY selected, never WHAT to do. Range/cache/unknown-date modes describe retrieval; overdue modes retain evidence, NEAREST_UPCOMING is fallback, ASSESSMENT_WINDOW is assessment lookahead, UNRESOLVED_CONFLICT retains conflicts. PAST_DUE_PROVIDER_EVIDENCE does not establish ambiguity; HISTORICAL_ASSESSMENT does not imply completion. Use actionability/planning_status.",
	);
export const assessmentKind = z
	.literal("IN_CLASS")
	.describe(
		"Confirmed in-class classification. User NOT_ASSESSMENT overrides provider evidence.",
	);
export const assessmentBasis = z
	.enum(["REVIEWED_PROVIDER_CATEGORY", "USER_CLASSIFICATION", "TRUSTED_COURSE_PLAN"])
	.describe(
		"Exact section/category and reviewed term policy; never title keyword or fuzzy matching.",
	);
export const resolutionBasis = z
	.enum([
		"MANUAL_DONE",
		"MANUAL_STATE",
		"MANUAL_TASK_STATE",
		"PROVIDER_SUBMISSION",
		"SOURCE_EVIDENCE",
		"HISTORICAL_EVIDENCE",
		"PAST_IN_CLASS_ASSESSMENT",
		"ASSESSMENT_LIFECYCLE",
		"UNRESOLVED_ASSESSMENT_CLASSIFICATION",
		"PRE_CUTOVER_HISTORY",
	])
	.describe(
		"Authority used to resolve normalized state: exact user completion, canonical work state, manual task state, trusted submission evidence, current/historical source evidence, or reviewed past assessment policy. Raw provider completed/completion_status is never completion authority.",
	);
export const providerType = z
	.string()
	.describe(
		"Raw Schoology grade-item type. Examples include assignment (native assignment), grade_column (gradebook item), external_tool (external-tool activity), and discussion. Schoology may supply other values. Use normalized fields for actionability, submission, and assessment status.",
	);
export const normalizedFields = {
	completion_state: completionState.optional(),
	actionability: actionability.optional(),
	planning_status: planningStatus.optional(),
	resolution_basis: resolutionBasis.optional(),
	selection_mode: selectionMode.optional(),
	assessment_kind: assessmentKind.optional(),
	assessment_basis: assessmentBasis.optional(),
};
export const normalizedRecord = z.object(normalizedFields).passthrough();
export const COLLEGE_INHERITANCE =
	"Factoring/default inheritance: factored-college-v1 is lossless. For each college_work item, first shallow-merge its course college_work_defaults, then its own properties (effective = {...defaults, ...item}). Only absent own properties inherit; explicit null overrides a default. Apply this BEFORE any generic omission convention or interpreting normalized state: omitted inline does NOT mean null/UNKNOWN. No defaults cross course boundaries. work_id stays literal. Evidence tables/templates expand as specified on their schema fields; expandPlanningPayload is the reference implementation.";
