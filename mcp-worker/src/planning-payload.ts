// Representation only: no selection, classification, identity or completion decisions.
type Row = Record<string, unknown>;
const object = (value: unknown): Row =>
	value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
const records = (value: unknown): Row[] => (Array.isArray(value) ? value.map(object) : []);
const hasOwn = (value: object, key: PropertyKey) =>
	Object.prototype.hasOwnProperty.call(value, key);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const size = (value: unknown) => JSON.stringify(value).length;

function sharedDefaults(items: Row[]): Row {
	const defaults: Row = {};
	for (const key of Object.keys(items[0] ?? {})) {
		if (!items.every((item) => hasOwn(item, key))) continue;
		const values = new Map<string, { value: unknown; count: number }>();
		for (const item of items) {
			const encoded = JSON.stringify(item[key]);
			const entry = values.get(encoded) ?? { value: item[key], count: 0 };
			entry.count++;
			values.set(encoded, entry);
		}
		const best = [...values.values()].sort((a, b) => b.count - a.count)[0];
		// Only scalar defaults; never hide a list of independent evidence/work in metadata.
		if (
			best &&
			(best.value === null || typeof best.value !== "object") &&
			best.count > 1 &&
			best.count * (key.length + size(best.value) + 4) > key.length + size(best.value) + 12
		)
			defaults[key] = best.value;
	}
	return defaults;
}
function withoutDefaults(item: Row, defaults: Row): Row {
	return Object.fromEntries(
		Object.entries(item).filter(
			([key, value]) => !hasOwn(defaults, key) || !equal(value, defaults[key]),
		),
	);
}
function prefix(values: string[]): string {
	let common = values[0] ?? "";
	for (const value of values.slice(1)) {
		let n = 0;
		while (n < common.length && common[n] === value[n]) n++;
		common = common.slice(0, n);
	}
	// Never divide a Unicode surrogate pair.
	if (/[\uD800-\uDBFF]$/.test(common)) common = common.slice(0, -1);
	return common;
}

/** Losslessly factor repeated college provenance. Primary agenda work IDs stay literal. */
export function compactPlanningPayload(input: Row): Row {
	const out = { ...input };
	if (hasOwn(out, "planning_payload_format")) return out;
	out.planning_payload_format = "factored-college-v1";
	const evidence = object(input.planning_evidence);
	if (!Array.isArray(evidence.courses)) return out;
	const courses = [...evidence.courses];
	out.planning_evidence = { ...evidence, courses };
	for (const [index, value] of courses.entries()) {
		const original = object(value);
		if (!Array.isArray(original.college_work) || !original.college_work.length) continue;
		const course: Row = { ...original, college_work: structuredClone(original.college_work) };
		courses[index] = course;
		const work = records(course.college_work);
		const sources = new Map<string, Row[]>();
		const parents = new Map<Row, Row>();
		for (const item of work)
			for (const evidence of records(item.source_evidence)) {
				parents.set(evidence, item);
				const key = JSON.stringify([evidence.source_id, evidence.source_type]);
				const group = sources.get(key) ?? [];
				group.push(evidence);
				sources.set(key, group);
			}
		const workDefaults = sharedDefaults(work);
		// Primary identity and human instructions always stay beside each work item.
		for (const key of ["work_id", "title", "notes", "due_at", "late_until"])
			delete workDefaults[key];
		const dictionary: Row = {};
		let ordinal = 0;
		for (const entries of sources.values()) {
			if (entries.length < 2) continue;
			const parentFields: Row = {};
			for (const [field, parentField] of [
				["observed_title", "title"],
				["observed_due_at", "due_at"],
			]) {
				if (
					!entries.every(
						(entry) => hasOwn(entry, field) && hasOwn(parents.get(entry)!, parentField),
					)
				)
					continue;
				const saved = entries.reduce(
					(n, entry) =>
						n +
						(equal(entry[field], parents.get(entry)![parentField])
							? field.length + size(entry[field]) + 4
							: 0),
					0,
				);
				if (saved > field.length + parentField.length + 40)
					parentFields[field] = parentField;
			}
			let anchors: Row[] = [];
			try {
				anchors = entries.map((entry) => {
					if (typeof entry.source_anchor !== "string") throw Error("not string");
					const parsed = JSON.parse(entry.source_anchor);
					if (
						!parsed ||
						Array.isArray(parsed) ||
						typeof parsed !== "object" ||
						JSON.stringify(parsed) !== entry.source_anchor
					)
						throw Error("noncanonical anchor");
					return parsed;
				});
			} catch {
				anchors = [];
			}
			const anchorDefaults = anchors.length ? sharedDefaults(anchors) : {};
			const useAnchors =
				Object.keys(anchorDefaults).length > 0 &&
				anchors.every((anchor) => equal(Object.keys(anchor), Object.keys(anchors[0])));
			const defaults = sharedDefaults(entries);
			for (const key of Object.keys(parentFields)) delete defaults[key];
			if (useAnchors) delete defaults.source_anchor;
			const prefixes: Row = {};
			for (const key of ["evidence_id", "source_item_id"]) {
				if (
					hasOwn(defaults, key) ||
					!entries.every((item) => typeof item[key] === "string")
				)
					continue;
				const common = prefix(entries.map((item) => String(item[key])));
				if (common.length > 12 && common.length * (entries.length - 1) > key.length + 30)
					prefixes[key] = common;
			}
			if (!Object.keys(defaults).length && !Object.keys(prefixes).length) continue;
			const suffixAliases: Row = {};
			if (
				prefixes.evidence_id &&
				prefixes.source_item_id &&
				entries.every(
					(entry) =>
						String(entry.evidence_id).slice(String(prefixes.evidence_id).length) ===
						String(entry.source_item_id).slice(String(prefixes.source_item_id).length),
				)
			)
				suffixAliases.evidence_id = "source_item_id";
			const ref = `s${++ordinal}`;
			dictionary[ref] = {
				defaults,
				...(Object.keys(prefixes).length ? { id_prefixes: prefixes } : {}),
				...(Object.keys(suffixAliases).length ? { id_suffix_aliases: suffixAliases } : {}),
				...(Object.keys(parentFields).length ? { parent_fields: parentFields } : {}),
				...(useAnchors
					? { anchor_defaults: anchorDefaults, anchor_keys: Object.keys(anchors[0]) }
					: {}),
			};
			for (const [index, entry] of entries.entries()) {
				const compact = withoutDefaults(entry, defaults);
				for (const [key, parentField] of Object.entries(parentFields))
					if (equal(compact[key], parents.get(entry)![String(parentField)]))
						delete compact[key];
				if (useAnchors)
					compact.source_anchor = withoutDefaults(anchors[index], anchorDefaults);
				for (const [key, value] of Object.entries(prefixes))
					compact[key] = String(compact[key]).slice(String(value).length);
				for (const key of Object.keys(suffixAliases)) delete compact[key];
				for (const key of Object.keys(entry)) delete entry[key];
				Object.assign(entry, { evidence_source: ref }, compact);
			}
		}
		if (Object.keys(dictionary).length) course.college_evidence_sources = dictionary;
		// A labeled table removes repeated provenance keys; the final column holds sparse fields.
		const allEvidence = work.flatMap((item) => records(item.source_evidence));
		if (allEvidence.length > 1) {
			const columns = Object.keys(allEvidence[0]).filter((key) =>
				allEvidence.every((entry) => hasOwn(entry, key)),
			);
			const tableRows = allEvidence.map((entry) => [
				...columns.map((key) => entry[key]),
				Object.fromEntries(Object.entries(entry).filter(([key]) => !columns.includes(key))),
			]);
			const table = { columns: [...columns, "additional_fields"], rows: tableRows };
			if (size(table) + work.length * 24 < size(allEvidence)) {
				let index = 0;
				for (const item of work)
					if (Array.isArray(item.source_evidence)) {
						item.evidence_rows = records(item.source_evidence).map(() => index++);
						delete item.source_evidence;
					}
				course.college_evidence_table = table;
			}
		}
		if (Object.keys(workDefaults).length) {
			course.college_work_defaults = workDefaults;
			course.college_work = work.map((item) => withoutDefaults(item, workDefaults));
		}
	}
	return out;
}

/** Canonical expansion for deterministic equivalence checks and programmatic consumers. */
export function expandPlanningPayload(input: Row): Row {
	const out = structuredClone(input);
	if (out.planning_payload_format !== "factored-college-v1") return out;
	delete out.planning_payload_format;
	for (const course of records(object(out.planning_evidence).courses)) {
		const dictionary = object(course.college_evidence_sources);
		if (hasOwn(course, "college_work_defaults")) {
			course.college_work = records(course.college_work).map((item) => ({
				...object(course.college_work_defaults),
				...item,
			}));
			delete course.college_work_defaults;
		}
		const table = object(course.college_evidence_table);
		if (Object.keys(table).length) {
			const columns = (table.columns as string[]).slice(0, -1);
			const evidence = (table.rows as unknown[][]).map((row) => ({
				...Object.fromEntries(columns.map((key, index) => [key, row[index]])),
				...object(row[row.length - 1]),
			}));
			for (const item of records(course.college_work))
				if (Array.isArray(item.evidence_rows)) {
					item.source_evidence = item.evidence_rows.map((index) => {
						if (
							!Number.isInteger(index) ||
							Number(index) < 0 ||
							Number(index) >= evidence.length
						)
							throw Error("Invalid evidence row");
						return structuredClone(evidence[Number(index)]);
					});
					delete item.evidence_rows;
				}
			delete course.college_evidence_table;
		}
		for (const item of records(course.college_work))
			for (const evidence of records(item.source_evidence)) {
				if (!hasOwn(evidence, "evidence_source")) continue;
				const template = object(dictionary[String(evidence.evidence_source)]);
				if (!Object.keys(template).length) throw Error("Unknown college evidence source");
				const { evidence_source: _, ...rest } = evidence;
				const inherited = Object.fromEntries(
					Object.entries(object(template.parent_fields)).map(([key, parentField]) => [
						key,
						item[String(parentField)],
					]),
				);
				const expanded = { ...object(template.defaults), ...inherited, ...rest };
				if (hasOwn(template, "anchor_defaults")) {
					const anchor = {
						...object(template.anchor_defaults),
						...object(expanded.source_anchor),
					};
					// Preserve original JSON key order as well as values.
					const ordered = Object.fromEntries(
						(template.anchor_keys as string[])
							.filter((key) => hasOwn(anchor, key))
							.map((key) => [key, anchor[key]]),
					);
					expanded.source_anchor = JSON.stringify({ ...ordered, ...anchor });
				}
				for (const [key, field] of Object.entries(object(template.id_suffix_aliases)))
					expanded[key] = expanded[String(field)];
				for (const [key, value] of Object.entries(object(template.id_prefixes)))
					expanded[key] = String(value) + String(expanded[key]);
				for (const key of Object.keys(evidence)) delete evidence[key];
				Object.assign(evidence, expanded);
			}
		delete course.college_evidence_sources;
	}
	return out;
}
