import { bytesToBase64Url, hmacBase64Url } from "./apps-script-client.ts";
import { planningCalendarDate, planningTime } from "./planning-context.ts";
import { canonicalCompletionKey } from "./manual-done.ts";
import { z } from "zod";
type Row = Record<string, unknown>;
const row = (v: unknown): Row =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(row) : []);
export const assessmentAcknowledgementInput = z
	.object({ action: z.enum(["ACKNOWLEDGE", "UNDO"]), token: z.string().min(20).max(8000) })
	.strict();
export const assessmentAcknowledgementScope = z
	.array(
		z.object({
			item_key: z.string().min(1),
			title: z.string(),
			section_id: z.string(),
			source_ref: z.string().nullable(),
			token: z
				.string()
				.min(20)
				.max(8000)
				.describe(
					"Opaque signed SCC candidate token, bound to exact identity, target.today (America/New_York) and evidence digest. Copy verbatim; never construct or edit.",
				),
		}),
	)
	.describe(
		"Agent-only structural candidates for target.today, not assessment classifications or permission to mark arbitrary work done. Empty outside the requested day range or when no candidate qualifies. Issuance does not imply the after-3-PM execution gate is open. ACKNOWLEDGE rechecks weekday/time, same day, current evidence digest, coverage and completion guards atomically; stale evidence requires a fresh read. Retry the same token after uncertain delivery. UNDO uses the returned undo_token, not the candidate token, and rejects intervening completion changes; explicit reopening prevents re-acknowledgement.",
	);
export const assessmentAcknowledgementResult = z
	.object({
		ack_id: z.string(),
		item_key: z.string(),
		done: z.boolean(),
		changed: z.boolean(),
		replay: z.boolean(),
		undo_token: z
			.string()
			.optional()
			.describe(
				"Returned for ACKNOWLEDGE including replay; retain for UNDO. No same-day expiry for undo; intervening completion changes are guarded.",
			),
		provenance: z.enum(["MUSE_ASSESSMENT_ACKNOWLEDGEMENT", "MUSE_ASSESSMENT_UNDO"]).optional(),
	})
	.passthrough();
export const ASSESSMENT_ACK_INSTRUCTIONS =
	"Muse is the semantic classifier. acknowledge_today_assessment is the only permitted write: use an SCC-issued candidate token only after strong evidence that this exact item was an in-class assessment TODAY and occurred, with no missed/absent/postponed/makeup evidence in any source. Candidates are structural scope, NOT assessment classifications; never acknowledge homework, review/preparation, composites or unrelated work. Only available after 3 PM Eastern on school weekdays. Do not acknowledge merely because a due date passed. Tell the user what was acknowledged. Keep the returned undo_token; if the user was absent or did not take it, call the same operation with action UNDO and that token. Never create equivalences or edit source data. Explicit reopen prevents another acknowledgement.";
export async function assessmentDigest(value: unknown): Promise<string> {
	return bytesToBase64Url(
		new Uint8Array(
			await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(value))),
		),
	);
}
export function assessmentClock(now = new Date()) {
	const local = planningTime(now.toISOString());
	const day = local.slice(0, 10);
	const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
	return { day, allowed: weekday > 0 && weekday < 6 && local.slice(11, 16) >= "15:00" };
}
export type AssessmentCandidate = {
	item_key: string;
	title: string;
	section_id: string;
	day: string;
	source_ref: string | null;
	evidence: unknown;
};
/** Structural membership only. No title keyword/fuzzy assessment classifier. */
export function assessmentCandidates(context: Row, day: string): AssessmentCandidate[] {
	if (row(context.target).today !== day) return [];
	const allSources = rows(context.source_context).filter((r) => r.source_authority === "CURRENT");
	const sources = allSources.filter((r) => r.anchor_date === day && !r.manual_note);
	const coverage = rows(context.course_coverage);
	const safe = (item: Row) =>
		!["DONE", "NOT_DONE"].includes(String(item.completion_state)) &&
		!["DONE", "NOT_DONE"].includes(String(item.manual_completion_state)) &&
		!item.manual_note &&
		!item.makeup_required &&
		!item.postponed &&
		!item.action_required;
	const available = (section: string) =>
		!coverage.some(
			(c) =>
				c.section_id === section &&
				(c.coverage_state === "INCOMPLETE" || c.status === "INCOMPLETE"),
		);
	const out = new Map<string, AssessmentCandidate>();
	const add = (item: Row, section: string, source_ref: string | null) => {
		if (!item.item_key || !safe(item) || !available(section)) return;
		if (
			allSources.some(
				(r) => r.section_id === section && r.anchor_date === day && r.manual_note,
			)
		)
			return;
		const nearby = allSources
			.filter(
				(r) =>
					r.section_id === section &&
					String(r.anchor_date) <= day &&
					String(r.anchor_date) >=
						new Date(Date.parse(day + "T12:00:00Z") - 7 * 86400000)
							.toISOString()
							.slice(0, 10),
			)
			.map((r) => ({
				source_ref: r.source_ref,
				anchor_date: r.anchor_date,
				text: r.text,
				manual_note: r.manual_note,
			}));
		out.set(String(item.item_key), {
			item_key: String(item.item_key),
			title: String(item.title),
			section_id: section,
			day,
			source_ref,
			evidence: {
				item: Object.fromEntries(
					Object.entries(item).filter(
						([k]) =>
							!["marked_at", "completed_at", "collector_last_success_at"].includes(k),
					),
				),
				nearby,
			},
		});
	};
	for (const course of rows(row(context.schoology).courses)) {
		const section = String(course.section_id);
		for (const item of rows(course.assignments))
			if (planningCalendarDate(item.due_date ?? item.due_at) === day && !item.assessment_kind)
				add(item, section, null);
	}
	for (const source of sources)
		for (const task of rows(source.planning_tasks))
			add(task, String(source.section_id), String(source.source_ref));
	// A direct/linked reopen remains authority even when a compatibility projection omits it.
	const reopened = new Set(
		rows(context.manual_done)
			.filter((r) => r.done === false)
			.map((r) => canonicalCompletionKey(String(r.item_key))),
	);
	return [...out.values()]
		.filter((c) => !reopened.has(canonicalCompletionKey(c.item_key)))
		.slice(0, 80);
}
export async function signAssessmentToken(payload: Row, secret: string) {
	const body = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
	return `${body}.${await hmacBase64Url(secret, `scc-assessment-v1:${body}`)}`;
}
export async function readAssessmentToken(token: string, secret: string): Promise<Row> {
	const [body, signature, extra] = token.split(".");
	if (!body || !signature || extra) throw Error("ASSESSMENT_TOKEN_INVALID");
	const expected = await hmacBase64Url(secret, `scc-assessment-v1:${body}`);
	let diff = signature.length ^ expected.length;
	for (let i = 0; i < expected.length; i++)
		diff |= (signature.charCodeAt(i) || 0) ^ expected.charCodeAt(i);
	if (diff) throw Error("ASSESSMENT_TOKEN_INVALID");
	return row(
		JSON.parse(
			new TextDecoder().decode(
				Uint8Array.from(atob(body.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
					c.charCodeAt(0),
				),
			),
		),
	);
}
export async function assessmentScope(context: Row, secret: string) {
	const day = String(row(context.target).today);
	const range = row(row(context.target).requested_range);
	if ((range.from && String(range.from) > day) || (range.to && String(range.to) < day)) return [];
	const candidates = assessmentCandidates(context, day);
	return Promise.all(
		candidates.map(async (c) => ({
			item_key: c.item_key,
			title: c.title,
			section_id: c.section_id,
			source_ref: c.source_ref,
			token: await signAssessmentToken(
				{ kind: "today", day, item_key: c.item_key, digest: await assessmentDigest(c) },
				secret,
			),
		})),
	);
}
