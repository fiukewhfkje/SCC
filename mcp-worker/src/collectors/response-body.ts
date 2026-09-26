// Bound decoded content while streaming, including responses without Content-Length.
export class ResponseTooLargeError extends Error {
	constructor() {
		super("response_too_large");
	}
}

export async function readBoundedText(response: Response, maxChars: number): Promise<string> {
	const reader = response.body?.getReader();
	if (!reader) return "";
	const decoder = new TextDecoder();
	let text = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			text += done ? decoder.decode() : decoder.decode(value, { stream: true });
			if (text.length > maxChars) {
				await reader.cancel().catch(() => {});
				throw new ResponseTooLargeError();
			}
			if (done) return text;
		}
	} finally {
		reader.releaseLock();
	}
}
