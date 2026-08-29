import type { CollectorProvider } from "./result.ts";

export type CollectorSchedule = {
	provider: CollectorProvider;
	source_id: string;
	minimum_interval_seconds: number;
	freshness_target_seconds: number;
	enabled: boolean;
};

export type CollectorRunState = {
	last_attempt_at: string | null;
	last_success_at: string | null;
	retry_after_at: string | null;
};

export type CollectorDueDecision = {
	due: boolean;
	reason: "DISABLED" | "NEVER_ATTEMPTED" | "RETRY_DUE" | "RETRY_WAIT" | "SLOT_DUE" | "SLOT_WAIT";
	next_at: string | null;
};

function parseOptionalTimestamp(value: string | null): number | null {
	if (!value) return null;
	const parsed = Date.parse(value);
	if (Number.isNaN(parsed)) throw new Error("collector_schedule_timestamp_invalid");
	return parsed;
}

export function collectorDue(
	schedule: CollectorSchedule,
	state: CollectorRunState,
	now = new Date(),
): CollectorDueDecision {
	if (!schedule.enabled) return { due: false, reason: "DISABLED", next_at: null };
	if (
		!Number.isFinite(schedule.minimum_interval_seconds) ||
		schedule.minimum_interval_seconds < 60
	)
		throw new Error("collector_minimum_interval_invalid");
	const nowMs = now.getTime();
	const intervalMs = schedule.minimum_interval_seconds * 1_000;
	const currentSlotMs = Math.floor(nowMs / intervalMs) * intervalMs;
	const nextSlotMs = currentSlotMs + intervalMs;
	const attemptedAt = parseOptionalTimestamp(state.last_attempt_at);
	if (attemptedAt !== null && attemptedAt >= currentSlotMs) {
		return {
			due: false,
			reason: "SLOT_WAIT",
			next_at: new Date(nextSlotMs).toISOString(),
		};
	}
	const retryAt = parseOptionalTimestamp(state.retry_after_at);
	if (retryAt !== null) {
		return retryAt <= nowMs
			? { due: true, reason: "RETRY_DUE", next_at: new Date(retryAt).toISOString() }
			: { due: false, reason: "RETRY_WAIT", next_at: new Date(retryAt).toISOString() };
	}
	if (attemptedAt === null) return { due: true, reason: "NEVER_ATTEMPTED", next_at: null };
	return {
		due: true,
		reason: "SLOT_DUE",
		next_at: new Date(currentSlotMs).toISOString(),
	};
}

export function selectDueCollectors(
	schedules: CollectorSchedule[],
	stateBySource: ReadonlyMap<string, CollectorRunState>,
	now = new Date(),
): Array<{ schedule: CollectorSchedule; decision: CollectorDueDecision }> {
	return schedules
		.map((schedule) => ({
			schedule,
			decision: collectorDue(
				schedule,
				stateBySource.get(schedule.source_id) ?? {
					last_attempt_at: null,
					last_success_at: null,
					retry_after_at: null,
				},
				now,
			),
		}))
		.filter(({ decision }) => decision.due)
		.sort((left, right) => {
			const leftAt = left.decision.next_at ?? "";
			const rightAt = right.decision.next_at ?? "";
			return (
				leftAt.localeCompare(rightAt) ||
				left.schedule.source_id.localeCompare(right.schedule.source_id)
			);
		});
}
