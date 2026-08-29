import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";

import type { SccDurableObject } from "../src/scc-sqlite.ts";

describe("read-only SCC system diagnostic endpoint", () => {
	it("does not initialize schema or run migrations for a new object", async () => {
		const stub = env.SCC_SQLITE.getByName("system-diagnostic-uninitialized");
		const response = await stub.fetch("https://scc-sqlite.test/diagnostics");
		expect(response.ok).toBe(false);
		const tables = await runInDurableObject(stub, (_object: SccDurableObject, state) =>
			state.storage.sql
				.exec<{ name: string }>(
					"SELECT name FROM sqlite_schema WHERE type = 'table' AND name = '_sql_schema_migrations'",
				)
				.toArray(),
		);
		expect(tables).toEqual([]);
	});

	it("does not mutate SQLite, budget accounting, alarms, outbox, or alert state", async () => {
		const stub = env.SCC_SQLITE.getByName("system-diagnostic-read-only");
		await stub.fetch("https://scc-sqlite.test/not-found");
		const before = await runInDurableObject(stub, (_object: SccDurableObject, state) => ({
			budget: state.storage.sql.exec("SELECT * FROM write_budget_state").toArray(),
			counts: state.storage.sql
				.exec<{ name: string; count: number }>(
					`SELECT 'system_state' AS name, COUNT(*) AS count FROM system_state
					 UNION ALL SELECT 'outbox', COUNT(*) FROM google_mirror_outbox
					 UNION ALL SELECT 'health', COUNT(*) FROM source_health
					 UNION ALL SELECT 'collector', COUNT(*) FROM collector_state`,
				)
				.toArray(),
			alarm: state.storage.getAlarm(),
		}));
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const response = await stub.fetch("https://scc-sqlite.test/diagnostics");
		expect(response.ok).toBe(true);
		const body = await response.json<Record<string, unknown>>();
		expect(body.write_budget).toMatchObject({ state_valid: true });
		const after = await runInDurableObject(stub, (_object: SccDurableObject, state) => ({
			budget: state.storage.sql.exec("SELECT * FROM write_budget_state").toArray(),
			counts: state.storage.sql
				.exec<{ name: string; count: number }>(
					`SELECT 'system_state' AS name, COUNT(*) AS count FROM system_state
					 UNION ALL SELECT 'outbox', COUNT(*) FROM google_mirror_outbox
					 UNION ALL SELECT 'health', COUNT(*) FROM source_health
					 UNION ALL SELECT 'collector', COUNT(*) FROM collector_state`,
				)
				.toArray(),
			alarm: state.storage.getAlarm(),
		}));
		expect(after).toEqual(before);
		expect(consoleError.mock.calls.some(([message]) => message === "WRITE_BUDGET_ALERT")).toBe(
			false,
		);
		consoleError.mockRestore();
	});
});
