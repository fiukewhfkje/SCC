const MAX_SQL_LENGTH = 20_000;

export const DEFAULT_READONLY_QUERY_ROWS = 200;
export const MAX_READONLY_QUERY_ROWS = 1_000;

const MUTATING_TOKENS = new Set([
	"ALTER",
	"ANALYZE",
	"ATTACH",
	"BEGIN",
	"COMMIT",
	"CREATE",
	"DELETE",
	"DETACH",
	"DROP",
	"END",
	"INSERT",
	"REINDEX",
	"RELEASE",
	"REPLACE",
	"ROLLBACK",
	"SAVEPOINT",
	"UPDATE",
	"VACUUM",
]);

const READ_ONLY_PRAGMAS = new Set([
	"COLLATION_LIST",
	"COMPILE_OPTIONS",
	"DATABASE_LIST",
	"ENCODING",
	"FOREIGN_KEY_LIST",
	"FOREIGN_KEYS",
	"FREELIST_COUNT",
	"FUNCTION_LIST",
	"INDEX_INFO",
	"INDEX_LIST",
	"INDEX_XINFO",
	"INTEGRITY_CHECK",
	"MODULE_LIST",
	"PAGE_COUNT",
	"PAGE_SIZE",
	"PRAGMA_LIST",
	"QUICK_CHECK",
	"TABLE_INFO",
	"TABLE_LIST",
	"TABLE_XINFO",
]);

const PERSISTENT_WRITE_OPCODES = new Set([
	"CLEAR",
	"CREATEBTREE",
	"DESTROY",
	"JOURNALMODE",
	"OPENWRITE",
	"SETCOOKIE",
	"VACUUM",
	"VCREATE",
	"VDESTROY",
	"VUPDATE",
]);

type SqlScan = {
	tokens: string[];
	semicolons: number[];
};

function scanSql(sql: string): SqlScan {
	const tokens: string[] = [];
	const semicolons: number[] = [];
	let index = 0;
	while (index < sql.length) {
		const character = sql[index];
		const next = sql[index + 1];
		if (character === "\0") throw new Error("READONLY_SQL_NUL_BYTE_REJECTED");
		if (character === "-" && next === "-") {
			index += 2;
			while (index < sql.length && sql[index] !== "\n") index += 1;
			continue;
		}
		if (character === "/" && next === "*") {
			const end = sql.indexOf("*/", index + 2);
			if (end < 0) throw new Error("READONLY_SQL_UNTERMINATED_COMMENT");
			index = end + 2;
			continue;
		}
		if (character === "'" || character === '"' || character === "`") {
			const quote = character;
			index += 1;
			let closed = false;
			while (index < sql.length) {
				if (sql[index] !== quote) {
					index += 1;
					continue;
				}
				if (sql[index + 1] === quote) {
					index += 2;
					continue;
				}
				index += 1;
				closed = true;
				break;
			}
			if (!closed) throw new Error("READONLY_SQL_UNTERMINATED_QUOTE");
			continue;
		}
		if (character === "[") {
			const end = sql.indexOf("]", index + 1);
			if (end < 0) throw new Error("READONLY_SQL_UNTERMINATED_IDENTIFIER");
			index = end + 1;
			continue;
		}
		if (character === ";") {
			semicolons.push(index);
			index += 1;
			continue;
		}
		if (character === "=") {
			tokens.push("=");
			index += 1;
			continue;
		}
		if (/[A-Za-z_]/.test(character)) {
			let end = index + 1;
			while (end < sql.length && /[A-Za-z0-9_$]/.test(sql[end])) end += 1;
			tokens.push(sql.slice(index, end).toUpperCase());
			index = end;
			continue;
		}
		index += 1;
	}
	return { tokens, semicolons };
}

function hasSqlAfterTrailingSemicolon(sql: string, semicolon: number): boolean {
	return (
		scanSql(sql.slice(semicolon + 1)).tokens.length > 0 ||
		scanSql(sql.slice(semicolon + 1)).semicolons.length > 0
	);
}

export function validateReadonlySql(value: unknown): string {
	const sql = String(value ?? "").trim();
	if (!sql) throw new Error("READONLY_SQL_REQUIRED");
	if (sql.length > MAX_SQL_LENGTH) throw new Error("READONLY_SQL_TOO_LONG");
	const scan = scanSql(sql);
	if (!scan.tokens.length) throw new Error("READONLY_SQL_REQUIRED");
	if (
		scan.semicolons.length > 1 ||
		(scan.semicolons.length === 1 && hasSqlAfterTrailingSemicolon(sql, scan.semicolons[0]))
	) {
		throw new Error("READONLY_SQL_MULTIPLE_STATEMENTS_REJECTED");
	}
	for (const token of scan.tokens) {
		if (MUTATING_TOKENS.has(token)) throw new Error(`READONLY_SQL_MUTATION_REJECTED:${token}`);
	}

	const first = scan.tokens[0];
	if (first === "PRAGMA") {
		const pragma = scan.tokens[1] ?? "";
		if (!READ_ONLY_PRAGMAS.has(pragma) || scan.tokens.includes("="))
			throw new Error(`READONLY_SQL_PRAGMA_REJECTED:${pragma || "UNKNOWN"}`);
		return sql;
	}
	if (first === "EXPLAIN") {
		const explained =
			scan.tokens[1] === "QUERY" && scan.tokens[2] === "PLAN"
				? scan.tokens[3]
				: scan.tokens[1];
		if (explained !== "SELECT" && explained !== "WITH")
			throw new Error("READONLY_SQL_EXPLAIN_REJECTED");
		return sql;
	}
	if (first !== "SELECT" && first !== "WITH") throw new Error("READONLY_SQL_STATEMENT_REJECTED");
	if (first === "WITH" && !scan.tokens.includes("SELECT"))
		throw new Error("READONLY_SQL_CTE_REJECTED");
	return sql;
}

export function readonlyQueryRowLimit(value: unknown): number {
	if (value === undefined || value === null || value === "") return DEFAULT_READONLY_QUERY_ROWS;
	const limit = Number(value);
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_READONLY_QUERY_ROWS)
		throw new Error(`max_rows must be an integer from 1 through ${MAX_READONLY_QUERY_ROWS}`);
	return limit;
}

export function assertReadonlySqlPlan(rows: Array<Record<string, unknown>>): void {
	const writeOpcode = rows
		.map((row) => String(row.opcode ?? row.OPCODE ?? "").toUpperCase())
		.find((opcode) => PERSISTENT_WRITE_OPCODES.has(opcode));
	if (writeOpcode) throw new Error(`READONLY_SQL_WRITE_PLAN_REJECTED:${writeOpcode}`);
}
