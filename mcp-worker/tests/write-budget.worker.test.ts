import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { CollectorIngestor } from "../src/collectors/ingestion.ts";
import { createCollectorResult } from "../src/collectors/result.ts";
import { SccRepository, type SccDurableObject } from "../src/scc-sqlite.ts";
import {
	parseWriteBudgetProfile,
	WriteBudgetGuard,
	WRITE_BUDGET_PROFILES,
} from "../src/write-budget.ts";

const PAID_NOW = new Date();
const PAID_PERIOD = PAID_NOW.toISOString().slice(0, 7);
const FREE_NOW = new Date(PAID_NOW);
const FREE_PERIOD = FREE_NOW.toISOString().slice(0, 10);

function nextUtcPeriod(date: Date, profile: "PAID_MIGRATION" | "FREE"): Date {
	return profile === "PAID_MIGRATION"
		? new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1))
		: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1));
}

async function inObject<T>(
	name: string,
	callback: (
		object: SccDurableObject,
		state: DurableObjectState,
		stub: DurableObjectStub,
	) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`write-budget-${name}`);
	await stub.fetch("https://scc-sqlite.test/not-found");
	return runInDurableObject(stub, (object: SccDurableObject, state) =>
		callback(object, state, stub),
	);
}

async function collectorResult(observedAt = "2026-08-29T12:00:00.000Z") {
	return createCollectorResult({
		source: {
			provider: "BLACKBOARD_ICS",
			source_id: "source:budget:blackboard",
			scope_id: "course:budget",
			source_type: "BLACKBOARD_ICS",
		},
		observed_at: observedAt,
		complete: true,
		disappeared: false,
		items: [],
		provider_metadata: {},
		health: {
			status: "HEALTHY",
			observed_at: observedAt,
			fresh_until: null,
			last_modified: null,
			etag: null,
			retry_after_seconds: null,
			errors: [],
		},
	});
}

describe("fail-closed SCC write budget", () => {
	it("exposes physical database size without allowing unscoped writes", async () => {
		await inObject("size-accessor", (object, state) => {
			expect(object.writeBudget.storage.sql.databaseSize).toBe(
				state.storage.sql.databaseSize,
			);
			expect(object.writeBudget.storage.sql.databaseSize).toBeGreaterThan(0);
			expect(() => object.writeBudget.storage.sql.exec("DELETE FROM courses")).toThrow(
				"UNSCOPED_SQLITE_MUTATION_REJECTED",
			);
		});
	});
	it("strictly selects only the two explicit profiles", () => {
		expect(parseWriteBudgetProfile("PAID_MIGRATION")).toBe("PAID_MIGRATION");
		expect(parseWriteBudgetProfile("FREE")).toBe("FREE");
		for (const invalid of [undefined, "", "paid_migration", "PAID", "AUTO"])
			expect(() => parseWriteBudgetProfile(invalid)).toThrow("WRITE_BUDGET_PROFILE_INVALID");
	});

	it("enforces PAID_MIGRATION warning, degradation, hard stop, and UTC-month rollover", async () => {
		await inObject("paid-thresholds", (object) => {
			const guard = object.writeBudget;
			const period = PAID_PERIOD;
			for (const [usage, mode] of [
				[4_999_999, "NORMAL"],
				[5_000_000, "WARNING"],
				[10_000_000, "DEGRADED"],
				[20_000_000, "HARD_STOP"],
			] as const) {
				guard.unsafeSetUsageForTest(period, usage);
				expect(guard.status(PAID_NOW)).toMatchObject({
					profile: "PAID_MIGRATION",
					period,
					used_rows: usage,
					mode,
					warning_limit: WRITE_BUDGET_PROFILES.PAID_MIGRATION.warning,
					degraded_limit: WRITE_BUDGET_PROFILES.PAID_MIGRATION.degraded,
					hard_limit: WRITE_BUDGET_PROFILES.PAID_MIGRATION.hardStop,
				});
			}
			guard.unsafeSetUsageForTest(PAID_PERIOD, 19_000_000);
			const nextMonth = nextUtcPeriod(PAID_NOW, "PAID_MIGRATION");
			expect(guard.status(nextMonth)).toMatchObject({
				period: nextMonth.toISOString().slice(0, 7),
				used_rows: 1,
				mode: "NORMAL",
			});
		});
	});

	it("switches to FREE by configuration and resets exactly at 00:00 UTC", async () => {
		await inObject("free-thresholds", (_object, state) => {
			const guard = new WriteBudgetGuard(state.storage, "FREE");
			expect(guard.status(FREE_NOW)).toMatchObject({
				profile: "FREE",
				period: FREE_PERIOD,
			});
			for (const [usage, mode] of [
				[49_999, "NORMAL"],
				[50_000, "WARNING"],
				[65_000, "DEGRADED"],
				[80_000, "HARD_STOP"],
			] as const) {
				guard.unsafeSetUsageForTest(FREE_PERIOD, usage);
				expect(guard.status(FREE_NOW)).toMatchObject({
					profile: "FREE",
					used_rows: usage,
					mode,
					warning_limit: WRITE_BUDGET_PROFILES.FREE.warning,
					degraded_limit: WRITE_BUDGET_PROFILES.FREE.degraded,
					hard_limit: WRITE_BUDGET_PROFILES.FREE.hardStop,
				});
			}
			guard.unsafeSetUsageForTest(FREE_PERIOD, 79_000);
			const nextDay = nextUtcPeriod(FREE_NOW, "FREE");
			expect(guard.status(nextDay)).toMatchObject({
				period: nextDay.toISOString().slice(0, 10),
				used_rows: 1,
				mode: "NORMAL",
			});
		});
	});

	it("reconciles measured SQL rowsWritten once per operation", async () => {
		await inObject("measured", (object) => {
			const before = object.writeBudget.status();
			const guarded = object.writeBudget.runSync(
				{ category: "measured_test", importance: "ESSENTIAL", estimatedRows: 20 },
				() =>
					object.writeBudget.storage.sql.exec(
						"INSERT INTO system_state (state_key, state_value, updated_at) VALUES ('budget:test', 'ok', ?)",
						new Date().toISOString(),
					),
			);
			expect(guarded.budget.actual_sql_rows_written).toBeGreaterThan(0);
			expect(guarded.budget.usage_after - before.used_rows).toBe(
				guarded.budget.actual_sql_rows_written + guarded.budget.accounting_rows_written,
			);
		});
	});

	it("collectors, retries, alarms, and routine mirrors cannot bypass hard stop", async () => {
		await inObject("bypass", async (object) => {
			object.writeBudget.unsafeSetUsageForTest(PAID_PERIOD, 20_000_000);
			const result = await collectorResult();
			expect(() => object.collectorIngestor.ingest(result)).toThrow("WRITE_BUDGET_EXHAUSTED");
			expect(() => object.repository.failGoogleOutbox(1, "retry")).toThrow(
				"WRITE_BUDGET_EXHAUSTED",
			);
			expect(() =>
				object.repository.mutateManual({
					mutation_id: "budget_hard_stop_0001",
					operation: "mark_done",
					input: { item_key: "budget:item" },
					updated_by: "budget-test",
				}),
			).toThrow("WRITE_BUDGET_EXHAUSTED");
			expect(() => object.repository.recordMirrorFailure("home_refresh", "routine")).toThrow(
				"WRITE_BUDGET_EXHAUSTED",
			);
			await expect(object.alarm()).resolves.toBeUndefined();
			expect(object.writeBudget.status().mode).toBe("HARD_STOP");
		});
	});

	it("FREE collectors are degraded at 65k and hard-stopped at 80k", async () => {
		await inObject("free-bypass", async (_object, state) => {
			const currentTimestamp = new Date().toISOString();
			const currentUtcDay = currentTimestamp.slice(0, 10);
			const guard = new WriteBudgetGuard(state.storage, "FREE");
			const ingestor = new CollectorIngestor(guard.storage, guard);
			const repository = new SccRepository(guard.storage, guard);
			const result = await collectorResult(currentTimestamp);
			guard.unsafeSetUsageForTest(currentUtcDay, 65_000);
			expect(() => ingestor.ingest(result)).toThrow("WRITE_BUDGET_DEGRADED");
			expect(() => repository.failGoogleOutbox(1, "retry")).toThrow("WRITE_BUDGET_DEGRADED");
			guard.unsafeSetUsageForTest(currentUtcDay, 80_000);
			expect(() => ingestor.ingest(result)).toThrow("WRITE_BUDGET_EXHAUSTED");
			expect(() => repository.ackGoogleOutbox(1)).toThrow("WRITE_BUDGET_EXHAUSTED");
		});
	});

	it("missing state fails closed and deliberate recovery repairs only the counter", async () => {
		await inObject("corrupt-recovery", (object, state) => {
			object.writeBudget.unsafeSetUsageForTest("2027-01", 0);
			expect(() => object.writeBudget.status(PAID_NOW)).toThrow("WRITE_BUDGET_STATE_INVALID");
			expect(() => new WriteBudgetGuard(state.storage, "FREE").status(PAID_NOW)).toThrow(
				"WRITE_BUDGET_STATE_INVALID",
			);
			object.writeBudget.unsafeSetUsageForTest(PAID_PERIOD, 0);
			state.storage.sql.exec("DELETE FROM write_budget_state");
			expect(() =>
				object.repository.insertCourse({
					course_id: "budget:blocked",
					course_name: "Blocked",
					timezone: "UTC",
					active: true,
					created_at: "2026-08-29T12:00:00.000Z",
					updated_at: "2026-08-29T12:00:00.000Z",
				}),
			).toThrow("WRITE_BUDGET_STATE_INVALID");
			const repaired = object.writeBudget.repairState({
				period: PAID_PERIOD,
				usedRows: 123,
				reason: "Root cause fixed after bounded operator review",
				actor: "write-budget-test",
				now: PAID_NOW,
			});
			expect(repaired).toMatchObject({
				profile: "PAID_MIGRATION",
				used_rows: 124,
				last_recovery_actor: "write-budget-test",
			});
		});
	});
});
