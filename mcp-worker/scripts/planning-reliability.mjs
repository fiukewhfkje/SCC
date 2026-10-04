// Read-only contract audit. Replay detects transport/projection changes; independent
// omission rules and raw-evidence obligations prevent replay from blessing data loss.
import { isDeepStrictEqual } from "node:util";
import { buildPlanningResponse, selectPlanningInput } from "../src/planning-selection.ts";
import { fastPlanningContext } from "../src/fast-context.ts";
import { compactPlanningPayload, expandPlanningPayload } from "../src/planning-payload.ts";
import { planningCalendarDate } from "../src/planning-context.ts";
import { normalizedGoogleText } from "../src/collectors/google-structure.ts";

const rows = (v) => v ?? [];
const teacherRows = (input) => [
	...rows(input.source_context),
	...rows(input.historical_source_context),
];
const reconstruct = (row) =>
	row.text ??
	(row.columns ? Object.values(row.columns) : rows(row.structure?.cells).map((c) => c.text ?? ""))
		.map(normalizedGoogleText)
		.filter(Boolean)
		.join(" | ");
const sameText = (a, b) => normalizedGoogleText(reconstruct(a)) === normalizedGoogleText(b.text);
const sameTeacher = (a, b) =>
	a.source_ref === b.source_ref &&
	a.source_id === b.source_id &&
	a.anchor_date === b.anchor_date &&
	a.source_authority === b.source_authority &&
	sameText(a, b) &&
	(!b.manual_note || a.manual_note === b.manual_note);
const minusDays = (date, n) =>
	new Date(Date.parse(`${date}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const teacherCourse = (r) => r.section_id || r.course_name || r.source_id;

// These are bounded reasons, not a blanket missing-row exemption. An omitted
// manual/reopened/latest anchor or eligible college action has no allowed reason.
function teacherOmission(item, detail, projectedRows) {
	const { from, to } = detail.target.requested_range;
	const date = item.anchor_date ?? item.context_date;
	const all = teacherRows(detail);
	const latest = all
		.filter((r) => teacherCourse(r) === teacherCourse(item))
		.map((r) => r.anchor_date ?? r.context_date)
		.filter((d) => d && d <= to)
		.sort()
		.at(-1);
	if (
		date &&
		(date < minusDays(from, 7) || date > to) &&
		date !== latest &&
		!item.manual_note &&
		!rows(item.planning_tasks).some((t) => t.completion_state === "NOT_DONE")
	)
		return "teacher_outside_anchor_window";
	const rank = (r) =>
		`${r.source_authority === "CURRENT" ? "1" : "0"}:${r.row_observed_at ?? ""}:${r.superseded_at ?? ""}`;
	if (
		all.some(
			(r, index) =>
				r !== item &&
				r.source_id === item.source_id &&
				r.source_ref === item.source_ref &&
				(r.anchor_date ?? r.context_date) === date &&
				(rank(r) > rank(item) || (rank(r) === rank(item) && index > all.indexOf(item))) &&
				projectedRows.some((p) => sameTeacher(p, r)),
		)
	)
		return "teacher_superseded_revision";
	return null;
}
function collegeOmission(work, detail) {
	if (["UNVERIFIED", "OTHER_COURSE"].includes(work.blackboard_scope))
		return "college_unverified_membership";
	const { from, to } = detail.target.requested_range;
	const due =
		planningCalendarDate(work.due_at ?? work.due_date ?? work.start) ?? work.assessment_date;
	if (!due || (due >= from && due <= to)) return null;
	if (work.work_type === "EVENT") {
		const end = planningCalendarDate(work.end_at ?? work.end);
		return end && due <= to && end >= from ? null : "college_event_outside_range";
	}
	if (
		work.manual_state?.status === "NOT_DONE" ||
		work.manual_completion_state === "NOT_DONE" ||
		work.manual_note ||
		["NEAREST_UPCOMING", "ASSESSMENT_WINDOW"].includes(work.selection_mode)
	)
		return null;
	const late = planningCalendarDate(work.late_until);
	if (due < from && (due >= minusDays(from, 30) || (late && late >= detail.target.today)))
		return null;
	return due > to ? "college_future_outside_selection" : "college_outside_overdue_window";
}

export function auditPlanningReliability(detail, encoded) {
	const compact = expandPlanningPayload(encoded);
	// Timing is observation metadata, not a planning fact. v4 bounds college
	// instructions before the DO transport; replay that documented boundary from
	// detailed evidence, while retaining exact text and truncation checks.
	delete compact.timing_ms;
	const replay = structuredClone(detail);
	if (encoded.planning_contract_version === "4.0")
		for (const work of rows(replay.college?.work_items))
			for (const evidence of rows(work.source_evidence)) {
				let instruction = String(evidence.source_text ?? "");
				if (instruction.trim().startsWith("{")) {
					let parsed = {};
					try {
						parsed = JSON.parse(instruction);
					} catch {
						/* Invalid structured evidence has no extracted instructions. */
					}
					const facts = parsed.provider_facts ?? parsed;
					instruction = ["description", "instructions", "notes"]
						.map((key) => String(facts[key] ?? ""))
						.filter(Boolean)
						.join("\n");
				}
				if (instruction) evidence.source_text = instruction.slice(0, 2000);
				else delete evidence.source_text;
				evidence.source_text_excerpt = true;
				if (instruction.length > 2000) evidence.source_text_truncated = true;
			}
	const selected = selectPlanningInput(replay).input;
	const expected = expandPlanningPayload(buildPlanningResponse(replay));
	delete expected.timing_ms;
	const reference = fastPlanningContext(selected);
	const failures = [];
	const selectedMatch = isDeepStrictEqual(compact, expected);
	if (!selectedMatch) failures.push("selected_projection_fact_mismatch");
	if (!isDeepStrictEqual(expandPlanningPayload(compactPlanningPayload(reference)), reference))
		failures.push("payload_roundtrip_fact_mismatch");
	const courses = rows(compact.planning_evidence?.courses);
	const items = [
		...rows(compact.planning_evidence?.general_todos),
		...courses.flatMap((c) =>
			["manual_tasks", "assignments", "events", "school_work", "college_work"].flatMap(
				(key) => rows(c[key]),
			),
		),
	];
	const ids = new Set(items.map((i) => i.task_id ?? i.work_id ?? i.item_key));
	const projectedRows = courses.flatMap((c) =>
		rows(c.teacher_sources).flatMap((s) =>
			rows(s.rows).map((r) => ({ ...r, source_id: s.source_id })),
		),
	);
	const documents = courses.flatMap((c) =>
		rows(c.teacher_sources).flatMap((s) => rows(s.document_excerpts)),
	);
	const legacy = {
		full_projection_fact_mismatch: Number(
			!isDeepStrictEqual(compact, fastPlanningContext(detail)),
		),
		active_item_preservation: 0,
		teacher_evidence_preservation: 0,
	};
	const omissions = {};
	const recordOmission = (reason, failure) => {
		if (!reason) failures.push(failure);
		else omissions[reason] = (omissions[reason] ?? 0) + 1;
	};
	let itemChecks = 0,
		evidenceChecks = 0;
	for (const item of [...rows(detail.manual_tasks), ...rows(detail.todos)]) {
		itemChecks++;
		if (!ids.has(item.task_id)) {
			legacy.active_item_preservation++;
			failures.push("active_item_preservation");
		}
	}
	for (const item of rows(detail.college?.work_items).filter(
		(i) => i.completion_state !== "DONE",
	)) {
		itemChecks++;
		if (!ids.has(item.work_id)) {
			legacy.active_item_preservation++;
			recordOmission(collegeOmission(item, detail), "active_item_preservation");
		}
	}
	// Check every original teacher row: justify an omission independently or demand
	// its raw facts. Also demand every row the production selector chose.
	for (const row of teacherRows(detail)) {
		evidenceChecks++;
		if (
			!projectedRows.some(
				(p) =>
					p.source_ref === row.source_ref &&
					sameText(p, row) &&
					(!row.manual_note || p.manual_note === row.manual_note),
			)
		)
			legacy.teacher_evidence_preservation++;
		if (!projectedRows.some((p) => sameTeacher(p, row)))
			recordOmission(
				teacherOmission(row, detail, projectedRows),
				"teacher_evidence_preservation",
			);
	}
	for (const row of teacherRows(selected))
		if (!projectedRows.some((p) => sameTeacher(p, row)))
			failures.push("selected_teacher_evidence_preservation");
	for (const doc of rows(selected.source_document_context)) {
		evidenceChecks++;
		if (
			!documents.some(
				(p) =>
					p.source_document_context_id === doc.source_document_context_id &&
					sameText(p, doc),
			)
		)
			failures.push("document_evidence_preservation");
	}
	for (const course of rows(detail.schoology?.courses))
		for (const item of [...rows(course.assignments), ...rows(course.events)])
			if (
				item.completion_state === "DONE" &&
				items.some((p) => p.item_key === item.item_key && p.completion_state !== "DONE")
			)
				failures.push("completion_resurrection");
	return {
		selected_projection_fact_match: selectedMatch,
		legacy_failure_counts: legacy,
		legacy_failure_count: Object.values(legacy).reduce((a, b) => a + b, 0),
		intentional_omissions: omissions,
		item_preservation_checks: itemChecks,
		teacher_and_document_checks: evidenceChecks,
		failures,
	};
}
