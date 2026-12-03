export function lmsHash(value: string): string {
	let hash = 2_166_136_261;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = (hash * 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

export type DueClaim = { source_type: string; source_id: string; due_at: string };

export function dueResolutionMarker(claims: DueClaim[]): string {
	const ordered = [...claims].sort(
		(left, right) =>
			left.source_type.localeCompare(right.source_type) ||
			left.source_id.localeCompare(right.source_id) ||
			left.due_at.localeCompare(right.due_at),
	);
	const fingerprint = lmsHash(
		ordered
			.map(({ source_type, source_id, due_at }) => [source_type, source_id, due_at].join("|"))
			.join("\n"),
	);
	return `[SCC_DUE_RESOLUTION:${fingerprint}]`;
}

export function deadlineSet(values: unknown[]): string[] {
	const dates = values.map((value) => Date.parse(String(value ?? "")));
	return [
		...new Set(
			dates.filter(Number.isFinite).map((date) => new Date(date).toISOString().slice(0, 10)),
		),
	].sort();
}
