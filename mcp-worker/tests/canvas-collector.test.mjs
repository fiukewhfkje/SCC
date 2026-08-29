import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
	collectCanvas,
	collectCanvasIcs,
	DEFAULT_CANVAS_COLLECTOR_CONFIG,
} from "../src/collectors/index.ts";

const OBSERVED_AT = "2026-08-29T12:00:00.000Z";
const fixtureUrl = new URL("./fixtures/canvas-collector.ics", import.meta.url);

test("Canvas is dormant by default with no credentials, schedule, or work", async () => {
	assert.deepEqual(DEFAULT_CANVAS_COLLECTOR_CONFIG, {
		provider: "CANVAS",
		mode: "NONE",
		enabled: false,
		schedule: null,
	});
	const result = await collectCanvas({
		source_id: "source:canvas:course",
		course_id: "course:canvas",
		observed_at: OBSERVED_AT,
	});
	assert.equal(result, null);
});

test("Canvas ICS reuses common normalization and preserves stable identity and date semantics", async () => {
	const ics = await readFile(fixtureUrl, "utf8");
	const input = {
		source_id: "source:canvas:course",
		course_id: "course:canvas",
		ics,
		observed_at: OBSERVED_AT,
	};
	const first = await collectCanvasIcs(input);
	const second = await collectCanvasIcs(input);
	assert.equal(first.complete, true);
	assert.equal(first.health.status, "HEALTHY");
	assert.equal(first.provider_metadata.mode, "ICS");
	assert.deepEqual(
		Object.fromEntries(
			first.items.map((item) => [
				item.provider_metadata.uid,
				{ due_at: item.content.due_at, all_day: item.provider_metadata.all_day },
			]),
		),
		{
			"event-assignment-2002@canvas.example": {
				due_at: "2026-09-05T03:59:00.000Z",
				all_day: false,
			},
			"event-calendar-event-1001@canvas.example": { due_at: "2026-09-03", all_day: true },
		},
	);
	assert.deepEqual(
		first.items.map((item) => item.item_id),
		second.items.map((item) => item.item_id),
	);
	assert.equal(first.semantic_fingerprint, second.semantic_fingerprint);

	const unchanged = await collectCanvasIcs({
		...input,
		previous_fingerprint: first.semantic_fingerprint,
	});
	assert.equal(unchanged.changed, false);
	assert.equal(unchanged.health.status, "UNCHANGED");
});

test("malformed Canvas ICS degrades safely and never represents disappearance", async () => {
	const result = await collectCanvasIcs({
		source_id: "source:canvas:course",
		course_id: "course:canvas",
		ics: "BEGIN:VCALENDAR\nBROKEN",
		observed_at: OBSERVED_AT,
		previous_item_count: 4,
	});
	assert.equal(result.complete, false);
	assert.equal(result.disappeared, false);
	assert.equal(result.health.status, "PARSE_FAILURE");
	assert.equal(result.items.length, 0);
});
