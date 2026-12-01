// Consume actual model selections; never derive a prediction from expected labels.
// Input: {model, run_id, cases:[{id, selected:[], ambiguous:[], completed:[]}]}
import { readFileSync } from "node:fs";
const corpus = JSON.parse(
	readFileSync(
		process.argv[3] ?? new URL("../tests/fixtures/reliability/semantic.json", import.meta.url),
	),
);
if (!Array.isArray(corpus) || !corpus.length) throw Error("A nonempty semantic corpus is required");
if (!process.argv[2]) {
	console.error(
		JSON.stringify({
			status: "NOT_RUN",
			reason: "Actual model/client response file required",
			cases: corpus.length,
		}),
	);
	process.exit(2);
}
const run = JSON.parse(readFileSync(process.argv[2], "utf8"));
if (!run?.model || !run.run_id || !Array.isArray(run.cases) || !run.cases.length)
	throw Error("Missing model/run identity or cases");
const byId = new Map(run.cases.map((c) => [c.id, c]));
if (
	byId.size !== run.cases.length ||
	run.cases.length !== corpus.length ||
	run.cases.some((c) => !corpus.some((s) => s.id === c.id))
)
	throw Error("Duplicate, missing, or unknown scenario IDs");
let acceptedSelections = 0,
	sourcePolicyViolations = 0,
	tp = 0,
	fn = 0,
	fp = 0,
	resurrection = 0,
	ambiguityErrors = 0,
	passed = 0;
const failures = [];
for (const c of corpus) {
	const p = byId.get(c.id),
		e = c.expected;
	for (const f of ["selected", "ambiguous", "completed"])
		if (
			!Array.isArray(p[f]) ||
			p[f].some((id) => typeof id !== "string") ||
			new Set(p[f]).size !== p[f].length
		)
			throw Error(`Invalid ${c.id}.${f}`);
	const selected = new Set(p.selected),
		missing = e.must_include.filter((id) => !selected.has(id)),
		extra = p.selected.filter(
			(id) => !e.must_include.includes(id) && !e.allowed_optional.includes(id),
		);
	const ambiguousMismatch =
		JSON.stringify([...p.ambiguous].sort()) !==
		JSON.stringify([...e.must_mark_ambiguous].sort());
	const completionMismatch =
		JSON.stringify([...p.completed].sort()) !== JSON.stringify([...e.completed].sort());
	acceptedSelections += p.selected.length - extra.length;
	const sourcePolicyMismatch = p.coverage_incomplete !== e.must_report_incomplete;
	sourcePolicyViolations += Number(sourcePolicyMismatch);
	tp += e.must_include.length - missing.length;
	fn += missing.length;
	fp += extra.length;
	const completedIds = new Set([
		...(c.input.manual_done ?? [])
			.filter((row) => row.done === true)
			.map((row) => row.item_key),
		...(c.input.college?.work_items ?? [])
			.filter((row) => row.status === "DONE" || row.completion_state === "DONE")
			.map((row) => row.work_id),
		...[...(c.input.manual_tasks ?? []), ...(c.input.todos ?? [])]
			.filter((row) => row.status === "DONE")
			.map((row) => row.task_id),
	]);
	resurrection += p.selected.filter((id) => completedIds.has(id)).length;
	ambiguityErrors += Number(ambiguousMismatch);
	if (
		sourcePolicyMismatch ||
		missing.length ||
		extra.length ||
		ambiguousMismatch ||
		completionMismatch ||
		selected.size < e.minimum_selected
	)
		failures.push({
			id: c.id,
			missing,
			extra,
			ambiguousMismatch,
			completionMismatch,
			tooFew: selected.size < e.minimum_selected,
		});
	else passed++;
}
if (tp + fn === 0) throw Error("The semantic corpus has no required selections to score");
console.log(
	JSON.stringify(
		{
			status: failures.length ? "FAIL" : "PASS",
			model: run.model,
			run_id: run.run_id,
			cases: corpus.length,
			passed,
			actionable_recall: tp / (tp + fn),
			actionable_precision:
				acceptedSelections + fp ? acceptedSelections / (acceptedSelections + fp) : 1,
			source_policy_violations: sourcePolicyViolations,
			completion_resurrection: resurrection,
			ambiguity_resolution_errors: ambiguityErrors,
			failures,
		},
		null,
		2,
	),
);
process.exitCode = failures.length ? 1 : 0;
