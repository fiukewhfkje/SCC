import assert from "node:assert/strict";
import test from "node:test";

import {
	SCHOOL_SCHEDULE_TIME_ZONE,
	resolveInboxScheduleHint,
	resolveScheduleHint,
} from "../src/schedule-context.ts";

const received = "2026-09-01T12:40:00.000Z";

test("resolves every normal Semester 1 weekday period in Eastern time", () => {
	const cases = [
		["2026-09-01T11:50:00.000Z", "College Credit Plus"],
		["2026-09-01T12:40:00.000Z", "AP Physics 1"],
		["2026-09-01T13:40:00.000Z", "AP Computer Science A"],
		["2026-09-01T14:35:00.000Z", "AP Calculus BC"],
		["2026-09-01T15:30:00.000Z", "AP Statistics"],
		["2026-09-01T16:30:00.000Z", "Lunch"],
		["2026-09-01T17:00:00.000Z", "Study Hall"],
		["2026-09-01T18:00:00.000Z", "AP Biology"],
	];
	for (const [timestamp, activity] of cases) {
		const hint = resolveScheduleHint(timestamp);
		assert.equal(hint?.activity, activity);
		assert.equal(hint?.basis, "received_timestamp");
		assert.equal(hint?.confidence, "contextual_only");
		assert.equal(hint?.authoritative, false);
		assert.equal(hint?.timezone, SCHOOL_SCHEDULE_TIME_ZONE);
		assert.equal(hint?.local_date, "2026-09-01");
		assert.equal(hint?.weekday, "Tue");
	}
});

test("resolves Wednesday's shifted class and lunch boundaries", () => {
	assert.equal(
		resolveScheduleHint("2026-09-02T13:55:00.000Z")?.activity,
		"AP Computer Science A",
	);
	assert.equal(resolveScheduleHint("2026-09-02T14:42:00.000Z")?.activity, "AP Calculus BC");
	assert.equal(resolveScheduleHint("2026-09-02T16:26:00.000Z"), null);
	assert.equal(resolveScheduleHint("2026-09-02T16:30:00.000Z")?.activity, "Lunch");
	assert.equal(resolveScheduleHint("2026-09-02T16:56:00.000Z")?.activity, "Study Hall");
});

test("uses half-open intervals and returns no hint for gaps, weekends, or out-of-hours", () => {
	assert.equal(resolveScheduleHint("2026-09-01T12:39:00.000Z")?.activity, "AP Physics 1");
	assert.equal(resolveScheduleHint("2026-09-01T13:32:00.000Z"), null);
	assert.equal(resolveScheduleHint("2026-09-01T13:34:00.000Z"), null);
	assert.equal(resolveScheduleHint("2026-09-01T23:00:00.000Z"), null);
	assert.equal(resolveScheduleHint("2026-09-05T12:40:00.000Z"), null);
	assert.equal(resolveScheduleHint("2026-07-31T12:40:00.000Z"), null);
});

test("handles the America/New_York DST transition instead of applying a fixed offset", () => {
	// 2026-11-02 09:30 EST is Physics; a fixed EDT offset would incorrectly choose Calc.
	assert.equal(resolveScheduleHint("2026-11-02T14:30:00.000Z")?.activity, "AP Physics 1");
});

test("falls back from invalid or implausibly skewed client capture time to received time", () => {
	const fromInvalid = resolveInboxScheduleHint("not-a-timestamp", received);
	assert.equal(fromInvalid?.activity, "AP Physics 1");
	assert.equal(fromInvalid?.basis, "received_timestamp");

	const fromOld = resolveInboxScheduleHint("2020-09-01T12:40:00.000Z", received);
	assert.equal(fromOld?.activity, "AP Physics 1");
	assert.equal(fromOld?.basis, "received_timestamp");

	const fromCapture = resolveInboxScheduleHint(
		"2026-09-01T14:35:00.000Z",
		"2026-09-01T14:36:00.000Z",
	);
	assert.equal(fromCapture?.activity, "AP Calculus BC");
	assert.equal(fromCapture?.basis, "capture_timestamp");
});

test("does not fabricate Semester 2 clock hints or reinterpret the CCP placeholder", () => {
	assert.equal(resolveScheduleHint("2027-02-02T13:00:00.000Z"), null);
	assert.equal(resolveScheduleHint("2027-02-02T14:40:00.000Z"), null);
});
