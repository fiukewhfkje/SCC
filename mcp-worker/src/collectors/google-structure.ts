import { compareCollectorItems, type CollectorItem } from "./result.ts";
import type { SingularSourceStructure, SourceStructureCell } from "../source-structure.ts";

export type StructuralRow = {
	cells: string[];
	anchor?: string;
	rowIndex: number;
	sourceOrder?: number[];
	tableId: string;
	providerMetadata?: Record<string, unknown>;
};

export type StructuralBlock = {
	text: string;
	anchor: string;
	blockIndex: number;
	sourceOrder?: number[];
	providerMetadata?: Record<string, unknown>;
};

export type StructuralLayout =
	| "ROW_PER_DATE_TABLE"
	| "PAIRED_ROW_CALENDAR_GRID"
	| "EXPLICIT_DATED_BLOCKS"
	| "SOURCE_PARAGRAPHS";

export type StructuralParse = {
	layout: StructuralLayout | null;
	items: CollectorItem[];
	diagnostic: {
		block_count: number;
		table_count: number;
		row_count: number;
		max_columns: number;
		date_like_cells: number;
		calendar_header_rows: number;
	};
};

type MonthContext = { month: number; year: number };
type CalendarToken = { day: number; month: number | null; year: number | null };

const WEEKDAY =
	/(?:Monday|Mon|Tuesday|Tue|Tues|Tu|Wednesday|Wed|W|Thursday|Thu|Thur|Th|Friday|Fri|F|Saturday|Sat|Sunday|Sun)/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function normalizedGoogleText(value: unknown): string {
	return String(value ?? "")
		.replace(/\r\n/g, "\n")
		.replace(/[ \t]+/g, " ")
		.trim();
}

const clean = normalizedGoogleText;

function literal(value: unknown): string {
	return String(value ?? "")
		.replace(/\r\n/g, "\n")
		.trim();
}

function monthNumber(value: string): number {
	return MONTHS.indexOf(value.trim().slice(0, 3).toLowerCase()) + 1;
}

function academicYear(month: number, observedAt: string): number {
	const observed = new Date(observedAt);
	const currentYear = observed.getUTCFullYear();
	const currentMonth = observed.getUTCMonth() + 1;
	if (currentMonth >= 8 && month <= 6) return currentYear + 1;
	if (currentMonth <= 6 && month >= 8) return currentYear - 1;
	return currentYear;
}

function dateKey(year: number, month: number, day: number): string | null {
	const value = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
	const parsed = new Date(`${value}T12:00:00.000Z`);
	return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value
		? null
		: value;
}

export function parseStructuralDate(value: unknown, observedAt: string): string | null {
	const text = clean(value).replace(/^(?:due|date)\s*:\s*/i, "");
	if (!text) return null;
	const iso = /^(20\d{2})[-/](\d{1,2})[-/](\d{1,2})(?:\b|\D)/.exec(text);
	if (iso) return dateKey(Number(iso[1]), Number(iso[2]), Number(iso[3]));
	const named = new RegExp(
		`^(?:${WEEKDAY.source},?\\s+)?(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\\.?\\s+(\\d{1,2})(?!\\d)(?:,?\\s+(20\\d{2}))?`,
		"i",
	).exec(text);
	if (named) {
		const month = monthNumber(named[1]);
		return dateKey(
			named[3] ? Number(named[3]) : academicYear(month, observedAt),
			month,
			Number(named[2]),
		);
	}
	const numeric = new RegExp(
		`^(?:${WEEKDAY.source},?\\s+)?(\\d{1,2})[/-](\\d{1,2})(?:[/-](20\\d{2}|\\d{2}))?(?=\\D|$)`,
		"i",
	).exec(text);
	if (!numeric) return null;
	let year = numeric[3] ? Number(numeric[3]) : academicYear(Number(numeric[1]), observedAt);
	if (year < 100) year += 2000;
	return dateKey(year, Number(numeric[1]), Number(numeric[2]));
}

function parseMonthHeading(value: unknown): MonthContext | null {
	const match =
		/^(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})$/i.exec(
			clean(value),
		);
	return match ? { month: monthNumber(match[1]), year: Number(match[2]) } : null;
}

function monthHeading(row: StructuralRow): MonthContext | null {
	for (const value of row.cells) {
		const heading = parseMonthHeading(value);
		if (heading) return heading;
	}
	return null;
}

function precedingMonthHeading(
	blocks: StructuralBlock[],
	table: StructuralRow[],
): { blockIndex: number; heading: MonthContext } | null {
	const tableIndex = table[0]?.sourceOrder?.[0] ?? Number(table[0]?.tableId);
	if (!Number.isFinite(tableIndex)) return null;
	let closest: { blockIndex: number; heading: MonthContext } | null = null;
	for (const block of blocks) {
		if (block.providerMetadata?.tab_index !== table[0]?.providerMetadata?.tab_index) continue;
		if (block.blockIndex >= tableIndex || block.blockIndex <= (closest?.blockIndex ?? -1))
			continue;
		const heading = parseMonthHeading(block.text);
		if (heading) closest = { blockIndex: block.blockIndex, heading };
	}
	return closest;
}

function isCalendarHeader(row: StructuralRow): boolean {
	return (
		row.cells.filter((cell) =>
			/^(?:mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)$/i.test(
				clean(cell),
			),
		).length >= 3
	);
}

function calendarToken(value: unknown): CalendarToken | null {
	const text = clean(value);
	if (!text) return null;
	const named =
		/^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:,?\s+(20\d{2}))?(?:\s*[-–—]\s*.*)?$/i.exec(
			text,
		);
	if (named)
		return Number(named[2]) <= 31
			? {
					day: Number(named[2]),
					month: monthNumber(named[1]),
					year: named[3] ? Number(named[3]) : null,
				}
			: null;
	const numeric = /^(\d{1,2})[/-](\d{1,2})(?:[/-](20\d{2}|\d{2}))?(?:\s*[-–—]\s*.*)?$/.exec(text);
	if (numeric) {
		let year = numeric[3] ? Number(numeric[3]) : null;
		if (year !== null && year < 100) year += 2000;
		return Number(numeric[2]) <= 31
			? { day: Number(numeric[2]), month: Number(numeric[1]), year }
			: null;
	}
	const plain = /^(\d{1,2})(?:\s*[-–—]\s*.*)?$/.exec(text);
	return plain && Number(plain[1]) <= 31
		? { day: Number(plain[1]), month: null, year: null }
		: null;
}

function shiftMonth(context: MonthContext, delta: number): MonthContext {
	const shifted = new Date(Date.UTC(context.year, context.month - 1 + delta, 1, 12));
	return { month: shifted.getUTCMonth() + 1, year: shifted.getUTCFullYear() };
}

function relativeYear(month: number, context: MonthContext): number {
	if (month <= 3 && context.month >= 10) return context.year + 1;
	if (month >= 10 && context.month <= 3) return context.year - 1;
	return context.year;
}

function parseCalendarDateRow(
	cells: string[],
	context: MonthContext,
	firstRowForMonth: boolean,
): Array<string | null> | null {
	const tokens = cells.map(calendarToken);
	const present = tokens.filter((token): token is CalendarToken => Boolean(token));
	if (present.length < 2) return null;
	let rollover = -1;
	for (let index = 1; index < present.length; index += 1) {
		if (present[index].day >= present[index - 1].day) continue;
		if (rollover !== -1 || present[index - 1].day < 27 || present[index].day > 7) return null;
		rollover = index;
	}
	const previous = shiftMonth(context, -1);
	const next = shiftMonth(context, 1);
	let firstSpill = firstRowForMonth;
	if (rollover !== -1) {
		present.forEach((token, index) => {
			if (!token.month) return;
			if (index < rollover && token.month === context.month) firstSpill = false;
			if (index < rollover && token.month === previous.month) firstSpill = true;
			if (index >= rollover && token.month === context.month) firstSpill = true;
			if (index >= rollover && token.month === next.month) firstSpill = false;
		});
	}
	const resolved: Array<{ date: string; month: number; year: number }> = [];
	for (let index = 0; index < present.length; index += 1) {
		const token = present[index];
		let assigned = context;
		if (rollover !== -1) {
			if (firstSpill && index < rollover) assigned = previous;
			if (!firstSpill && index >= rollover) assigned = next;
		}
		if (token.month)
			assigned = {
				month: token.month,
				year: token.year ?? relativeYear(token.month, context),
			};
		else if (index > 0 && rollover === -1 && resolved[index - 1].month !== context.month)
			assigned = { month: resolved[index - 1].month, year: resolved[index - 1].year };
		const date = dateKey(assigned.year, assigned.month, token.day);
		if (!date) return null;
		resolved.push({ date, ...assigned });
	}
	for (let index = 1; index < resolved.length; index += 1) {
		const previousTime = Date.parse(`${resolved[index - 1].date}T12:00:00.000Z`);
		const nextTime = Date.parse(`${resolved[index].date}T12:00:00.000Z`);
		if (nextTime - previousTime !== 86_400_000) return null;
	}
	let resolvedIndex = 0;
	return tokens.map((token) => (token ? resolved[resolvedIndex++].date : null));
}

function groupRows(rows: StructuralRow[]): StructuralRow[][] {
	const tables = new Map<string, StructuralRow[]>();
	for (const row of rows) tables.set(row.tableId, [...(tables.get(row.tableId) ?? []), row]);
	return [...tables.values()].map((table) => table.sort((a, b) => a.rowIndex - b.rowIndex));
}

function item(
	fileId: string,
	row: StructuralRow,
	date: string,
	text: string,
	suffix = "",
	structure?: SingularSourceStructure,
	sourceOrder = row.sourceOrder,
): CollectorItem {
	return {
		item_id: `google-structure:${fileId}:${row.tableId}:${row.rowIndex}${suffix}`,
		kind: "GOOGLE_STRUCTURED_DATE_UNIT",
		content: { date, text, cells: row.cells, ...(structure ? { structure } : {}) },
		...(sourceOrder ? { source_order: sourceOrder } : {}),
		provider_metadata: {
			anchor: row.anchor ?? row.cells[0] ?? "",
			table_id: row.tableId,
			row_index: row.rowIndex,
			...(suffix ? { column_index: Number(suffix.slice(1)) } : {}),
			...row.providerMetadata,
		},
	};
}

type DateTable = {
	table: StructuralRow[];
	dateColumn: number;
	start: number;
	headers: string[] | null;
};

function dateTables(rows: StructuralRow[], observedAt: string): DateTable[] {
	const parsed: DateTable[] = [];
	for (const table of groupRows(rows)) {
		let match: Omit<DateTable, "table"> | null = null;
		for (let rowIndex = 0; rowIndex < Math.min(5, table.length) && !match; rowIndex += 1) {
			for (let column = 0; column < table[rowIndex].cells.length; column += 1) {
				if (!/^date(?:\b|\s|\/|$)/i.test(clean(table[rowIndex].cells[column]))) continue;
				if (
					table
						.slice(rowIndex + 1)
						.some((row) => parseStructuralDate(row.cells[column], observedAt))
				)
					match = {
						dateColumn: column,
						start: rowIndex + 1,
						headers: table[rowIndex].cells.map(literal),
					};
			}
		}
		if (!match) {
			const width = table.reduce((maximum, row) => Math.max(maximum, row.cells.length), 0);
			let best: { column: number; start: number; dates: number } | null = null;
			for (let column = 0; column < width; column += 1) {
				const populated = table.filter((row) => clean(row.cells[column])).length;
				const dates = table.filter((row) =>
					parseStructuralDate(row.cells[column], observedAt),
				).length;
				if (
					dates >= 1 &&
					dates / populated >= (dates === 1 ? 0.5 : 0.6) &&
					(!best || dates > best.dates)
				)
					best = { column, start: 0, dates };
			}
			if (best)
				match = {
					dateColumn: best.column,
					start: best.start,
					headers:
						best.start === 0 &&
						table.length > 1 &&
						!table[0].cells.some((cell) => parseStructuralDate(cell, observedAt))
							? table[0].cells.map(literal)
							: null,
				};
		}
		if (match) parsed.push({ table, ...match });
	}
	return parsed;
}

function tableRowStructure(
	row: StructuralRow,
	dateColumn: number,
	headers: string[] | null,
): SingularSourceStructure {
	const width = Math.max(row.cells.length, headers?.length ?? 0);
	const cells: SourceStructureCell[] = Array.from({ length: width })
		.map((_, sourceIndex) => sourceIndex)
		.filter((sourceIndex) => sourceIndex !== dateColumn)
		.map((sourceIndex, index) => {
			const header = literal(headers?.[sourceIndex]);
			return {
				index,
				...(header ? { header } : {}),
				text: literal(row.cells[sourceIndex]),
			};
		});
	return { kind: "TABLE_ROW", cells };
}

export function inferGoogleTableRowStructures(
	rows: StructuralRow[],
	observedAt: string,
): Array<{ tableId: string; rowIndex: number; structure: SingularSourceStructure }> {
	return dateTables(rows, observedAt).flatMap(({ table, dateColumn, start, headers }) =>
		table.slice(start).flatMap((row) => {
			const date = parseStructuralDate(row.cells[dateColumn], observedAt);
			const text = row.cells
				.map((cell, index) =>
					index === dateColumn ? dateCellContent(cell, observedAt) : cell,
				)
				.filter((cell) => clean(cell))
				.map(clean)
				.join(" | ");
			return date && text
				? [
						{
							tableId: row.tableId,
							rowIndex: row.rowIndex,
							structure: tableRowStructure(row, dateColumn, headers),
						},
					]
				: [];
		}),
	);
}

// The date prefix is descriptive; any remaining instructions remain evidence.
function dateCellContent(value: string, observedAt: string): string {
	if (!parseStructuralDate(value, observedAt)) return value;
	return clean(value)
		.replace(/^(?:due|date)\s*:\s*/i, "")
		.replace(
			new RegExp(
				`^(?:${WEEKDAY.source},?\\s+)?(?:20\\d{2}[-/]\\d{1,2}[-/]\\d{1,2}|\\d{1,2}[/-]\\d{1,2}(?:[/-]\\d{2,4})?|[A-Za-z]+\\.?\\s+\\d{1,2}(?:,?\\s+20\\d{2})?)\\s*[:–—-]?\\s*`,
				"i",
			),
			"",
		)
		.trim();
}

function parseRowTables(
	rows: StructuralRow[],
	fileId: string,
	observedAt: string,
): CollectorItem[] {
	const items: CollectorItem[] = [];
	for (const { table, dateColumn, start, headers } of dateTables(rows, observedAt)) {
		for (const row of table.slice(start)) {
			const date = parseStructuralDate(row.cells[dateColumn], observedAt);
			const text = row.cells
				.map((cell, index) =>
					index === dateColumn ? dateCellContent(cell, observedAt) : cell,
				)
				.filter((cell) => clean(cell))
				.map(clean)
				.join(" | ");
			if (date && text)
				items.push(
					item(fileId, row, date, text, "", tableRowStructure(row, dateColumn, headers)),
				);
		}
	}
	return items;
}

function parseCalendarTables(
	rows: StructuralRow[],
	fileId: string,
	blocks: StructuralBlock[],
	observedAt: string,
): { items: CollectorItem[]; tableIds: Set<string> } {
	const items: CollectorItem[] = [];
	const tableIds = new Set<string>();
	let context: MonthContext | null = null;
	const seenMonths = new Set<string>();
	let previousTab = rows[0]?.providerMetadata?.tab_index;
	for (const table of groupRows(rows)) {
		const tab = table[0].providerMetadata?.tab_index;
		if (tab !== previousTab) {
			context = null;
			seenMonths.clear();
			previousTab = tab;
		}
		const headerIndex = table.findIndex(isCalendarHeader);
		const preceding = precedingMonthHeading(blocks, table);
		context = preceding?.heading ?? monthHeading(table[0]) ?? context;
		if (!context) {
			const cells = table.flatMap((row) => row.cells);
			const tokens = cells
				.map(calendarToken)
				.filter((token): token is CalendarToken => token !== null);
			const explicit = cells
				.filter((cell) => /[a-z]/i.test(cell))
				.map(calendarToken)
				.find((token) => token !== null && token.month !== null);
			if (explicit?.month) {
				context = {
					month: explicit.month,
					year: explicit.year ?? academicYear(explicit.month, observedAt),
				};
				if (tokens[0] !== explicit && tokens[0].day > explicit.day)
					context = shiftMonth(context, -1);
			}
		}
		if (headerIndex < 0 && !context) continue;
		const itemCountBeforeTable = items.length;
		for (let index = 0; index < table.length; index += 1) {
			const heading = monthHeading(table[index]);
			if (heading) context = heading;
			if (index <= headerIndex || !context || heading || isCalendarHeader(table[index]))
				continue;
			const key = `${context.year}-${context.month}`;
			const dates = parseCalendarDateRow(table[index].cells, context, !seenMonths.has(key));
			if (!dates) continue;
			const next = table[index + 1];
			const inline = table[index].cells.map((cell) => {
				const text = clean(cell);
				const separator = /\s+[-–—]\s*|[–—]\s*/.exec(text);
				return separator ? text.slice(separator.index + separator[0].length) : text;
			});
			const hasInline = table[index].cells.some(
				(cell, column) => inline[column] !== clean(cell),
			);
			const hasContent = Boolean(
				!hasInline &&
				next &&
				!monthHeading(next) &&
				!isCalendarHeader(next) &&
				next.cells.length === table[index].cells.length &&
				next.cells.filter((cell) => calendarToken(cell)).length < 2,
			);
			const sourceOrder = table[index].sourceOrder;
			dates.forEach((date, column) => {
				if (!date) return;
				const text = clean(
					hasInline
						? inline[column] !== clean(table[index].cells[column])
							? inline[column]
							: ""
						: hasContent
							? next.cells[column]
							: "",
				);
				if (text)
					items.push(
						item(
							fileId,
							table[index],
							date,
							text,
							`:${column}`,
							{
								kind: "CALENDAR_CELL",
							},
							sourceOrder ? [...sourceOrder, column] : undefined,
						),
					);
			});
			seenMonths.add(key);
			if (hasContent) index += 1;
		}
		if (items.length > itemCountBeforeTable) {
			tableIds.add(table[0].tableId);
		}
	}
	return { items, tableIds };
}

function composeStructuralItems(
	parsed: CollectorItem[],
	explicit: CollectorItem[],
): CollectorItem[] {
	const represented = new Set(
		parsed.map(
			(candidate) =>
				`${String(candidate.content.date)}\u0000${clean(candidate.content.text)}`,
		),
	);
	return [
		...parsed,
		...explicit.filter(
			(candidate) =>
				!represented.has(
					`${String(candidate.content.date)}\u0000${clean(candidate.content.text)}`,
				),
		),
	].sort(compareCollectorItems);
}

function classifyDatedGoogleStructure(
	rows: StructuralRow[],
	fileId: string,
	observedAt: string,
	blocks: StructuralBlock[] = [],
): StructuralParse {
	const tables = groupRows(rows);
	const diagnostic = {
		block_count: rows.length + blocks.length,
		table_count: tables.length,
		row_count: rows.length,
		max_columns: rows.reduce((maximum, row) => Math.max(maximum, row.cells.length), 0),
		date_like_cells: rows
			.flatMap((row) => row.cells)
			.filter((cell) => parseStructuralDate(cell, observedAt)).length,
		calendar_header_rows: rows.filter(isCalendarHeader).length,
	};
	const explicit = blocks.flatMap((block) => {
		const date = parseStructuralDate(block.anchor || block.text, observedAt);
		const text = dateCellContent(block.text, observedAt);
		return date && text
			? [
					{
						item_id: `google-structure:${fileId}:block:${block.blockIndex}`,
						kind: "GOOGLE_STRUCTURED_DATE_UNIT",
						content: { date, text },
						...(block.sourceOrder ? { source_order: block.sourceOrder } : {}),
						provider_metadata: {
							anchor: block.anchor,
							block_index: block.blockIndex,
							...block.providerMetadata,
						},
					},
				]
			: [];
	});
	const calendar = parseCalendarTables(rows, fileId, blocks, observedAt);
	const rowItems = parseRowTables(
		rows.filter((row) => !calendar.tableIds.has(row.tableId)),
		fileId,
		observedAt,
	);
	return {
		layout: calendar.items.length
			? "PAIRED_ROW_CALENDAR_GRID"
			: rowItems.length
				? "ROW_PER_DATE_TABLE"
				: explicit.length
					? "EXPLICIT_DATED_BLOCKS"
					: null,
		items: composeStructuralItems([...calendar.items, ...rowItems], explicit),
		diagnostic,
	};
}

/** Preserve the observed table, including headers, blanks and unrecognized rows.
 * Dated items are an optional index into this evidence, never its replacement. */
export function classifyGoogleStructure(
	rows: StructuralRow[],
	fileId: string,
	observedAt: string,
	blocks: StructuralBlock[] = [],
): StructuralParse {
	const parsed = classifyDatedGoogleStructure(rows, fileId, observedAt, blocks);
	const tabLabel = (metadata?: Record<string, unknown>): string =>
		metadata?.tab_index === undefined
			? ""
			: `Observed tab ${JSON.stringify(metadata.tab_title ?? metadata.tab_id ?? metadata.tab_index)}${metadata.tab_id ? ` (${JSON.stringify(metadata.tab_id)})` : ""}:\n`;
	const evidence = groupRows(rows)
		.filter((table) => table.some((row) => row.cells.some((cell) => clean(cell))))
		.map((table) => {
			const dates = parsed.items.filter(
				(entry) => entry.provider_metadata?.table_id === table[0].tableId,
			);
			return {
				text:
					tabLabel(table[0].providerMetadata) +
					`Observed table ${table[0].tableId} (cells are in source order; blank dates are not inferred):\n` +
					table
						.map(
							(row) =>
								`Row ${row.rowIndex + 1}: ${JSON.stringify(row.cells)}${dates
									.filter(
										(entry) =>
											entry.provider_metadata?.row_index === row.rowIndex,
									)
									.map(
										(entry) =>
											` [parsed date: ${entry.content.date}${entry.provider_metadata?.column_index !== undefined ? `; column: ${Number(entry.provider_metadata.column_index) + 1}` : ""}]`,
									)
									.join("")}`,
						)
						.join("\n"),
				sourceOrder: table[0].sourceOrder ?? [Number(table[0].tableId) || 0],
			};
		});
	evidence.push(
		...blocks
			.filter((block) => clean(block.text))
			.map((block) => ({
				text: tabLabel(block.providerMetadata) + block.text,
				sourceOrder: block.sourceOrder ?? [block.blockIndex],
			})),
	);
	evidence.sort((a, b) =>
		compareCollectorItems(
			{ item_id: "", kind: "", content: {}, source_order: a.sourceOrder },
			{ item_id: "", kind: "", content: {}, source_order: b.sourceOrder },
		),
	);
	if (evidence.length)
		parsed.items.push({
			item_id: `google-structure:${fileId}:source-paragraphs`,
			kind: "GOOGLE_SOURCE_PARAGRAPHS",
			content: {
				text: evidence.map((entry) => entry.text).join("\n"),
				structure: {
					kind: "PARAGRAPHS",
					paragraphs: evidence.map((entry, index) => ({ index, text: entry.text })),
				},
			},
			source_order: evidence[0].sourceOrder,
			provider_metadata: { context_scope: "SOURCE" },
		});
	if (evidence.length > 2000 || evidence.some((entry) => entry.text.length > 200_000))
		throw new Error("source_evidence_too_large");
	parsed.items.sort(compareCollectorItems);
	if (!parsed.layout && parsed.items.length) parsed.layout = "SOURCE_PARAGRAPHS";
	return parsed;
}
