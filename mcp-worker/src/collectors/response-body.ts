export class ResponseTooLargeError extends Error {
	constructor() {
		super("response_too_large");
	}
}

async function consumeBoundedBody(
	response: Response,
	maxBytes: number,
	consume: (chunk: Uint8Array) => void,
	signal?: AbortSignal,
): Promise<number> {
	const reader = response.body?.getReader();
	if (!reader) return 0;
	let length = 0;
	const cancel = () => {
		void reader.cancel().catch(() => {});
	};
	signal?.addEventListener("abort", cancel, { once: true });
	try {
		for (;;) {
			signal?.throwIfAborted();
			const { done, value } = await reader.read();
			signal?.throwIfAborted();
			if (done) return length;
			length += value.byteLength;
			if (length > maxBytes) throw new ResponseTooLargeError();
			if (value.byteLength) consume(value);
		}
	} catch (error) {
		cancel();
		throw error;
	} finally {
		signal?.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

export async function readBoundedBytes(
	response: Response,
	maxBytes: number,
	signal?: AbortSignal,
): Promise<Uint8Array> {
	const chunks: Uint8Array[] = [];
	const length = await consumeBoundedBody(
		response,
		maxBytes,
		(chunk) => chunks.push(chunk),
		signal,
	);
	if (chunks.length === 1) return chunks[0];
	const bytes = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

export async function readBoundedText(
	response: Response,
	maxChars: number,
	signal?: AbortSignal,
): Promise<string> {
	const decoder = new TextDecoder();
	const parts: string[] = [];
	let length = 0;
	const append = (part: string) => {
		length += part.length;
		if (length > maxChars) throw new ResponseTooLargeError();
		if (part) parts.push(part);
	};
	// UTF-8 uses at most three bytes per UTF-16 code unit, plus a possible BOM.
	await consumeBoundedBody(
		response,
		maxChars * 3 + 3,
		(chunk) => {
			if (chunk.byteLength > (maxChars - length) * 3 + 3) throw new ResponseTooLargeError();
			for (let offset = 0; offset < chunk.byteLength; ) {
				const end = Math.min(
					chunk.byteLength,
					offset + 16_384,
					offset + maxChars - length + 4,
				);
				append(decoder.decode(chunk.subarray(offset, end), { stream: true }));
				offset = end;
			}
		},
		signal,
	);
	append(decoder.decode());
	return parts.join("");
}

export async function withRequestDeadline<T>(
	request: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 30_000);
	try {
		return await request(controller.signal);
	} finally {
		clearTimeout(timer);
	}
}
