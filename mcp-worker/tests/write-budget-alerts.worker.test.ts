import { seedBudget } from "./helpers/write-budget.ts";
import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import type {
	WriteBudgetAlertEvent,
	WriteBudgetAlertTransport,
} from "../src/write-budget-alerts.ts";
import { WriteBudgetGuard, WRITE_BUDGET_PROFILES } from "../src/write-budget.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";

const NOW = new Date();
const PERIOD = NOW.toISOString().slice(0, 7);

class RecordingTransport implements WriteBudgetAlertTransport {
	readonly events: WriteBudgetAlertEvent[] = [];

	publish(event: WriteBudgetAlertEvent): void {
		this.events.push(event);
	}
}

async function inObject<T>(
	name: string,
	callback: (state: DurableObjectState) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`write-budget-alert-${name}`);
	await stub.fetch("https://scc-sqlite.test/not-found");
	return runInDurableObject(stub, (_object: SccDurableObject, state) => callback(state));
}

function insertMarker(guard: WriteBudgetGuard, key: string): void {
	guard.storage.sql.exec(
		"INSERT INTO system_state (state_key, state_value, updated_at) VALUES (?, 'ok', ?)",
		key,
		NOW.toISOString(),
	);
}

describe("out-of-band write-budget alerts", () => {
	it("emits warning and degraded transitions once with diagnostic context", async () => {
		await inObject("transitions", (state) => {
			const transport = new RecordingTransport();
			const guard = new WriteBudgetGuard(state.storage, "PAID_MIGRATION", transport);
			const limits = WRITE_BUDGET_PROFILES.PAID_MIGRATION;

			seedBudget(state.storage, "PAID_MIGRATION", PERIOD, limits.warning - 3);
			guard.runSync(
				{
					category: "collector_ingestion",
					importance: "BACKGROUND",
					estimatedRows: 1,
					source: "BLACKBOARD_ICS:course-1",
				},
				() => insertMarker(guard, "alert:warning"),
				NOW,
			);
			guard.status(NOW);
			guard.status(NOW);

			expect(transport.events).toHaveLength(1);
			expect(transport.events[0]).toMatchObject({
				code: "WRITE_BUDGET_WARNING",
				active_profile: "PAID_MIGRATION",
				previous_state: "NORMAL",
				breaker_state: "WARNING",
				current_accounting_period: PERIOD,
				relevant_threshold: limits.warning,
				operation_category: "collector_ingestion",
				source: "BLACKBOARD_ICS:course-1",
				error: null,
			});
			expect(transport.events[0].accounted_usage).toBeGreaterThanOrEqual(limits.warning);
			expect(Date.parse(transport.events[0].timestamp)).not.toBeNaN();

			seedBudget(state.storage, "PAID_MIGRATION", PERIOD, limits.degraded - 3);
			guard.runSync(
				{
					category: "scheduled_refresh",
					importance: "BACKGROUND",
					estimatedRows: 1,
					source: "HOME_GOOGLE",
				},
				() => insertMarker(guard, "alert:degraded"),
				NOW,
			);
			guard.status(NOW);

			expect(transport.events).toHaveLength(2);
			expect(transport.events[1]).toMatchObject({
				code: "WRITE_BUDGET_DEGRADED",
				previous_state: "WARNING",
				breaker_state: "DEGRADED",
				relevant_threshold: limits.degraded,
				operation_category: "scheduled_refresh",
				source: "HOME_GOOGLE",
			});
			expect(transport.events[1].accounted_usage).toBeGreaterThanOrEqual(limits.degraded);
		});
	});

	it("emits hard stop even though application writes are blocked", async () => {
		await inObject("hard-stop", (state) => {
			const transport = new RecordingTransport();
			const guard = new WriteBudgetGuard(state.storage, "PAID_MIGRATION", transport);
			const hardLimit = WRITE_BUDGET_PROFILES.PAID_MIGRATION.hardStop;
			seedBudget(state.storage, "PAID_MIGRATION", PERIOD, hardLimit);

			expect(() =>
				guard.runSync(
					{
						category: "manual_state",
						importance: "ESSENTIAL",
						estimatedRows: 1,
						source: "USER",
					},
					() => insertMarker(guard, "alert:must-not-write"),
					NOW,
				),
			).toThrow("WRITE_BUDGET_EXHAUSTED");
			expect(transport.events).toHaveLength(1);
			expect(transport.events[0]).toMatchObject({
				code: "WRITE_BUDGET_EXHAUSTED",
				breaker_state: "HARD_STOP",
				accounted_usage: hardLimit,
				relevant_threshold: hardLimit,
				operation_category: "manual_state",
				source: "USER",
			});
			expect(
				state.storage.sql
					.exec(
						"SELECT state_value FROM system_state WHERE state_key = 'alert:must-not-write'",
					)
					.toArray(),
			).toEqual([]);
		});
	});

	it("emits invalid state once per invalid episode", async () => {
		await inObject("invalid", (state) => {
			const transport = new RecordingTransport();
			const guard = new WriteBudgetGuard(state.storage, "PAID_MIGRATION", transport);
			state.storage.sql.exec("DELETE FROM write_budget_state");

			expect(() => guard.status(NOW)).toThrow("WRITE_BUDGET_STATE_INVALID");
			expect(() => guard.status(NOW)).toThrow("WRITE_BUDGET_STATE_INVALID");
			expect(transport.events).toHaveLength(1);
			expect(transport.events[0]).toMatchObject({
				event_type: "WRITE_BUDGET_STATE_INVALID",
				code: "WRITE_BUDGET_STATE_INVALID",
				active_profile: "PAID_MIGRATION",
				breaker_state: "INVALID",
				reason: "BUDGET_STATE_MISSING_OR_DUPLICATE",
			});
			expect(transport.events[0].error).toContain("WRITE_BUDGET_STATE_INVALID");
		});
	});

	it("recovery to NORMAL permits one subsequent new warning", async () => {
		await inObject("recovery", (state) => {
			const transport = new RecordingTransport();
			const guard = new WriteBudgetGuard(state.storage, "PAID_MIGRATION", transport);
			const warning = WRITE_BUDGET_PROFILES.PAID_MIGRATION.warning;

			seedBudget(state.storage, "PAID_MIGRATION", PERIOD, warning);
			guard.status(NOW);
			guard.status(NOW);
			guard.repairState({
				period: PERIOD,
				usedRows: warning - 2,
				reason: "Verified recovery for a new alerting episode",
				actor: "write-budget-alert-test",
				now: new Date(NOW.getTime() + 60_000),
			});
			seedBudget(state.storage, "PAID_MIGRATION", PERIOD, warning);
			guard.status(new Date(NOW.getTime() + 120_000));
			guard.status(new Date(NOW.getTime() + 120_000));

			expect(transport.events.map((event) => event.code)).toEqual([
				"WRITE_BUDGET_WARNING",
				"WRITE_BUDGET_WARNING",
			]);
			expect(new Set(transport.events.map((event) => event.event_id)).size).toBe(2);
		});
	});

	it("transport failure cannot bypass the breaker or mutate accounting", async () => {
		await inObject("transport-failure", (state) => {
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
			const transport: WriteBudgetAlertTransport = {
				publish: () => {
					throw new Error("transport unavailable");
				},
			};
			const guard = new WriteBudgetGuard(state.storage, "PAID_MIGRATION", transport);
			const hardLimit = WRITE_BUDGET_PROFILES.PAID_MIGRATION.hardStop;
			seedBudget(state.storage, "PAID_MIGRATION", PERIOD, hardLimit);

			expect(() =>
				guard.runSync(
					{ category: "blocked", importance: "ESSENTIAL", estimatedRows: 1 },
					() => insertMarker(guard, "alert:transport-failure"),
					NOW,
				),
			).toThrow("WRITE_BUDGET_EXHAUSTED");
			expect(guard.status(NOW).used_rows).toBe(hardLimit);
			expect(consoleError).toHaveBeenCalledWith(
				"WRITE_BUDGET_ALERT_TRANSPORT_FAILED",
				expect.objectContaining({ error: "transport unavailable" }),
			);
			consoleError.mockRestore();
		});
	});

	it("does not recurse when a transport re-observes budget state", async () => {
		await inObject("recursive", (state) => {
			let guard!: WriteBudgetGuard;
			let calls = 0;
			const transport: WriteBudgetAlertTransport = {
				publish: () => {
					calls += 1;
					guard.status(NOW);
				},
			};
			guard = new WriteBudgetGuard(state.storage, "PAID_MIGRATION", transport);
			seedBudget(
				state.storage,
				"PAID_MIGRATION",
				PERIOD,
				WRITE_BUDGET_PROFILES.PAID_MIGRATION.warning,
			);
			const usageBefore = guard.status(NOW).used_rows;
			guard.status(NOW);

			expect(calls).toBe(1);
			expect(guard.status(NOW).used_rows).toBe(usageBefore);
		});
	});
});
