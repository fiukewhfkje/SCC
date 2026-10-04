/** In-memory measurements only: no telemetry rows, payload contents or credentials. */
export function payloadProfile(value: Record<string, unknown>) {
	const started = performance.now();
	const serialized = JSON.stringify(value);
	const bytes = new TextEncoder().encode(serialized).byteLength;
	const serialization = performance.now() - started;
	const data = (value.data && typeof value.data === "object" ? value.data : value) as Record<
		string,
		unknown
	>;
	return {
		response_bytes: bytes,
		serialization_ms: serialization,
		section_bytes: Object.fromEntries(
			Object.entries(data).map(([key, section]) => [
				key,
				new TextEncoder().encode(JSON.stringify(section)).byteLength,
			]),
		),
	};
}
