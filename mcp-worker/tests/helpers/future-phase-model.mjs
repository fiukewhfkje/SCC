import { createHash } from "node:crypto";

export const READ_MODES = Object.freeze({
	GOOGLE_PRIMARY: "GOOGLE_PRIMARY",
	SHADOW: "SHADOW",
	SQLITE_PRIMARY: "SQLITE_PRIMARY_WITH_GOOGLE_FALLBACK",
});

export function parseReadMode(value) {
	return Object.values(READ_MODES).includes(value) ? value : READ_MODES.GOOGLE_PRIMARY;
}

export function selectReadAuthority({ mode, killSwitch = false, googleAvailable, sqlite = {} }) {
	const selectedMode = parseReadMode(mode);
	if (selectedMode !== READ_MODES.SQLITE_PRIMARY || killSwitch) {
		return googleAvailable
			? {
					authority: "GOOGLE",
					fallback: false,
					reason: killSwitch ? "KILL_SWITCH" : selectedMode,
				}
			: { authority: "ERROR", fallback: false, reason: "GOOGLE_UNAVAILABLE" };
	}
	const sqliteEligible = Boolean(
		sqlite.available &&
		sqlite.resultValid &&
		sqlite.mirrorInSync &&
		!sqlite.mirrorPending &&
		sqlite.cutoverCertified &&
		!sqlite.blockingDivergence,
	);
	if (sqliteEligible) return { authority: "SQLITE", fallback: false, reason: "ELIGIBLE" };
	if (googleAvailable)
		return { authority: "GOOGLE", fallback: true, reason: "SQLITE_INELIGIBLE" };
	return { authority: "ERROR", fallback: false, reason: "NO_HEALTHY_AUTHORITY" };
}

function stable(value) {
	if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
	if (value && typeof value === "object")
		return `{${Object.entries(value)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, child]) => `${JSON.stringify(key)}:${stable(child)}`)
			.join(",")}}`;
	return JSON.stringify(value);
}

function requestHash(value) {
	return createHash("sha256").update(stable(value)).digest("hex");
}

export class FutureManualAuthorityModel {
	constructor() {
		this.generation = 0;
		this.googleGeneration = 0;
		this.manualState = new Map();
		this.manualNotes = new Map();
		this.legacyManualDone = new Map();
		this.receipts = new Map();
		this.outbox = new Map();
	}

	#mutate({ mutationId, operation, payload, entityVersion, failBeforeCommit, apply }) {
		if (!mutationId || !operation) throw new Error("mutation identity is required");
		const hash = requestHash({ operation, payload });
		const priorReceipt = this.receipts.get(mutationId);
		if (priorReceipt) {
			if (priorReceipt.requestHash !== hash) throw new Error("IDEMPOTENCY_CONFLICT");
			return { ...structuredClone(priorReceipt.result), replay: true };
		}
		if (failBeforeCommit) throw new Error("SQLITE_TRANSACTION_FAILED");
		const nextGeneration = this.generation + 1;
		const result = apply(nextGeneration, entityVersion);
		this.generation = nextGeneration;
		const saved = { ...result, generation: nextGeneration, replay: false };
		this.receipts.set(mutationId, { requestHash: hash, result: structuredClone(saved) });
		this.outbox.set(nextGeneration, {
			generation: nextGeneration,
			mutationId,
			operation,
			attempts: 0,
			status: "PENDING",
		});
		return structuredClone(saved);
	}

	setWorkStatus({
		mutationId,
		workId,
		status,
		expectedVersion,
		dueOverrideAt = "",
		requirementOverride = "",
		titleOverride = "",
		manualNoteAppend = "",
		failBeforeCommit = false,
	}) {
		if (!workId || !["DONE", "NOT_DONE"].includes(status)) throw new Error("VALIDATION_FAILED");
		return this.#mutate({
			mutationId,
			operation: "set_work_status",
			payload: {
				workId,
				status,
				expectedVersion,
				dueOverrideAt,
				requirementOverride,
				titleOverride,
				manualNoteAppend,
			},
			failBeforeCommit,
			apply: (generation) => {
				const prior = this.manualState.get(workId) ?? {
					workId,
					status: "NOT_DONE",
					manualNote: "",
					version: 0,
				};
				if (expectedVersion !== undefined && expectedVersion !== prior.version)
					throw new Error("STALE_VERSION");
				const lines = prior.manualNote ? prior.manualNote.split("\n") : [];
				if (manualNoteAppend && !lines.includes(manualNoteAppend))
					lines.push(manualNoteAppend);
				const semantic = {
					workId,
					status,
					dueOverrideAt,
					requirementOverride,
					titleOverride,
					manualNote: lines.join("\n"),
				};
				const changed = Object.entries(semantic).some(
					([key, value]) => prior[key] !== value,
				);
				const next = changed
					? { ...semantic, version: prior.version + 1, generation }
					: prior;
				this.manualState.set(workId, next);
				return { operation: "set_work_status", changed, manualState: next };
			},
		});
	}

	setManualNote({ mutationId, sourceRef, note, failBeforeCommit = false }) {
		if (!sourceRef || !note?.trim()) throw new Error("VALIDATION_FAILED");
		const normalized = note.replace(/\s+/g, " ").trim();
		return this.#mutate({
			mutationId,
			operation: "set_manual_note",
			payload: { sourceRef, note: normalized },
			failBeforeCommit,
			apply: (generation) => {
				const prior = this.manualNotes.get(sourceRef) ?? {
					sourceRef,
					note: "",
					version: 0,
				};
				const lines = prior.note ? prior.note.split("\n") : [];
				if (!lines.includes(normalized)) lines.push(normalized);
				const changed = lines.join("\n") !== prior.note;
				const next = changed
					? { sourceRef, note: lines.join("\n"), version: prior.version + 1, generation }
					: prior;
				this.manualNotes.set(sourceRef, next);
				return { operation: "set_manual_note", changed, manualNote: next };
			},
		});
	}

	setLegacyManualDone({ mutationId, itemKey, done, failBeforeCommit = false }) {
		if (!itemKey || typeof done !== "boolean") throw new Error("VALIDATION_FAILED");
		return this.#mutate({
			mutationId,
			operation: done ? "mark_done" : "unmark_done",
			payload: { itemKey, done },
			failBeforeCommit,
			apply: (generation) => {
				const prior = this.legacyManualDone.get(itemKey);
				const changed = !prior || prior.done !== done;
				const next = changed
					? { itemKey, done, version: (prior?.version ?? 0) + 1, generation }
					: prior;
				this.legacyManualDone.set(itemKey, next);
				return { operation: done ? "mark_done" : "unmark_done", changed, manualDone: next };
			},
		});
	}

	deliverGoogle(generation, { fail = false } = {}) {
		if (generation <= this.googleGeneration) {
			this.outbox.delete(generation);
			return { status: "STALE_REJECTED", googleGeneration: this.googleGeneration };
		}
		const entry = this.outbox.get(generation);
		if (!entry) return { status: "ALREADY_DELIVERED" };
		entry.attempts += 1;
		if (fail) {
			entry.status = "FAILED";
			return { status: "FAILED", authoritativeGeneration: this.generation };
		}
		this.googleGeneration = generation;
		for (const queuedGeneration of [...this.outbox.keys()])
			if (queuedGeneration <= generation) this.outbox.delete(queuedGeneration);
		return { status: "APPLIED", googleGeneration: this.googleGeneration };
	}

	refreshSources() {
		return {
			manualState: structuredClone([...this.manualState.values()]),
			manualNotes: structuredClone([...this.manualNotes.values()]),
			legacyManualDone: structuredClone([...this.legacyManualDone.values()]),
		};
	}
}

export function rollbackReadiness({
	writesPaused,
	pendingOutbox,
	sqliteGeneration,
	googleGeneration,
	manualHashesMatch,
}) {
	if (!writesPaused) return { safe: false, reason: "WRITES_NOT_PAUSED" };
	if (pendingOutbox) return { safe: false, reason: "GOOGLE_MIRROR_PENDING" };
	if (googleGeneration < sqliteGeneration) return { safe: false, reason: "GOOGLE_BEHIND_SQLITE" };
	if (!manualHashesMatch) return { safe: false, reason: "MANUAL_STATE_DIVERGED" };
	return { safe: true, reason: "CONVERGED" };
}

export function estimateDailyBudget({
	getContextCalls,
	rowsPerContext,
	collectorMirrorWrites,
	manualMutations,
	rowsPerManualMutation,
	observabilityWrites = 0,
}) {
	const rowsRead = getContextCalls * rowsPerContext;
	const rowsWritten =
		collectorMirrorWrites + manualMutations * rowsPerManualMutation + observabilityWrites;
	return {
		rowsRead,
		rowsWritten,
		freeReadPercent: (rowsRead / 5_000_000) * 100,
		freeWritePercent: (rowsWritten / 100_000) * 100,
	};
}
