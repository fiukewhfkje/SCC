import { WriteBudgetAlerter, type WriteBudgetAlertTransport } from "./write-budget-alerts.ts";

export type WriteBudgetProfileName = "PAID_MIGRATION" | "FREE";

export const WRITE_BUDGET_PROFILES = {
	PAID_MIGRATION: {
		warning: 5_000_000,
		degraded: 10_000_000,
		hardStop: 20_000_000,
		period: "UTC_MONTH",
	},
	FREE: {
		warning: 50_000,
		degraded: 65_000,
		hardStop: 80_000,
		period: "UTC_DAY",
	},
} as const;

export type WriteBudgetMode = "NORMAL" | "WARNING" | "DEGRADED" | "HARD_STOP";
export type WriteBudgetImportance = "ESSENTIAL" | "BACKGROUND" | "RECOVERY";

type SqlValue = string | number | ArrayBuffer | null;
type BudgetRow = {
	profile: string;
	period: string;
	used_rows: number;
	initialized_at: string;
	updated_at: string;
	last_recovery_at: string | null;
	last_recovery_reason: string;
	last_recovery_actor: string;
};

export type WriteBudgetOperation = {
	category: string;
	importance: WriteBudgetImportance;
	estimatedRows: number;
	source?: string | null;
};

export type WriteBudgetStatus = {
	profile: WriteBudgetProfileName;
	period: string;
	used_rows: number;
	warning_limit: number;
	degraded_limit: number;
	hard_limit: number;
	mode: WriteBudgetMode;
	initialized_at: string;
	updated_at: string;
	last_recovery_at: string | null;
	last_recovery_reason: string;
	last_recovery_actor: string;
};

export type ReadOnlyWriteBudgetStatus = WriteBudgetStatus & {
	state_valid: true;
	configured_period: string;
	period_rollover_pending: boolean;
};

export type WriteBudgetReport = WriteBudgetStatus & {
	operation_category: string;
	source: string | null;
	importance: WriteBudgetImportance;
	usage_before: number;
	usage_after: number;
	reserved_rows: number;
	actual_sql_rows_written: number;
	accounting_rows_written: number;
};

type BudgetScope = {
	operation: WriteBudgetOperation;
	usageBefore: number;
	reservedRows: number;
	rowsWritten: number;
};

const MUTATION_SQL =
	/\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|VACUUM|REINDEX|ANALYZE)\b/i;
const ACCOUNTING_WRITES_PER_OPERATION = 2;

export function parseWriteBudgetProfile(value: unknown): WriteBudgetProfileName {
	if (value === "PAID_MIGRATION" || value === "FREE") return value;
	throw new Error("WRITE_BUDGET_PROFILE_INVALID");
}

function currentPeriod(profile: WriteBudgetProfileName, now = new Date()): string {
	if (!Number.isFinite(now.getTime())) throw new Error("WRITE_BUDGET_CLOCK_INVALID");
	return now.toISOString().slice(0, profile === "FREE" ? 10 : 7);
}

function modeFor(profile: WriteBudgetProfileName, usedRows: number): WriteBudgetMode {
	const limits = WRITE_BUDGET_PROFILES[profile];
	if (usedRows >= limits.hardStop) return "HARD_STOP";
	if (usedRows >= limits.degraded) return "DEGRADED";
	if (usedRows >= limits.warning) return "WARNING";
	return "NORMAL";
}

function isMutation(query: string): boolean {
	const normalized = query.replace(/--[^\n]*/g, " ");
	return MUTATION_SQL.test(normalized) || /\bPRAGMA\s+[A-Za-z_]+\s*=/i.test(normalized);
}

function budgetError(
	code: "WRITE_BUDGET_EXHAUSTED" | "WRITE_BUDGET_DEGRADED" | "WRITE_BUDGET_STATE_INVALID",
	status: Partial<WriteBudgetStatus>,
	operation?: WriteBudgetOperation,
	reason?: string,
): Error {
	return new Error(
		JSON.stringify({
			code,
			reason: reason || code,
			current_period: status.period ?? null,
			usage: status.used_rows ?? null,
			active_profile: status.profile ?? null,
			hard_limit:
				status.profile && status.profile in WRITE_BUDGET_PROFILES
					? WRITE_BUDGET_PROFILES[status.profile as WriteBudgetProfileName].hardStop
					: null,
			operation_category: operation?.category ?? null,
			source: operation?.source ?? null,
		}),
	);
}

/**
 * Central SCC SQLite mutation boundary. The exposed storage accepts reads at any time, but rejects
 * mutation SQL unless runSync() has established a budget reservation. Budget bookkeeping uses the
 * private raw storage and is the only intentional bypass.
 */
export class WriteBudgetGuard {
	readonly storage: Pick<DurableObjectStorage, "sql" | "transactionSync">;
	private readonly raw: Pick<DurableObjectStorage, "sql" | "transactionSync">;
	private readonly profile: WriteBudgetProfileName;
	private readonly alerter: WriteBudgetAlerter;
	private scope: BudgetScope | null = null;

	get inMutationScope(): boolean {
		return this.scope !== null;
	}

	constructor(
		storage: Pick<DurableObjectStorage, "sql" | "transactionSync">,
		profileValue: unknown,
		alertTransport?: WriteBudgetAlertTransport,
	) {
		this.raw = storage;
		this.profile = parseWriteBudgetProfile(profileValue);
		this.alerter = new WriteBudgetAlerter(this.profile, alertTransport);
		const guardedSql = {
			get databaseSize() {
				return storage.sql.databaseSize;
			},
			exec: <T extends Record<string, SqlValue> = Record<string, SqlValue>>(
				query: string,
				...bindings: SqlValue[]
			): SqlStorageCursor<T> => {
				if (isMutation(query) && !this.scope) {
					const error = budgetError(
						"WRITE_BUDGET_STATE_INVALID",
						{},
						undefined,
						"UNSCOPED_SQLITE_MUTATION_REJECTED",
					);
					this.alertInvalid(error, undefined, new Date());
					throw error;
				}
				const cursor = this.raw.sql.exec<T>(query, ...bindings);
				if (this.scope) this.scope.rowsWritten += Number(cursor.rowsWritten || 0);
				return cursor;
			},
		};
		this.storage = {
			sql: guardedSql as SqlStorage,
			transactionSync: (callback) => this.raw.transactionSync(callback),
		};
	}

	status(now = new Date(), operation?: WriteBudgetOperation): WriteBudgetStatus {
		try {
			const period = currentPeriod(this.profile, now);
			let row = this.readRow();
			this.assertValid(row, now);
			if (row.profile !== this.profile || row.period < period) {
				const updatedAt = now.toISOString();
				const cursor = this.raw.sql.exec(
					"UPDATE write_budget_state SET profile = ?, period = ?, used_rows = 1, updated_at = ? WHERE singleton = 1 AND profile = ? AND period = ?",
					this.profile,
					period,
					updatedAt,
					row.profile,
					row.period,
				);
				if (Number(cursor.rowsWritten) !== 1)
					throw budgetError(
						"WRITE_BUDGET_STATE_INVALID",
						{ period, used_rows: Number(row.used_rows) },
						undefined,
						"MONTH_ROLLOVER_WRITE_INCONSISTENT",
					);
				row = this.readRow();
				this.assertValid(row, now);
			}
			const status = this.toStatus(row);
			this.alerter.observe(status, operation, now);
			return status;
		} catch (error) {
			this.alertInvalid(error, operation, now);
			throw error;
		}
	}

	/** Validation-only status for diagnostics. It never rolls periods or emits alerts. */
	readOnlyStatus(now = new Date()): ReadOnlyWriteBudgetStatus {
		const row = this.readRow();
		this.assertValid(row, now);
		const configuredPeriod = currentPeriod(this.profile, now);
		return {
			...this.toStatus(row),
			state_valid: true,
			configured_period: configuredPeriod,
			period_rollover_pending: row.profile !== this.profile || row.period < configuredPeriod,
		};
	}

	runSync<T>(
		operation: WriteBudgetOperation,
		callback: () => T,
		now = new Date(),
	): {
		value: T;
		budget: WriteBudgetReport;
	} {
		this.assertOperation(operation);
		if (this.scope) return { value: callback(), budget: this.reportForNested(operation, now) };
		const before = this.status(now, operation);
		if (before.mode === "HARD_STOP")
			throw budgetError("WRITE_BUDGET_EXHAUSTED", before, operation);
		if (before.mode === "DEGRADED" && operation.importance === "BACKGROUND")
			throw budgetError("WRITE_BUDGET_DEGRADED", before, operation);

		const reservedRows = operation.estimatedRows + ACCOUNTING_WRITES_PER_OPERATION;
		if (before.used_rows + reservedRows >= before.hard_limit)
			throw budgetError(
				"WRITE_BUDGET_EXHAUSTED",
				before,
				operation,
				"PREFLIGHT_RESERVATION_REACHES_HARD_STOP",
			);
		const reservedAt = now.toISOString();
		const reservation = this.raw.sql.exec(
			"UPDATE write_budget_state SET used_rows = used_rows + ?, updated_at = ? WHERE singleton = 1 AND period = ? AND used_rows = ?",
			reservedRows,
			reservedAt,
			before.period,
			before.used_rows,
		);
		if (Number(reservation.rowsWritten) !== 1)
			throw budgetError(
				"WRITE_BUDGET_STATE_INVALID",
				before,
				operation,
				"PREFLIGHT_RESERVATION_INCONSISTENT",
			);

		const scope: BudgetScope = {
			operation,
			usageBefore: before.used_rows,
			reservedRows,
			rowsWritten: 0,
		};
		this.scope = scope;
		let value!: T;
		let failure: unknown;
		try {
			value = callback();
		} catch (error) {
			failure = error;
		} finally {
			this.scope = null;
		}

		const reconciledAt = new Date().toISOString();
		const delta = scope.rowsWritten - operation.estimatedRows;
		const reconciliation = this.raw.sql.exec(
			"UPDATE write_budget_state SET used_rows = used_rows + ?, updated_at = ? WHERE singleton = 1 AND period = ? AND used_rows = ?",
			delta,
			reconciledAt,
			before.period,
			before.used_rows + reservedRows,
		);
		if (Number(reconciliation.rowsWritten) !== 1)
			throw budgetError(
				"WRITE_BUDGET_STATE_INVALID",
				before,
				operation,
				"POSTFLIGHT_RECONCILIATION_INCONSISTENT",
			);
		const after = this.status(new Date(reconciledAt), operation);
		const report: WriteBudgetReport = {
			...after,
			operation_category: operation.category,
			source: operation.source ?? null,
			importance: operation.importance,
			usage_before: before.used_rows,
			usage_after: after.used_rows,
			reserved_rows: reservedRows,
			actual_sql_rows_written: scope.rowsWritten,
			accounting_rows_written: ACCOUNTING_WRITES_PER_OPERATION,
		};
		this.log(report, failure);
		if (failure !== undefined) throw failure;
		return { value, budget: report };
	}

	async runKnownWrite<T>(
		operation: Omit<WriteBudgetOperation, "estimatedRows">,
		knownRows: number,
		callback: () => Promise<T>,
		now = new Date(),
	): Promise<{ value: T; budget: WriteBudgetReport }> {
		if (!Number.isSafeInteger(knownRows) || knownRows < 1)
			throw new Error("WRITE_BUDGET_KNOWN_WRITE_INVALID");
		const guarded = this.runSync(
			{ ...operation, estimatedRows: knownRows },
			() => {
				if (!this.scope) throw new Error("WRITE_BUDGET_SCOPE_MISSING");
				this.scope.rowsWritten += knownRows;
				return callback();
			},
			now,
		);
		return { value: await guarded.value, budget: guarded.budget };
	}

	/** The caller must authenticate before invoking this deliberately narrow repair primitive. */
	repairState(input: {
		period: string;
		usedRows: number;
		reason: string;
		actor: string;
		now?: Date;
	}): WriteBudgetStatus {
		const now = input.now ?? new Date();
		const current = currentPeriod(this.profile, now);
		if (input.period !== current) throw new Error("WRITE_BUDGET_RECOVERY_PERIOD_INVALID");
		if (!Number.isSafeInteger(input.usedRows) || input.usedRows < 0)
			throw new Error("WRITE_BUDGET_RECOVERY_USAGE_INVALID");
		const reason = input.reason.trim().slice(0, 500);
		const actor = input.actor.trim().slice(0, 120);
		if (reason.length < 12 || !actor) throw new Error("WRITE_BUDGET_RECOVERY_AUDIT_INVALID");
		const timestamp = now.toISOString();
		const cursor = this.raw.sql.exec(
			`INSERT INTO write_budget_state
			 (singleton, profile, period, used_rows, initialized_at, updated_at,
			  last_recovery_at, last_recovery_reason, last_recovery_actor)
			 VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(singleton) DO UPDATE SET profile = excluded.profile,
			 period = excluded.period, used_rows = excluded.used_rows,
			 updated_at = excluded.updated_at, last_recovery_at = excluded.last_recovery_at,
			 last_recovery_reason = excluded.last_recovery_reason,
			 last_recovery_actor = excluded.last_recovery_actor`,
			this.profile,
			input.period,
			input.usedRows + 1,
			timestamp,
			timestamp,
			timestamp,
			reason,
			actor,
		);
		if (Number(cursor.rowsWritten) !== 1) throw new Error("WRITE_BUDGET_RECOVERY_FAILED");
		const status = this.status(now);
		console.warn("WRITE_BUDGET_OPERATOR_RECOVERY", { ...status, reason, actor });
		return status;
	}

	/** Test-only direct state injector; unreachable from fetch routes. */
	unsafeSetUsageForTest(period: string, usedRows: number): void {
		this.raw.sql.exec(
			"UPDATE write_budget_state SET profile = ?, period = ?, used_rows = ?, updated_at = ? WHERE singleton = 1",
			this.profile,
			period,
			usedRows,
			new Date().toISOString(),
		);
	}

	private readRow(): BudgetRow {
		let rows: BudgetRow[];
		try {
			rows = this.raw.sql
				.exec<BudgetRow>(
					`SELECT profile, period, used_rows, initialized_at, updated_at, last_recovery_at,
					 last_recovery_reason, last_recovery_actor FROM write_budget_state WHERE singleton = 1`,
				)
				.toArray();
		} catch (error) {
			throw budgetError(
				"WRITE_BUDGET_STATE_INVALID",
				{},
				undefined,
				`BUDGET_STATE_UNREADABLE:${error instanceof Error ? error.message : "unknown"}`,
			);
		}
		if (rows.length !== 1)
			throw budgetError(
				"WRITE_BUDGET_STATE_INVALID",
				{},
				undefined,
				"BUDGET_STATE_MISSING_OR_DUPLICATE",
			);
		return rows[0];
	}

	private assertValid(row: BudgetRow, now: Date): void {
		const usedRows = Number(row.used_rows);
		const storedProfile =
			row.profile === "PAID_MIGRATION" || row.profile === "FREE" ? row.profile : null;
		const periodValid =
			row.profile === "FREE"
				? /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/.test(row.period)
				: /^\d{4}-(?:0[1-9]|1[0-2])$/.test(row.period);
		if (
			!storedProfile ||
			!periodValid ||
			(storedProfile && row.period > currentPeriod(storedProfile, now)) ||
			!Number.isSafeInteger(usedRows) ||
			usedRows < 0 ||
			!row.initialized_at ||
			!Number.isFinite(Date.parse(row.initialized_at)) ||
			!row.updated_at ||
			!Number.isFinite(Date.parse(row.updated_at))
		)
			throw budgetError(
				"WRITE_BUDGET_STATE_INVALID",
				{ period: row.period, used_rows: usedRows },
				undefined,
				"BUDGET_STATE_CORRUPT_OR_FUTURE_DATED",
			);
	}

	private assertOperation(operation: WriteBudgetOperation): void {
		if (!operation.category.trim()) throw new Error("WRITE_BUDGET_CATEGORY_REQUIRED");
		if (!Number.isSafeInteger(operation.estimatedRows) || operation.estimatedRows < 0)
			throw new Error("WRITE_BUDGET_ESTIMATE_INVALID");
		const maximum = Math.min(
			250_000,
			Math.floor(WRITE_BUDGET_PROFILES[this.profile].hardStop / 4),
		);
		if (operation.estimatedRows > maximum) throw new Error("WRITE_BUDGET_OPERATION_TOO_LARGE");
	}

	private toStatus(row: BudgetRow): WriteBudgetStatus {
		const usedRows = Number(row.used_rows);
		const limits = WRITE_BUDGET_PROFILES[this.profile];
		return {
			profile: this.profile,
			period: row.period,
			used_rows: usedRows,
			warning_limit: limits.warning,
			degraded_limit: limits.degraded,
			hard_limit: limits.hardStop,
			mode: modeFor(this.profile, usedRows),
			initialized_at: row.initialized_at,
			updated_at: row.updated_at,
			last_recovery_at: row.last_recovery_at,
			last_recovery_reason: row.last_recovery_reason,
			last_recovery_actor: row.last_recovery_actor,
		};
	}

	private reportForNested(operation: WriteBudgetOperation, now: Date): WriteBudgetReport {
		const status = this.status(now);
		return {
			...status,
			operation_category: operation.category,
			source: operation.source ?? null,
			importance: operation.importance,
			usage_before: status.used_rows,
			usage_after: status.used_rows,
			reserved_rows: 0,
			actual_sql_rows_written: 0,
			accounting_rows_written: 0,
		};
	}

	private log(report: WriteBudgetReport, failure: unknown): void {
		const payload = {
			event: report.mode === "NORMAL" ? "WRITE_BUDGET_USAGE" : "WRITE_BUDGET_WARNING",
			...report,
		};
		if (failure !== undefined) console.error("WRITE_BUDGET_OPERATION_FAILED", payload);
		else if (report.mode === "NORMAL") console.log("WRITE_BUDGET_USAGE", payload);
		else console.warn("WRITE_BUDGET_WARNING", payload);
	}

	private alertInvalid(
		error: unknown,
		operation: WriteBudgetOperation | undefined,
		now: Date,
	): void {
		if (!(error instanceof Error) || !error.message.includes("WRITE_BUDGET_STATE_INVALID"))
			return;
		let diagnostic: Record<string, unknown> = {};
		try {
			const parsed = JSON.parse(error.message);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) diagnostic = parsed;
		} catch {
			// Preserve the original error below when it is not structured JSON.
		}
		this.alerter.invalid({
			period:
				typeof diagnostic.current_period === "string" ? diagnostic.current_period : null,
			usage: typeof diagnostic.usage === "number" ? diagnostic.usage : null,
			operation,
			reason: String(diagnostic.reason || "WRITE_BUDGET_STATE_INVALID"),
			error: error.message,
			timestamp: now,
		});
	}
}
