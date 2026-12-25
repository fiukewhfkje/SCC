export function isIsoDateKey(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const date = new Date(`${value}T12:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function healthEvidenceTime(row: Record<string, unknown>): number {
	for (const value of [row.last_attempt_at, row.updated_at, row.last_success_at]) {
		const candidate =
			typeof value === "string"
				? value.trim()
				: typeof value === "number" || typeof value === "boolean"
					? String(value).trim()
					: "";
		const parsed = Date.parse(candidate);
		if (Number.isFinite(parsed)) return parsed;
	}
	return 0;
}

export function isExactTimestamp(text: unknown): text is string {
	return (
		typeof text === "string" &&
		/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,9})?)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(
			text,
		) &&
		Number.isFinite(Date.parse(text)) &&
		new Date(`${text.slice(0, 10)}T12:00:00Z`).toISOString().slice(0, 10) ===
			text.slice(0, 10) &&
		Number(text.slice(11, 13)) <= 23
	);
}
