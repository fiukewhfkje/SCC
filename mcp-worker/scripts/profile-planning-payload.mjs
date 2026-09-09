// Offline, read-only profiler. Only aggregate sizes leave the private capture.
import fs from "node:fs";
const raw = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const data = raw.structuredContent?.data ?? raw;
const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const totals = {};
const add = (group, key, value) => {
	const bucket = (totals[group] ??= {});
	bucket[key] = (bucket[key] ?? 0) + bytes(value);
};
const strings = new Map();
const categories = {};
const metadataFields = Object.fromEntries(
	[
		"provider_metadata",
		"source_metadata",
		"source_id",
		"source_ref",
		"course_name",
		"section_id",
		"source_url",
		"source_name",
		"source_anchor",
	].map((key) => [key, 0]),
);
function visit(value, path = []) {
	if (Array.isArray(value)) {
		for (const item of value) visit(item, path);
		return;
	}
	if (value && typeof value === "object") {
		for (const [key, item] of Object.entries(value)) {
			if (Object.hasOwn(metadataFields, key)) metadataFields[key] += bytes(item);
			visit(item, [...path, key]);
		}
		return;
	}
	const key = path.at(-1) ?? "";
	let category = "other_values";
	if (value === null || value === "" || value === false) category = "null_empty_false";
	else if (/url/i.test(key) || (typeof value === "string" && /^https?:\/\//.test(value)))
		category = "urls";
	else if (/(_id|_key|_ref)$/.test(key)) category = "identifiers";
	else if (/(_at|date|time)/.test(key)) category = "dates_timestamps";
	else if (/text|title|description|note/.test(key)) category = "human_text";
	categories[category] = (categories[category] ?? 0) + bytes(value);
	if (typeof value === "string") strings.set(value, (strings.get(value) ?? 0) + 1);
}
visit(data);
for (const [key, value] of Object.entries(data)) add("top_level", key, value);
for (const course of data.planning_evidence.courses) {
	for (const [key, value] of Object.entries(course)) add("course_fields", key, value);
	for (const work of course.college_work ?? []) {
		for (const [key, value] of Object.entries(work)) add("college_fields", key, value);
		for (const evidence of work.source_evidence ?? [])
			for (const [key, value] of Object.entries(evidence))
				add("college_evidence_fields", key, value);
	}
	for (const source of course.teacher_sources ?? [])
		for (const row of [...(source.rows ?? []), ...(source.document_context ?? [])]) {
			for (const [key, value] of Object.entries(row)) add("teacher_fields", key, value);
			if (typeof row.text === "string") add("teacher_text_detail", "raw_row_text", row.text);
			for (const value of Object.values(row.columns ?? {}))
				add("teacher_text_detail", "column_cell_text", value);
			for (const cell of row.structure?.cells ?? []) {
				if (typeof cell.text === "string")
					add("teacher_text_detail", "structured_cell_text", cell.text);
				if (typeof cell.header === "string")
					add("teacher_text_detail", "cell_headers", cell.header);
			}
			for (const paragraph of row.structure?.paragraphs ?? [])
				if (typeof paragraph.text === "string")
					add("teacher_text_detail", "paragraph_text", paragraph.text);
			for (const key of Object.keys(row.columns ?? {}))
				add("teacher_text_detail", "column_headers", key);
			for (const [key, value] of Object.entries(row.structure ?? {}))
				add("teacher_structure_fields", key, value);
			if (row.source_authority === "HISTORICAL") add("historical", "whole_rows", row);
		}
}
const leafBytes = Object.values(categories).reduce((a, b) => a + b, 0);
const report = {
	data_bytes: bytes(data),
	tool_bytes: bytes(raw),
	envelope_bytes: bytes(raw) - bytes(data),
	ranked_sections: Object.fromEntries(
		Object.entries(totals).map(([k, v]) => [
			k,
			Object.fromEntries(Object.entries(v).sort((a, b) => b[1] - a[1])),
		]),
	),
	disjoint_value_categories: categories,
	recursive_metadata_field_values: metadataFields,
	keys_containers_separators_bytes: bytes(data) - leafBytes,
	repeated_exact_string_value_bytes: [...strings].reduce(
		(n, [value, count]) => n + (count - 1) * bytes(value),
		0,
	),
	note: "Section sizes overlap across levels and exclude parent keys/separators. Leaf categories plus keys/containers/separators partition data bytes. Repeated-string bytes overlap categories and are an opportunity estimate, not automatically removable facts.",
};
console.log(JSON.stringify(report, null, 2));
