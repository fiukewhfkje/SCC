export function jsonResponse(value, status = 200, headers = {}) {
	return new Response(JSON.stringify(value), {
		status,
		headers: { "Content-Type": "application/json", ...headers },
	});
}

export async function withFetch(mock, callback) {
	const original = globalThis.fetch;
	globalThis.fetch = mock;
	try {
		return await callback();
	} finally {
		globalThis.fetch = original;
	}
}
