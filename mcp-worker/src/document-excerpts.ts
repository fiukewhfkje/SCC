/** Planning is bounded literal evidence. Full documents stay in SQLite/detailed.
 * Select explicit date mentions and one adjacent line; never inherit blank dates.
 * A document with no indexed date retains a small excerpt and a visible review warning.
 */
type Row = Record<string, unknown>;
const text = (v: unknown) => (typeof v === "string" ? v : "");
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
	for (let i = 0; i < lines.length; i++) {
		const mentions = dates(lines[i]);
		hasDates ||= mentions.length > 0;
		if (mentions.some((date) => date >= from && date <= to)) {
			selected.add(i);
			// Adjacent undated instructions may be continuations; dated unrelated rows stay excluded.
			for (const j of [i - 1, i + 1])
				if (j >= 0 && j < lines.length && !dates(lines[j]).length) selected.add(j);
		}
	}
	if (!hasDates) for (let i = 0; i < Math.min(lines.length, 8); i++) selected.add(i);
	const ordered = [...selected].sort((a, b) => a - b);
	const excerpts: Row[] = [];
	let used = 0;
	for (const i of ordered) {
		if (used + lines[i].length > 8000 || excerpts.length >= 40) break;
		excerpts.push({ line: i + 1, text: lines[i] });
		used += lines[i].length;
	}
	const omitted = lines.length - excerpts.length;
	return {
		source_id: doc.source_id,
		section_id: doc.section_id,
		course_name: doc.course_name,
		source_document_context_id: doc.source_document_context_id,
		text: excerpts.map((e) => `Line ${e.line}: ${e.text}`).join("\n"),
		excerpt: true,
		omitted_lines: omitted,
		...(omitted && (!hasDates || excerpts.length < ordered.length)
			? { review_required: true }
			: {}),
		detail_access: { tool: "get_context", arguments: { view: "detailed", from, to } },
	};
}
