import { planningDocumentExcerpts } from "./document-excerpts.ts";
import { fastPlanningContext } from "./fast-context.ts";
import { compactPlanningPayload } from "./planning-payload.ts";
import { planningCalendarDate } from "./planning-context.ts";
type Row = Record<string, unknown>;
const row = (v: unknown): Row =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(row) : []);
const text = (v: unknown) => String(v ?? "");
const minusDays = (date: string, days: number) =>
	new Date(Date.parse(`${date}T12:00:00Z`) - days * 86400000).toISOString().slice(0, 10);

/** Presentation relevance only. Never writes completion or changes canonical authority. */
export function selectPlanningInput(input: Row): { input: Row; summary: Row } {
	const target = row(input.target),
		range = row(target.requested_range);
	const from = text(range.from),
		to = text(range.to),
		today = text(target.today);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to))
		return { input, summary: {} };
	const teacherFrom = minusDays(from, 7),
		overdueFrom = minusDays(from, 30);
	const inRange = (date: string) => date >= from && date <= to;
	const counts = { teacher_rows: 0, imported_work: 0, events: 0, unverified_blackboard_work: 0 };
	const relevant = (work: Row, event = false) => {
		const due =
			planningCalendarDate(work.due_at ?? work.due_date ?? work.start) ??
			text(work.assessment_date);
		const state = row(work.manual_state);
		if (
			!event &&
			(state.status === "NOT_DONE" ||
				work.manual_completion_state === "NOT_DONE" ||
				work.manual_note)
		)
			return true;
		if (!due) return true;
		if (inRange(due)) return true;
		if (event) {
			const end = planningCalendarDate(work.end_at ?? work.end);
			return Boolean(end && due <= to && end >= from); // Preserve date overlap, not overdue events.
		}
		if (
			work.selection_mode === "NEAREST_UPCOMING" ||
			work.selection_mode === "ASSESSMENT_WINDOW"
		)
			return true;
		if (work.completion_state === "DONE") return false;
		const late = planningCalendarDate(work.late_until);
		return due < from && (due >= overdueFrom || Boolean(late && late >= today));
	};
	const unfinishedInScope = (work: Row) =>
		work.actionability === "ACTIONABLE" &&
		(!planningCalendarDate(work.due_at ?? work.due_date) ||
			planningCalendarDate(work.due_at ?? work.due_date)! <= to);
	const teacher = [...rows(input.source_context), ...rows(input.historical_source_context)];
	const latest = new Map<string, Row>();
	// If a course has no nearby teacher row, keep its latest available anchor as
	// last-known evidence. An old anchor alone must never imply no homework.
	const lastAnchor = new Map<string, string>();
	const teacherCourse = (r: Row) => text(r.section_id || r.course_name || r.source_id);
	for (const item of teacher) {
		const date = text(item.anchor_date ?? item.context_date);
		if (date && date <= to && date > (lastAnchor.get(teacherCourse(item)) ?? ""))
			lastAnchor.set(teacherCourse(item), date);
	}
	for (const item of teacher) {
		const date = text(item.anchor_date ?? item.context_date);
		const reopened = rows(item.planning_tasks).some(
			(task) => task.completion_state === "NOT_DONE",
		);
		if (
			date &&
			(date < teacherFrom || date > to) &&
			!item.manual_note &&
			!reopened &&
			date !== lastAnchor.get(teacherCourse(item))
		)
			continue;
		const key = JSON.stringify([item.source_id, item.source_ref, date]);
		const prior = latest.get(key);
		const rank = (r: Row) =>
			`${r.source_authority === "CURRENT" ? "1" : "0"}:${text(r.row_observed_at)}:${text(r.superseded_at)}`;
		if (!prior || rank(item) >= rank(prior)) latest.set(key, item);
	}
	counts.teacher_rows = teacher.length - latest.size;
	const evidence = row(input.planning_evidence);
	const filtered = (value: unknown, event = false) =>
		rows(value).filter((work) => {
			const keep = relevant(work, event);
			if (!keep) counts[event ? "events" : "imported_work"]++;
			return keep;
		});
	const schoolById = new Map(rows(input.school_work).map((w) => [text(w.work_id), w]));
	const college = row(input.college);
	const collegeWork = rows(college.work_items).filter((work) => {
		if (work.blackboard_scope === "UNVERIFIED" || work.blackboard_scope === "OTHER_COURSE") {
			counts.unverified_blackboard_work++;
			return false;
		}
		if (relevant(work, work.work_type === "EVENT")) return true;
		counts.imported_work++;
		return false;
	});
	return {
		input: {
			...input,
			source_document_context: rows(input.source_document_context)
				.map((doc) => (doc.excerpt ? doc : planningDocumentExcerpts(doc, teacherFrom, to)))
				.filter((doc) => doc.text),
			source_context: [...latest.values()].filter((r) => r.source_authority !== "HISTORICAL"),
			historical_source_context: [...latest.values()].filter(
				(r) => r.source_authority === "HISTORICAL",
			),
			college: { ...college, work_items: collegeWork },
			planning_evidence: {
				...evidence,
				// Current provider-cache assignments remain evidence even with an old due date.
				schoology_assignments: rows(evidence.schoology_assignments).filter(
					(work) => unfinishedInScope(work) || relevant(work),
				),
				schoology_events: filtered(evidence.schoology_events, true),
				school_work: rows(evidence.school_work).filter((work) => {
					const canonical = schoolById.get(text(work.work_id)) ?? {};
					// Canonical unfinished school work survives cache rotation and age.
					const keep =
						unfinishedInScope({ ...canonical, ...work }) ||
						relevant({ ...canonical, ...work }, canonical.work_type === "EVENT");
					if (!keep) counts.imported_work++;
					return keep;
				}),
				completed_college_work: rows(evidence.completed_college_work).filter(
					(w) => w.blackboard_scope !== "UNVERIFIED",
				),
			},
		},
		summary: {
			teacher_anchor_from: teacherFrom,
			imported_overdue_from: overdueFrom,
			omitted: counts,
			...(rows(college.unverified_account_events).length
				? { unverified_account_events: college.unverified_account_events }
				: {}),
			policy: "Nearby teacher anchors use latest revisions, with latest available anchor fallback and explicit reopen/manual-note retention. College overdue work uses 30 days before from, extended by an open late window or explicit manual authority. Post-cutover required unfinished work survives cache rotation; pre-cutover provider-only work is historical unless explicitly reopened. Full documents are detailed-only; planning includes bounded literal excerpts and review warnings for unindexed text. Past events are not overdue assignments. Unverified Blackboard course membership is excluded. Omission is not completion; detailed/history retains stored evidence.",
		},
	};
}

export function buildPlanningResponse(input: Row): Row {
	const selection = selectPlanningInput(input);
	const output = compactPlanningPayload(fastPlanningContext(selection.input));
	if (rows(row(selection.input.college).unverified_account_events).length) {
		output.coverage_state = "INCOMPLETE";
		output.coverage_warnings = [
			...rows(output.coverage_warnings),
			{
				warning_code: "BLACKBOARD_COURSE_SCOPE_UNVERIFIED",
				message:
					"Nearby account calendar events have unverified course membership. Their raw evidence is in planning_selection.unverified_account_events; do not attribute them to Psychology or conclude all work is complete from their exclusion.",
			},
		];
	}
	return {
		...output,
		planning_selection: selection.summary,
		assessment_questions: rows(input.assessment_questions)
			.filter(
				(question) =>
					question.state === "UNRESOLVED" ||
					(text(question.date) >= text(row(row(input.target).requested_range).from) &&
						text(question.date) <= text(row(row(input.target).requested_range).to)),
			)
			.sort(
				(a, b) =>
					Number(Boolean(b.prompt_eligible)) - Number(Boolean(a.prompt_eligible)) ||
					text(b.date).localeCompare(text(a.date)),
			)
			.filter(
				(question, index, all) =>
					question.state !== "UNRESOLVED" ||
					all.slice(0, index).filter((row) => row.state === "UNRESOLVED").length < 2,
			),
		assessment_question_policy: {
			max_questions_per_interaction: 2,
			answer_planning_first: true,
			claim_morning_prompt_tool: "claim_assessment_prompt",
			resolution_tool: "set_assessment_classification",
		},
		forensic_access: {
			tool: "get_context",
			arguments: { view: "detailed" },
			sql_tool: "query_database_readonly",
		},
		...(rows(selection.input.source_document_context).some((doc) => doc.review_required)
			? { document_review_required: true }
			: {}),
	};
}
