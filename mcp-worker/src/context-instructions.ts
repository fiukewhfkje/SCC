import { COLLEGE_INHERITANCE } from "./semantic-contract.ts";

export const COMPLETION_NOTE_CLEANUP_INSTRUCTIONS =
	"On explicit user completion, inspect manual notes already in current planning context. The model owns semantic note cleanup: if a note purely says the SAME exact work still needs to be finished, mark that work DONE through the appropriate exact mutation and call the normal manual-note mutation with its exact source_ref and note: null in the same interaction. No additional confirmation is needed for this completion cleanup. Never clear a note containing additional still-useful unrelated information; preserve that information if rewriting only the obsolete clause is clearly supported. Whenever clearing or rewriting a manual note as completion cleanup, MUST explicitly tell the user which note was cleared or changed, after the mutation succeeds. Do not claim cleanup succeeded if the mutation failed. Backend note storage stays opaque: no NLP or fuzzy parsing. For example, finished Bio 7.3 supersedes a pure still-need-to-finish Bio 7.3 note, but not an unrelated reminder on the same row.";

const sections = [
	[
		"Authoritative planning semantics",
		"Planning is the authoritative normalized interface; detailed is forensic evidence (raw provider metadata, aliases, direct/inherited state and completion provenance) and must never silently override normalized planning. Diagnostics is separate operational health. Unscoped captures/imports are valid GENERAL work; never assign a course from capture time or a class schedule. assessment_kind and assessment_basis describe narrowly reviewed classification; resolution_basis explains normalized state authority. HISTORICAL_ASSESSMENT is an informational selection reason unless explicit user state requires action; HISTORICAL does not claim completion or attendance. PAST_DUE_PROVIDER_EVIDENCE can remain AMBIGUOUS and never means completed or handled. Raw Schoology completed=1 and empty completion_status are untrusted, including for future/reopened work; raw metadata is retained in detailed only. Provider selection_mode only explains evidence selection: PAST_DUE_PROVIDER_EVIDENCE is not resolved overdue authority. Respect completion_state, actionability and planning_status; HISTORICAL in-class assessments are not overdue homework. Generic past items remain ambiguous until the model interprets teacher evidence. Explicit NOT_DONE outranks stale submission evidence.",
	],
	[
		"Reading current work",
		"PRIMARY READ for normal current school/planning/homework questions. One get_context call is normally sufficient: answer homework questions directly from raw teacher rows. Do not call again or escalate to diagnostics or SQL unless required evidence is genuinely absent or the user is explicitly debugging SCC. For broad current work request today ±7 days. Default planning_evidence groups SCHOOL manual tasks, assignments, generic events, teacher rows and college work by course; GENERAL todos stay separate. ACTIVE manual work is authoritative regardless of source availability or similar imported titles.",
	],
	[
		"Completion and equivalence",
		"For what's left/what else/am I done/next: subtract explicit DONE/COMPLETED work and clear semantic repeats in completed_reference or other completed planning items. Silently exclude clear completed matches; never mention them merely to say they are done. User-confirmed completion outranks stale reminders. Never confidently resurrect completed work; genuinely uncertain equivalence is AMBIGUOUS. One completed action never hides a separate unfinished action. Persist newly recognized high-confidence equivalents with the separate equivalence-link mutation, even when unfinished, and immediately disclose every new link. Treat equivalent_to as another representation of the same assignment. Backend owns exact keys and explicitly confirmed links; natural-language interpretation is model-owned.",
	],
	[
		"Teacher evidence and coverage",
		"Read raw teacher text, useful cells, document context and manual_note as first-class evidence, even without formal assignments or homework labels. Events use date overlap, not homework classifiers. Missing required or stale configured sources means incomplete coverage, not no work; optional absent Stats teacher documents do not fail coverage. Current source authority outranks history. College NEAREST_UPCOMING is explicit; preserve selected source precedence and conflicts.",
	],
	[
		"Exact identities and forensic access",
		"Copy stable item_key/source_ref/task_id/work_id exactly; use source_task with the exact individual raw fragment only when no key exists. completed_reference selects exact relevant identities plus DONE facts marked within 30 days before the window through its end. view=detailed/include_history retrieves caches, ledger and provenance; read-only SQL retrieves full stored snapshots.",
	],
	[
		"Teacher scheduling",
		"Teacher scheduling: A row dated X describes activity associated with that class day, not an automatic homework due date. Homework first appears on 9/15 -> therefore due 9/15 night is INVALID. Before assigning urgency or an effective planning deadline, interpret surrounding chronological teacher rows returned by get_context. Repeated or differently worded work may be one ongoing assignment: continued, extended, reviewed, discussed, checked or used later, disappearing and reappearing, or later given an explicit deadline. Perform this semantic interpretation yourself; do not rely on backend phrase parsing or fuzzy matching. If nearby rows materially affect interpretation or apparently equivalent work spans days, no user-confirmed scheduling note settles it, and a likely ready-by point is inferred but not explicit, proactively propose it and ask the user to confirm; do not silently invent a deadline or stop at ambiguity. Model notices pattern -> reasons -> asks -> user explicitly confirms -> only then use the manual-note mutation. No confirmation means no persistent scheduling mutation. Planning authority, highest first: USER-CONFIRMED MANUAL NOTE > every provider/LMS due date > explicit teacher-source scheduling evidence > imported course-plan evidence > model inference > raw row/date appearance. Once confirmed, simply plan using that date: do not re-ask, re-litigate surrounding rows, repeatedly explain inference, surface weaker conflicting dates, or replace the note because another source disagrees. Revisit only on explicit user change/removal or a specific provenance/conflict question. User-confirmed needed for class / in class / by class on day X means the night before X for personal planning unless the user specifies otherwise: Thursday class -> Wednesday night. This is a planning convention, not a teacher timestamp; never fabricate 11:59 PM or another clock time, and preserve any exact time supplied by the user. Clearing the note resumes ordinary source reasoning.",
	],
];

export function contextInstructions(surface: "interactive" | "agent") {
	const paragraphs = sections.map(([title, body]) => `${title}\n${body}`);
	paragraphs.splice(1, 0, COLLEGE_INHERITANCE);
	paragraphs.push(`Stale-note behavior\n${COMPLETION_NOTE_CLEANUP_INSTRUCTIONS}`);
	paragraphs.push(
		surface === "interactive"
			? "Permission boundaries\nInteractive MCP supports exact user-authorized completion, task, note and equivalence mutations. Use the canonical work-status mutation for work_id, the source/legacy completion mutation for other exact identities, and the manual-note mutation for stale teacher reminders. acknowledge_today_assessment is intentionally Agent-only; interactive completion uses the ordinary exact writes."
			: "Permission boundaries\nAgent/Muse shares planning and detailed semantics but has only the signed acknowledge_today_assessment ACKNOWLEDGE/UNDO write. All guidance above about note cleanup, scheduling persistence or equivalence mutations applies only to interactive-capable consumers: on this surface report the needed edit, never attempt those writes. SQL is unavailable, including history_access.full_snapshots_tool. Detailed reads are supported for daily QA; use diagnostics for operational health. Never change the scheduled task from this contract.",
	);
	return paragraphs.join("\n\n");
}
