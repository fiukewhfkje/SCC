// Foreground Watch HTTPS -> Workers AI WebSocket bridge. Never persists audio or text.
// Sources and accounting assumptions: docs/watch-ai-dictation-2026-09-16.md.
export const DICTATION = {
	model: "@cf/deepgram/nova-3",
	dailyNeurons: 10_000,
	neuronsPerMinute: 836.36,
	sampleRate: 16_000,
	bytesPerSecond: 32_000, // mono signed PCM16 little endian
	startFraction: 0.95,
	stopFraction: 0.98,
	reservationSeconds: 5,
	maxChunkBytes: 64_000,
	idleMilliseconds: 20_000,
	finalizeMilliseconds: 4_000,
} as const;

export const SCC_KEYTERMS = [
	"AP Calculus BC",
	"AP Statistics",
	"AP Biology",
	"AP Physics 1",
	"AP Computer Science A",
	"AP CSA",
	"FRQ",
	"MCQ",
	"HOSA",
	"NHS",
	"Respondus",
	"Juicemind",
	"College Board",
	"Psych 1100",
	"Example High School",
	"kinematics",
	"lysosome",
	"endomembrane",
];
export const NOVA_OPTIONS = {
	encoding: "linear16",
	sample_rate: "16000",
	channels: "1",
	language: "en-US",
	interim_results: "true",
	punctuate: "true",
	smart_format: "true",
	numerals: "true",
	endpointing: "500",
	vad_events: "true",
	keyterm: SCC_KEYTERMS,
};
export interface DictationAI {
	run(
		model: string,
		input: Record<string, unknown>,
		options: { websocket: true },
	): Promise<Response>;
}
interface Usage {
	day: string;
	bytes: number;
}
interface Session {
	id: string;
	day: string;
	socket?: WebSocket;
	sequence: number;
	lastHash?: string;
	finalText: string;
	interimText: string;
	finalEnd: number;
	state: "listening" | "finishing" | "finished" | "failed";
	error?: string;
	reason?: string;
	remaining: number;
	lastAudio: number;
	receivedBytes: number;
	startedAt: number;
	timer?: ReturnType<typeof setTimeout>;
	deadline?: ReturnType<typeof setTimeout>;
	closed: Promise<void>;
	resolveClosed: () => void;
}
export function utcDay(now: number): string {
	return new Date(now).toISOString().slice(0, 10);
}
export function quotaFor(bytes: number, day: string) {
	const neurons = (bytes / DICTATION.bytesPerSecond / 60) * DICTATION.neuronsPerMinute;
	return {
		day,
		percent: Math.min(100, (neurons / DICTATION.dailyNeurons) * 100),
		canStart: neurons < DICTATION.dailyNeurons * DICTATION.startFraction,
		resetAt: new Date(Date.parse(day + "T00:00:00Z") + 86_400_000).toISOString(),
	};
}
export function joinTranscript(left: string, right: string): string {
	if (!right) return left;
	if (!left) return right;
	return left + (/\s$/.test(left) || /^[,.;:!?\s]/.test(right) ? "" : " ") + right;
}
export function applyNovaResult(
	session: Pick<Session, "finalText" | "interimText" | "finalEnd">,
	message: any,
) {
	if (message.type !== "Results") return;
	const text = message.channel?.alternatives?.[0]?.transcript;
	if (
		typeof text !== "string" ||
		!Number.isFinite(message.start) ||
		!Number.isFinite(message.duration)
	)
		return;
	const end = message.start + message.duration;
	// Ignore retransmitted/late segments without deduplicating legitimate repeated words.
	if (end <= session.finalEnd || message.start < session.finalEnd - 0.01) return;
	if (message.is_final === true) {
		session.finalText = joinTranscript(session.finalText, text.trim());
		session.interimText = "";
		session.finalEnd = end;
	} else session.interimText = text.trim();
}

// Owned only by the named dictation instance of the existing DO namespace.
// Serializing requests covers upstream connection awaits and quota reservations.
export class DictationService {
	private current?: Session;
	private serial: Promise<unknown> = Promise.resolve();
	private storage: DurableObjectStorage;
	private ai: DictationAI;
	private now: () => number;
	constructor(storage: DurableObjectStorage, ai: DictationAI, now: () => number = Date.now) {
		this.storage = storage;
		this.ai = ai;
		this.now = now;
	}
	fetch(request: Request): Promise<Response> {
		const next = this.serial.then(() => this.handle(request));
		this.serial = next.catch(() => {});
		return next;
	}
	private async usage(): Promise<Usage> {
		const day = utcDay(this.now());
		const saved = await this.storage.get<Usage>("dictation:usage");
		return saved?.day === day ? saved : { day, bytes: 0 };
	}
	private async quota() {
		const used = await this.usage();
		return quotaFor(
			used.bytes - (this.current?.day === used.day ? this.current.remaining : 0),
			used.day,
		);
	}
	private async snapshot(s: Session) {
		return {
			id: s.id,
			sequence: s.sequence,
			finalText: s.finalText,
			interimText: s.interimText,
			state: s.state,
			error: s.error,
			reason: s.reason,
			quota: await this.quota(),
		};
	}
	private json(value: unknown, status = 200) {
		return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
	}
	private async handle(request: Request): Promise<Response> {
		const url = new URL(request.url);
		const action = url.pathname.split("/").pop();
		if (action === "quota" && request.method === "GET") return this.json(await this.quota());
		if (request.method !== "POST") return this.json({ error: "Not found" }, 404);
		if (action === "start") return this.start();
		const s = this.current;
		if (!s || url.searchParams.get("id") !== s.id)
			return this.json({ error: "Session expired" }, 410);
		if (action === "cancel") {
			this.close(s, "finished");
			s.finalText = "";
			s.interimText = "";
			await this.settle(s);
			return this.json(await this.snapshot(s));
		}
		if (action === "finish") {
			await this.finish(s);
			return this.json(await this.snapshot(s));
		}
		if (action !== "audio") return this.json({ error: "Not found" }, 404);
		if (Number(request.headers.get("content-length")) > DICTATION.maxChunkBytes)
			return this.json({ error: "Audio chunk too large" }, 413);
		// Read a bounded body even when Content-Length is absent/untrusted.
		const reader = request.body?.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		if (reader)
			for (;;) {
				const { done, value } = await reader.read();
				if (done) break;
				size += value.byteLength;
				if (size > DICTATION.maxChunkBytes) {
					await reader.cancel();
					return this.json({ error: "Audio chunk too large" }, 413);
				}
				chunks.push(value);
			}
		if (!size || size % 2) return this.json({ error: "Invalid PCM16 audio" }, 400);
		const audio = new Uint8Array(size);
		let offset = 0;
		for (const chunk of chunks) {
			audio.set(chunk, offset);
			offset += chunk.length;
		}
		const sequence = Number(url.searchParams.get("seq"));
		const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", audio)))
			.map((b) => b.toString(16).padStart(2, "0"))
			.join("");
		if (sequence === s.sequence && hash === s.lastHash)
			return this.json(await this.snapshot(s));
		if (!Number.isSafeInteger(sequence) || sequence !== s.sequence + 1)
			return this.json({ error: "Audio sequence conflict" }, 409);
		if (s.state !== "listening") return this.json(await this.snapshot(s));
		if (utcDay(this.now()) !== s.day) {
			await this.finish(s, "Daily quota reset");
			return this.json(await this.snapshot(s));
		}
		// Prevent a credential-bearing client from flooding hours of audio in seconds.
		if (
			s.receivedBytes + size >
			((this.now() - s.startedAt + 4000) / 1000) * DICTATION.bytesPerSecond
		)
			return this.json({ error: "Audio arrived too quickly" }, 400);
		const used = await this.usage();
		const ceiling =
			Math.floor(
				(((DICTATION.dailyNeurons * DICTATION.stopFraction) / DICTATION.neuronsPerMinute) *
					60 *
					DICTATION.bytesPerSecond) /
					2,
			) * 2;
		const available = Math.max(0, ceiling - used.bytes + s.remaining);
		const accepted = Math.min(size, available);
		if (accepted > s.remaining) {
			const reserve = Math.min(
				ceiling - used.bytes,
				Math.max(
					accepted - s.remaining,
					DICTATION.reservationSeconds * DICTATION.bytesPerSecond,
				),
			);
			// Durable before forwarding. A crash can overcount at most five seconds;
			// it cannot lose accepted usage and reopen quota after eviction.
			await this.storage.put("dictation:usage", {
				day: used.day,
				bytes: used.bytes + reserve,
			});
			s.remaining += reserve;
		}
		try {
			if (accepted) {
				s.socket!.send(audio.slice(0, accepted));
				s.remaining -= accepted;
				s.receivedBytes += accepted;
			}
			s.sequence = sequence;
			s.lastHash = hash;
			s.lastAudio = this.now();
			if (accepted < size || accepted === available)
				await this.finish(s, "Daily AI limit reached");
		} catch {
			this.close(s, "failed", "AI connection lost. Use text input or try again.");
			await this.settle(s);
		}
		return this.json(await this.snapshot(s));
	}
	private async start(): Promise<Response> {
		if (this.current && ["listening", "finishing"].includes(this.current.state))
			return this.json({ error: "AI dictation is already in use" }, 409);
		if (this.current) {
			clearTimeout(this.current.timer);
			await this.settle(this.current);
		}
		const used = await this.usage();
		if (!quotaFor(used.bytes, used.day).canStart)
			return this.json(
				{ error: "Daily AI limit reached. Use text input.", quota: await this.quota() },
				429,
			);
		let resolveClosed!: () => void;
		const s: Session = {
			id: crypto.randomUUID(),
			day: used.day,
			sequence: -1,
			finalText: "",
			interimText: "",
			finalEnd: -1,
			state: "listening",
			remaining: 0,
			lastAudio: this.now(),
			receivedBytes: 0,
			startedAt: this.now(),
			closed: new Promise<void>((resolve) => {
				resolveClosed = resolve;
			}),
			resolveClosed: () => resolveClosed(),
		};
		this.current = s;
		try {
			// SDK binding uses Cloudflare-managed auth; no account token reaches the Watch.
			// Full keyterm arrays are supported (cloudflare/agents PR #2004).
			const connection = this.ai.run(DICTATION.model, NOVA_OPTIONS, { websocket: true });
			void connection
				.then((response) => {
					if (s.state === "failed" && response.webSocket) {
						response.webSocket.accept();
						response.webSocket.close(1000, "Open timed out");
					}
				})
				.catch(() => {});
			let timeout: ReturnType<typeof setTimeout> | undefined;
			const response = await Promise.race([
				connection,
				new Promise<never>((_, reject) => {
					timeout = setTimeout(() => reject(new Error("timeout")), 8000);
				}),
			]).finally(() => clearTimeout(timeout));
			if (!response.webSocket) throw new Error("No upstream socket");
			s.socket = response.webSocket;
			s.socket.accept();
			s.socket.addEventListener("message", (event) => {
				if (!["listening", "finishing"].includes(s.state) || typeof event.data !== "string")
					return;
				try {
					const message = JSON.parse(event.data);
					if (message.type === "Error")
						this.close(s, "failed", "AI unavailable. Use text input or try again.");
					else if (message.type === "Metadata" && s.state === "finishing")
						this.close(s, "finished");
					else applyNovaResult(s, message);
				} catch {
					this.close(s, "failed", "AI returned an invalid response.");
				}
			});
			s.socket.addEventListener("close", () =>
				this.close(
					s,
					"failed",
					"AI connection closed before confirming final words. Review the text.",
				),
			);
			s.socket.addEventListener("error", () =>
				this.close(s, "failed", "AI connection lost. Use text input or try again."),
			);
			const tick = () => {
				if (s.state !== "listening") return;
				if (
					utcDay(this.now()) !== s.day ||
					this.now() - s.lastAudio >= DICTATION.idleMilliseconds
				) {
					const work = this.serial.then(() => this.finish(s, "Dictation stopped"));
					this.serial = work.catch(() => {});
				} else s.timer = setTimeout(tick, 1000);
			};
			s.timer = setTimeout(tick, 1000);
			// The handshake and every active session have bounded lifetimes.
			return this.json(await this.snapshot(s));
		} catch {
			this.close(s, "failed", "AI unavailable. Use text input or try again.");
			return this.json({ error: s.error }, 503);
		}
	}
	private close(s: Session, state: "finished" | "failed", error?: string) {
		if (s.state === "failed" || s.state === "finished") return;
		s.state = state;
		s.error = error;
		s.interimText = "";
		clearTimeout(s.timer);
		clearTimeout(s.deadline);
		try {
			s.socket?.close(1000, "Session ended");
		} catch {}
		s.resolveClosed();
		// Retain an idempotent final response briefly, then drop session text.
		s.timer = setTimeout(() => {
			const cleanup = this.serial.then(async () => {
				await this.settle(s);
				if (this.current === s) this.current = undefined;
			});
			this.serial = cleanup.catch(() => {});
		}, 30_000);
	}
	private async settle(s: Session) {
		if (!s.remaining) return;
		const used = await this.usage();
		if (used.day === s.day)
			await this.storage.put("dictation:usage", {
				day: used.day,
				bytes: Math.max(0, used.bytes - s.remaining),
			});
		s.remaining = 0;
	}
	private async finish(s: Session, reason?: string) {
		if (s.state === "listening") {
			s.state = "finishing";
			s.reason = reason;
			clearTimeout(s.timer);
			s.deadline = setTimeout(
				() => this.close(s, "failed", "Final words were not confirmed. Review the text."),
				DICTATION.finalizeMilliseconds,
			);
			try {
				s.socket?.send(JSON.stringify({ type: "CloseStream" }));
			} catch {
				this.close(s, "failed", "AI connection lost. Review the text.");
			}
		}
		await s.closed;
		await this.settle(s);
	}
}
