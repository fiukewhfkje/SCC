import { isIsoDateKey } from "./timestamp.ts";

export type BlackboardIcsEvent = {
	uid: string;
	cancelled?: true;
	title: string;
	due_at: string;
	end_at: string;
	description: string;
	location: string;
	source_anchor: string;
	uid_family: string;
	all_day: boolean;
	course_hints: string[];
};

export type ParsedBlackboardIcs = {
	events: BlackboardIcsEvent[];
	ttl_seconds: number;
	warnings: string[];
};

const DEFAULT_ICS_TTL_SECONDS = 4 * 60 * 60;

const COURSE_HINT_PROPERTIES = [
	"CATEGORIES",
	"X-BLACKBOARD-COURSE",
	"X-BLACKBOARD-COURSE-ID",
	"X-BLACKBOARD-COURSE-CODE",
	"X-BLACKBOARD-COURSE-NAME",
	"X-COURSE",
	"X-COURSE-ID",
	"X-COURSE-CODE",
	"X-COURSE-NAME",
	"X-LMS-COURSE-ID",
];

function unescapeIcsText(value: string): string {
	return value
		.replace(/\\n/gi, "\n")
		.replace(/\\,/g, ",")
		.replace(/\\;/g, ";")
		.replace(/\\\\/g, "\\");
}

export function redactIcsText(value: string, maxLength = 4000): string {
	return value
		.replace(/([?&](?:pwd|password|passcode|token|secret)=)[^&#\s]+/gi, "$1[redacted]")
		.replace(/https?:\/\/[^\s<>"']+/gi, "[URL redacted]")
		.replace(/[\r\n\t]+/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, maxLength);
}

export function redactIcsLocation(value: string): string {
	const text = unescapeIcsText(value).trim();
	if (!text) return "";
	if (/https?:\/\//i.test(text) || /(?:pwd|password|passcode|token|secret)=/i.test(text))
		return "[location redacted]";
	return redactIcsText(text, 240) || "[location redacted]";
}

function unfoldIcs(text: string): string[] {
	const lines = String(text || "")
		.replace(/^\uFEFF/, "")
		.replace(/\r\n/g, "\n")
		.replace(/\r/g, "\n")
		.split("\n");
	const unfolded: string[] = [];
	for (const line of lines) {
		if (/^[ \t]/.test(line) && unfolded.length) unfolded[unfolded.length - 1] += line.slice(1);
		else unfolded.push(line);
	}
	return unfolded.filter((line, index, all) => line !== "" || index < all.length - 1);
}

function parseContentLine(line: string): {
	name: string;
	params: Record<string, string>;
	value: string;
} {
	let inQuotes = false;
	let colon = -1;
	for (let index = 0; index < line.length; index += 1) {
		const char = line[index];
		if (char === '"') inQuotes = !inQuotes;
		else if (char === ":" && !inQuotes) {
			colon = index;
			break;
		}
	}
	if (colon <= 0) throw new Error("Blackboard ICS contains a malformed property line");
	const left: string[] = [];
	let partStart = 0;
	inQuotes = false;
	for (let index = 0; index < colon; index += 1) {
		const char = line[index];
		if (char === '"') inQuotes = !inQuotes;
		else if (char === ";" && !inQuotes) {
			left.push(line.slice(partStart, index));
			partStart = index + 1;
		}
	}
	left.push(line.slice(partStart, colon));
	const name = left.shift()?.toUpperCase() || "";
	if (!name) throw new Error("Blackboard ICS contains a property without a name");
	const params: Record<string, string> = {};
	for (const rawParam of left) {
		const equals = rawParam.indexOf("=");
		if (equals <= 0) continue;
		params[rawParam.slice(0, equals).toUpperCase()] = rawParam
			.slice(equals + 1)
			.replace(/^"|"$/g, "");
	}
	return { name, params, value: line.slice(colon + 1) };
}

// Formatters are immutable. Bound this cache because TZID is provider-controlled.
const timezoneFormatters = new Map<string, Intl.DateTimeFormat>();
function timezoneFormatter(timeZone: string): Intl.DateTimeFormat {
	const cached = timezoneFormatters.get(timeZone);
	if (cached) return cached;
	const formatter = new Intl.DateTimeFormat("en-US", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		hourCycle: "h23",
	});
	if (timezoneFormatters.size >= 16)
		timezoneFormatters.delete(timezoneFormatters.keys().next().value!);
	timezoneFormatters.set(timeZone, formatter);
	return formatter;
}

function zonedLocalToIso(local: string, timeZone: string): string {
	const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(local);
	if (!match) throw new Error("Blackboard ICS contains an invalid local date-time");
	const [, year, month, day, hour, minute, second] = match;
	const utcGuess = Date.UTC(+year, +month - 1, +day, +hour, +minute, +second);
	const formatter = timezoneFormatter(timeZone);
	const offsetAt = (instant: number) => {
		const parts = Object.fromEntries(
			formatter.formatToParts(new Date(instant)).map((part) => [part.type, part.value]),
		);
		return (
			Date.UTC(
				+parts.year,
				+parts.month - 1,
				+parts.day,
				+parts.hour,
				+parts.minute,
				+parts.second,
			) - instant
		);
	};
	// Sample both sides of a transition, then verify against the resulting instant.
	// RFC 5545: repeated times use the first occurrence; gaps use the pre-gap offset.
	const beforeOffset = offsetAt(utcGuess - 86_400_000);
	const afterOffset = offsetAt(utcGuess + 86_400_000);
	const candidates = [...new Set([beforeOffset, afterOffset])]
		.map((offset) => utcGuess - offset)
		.filter((instant) => instant + offsetAt(instant) === utcGuess);
	return new Date(
		candidates.length ? Math.min(...candidates) : utcGuess - beforeOffset,
	).toISOString();
}

function parseIcsDateTime(
	value: string,
	params: Record<string, string>,
	defaultTimeZone: string,
): { value: string; allDay: boolean; timeZone: string } {
	const raw = value.trim();
	if (/^\d{8}$/.test(raw) || params.VALUE?.toUpperCase() === "DATE") {
		if (!/^\d{8}$/.test(raw))
			throw new Error("Blackboard ICS contains an invalid all-day date");
		const dateKey = `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
		if (!isIsoDateKey(dateKey))
			throw new Error("Blackboard ICS contains an impossible all-day date");
		return { value: dateKey, allDay: true, timeZone: params.TZID || defaultTimeZone };
	}
	const match = /^(\d{8})T(\d{6})(Z)?$/.exec(raw);
	if (!match) throw new Error("Blackboard ICS contains an invalid date-time");
	const local = `${match[1]}T${match[2]}`;
	const year = +match[1].slice(0, 4);
	const month = +match[1].slice(4, 6);
	const day = +match[1].slice(6, 8);
	const hour = +match[2].slice(0, 2);
	const minute = +match[2].slice(2, 4);
	const second = +match[2].slice(4, 6);
	const check = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
	if (
		check.getUTCFullYear() !== year ||
		check.getUTCMonth() + 1 !== month ||
		check.getUTCDate() !== day ||
		check.getUTCHours() !== hour ||
		check.getUTCMinutes() !== minute ||
		check.getUTCSeconds() !== second
	)
		throw new Error("Blackboard ICS contains an impossible date-time");
	if (match[3]) return { value: check.toISOString(), allDay: false, timeZone: "UTC" };
	const timeZone = params.TZID || defaultTimeZone;
	return { value: zonedLocalToIso(local, timeZone), allDay: false, timeZone };
}

function inferUidFamily(uid: string): string {
	const lower = uid.toLowerCase();
	if (/gradebook|grade[_-]?item/.test(lower)) return "GRADEBOOK";
	if (/discussion|engagement|forum/.test(lower)) return "DISCUSSION";
	if (/calendar|event/.test(lower)) return "CALENDAR";
	return "OTHER";
}

function extractCourseHints(
	current: Record<string, { params: Record<string, string>; value: string }>,
): string[] {
	const hints: string[] = [];
	for (const propertyName of COURSE_HINT_PROPERTIES) {
		const property = current[propertyName];
		if (!property) continue;
		const hint = redactIcsText(unescapeIcsText(property.value || ""), 240);
		const labeledHint = hint ? `${propertyName}=${hint}` : "";
		if (labeledHint && !hints.includes(labeledHint)) hints.push(labeledHint);
	}
	// Retain explicit course identifiers from links, never bearer URLs or tokens.
	for (const property of [current.URL, current.DESCRIPTION]) {
		for (const match of unescapeIcsText(property?.value || "").matchAll(
			/https?:\/\/[^\s<>"']+/g,
		)) {
			try {
				const url = new URL(match[0].replace(/&amp;/g, "&"));
				for (const [key, value] of url.searchParams) {
					if (
						!/^(course_id|courseId)$/i.test(key) ||
						!/^[a-zA-Z0-9_:.-]{1,120}$/.test(value)
					)
						continue;
					const hint = `URL_COURSE_ID=${value}`;
					if (!hints.includes(hint)) hints.push(hint);
				}
			} catch {
				/* Non-URL descriptions remain ordinary provider text. */
			}
		}
	}
	return hints;
}

function parseTtlSeconds(value: string): number {
	const raw = value.trim().toUpperCase();
	const hours = raw.match(/^PT(\d+(?:\.\d+)?)H$/);
	if (hours) return Math.max(60, Math.round(Number(hours[1]) * 3600));
	const minutes = raw.match(/^PT(\d+(?:\.\d+)?)M$/);
	if (minutes) return Math.max(60, Math.round(Number(minutes[1]) * 60));
	const days = raw.match(/^P(\d+(?:\.\d+)?)D$/);
	if (days) return Math.max(60, Math.round(Number(days[1]) * 86400));
	return DEFAULT_ICS_TTL_SECONDS;
}

export function parseBlackboardIcs(
	text: string,
	defaultTimeZone = "America/New_York",
): ParsedBlackboardIcs {
	const lines = unfoldIcs(text);
	const stack: string[] = [];
	let closed = false;

	let ttlSeconds = DEFAULT_ICS_TTL_SECONDS;
	const events: BlackboardIcsEvent[] = [];
	const eventsByUid = new Map<string, BlackboardIcsEvent>();
	let current: Record<string, { params: Record<string, string>; value: string }> | null = null;
	for (const line of lines) {
		if (!line) continue;
		const property = parseContentLine(line);
		const parent = stack[stack.length - 1];
		if (property.name === "BEGIN") {
			const component = property.value.toUpperCase();
			if (
				closed ||
				!/^[A-Z0-9-]+$/.test(component) ||
				(component === "VCALENDAR" ? parent !== undefined : parent === undefined) ||
				(component === "VEVENT" && parent !== "VCALENDAR") ||
				(component === "VALARM" && parent !== "VEVENT" && parent !== "VTODO")
			)
				throw new Error("Blackboard ICS calendar envelope is malformed");
			stack.push(component);
			if (component === "VEVENT") current = {};
			continue;
		}
		if (property.name === "END") {
			const component = property.value.toUpperCase();
			if (stack.pop() !== component)
				throw new Error("Blackboard ICS calendar envelope is malformed");
			if (component === "VCALENDAR") closed = true;
			if (component !== "VEVENT") continue;
			if (!current) throw new Error("Blackboard ICS contains an unmatched END:VEVENT");
			const uid = unescapeIcsText(current.UID?.value || "").trim();
			const title = redactIcsText(unescapeIcsText(current.SUMMARY?.value || ""));
			if (!uid || !title || !current.DTSTART)
				throw new Error("Blackboard ICS event is missing UID, SUMMARY, or DTSTART");
			const start = parseIcsDateTime(
				current.DTSTART.value,
				current.DTSTART.params,
				defaultTimeZone,
			);
			const end = current.DTEND
				? parseIcsDateTime(current.DTEND.value, current.DTEND.params, defaultTimeZone)
				: null;
			const description = redactIcsText(unescapeIcsText(current.DESCRIPTION?.value || ""));
			const location = redactIcsLocation(current.LOCATION?.value || "");
			const uidFamily = inferUidFamily(uid);
			const courseHints = extractCourseHints(current);
			const event: BlackboardIcsEvent = {
				uid,
				...(current.STATUS?.value.trim().toUpperCase() === "CANCELLED"
					? { cancelled: true as const }
					: {}),
				title,
				due_at: start.value,
				end_at: end?.value || "",
				description,
				location,
				source_anchor: JSON.stringify({
					uid_family: uidFamily,
					course_hints: courseHints,
					time_zone: start.timeZone,
					all_day: start.allDay,
					end_at: end?.value || "",
				}),
				uid_family: uidFamily,
				all_day: start.allDay,
				course_hints: courseHints,
			};
			const duplicate = eventsByUid.get(uid);
			if (duplicate) {
				if (JSON.stringify(duplicate) !== JSON.stringify(event))
					throw new Error("Blackboard ICS contains conflicting duplicate UIDs");
				current = null;
				continue;
			}
			events.push(event);
			eventsByUid.set(uid, event);
			current = null;
			continue;
		}
		if (!parent) throw new Error("Blackboard ICS calendar envelope is malformed");
		if (parent === "VCALENDAR" && property.name === "X-PUBLISHED-TTL")
			ttlSeconds = parseTtlSeconds(property.value);
		if (parent === "VEVENT" && current)
			current[property.name] = { params: property.params, value: property.value };
	}
	if (!closed || stack.length) throw new Error("Blackboard ICS calendar envelope is malformed");
	events.sort(
		(left, right) =>
			left.due_at.localeCompare(right.due_at) || left.uid.localeCompare(right.uid),
	);
	return { events, ttl_seconds: ttlSeconds, warnings: [] };
}

export function icsDateKey(value: string): string {
	return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
}

export function filterIcsEvents(
	events: BlackboardIcsEvent[],
	from: string,
	to: string,
): BlackboardIcsEvent[] {
	return events.filter((event) => {
		const dateKey = icsDateKey(event.due_at);
		return dateKey >= from && dateKey <= to;
	});
}
