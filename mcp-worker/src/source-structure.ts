import { stableJson } from "./collectors/result.ts";

export type SourceStructureCell = {
	index: number;
	text: string;
	header?: string;
};

export type SingularSourceStructure =
	| { kind: "TABLE_ROW"; cells: SourceStructureCell[] }
	| { kind: "CALENDAR_CELL" };

export type SourceStructure =
	| Record<string, never>
	| SingularSourceStructure
	| { kind: "SOURCE_ITEMS"; items: SingularSourceStructure[] };

export type SourceDocumentParagraph = {
	index: number;
	text: string;
};

export type SourceDocumentStructure = {
	kind: "PARAGRAPHS";
	paragraphs: SourceDocumentParagraph[];
};

const MAX_STRUCTURE_CELLS = 200;
const MAX_STRUCTURE_ITEMS = 2_000;
const MAX_STRUCTURE_TEXT = 50_000;
const MAX_HEADER_TEXT = 2_000;
const MAX_DOCUMENT_PARAGRAPHS = 2_000;
const MAX_DOCUMENT_PARAGRAPH_TEXT = 200_000;

function record(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function onlyKeys(value: Record<string, unknown>, keys: string[]): boolean {
	return Object.keys(value).every((key) => keys.includes(key));
}

function normalizeCell(value: unknown, expectedIndex: number): SourceStructureCell | null {
	const candidate = record(value);
	if (
		!candidate ||
		!onlyKeys(candidate, ["index", "header", "text"]) ||
		candidate.index !== expectedIndex ||
		typeof candidate.text !== "string" ||
		candidate.text.length > MAX_STRUCTURE_TEXT ||
		(candidate.header !== undefined &&
			(typeof candidate.header !== "string" ||
				!candidate.header ||
				candidate.header.length > MAX_HEADER_TEXT))
	)
		return null;
	return {
		index: expectedIndex,
		...(typeof candidate.header === "string" ? { header: candidate.header } : {}),
		text: candidate.text,
	};
}

function normalizeSingular(value: unknown): SingularSourceStructure | null {
	const candidate = record(value);
	if (!candidate) return null;
	if (candidate.kind === "CALENDAR_CELL" && onlyKeys(candidate, ["kind"]))
		return { kind: "CALENDAR_CELL" };
	if (
		candidate.kind !== "TABLE_ROW" ||
		!onlyKeys(candidate, ["kind", "cells"]) ||
		!Array.isArray(candidate.cells) ||
		candidate.cells.length > MAX_STRUCTURE_CELLS
	)
		return null;
	const cells = Array.from(candidate.cells, normalizeCell);
	return cells.every((cell): cell is SourceStructureCell => cell !== null)
		? { kind: "TABLE_ROW", cells }
		: null;
}

export function emptySourceStructure(): SourceStructure {
	return {};
}

export function normalizeSourceStructure(value: unknown): SourceStructure | null {
	const candidate = record(value);
	if (!candidate) return null;
	if (Object.keys(candidate).length === 0) return emptySourceStructure();
	const singular = normalizeSingular(candidate);
	if (singular) return singular;
	if (
		candidate.kind !== "SOURCE_ITEMS" ||
		!onlyKeys(candidate, ["kind", "items"]) ||
		!Array.isArray(candidate.items) ||
		candidate.items.length === 0 ||
		candidate.items.length > MAX_STRUCTURE_ITEMS
	)
		return null;
	const items = Array.from(candidate.items, normalizeSingular);
	return items.every((item): item is SingularSourceStructure => item !== null)
		? { kind: "SOURCE_ITEMS", items }
		: null;
}

export function serializeSourceStructure(value: unknown): string {
	const normalized = normalizeSourceStructure(value);
	if (!normalized) throw new Error("invalid_source_structure");
	return stableJson(normalized);
}

export function parseSourceStructureJson(value: unknown): {
	valid: boolean;
	structure: SourceStructure | null;
} {
	if (typeof value !== "string") return { valid: false, structure: null };
	try {
		const structure = normalizeSourceStructure(JSON.parse(value));
		return structure ? { valid: true, structure } : { valid: false, structure: null };
	} catch {
		return { valid: false, structure: null };
	}
}

export function combineSourceStructures(structures: SingularSourceStructure[]): SourceStructure {
	if (structures.length === 0) return emptySourceStructure();
	if (structures.length === 1) return structures[0];
	return { kind: "SOURCE_ITEMS", items: structures };
}

export function normalizeSourceDocumentStructure(value: unknown): SourceDocumentStructure | null {
	const candidate = record(value);
	if (
		!candidate ||
		candidate.kind !== "PARAGRAPHS" ||
		!onlyKeys(candidate, ["kind", "paragraphs"]) ||
		!Array.isArray(candidate.paragraphs) ||
		candidate.paragraphs.length === 0 ||
		candidate.paragraphs.length > MAX_DOCUMENT_PARAGRAPHS
	)
		return null;
	const paragraphs = Array.from(candidate.paragraphs, (value, index) => {
		const paragraph = record(value);
		return paragraph &&
			onlyKeys(paragraph, ["index", "text"]) &&
			paragraph.index === index &&
			typeof paragraph.text === "string" &&
			paragraph.text.trim() &&
			paragraph.text.length <= MAX_DOCUMENT_PARAGRAPH_TEXT
			? { index, text: paragraph.text }
			: null;
	});
	return paragraphs.every((paragraph): paragraph is SourceDocumentParagraph => paragraph !== null)
		? { kind: "PARAGRAPHS", paragraphs }
		: null;
}

export function serializeSourceDocumentStructure(value: unknown): string {
	const normalized = normalizeSourceDocumentStructure(value);
	if (!normalized) throw new Error("invalid_source_document_structure");
	return stableJson(normalized);
}

export function parseSourceDocumentStructureJson(value: unknown): {
	valid: boolean;
	structure: SourceDocumentStructure | null;
} {
	if (typeof value !== "string") return { valid: false, structure: null };
	try {
		const structure = normalizeSourceDocumentStructure(JSON.parse(value));
		return structure ? { valid: true, structure } : { valid: false, structure: null };
	} catch {
		return { valid: false, structure: null };
	}
}
