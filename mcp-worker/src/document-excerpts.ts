/** Planning is bounded literal evidence. Full documents stay in SQLite/detailed.
 * Select explicit date mentions and one adjacent line; never inherit blank dates.
 * A document with no indexed date retains a small excerpt and a visible review warning.
 */
type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v : "");
export const excerptLineLabel = /^Line (\d+): /;
export const sourceTaskFragments = (line: string) =>
	line.split(";").map((fragment) => fragment.trim().replace(/^[•*-]\s+/, ""));

export function planningDocumentExcerpts(doc: Row, from: string, to: string) {
	const lines = text(doc.text).split("\n");
	const selected = new Set<number>();
	let hasDates = false;
	const years = [...new Set([from.slice(0, 4), to.slice(0, 4)])];
	const months = [
		"jan",
		"feb",
		"mar",
		"apr",
		"may",
		"jun",
		"jul",
		"aug",
		"sep",
		"oct",
		"nov",
		"dec",
	];
	const isRealDate = (date: string) => {
		const timestamp = Date.parse(`${date}T12:00:00Z`);
		return (
			Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === date
		);
	};
	const dates = (line: string) => {
		const found = [...line.matchAll(/\b(20\d{2}-\d{2}-\d{2})\b/g)].map((m) => m[1]);
		for (const m of line.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(20\d{2}))?\b/g))
			for (const year of m[3] ? [m[3]] : years)
				found.push(`${year}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`);
		for (const m of line.matchAll(
			/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/gi,
		))
			for (const year of m[3] ? [m[3]] : years)
				found.push(
					`${year}-${String(months.indexOf(m[1].slice(0, 3).toLowerCase()) + 1).padStart(2, "0")}-${m[2].padStart(2, "0")}`,
				);
		return found;
	};
	const lineRawDates = lines.map(dates);
	for (const [i, mentions] of lineRawDates.entries()) {
		hasDates ||= mentions.some(isRealDate);
		if (mentions.some((date) => date >= from && date <= to)) {
			selected.add(i);
			// Adjacent undated instructions may be continuations; dated unrelated rows stay excluded.
			for (const j of [i - 1, i + 1])
				if (j >= 0 && j < lines.length && !lineRawDates[j].length) selected.add(j);
		}
	}
	const fragmentCounts = new Map<string, number>();
	for (const line of lines) {
		for (const fragment of sourceTaskFragments(line)) {
			if (fragment) fragmentCounts.set(fragment, (fragmentCounts.get(fragment) ?? 0) + 1);
		}
	}
	const repeatedFragments = [...fragmentCounts.entries()]
		.filter(([, count]) => count > 1)
		.map(([fragment]) => fragment);
	if (!hasDates) for (let i = 0; i < Math.min(lines.length, 8); i++) selected.add(i);
	const ordered = [...selected].sort((a, b) => a - b);
	const excerpts: { line: number; text: string }[] = [];
	let truncatedLine: number | undefined;
	let used = 0;
	for (const i of ordered) {
		if (excerpts.length >= 40) break;
		if (used + lines[i].length > 8000) {
			if (!excerpts.length) {
				truncatedLine = i + 1;
				// Avoid cutting a surrogate pair in the visible prefix.
				const prefix = lines[i].slice(0, 8000).replace(/[\uD800-\uDBFF]$/, "");
				excerpts.push({ line: truncatedLine, text: prefix });
			}
			break;
		}
		excerpts.push({ line: i + 1, text: lines[i] });
		used += lines[i].length;
	}
	const omitted = lines.length - excerpts.length;
	const included = Array.isArray(doc.planning_tasks)
		? new Set(
				excerpts
					.filter((e) => e.line !== truncatedLine)
					.flatMap((e) =>
						sourceTaskFragments(e.text)
							.filter(Boolean)
							.map((fragment) =>
								(fragmentCounts.get(fragment) ?? 0) > 1
									? `Line ${e.line}: ${fragment}`
									: fragment,
							),
					),
			)
		: null;
	return {
		source_id: doc.source_id,
		section_id: doc.section_id,
		course_name: doc.course_name,
		source_document_context_id: doc.source_document_context_id,
		text: excerpts.map((e) => `Line ${e.line}: ${e.text}`).join("\n"),
		excerpt: true,
		omitted_lines: omitted,
		...(repeatedFragments.length ? { repeated_fragments: repeatedFragments } : {}),
		...(truncatedLine ? { truncated_line: truncatedLine } : {}),
		...(truncatedLine || (omitted && (!hasDates || excerpts.length < ordered.length))
			? { review_required: true }
			: {}),
		...(included && Array.isArray(doc.planning_tasks)
			? {
					planning_tasks: doc.planning_tasks.filter((task) =>
						included.has(task.evidence_text),
					),
				}
			: {}),
		detail_access: { tool: "get_context", arguments: { view: "detailed", from, to } },
	};
}
