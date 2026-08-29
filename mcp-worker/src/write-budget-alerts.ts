import type {
	WriteBudgetMode,
	WriteBudgetOperation,
	WriteBudgetProfileName,
	WriteBudgetStatus,
} from "./write-budget.ts";

export type WriteBudgetAlertCode =
	| "WRITE_BUDGET_WARNING"
	| "WRITE_BUDGET_DEGRADED"
	| "WRITE_BUDGET_EXHAUSTED"
	| "WRITE_BUDGET_STATE_INVALID";

export type WriteBudgetAlertEvent = {
	event_id: string;
	event_type: "WRITE_BUDGET_STATE_TRANSITION" | "WRITE_BUDGET_STATE_INVALID";
	code: WriteBudgetAlertCode;
	active_profile: WriteBudgetProfileName;
	previous_state: WriteBudgetMode | "UNKNOWN";
	breaker_state: WriteBudgetMode | "INVALID";
	current_accounting_period: string | null;
	accounted_usage: number | null;
	relevant_threshold: number | null;
	operation_category: string | null;
	source: string | null;
	timestamp: string;
	error: string | null;
	reason: string;
};

/**
 * Synchronous by design: an adapter that performs asynchronous delivery must take ownership of
 * its runtime lifecycle (for example by passing a Promise to waitUntil) before returning.
 */
export interface WriteBudgetAlertTransport {
	publish(event: WriteBudgetAlertEvent): void;
}

export class ConsoleWriteBudgetAlertTransport implements WriteBudgetAlertTransport {
	publish(event: WriteBudgetAlertEvent): void {
		console.error("WRITE_BUDGET_ALERT", event);
	}
}

type InvalidBudgetContext = {
	period?: string | null;
	usage?: number | null;
	operation?: WriteBudgetOperation;
	reason: string;
	error: string;
	timestamp: Date;
};

function transitionCode(mode: WriteBudgetMode): WriteBudgetAlertCode | null {
	if (mode === "WARNING") return "WRITE_BUDGET_WARNING";
	if (mode === "DEGRADED") return "WRITE_BUDGET_DEGRADED";
	if (mode === "HARD_STOP") return "WRITE_BUDGET_EXHAUSTED";
	return null;
}

function relevantThreshold(status: WriteBudgetStatus): number | null {
	if (status.mode === "WARNING") return status.warning_limit;
	if (status.mode === "DEGRADED") return status.degraded_limit;
	if (status.mode === "HARD_STOP") return status.hard_limit;
	return null;
}

function shouldAlert(previous: WriteBudgetMode, current: WriteBudgetMode): boolean {
	if (current === "WARNING") return previous === "NORMAL";
	if (current === "DEGRADED") return previous === "NORMAL" || previous === "WARNING";
	if (current === "HARD_STOP") return previous !== "HARD_STOP";
	return false;
}

/**
 * Per-Durable-Object transition tracker. It writes no SQLite/KV/application state. Event IDs give a
 * future external transport an idempotency key, while the in-memory state suppresses hot-loop
 * repeats and permits a new alert after a genuine recovery to NORMAL.
 */
export class WriteBudgetAlerter {
	private readonly profile: WriteBudgetProfileName;
	private readonly transport: WriteBudgetAlertTransport;
	private lastMode: WriteBudgetMode = "NORMAL";
	private invalidActive = false;
	private dispatching = false;

	constructor(
		profile: WriteBudgetProfileName,
		transport: WriteBudgetAlertTransport = new ConsoleWriteBudgetAlertTransport(),
	) {
		this.profile = profile;
		this.transport = transport;
	}

	observe(
		status: WriteBudgetStatus,
		operation: WriteBudgetOperation | undefined,
		timestamp: Date,
		reason?: string,
	): void {
		this.invalidActive = false;
		const previous = this.lastMode;
		this.lastMode = status.mode;
		if (!shouldAlert(previous, status.mode)) return;
		const code = transitionCode(status.mode);
		if (!code) return;
		const isoTimestamp = timestamp.toISOString();
		this.deliver({
			event_id: this.eventId(
				status.period,
				status.mode,
				`${status.updated_at}:${status.last_recovery_at ?? "none"}`,
			),
			event_type: "WRITE_BUDGET_STATE_TRANSITION",
			code,
			active_profile: status.profile,
			previous_state: previous,
			breaker_state: status.mode,
			current_accounting_period: status.period,
			accounted_usage: status.used_rows,
			relevant_threshold: relevantThreshold(status),
			operation_category: operation?.category ?? null,
			source: operation?.source ?? null,
			timestamp: isoTimestamp,
			error: null,
			reason: reason || `${previous}_TO_${status.mode}`,
		});
	}

	invalid(context: InvalidBudgetContext): void {
		if (this.invalidActive) return;
		this.invalidActive = true;
		const isoTimestamp = context.timestamp.toISOString();
		this.deliver({
			event_id: this.eventId(
				context.period ?? "unknown",
				"INVALID",
				`${context.usage ?? "unknown"}:${context.reason}`,
			),
			event_type: "WRITE_BUDGET_STATE_INVALID",
			code: "WRITE_BUDGET_STATE_INVALID",
			active_profile: this.profile,
			previous_state: this.lastMode,
			breaker_state: "INVALID",
			current_accounting_period: context.period ?? null,
			accounted_usage: context.usage ?? null,
			relevant_threshold: null,
			operation_category: context.operation?.category ?? null,
			source: context.operation?.source ?? null,
			timestamp: isoTimestamp,
			error: context.error,
			reason: context.reason,
		});
	}

	private eventId(
		period: string,
		current: WriteBudgetMode | "INVALID",
		fingerprint: string,
	): string {
		let hash = 2_166_136_261;
		for (const character of fingerprint) {
			hash ^= character.charCodeAt(0);
			hash = Math.imul(hash, 16_777_619) >>> 0;
		}
		return `write-budget:${this.profile}:${period}:${current}:${hash.toString(16).padStart(8, "0")}`;
	}

	private deliver(event: WriteBudgetAlertEvent): void {
		if (this.dispatching) return;
		this.dispatching = true;
		try {
			this.transport.publish(event);
		} catch (error) {
			// Alerting is fail-safe and cannot weaken or replace the breaker decision.
			console.error("WRITE_BUDGET_ALERT_TRANSPORT_FAILED", {
				event,
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			this.dispatching = false;
		}
	}
}
