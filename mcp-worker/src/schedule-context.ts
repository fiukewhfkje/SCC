import scheduleDocument from "../../context/school-schedule-2026-2027.json" with { type: "json" };
import { normalizeClientCaptureTimestamp } from "./capture-contract.ts";

const TIME_ZONE = scheduleDocument.timezone;

type Period = {
	start: string;
	end: string;
	activity: string;
};

type ScheduleHintBasis = "capture_timestamp" | "received_timestamp";

export type ScheduleHint = {
	activity: string;
	basis: ScheduleHintBasis;
	confidence: "contextual_only";
	authoritative: false;
	timezone: string;
	local_date: string;
	local_time: string;
	weekday: string;
};

type LocalParts = {
	date: string;
	time: string;
	weekday: string;
};

const localFormatter = new Intl.DateTimeFormat("en-US", {
	timeZone: TIME_ZONE,
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	weekday: "short",
	hour: "2-digit",
	minute: "2-digit",
	second: "2-digit",
	hourCycle: "h23",
});

function parts(date: Date): LocalParts {
	const values = Object.fromEntries(
		localFormatter.formatToParts(date).map(({ type, value }) => [type, value]),
	);
	return {
		date: `${values.year}-${values.month}-${values.day}`,
		time: `${values.hour}:${values.minute}`,
		weekday: values.weekday,
	};
}

function minuteOfDay(value: string): number {
	const [hour, minute] = value.split(":").map(Number);
	return hour * 60 + minute;
}

function periodsFor(localDate: string, weekday: string): Period[] {
	const range = scheduleDocument.semester_1.date_range;
	if (localDate < range.from || localDate > range.to) return [];
	if (weekday === "Wed") return scheduleDocument.semester_1.wednesday_periods;
	if (["Mon", "Tue", "Thu", "Fri"].includes(weekday))
		return scheduleDocument.semester_1.weekday_periods;
	return [];
}

function resolveAt(timestamp: string, basis: ScheduleHintBasis): ScheduleHint | null {
	const parsed = Date.parse(timestamp);
	if (!Number.isFinite(parsed)) return null;
	const local = parts(new Date(parsed));
	const period = periodsFor(local.date, local.weekday).find((candidate) => {
		const time = minuteOfDay(local.time);
		return time >= minuteOfDay(candidate.start) && time < minuteOfDay(candidate.end);
	});
	if (!period) return null;
	return {
		activity: period.activity,
		basis,
		confidence: "contextual_only",
		authoritative: false,
		timezone: TIME_ZONE,
		local_date: local.date,
		local_time: local.time,
		weekday: local.weekday,
	};
}

export function resolveScheduleHint(
	timestamp: unknown,
	basis: ScheduleHintBasis = "received_timestamp",
): ScheduleHint | null {
	if (typeof timestamp !== "string") return null;
	const parsed = Date.parse(timestamp);
	if (!Number.isFinite(parsed)) return null;
	return resolveAt(new Date(parsed).toISOString(), basis);
}

/** Decorate one Inbox/import row without changing its raw capture or lifecycle fields. */
export function resolveInboxScheduleHint(
	capturedAt: unknown,
	receivedAt: unknown,
): ScheduleHint | null {
	const received = typeof receivedAt === "string" ? receivedAt : "";
	const normalizedCaptured = normalizeClientCaptureTimestamp(capturedAt, received);
	if (normalizedCaptured) return resolveAt(normalizedCaptured, "capture_timestamp");
	return resolveScheduleHint(received, "received_timestamp");
}

export function decorateInboxEntry<T extends Record<string, unknown>>(
	entry: T,
): T & {
	schedule_hint: ScheduleHint | null;
} {
	const receivedAt =
		typeof entry.received_at === "string"
			? entry.received_at
			: typeof entry.created_at === "string"
				? entry.created_at
				: null;
	return {
		...entry,
		schedule_hint: resolveInboxScheduleHint(entry.captured_at, receivedAt),
	};
}

export const SCHOOL_SCHEDULE_TIME_ZONE = TIME_ZONE;
