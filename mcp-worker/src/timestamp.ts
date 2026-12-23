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
