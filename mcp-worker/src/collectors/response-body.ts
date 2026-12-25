export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
	return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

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

async function consumeBoundedUtf8(
	response: Response,
	maxChars: number,
	collectBytes: boolean,
	signal?: AbortSignal,
	maxBytes = maxChars * 3 + 3,
): Promise<{ bytes: Uint8Array; text: string }> {
	const decoder = new TextDecoder();
	const parts: string[] = [];
	const chunks: Uint8Array[] = [];
	let length = 0;
	const append = (part: string) => {
		length += part.length;
		if (length > maxChars) throw new ResponseTooLargeError();
		if (part) parts.push(part);
	};
	// UTF-8 uses at most three bytes per UTF-16 code unit, plus a possible BOM.
	const totalBytes = await consumeBoundedBody(
		response,
		maxBytes,
		(chunk) => {
			if (chunk.byteLength > (maxChars - length) * 3 + 3) throw new ResponseTooLargeError();
			if (collectBytes) chunks.push(chunk);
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
	let bytes: Uint8Array = new Uint8Array(0);
	if (collectBytes) {
		if (chunks.length === 1) bytes = chunks[0];
		else {
			bytes = new Uint8Array(totalBytes);
			let offset = 0;
			for (const chunk of chunks) {
				bytes.set(chunk, offset);
				offset += chunk.byteLength;
			}
		}
	}
	return { bytes, text: parts.join("") };
}

export async function readBoundedUtf8(
	response: Response,
	maxChars: number,
	signal?: AbortSignal,
): Promise<{ bytes: Uint8Array; text: string }> {
	return consumeBoundedUtf8(response, maxChars, true, signal);
}

export async function readBoundedText(
	response: Response,
	maxChars: number,
	signal?: AbortSignal,
	maxBytes?: number,
): Promise<string> {
	return (await consumeBoundedUtf8(response, maxChars, false, signal, maxBytes)).text;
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
