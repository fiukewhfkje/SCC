import type { WriteBudgetProfileName } from "../../src/write-budget.ts";

export function seedBudget(
	storage: DurableObjectStorage,
	profile: WriteBudgetProfileName,
	period: string,
	usedRows: number,
): void {
	storage.sql.exec(
		"UPDATE write_budget_state SET profile = ?, period = ?, used_rows = ?, updated_at = ? WHERE singleton = 1",
		profile,
		period,
		usedRows,
		new Date().toISOString(),
	);
}
