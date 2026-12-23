import assert from "node:assert/strict";
import test from "node:test";

import {
	createCollectorResult,
	collectorDue,
	retryAfterSeconds,
	retryDelayMs,
	selectDueCollectors,
	semanticFingerprint,
} from "../src/collectors/index.ts";

const OBSERVED_AT = "2026-08-29T12:00:00.000Z";

function healthyInput(overrides = {}) {
	return {
		source: {
			provider: "HOME_GOOGLE",
			source_id: "source:physics",
			scope_id: "section:physics",
			source_type: "DOC",
		},
		observed_at: OBSERVED_AT,
		complete: true,
		disappeared: false,
		items: [
			{ item_id: "b", kind: "ROW", content: { title: "Second", n: 2 } },
			{ item_id: "a", kind: "ROW", content: { n: 1, title: "First" } },
		],
		provider_metadata: { version: "7" },
		health: {
			status: "HEALTHY",
			observed_at: OBSERVED_AT,
			fresh_until: "2026-08-29T13:00:00.000Z",
			last_modified: null,
			etag: null,
			retry_after_seconds: null,
			errors: [],
		},
		...overrides,
	};
}

test("observation times require a real calendar date and explicit time zone", async () => {
	for (const observed_at of ["2026-02-29T12:00:00Z", "2026-11-01T01:30:00", "12/22/2026"]) {
		const input = healthyInput({ observed_at });
		input.health.observed_at = observed_at;
		await assert.rejects(createCollectorResult(input), /observed_at_must_be_iso_date/);
	}
});

test("normalizes item order and produces a stable semantic fingerprint", async () => {
	const first = await createCollectorResult(healthyInput());
	const second = await createCollectorResult(
		healthyInput({
			observed_at: "2026-08-29T12:05:00.000Z",
			items: [...healthyInput().items].reverse().map((item) => ({
				...item,
				content: Object.fromEntries(Object.entries(item.content).reverse()),
			})),
			health: {
				...healthyInput().health,
				observed_at: "2026-08-29T12:05:00.000Z",
				fresh_until: "2026-08-29T13:05:00.000Z",
			},
		}),
	);
	assert.deepEqual(
		first.items.map((item) => item.item_id),
		["a", "b"],
	);
	assert.equal(first.semantic_fingerprint, second.semantic_fingerprint);
	assert.equal(first.semantic_fingerprint?.length, 64);
});

test("explicit numeric source order wins over lexical item identifiers", async () => {
	const rowNumbers = [10, 2, 11, 1, 9, 4, 7, 3, 8, 6, 5];
	const result = await createCollectorResult(
		healthyInput({
			items: rowNumbers.map((row) => ({
				item_id: `row-${row}`,
				kind: "ROW",
				content: { text: `row ${row}` },
				source_order: [row],
			})),
		}),
	);
	assert.deepEqual(
		result.items.map((item) => item.item_id),
		Array.from({ length: 11 }, (_, index) => `row-${index + 1}`),
	);
});

test("rejects duplicate identifiers separated by source order in every input permutation", async () => {
	const items = [
		{ item_id: "duplicate", kind: "ROW", content: { text: "First" }, source_order: [0] },
		{ item_id: "middle", kind: "ROW", content: { text: "Middle" }, source_order: [1] },
		{ item_id: "duplicate", kind: "ROW", content: { text: "Conflicting" }, source_order: [2] },
	];
	for (const order of [
		[0, 1, 2],
		[0, 2, 1],
		[1, 0, 2],
		[1, 2, 0],
		[2, 0, 1],
		[2, 1, 0],
	]) {
		await assert.rejects(
			createCollectorResult(healthyInput({ items: order.map((index) => items[index]) })),
			/duplicate_collector_item_id/,
		);
	}
});

test("still rejects duplicate identifiers without explicit source order", async () => {
	await assert.rejects(
		createCollectorResult(
			healthyInput({ items: [...healthyInput().items, healthyInput().items[0]] }),
		),
		/duplicate_collector_item_id/,
	);
});

test("marks a complete semantic no-change as UNCHANGED", async () => {
	const baseline = await createCollectorResult(healthyInput());
	const repeated = await createCollectorResult(
		healthyInput({
			provider_metadata: { version: "8", fetched_via: "conditional-request" },
			previous_fingerprint: baseline.semantic_fingerprint,
		}),
	);
	assert.equal(repeated.changed, false);
	assert.equal(repeated.health.status, "UNCHANGED");
});

test("requires explicit complete empty output for source disappearance", async () => {
	const disappeared = await createCollectorResult(healthyInput({ disappeared: true, items: [] }));
	assert.equal(disappeared.disappeared, true);
	await assert.rejects(
		createCollectorResult(healthyInput({ disappeared: true, complete: false, items: [] })),
		/source_disappearance_requires_complete_empty_result/,
	);
});

test("does not allow provider failures to masquerade as empty success", async () => {
	await assert.rejects(
		createCollectorResult(
			healthyInput({
				complete: false,
				items: [],
				health: {
					...healthyInput().health,
					status: "HEALTHY",
					errors: [{ code: "network_error", status: null, retryable: true }],
				},
			}),
		),
		/successful_collector_result_cannot_hide_errors/,
	);
});

test("fingerprinting is deterministic for nested metadata", async () => {
	assert.equal(
		await semanticFingerprint({ z: 1, nested: { b: 2, a: 1 } }),
		await semanticFingerprint({ nested: { a: 1, b: 2 }, z: 1 }),
	);
});

test("retry policy handles exponential jitter and Retry-After deterministically", () => {
	assert.equal(
		retryDelayMs(1, undefined, () => 0.5),
		500,
	);
	assert.equal(
		retryDelayMs(3, undefined, () => 0.5),
		2_000,
	);
	assert.equal(
		retryDelayMs(3, undefined, () => 0.5, 7),
		7_000,
	);
	assert.equal(retryAfterSeconds("12"), 12);
	assert.equal(retryAfterSeconds("not-a-date"), null);
});

test("Retry-After accepts HTTP dates and rejects delays that cannot form a timestamp", () => {
	const now = Date.parse(OBSERVED_AT);
	assert.equal(retryAfterSeconds("Sat, 29 Aug 2026 12:00:17 GMT", now), 17);
	assert.equal(retryAfterSeconds("Sat, 29 Aug 2026 11:59:59 GMT", now), 0);
	assert.equal(retryAfterSeconds(" 17 ", now), 17);
	assert.equal(retryAfterSeconds("9".repeat(400), now), null);
	assert.equal(retryAfterSeconds("8640000000000", now), null);
});

test("orchestration uses natural slots and retry gates", () => {
	const now = new Date("2026-08-29T12:00:00.000Z");
	const schedule = {
		provider: "SCHOOLOGY",
		source_id: "schoology",
		minimum_interval_seconds: 1_800,
		freshness_target_seconds: 3_600,
		enabled: true,
	};
	assert.deepEqual(
		collectorDue(
			schedule,
			{ last_attempt_at: null, last_success_at: null, retry_after_at: null },
			now,
		),
		{ due: true, reason: "NEVER_ATTEMPTED", next_at: null },
	);
	assert.equal(
		collectorDue(
			schedule,
			{
				last_attempt_at: "2026-08-29T11:45:00.000Z",
				last_success_at: "2026-08-29T11:45:00.000Z",
				retry_after_at: null,
			},
			now,
		).reason,
		"SLOT_DUE",
	);
	assert.equal(
		collectorDue(
			schedule,
			{
				last_attempt_at: "2026-08-29T11:00:00.000Z",
				last_success_at: null,
				retry_after_at: "2026-08-29T12:05:00.000Z",
			},
			now,
		).reason,
		"RETRY_WAIT",
	);
	const due = selectDueCollectors(
		[
			schedule,
			{
				...schedule,
				provider: "BLACKBOARD_ICS",
				source_id: "blackboard",
				minimum_interval_seconds: 7_200,
			},
			{ ...schedule, provider: "HOME_GOOGLE", source_id: "home", enabled: false },
		],
		new Map([
			[
				"schoology",
				{
					last_attempt_at: "2026-08-29T11:00:00.000Z",
					last_success_at: null,
					retry_after_at: null,
				},
			],
			["blackboard", { last_attempt_at: null, last_success_at: null, retry_after_at: null }],
		]),
		now,
	);
	assert.deepEqual(
		due.map(({ schedule: selected }) => selected.source_id),
		["blackboard", "schoology"],
	);
});

test("all enabled collectors are eligible once per natural 10-minute slot", () => {
	const scheduleFor = (provider) => ({
		provider,
		source_id: provider.toLowerCase(),
		minimum_interval_seconds: 600,
		freshness_target_seconds: 600,
		enabled: true,
	});
	const providers = ["HOME_GOOGLE", "SCHOOL_GOOGLE_BRIDGE", "SCHOOLOGY", "BLACKBOARD_ICS"];
	for (const provider of providers) {
		const schedule = scheduleFor(provider);
		assert.equal(
			collectorDue(
				schedule,
				{
					last_attempt_at: "2026-08-29T18:31:48.000Z",
					last_success_at: "2026-08-29T18:31:48.000Z",
					retry_after_at: null,
				},
				new Date("2026-08-29T18:40:00.000Z"),
			).reason,
			"SLOT_DUE",
			`${provider} must not drift to the following 20-minute effective cadence`,
		);
		assert.equal(
			collectorDue(
				schedule,
				{
					last_attempt_at: "2026-08-29T18:40:01.000Z",
					last_success_at: null,
					retry_after_at: null,
				},
				new Date("2026-08-29T18:49:59.000Z"),
			).reason,
			"SLOT_WAIT",
			`${provider} must suppress a duplicate in the same slot`,
		);
		assert.equal(
			collectorDue(
				schedule,
				{
					last_attempt_at: "2026-08-29T18:40:01.000Z",
					last_success_at: null,
					retry_after_at: "2026-08-29T18:52:00.000Z",
				},
				new Date("2026-08-29T18:50:00.000Z"),
			).reason,
			"RETRY_WAIT",
		);
	}
	assert.equal(
		collectorDue(
			{ ...scheduleFor("CANVAS"), enabled: false },
			{ last_attempt_at: null, last_success_at: null, retry_after_at: null },
			new Date("2026-08-29T18:40:00.000Z"),
		).reason,
		"DISABLED",
	);
});
