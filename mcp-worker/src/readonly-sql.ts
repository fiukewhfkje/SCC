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
	"INSERT",
	"REINDEX",
	"RELEASE",
	"REPLACE",
	"ROLLBACK",
	"SAVEPOINT",
	"UPDATE",
	"VACUUM",
]);

const READ_ONLY_PRAGMAS = new Map<string, "none" | "name" | "optional-name" | "check">([
	["COLLATION_LIST", "none"],
	["COMPILE_OPTIONS", "none"],
	["DATABASE_LIST", "none"],
	["ENCODING", "none"],
	["FOREIGN_KEY_LIST", "name"],
	["FOREIGN_KEYS", "none"],
	["FREELIST_COUNT", "none"],
	["FUNCTION_LIST", "none"],
	["INDEX_INFO", "name"],
	["INDEX_LIST", "name"],
	["INDEX_XINFO", "name"],
	["INTEGRITY_CHECK", "check"],
	["MODULE_LIST", "none"],
	["PAGE_COUNT", "none"],
	["PAGE_SIZE", "none"],
	["PRAGMA_LIST", "none"],
	["QUICK_CHECK", "check"],
	["TABLE_INFO", "name"],
	["TABLE_LIST", "optional-name"],
	["TABLE_XINFO", "name"],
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

const SQL_TRIVIA = /(?:[ \t\r\n\f\uFEFF]+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/y;
const SQL_TOKEN =
	/(?:'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_$\u0080-\uFFFF]*|[0-9]+|[^])/y;
const SQL_NAME =
	/^(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_$\u0080-\uFFFF]*|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\])$/;

function scanSql(sql: string): string[] {
	if (sql.includes("\0")) throw new Error("READONLY_SQL_NUL_BYTE_REJECTED");
	const tokens: string[] = [];
	for (let index = 0; index < sql.length; ) {
		SQL_TRIVIA.lastIndex = index;
		SQL_TRIVIA.exec(sql);
		index = SQL_TRIVIA.lastIndex;
		if (index === sql.length) break;
		if (sql.startsWith("/*", index)) throw new Error("READONLY_SQL_UNTERMINATED_COMMENT");
		SQL_TOKEN.lastIndex = index;
		const token = SQL_TOKEN.exec(sql)?.[0] ?? "";
		if (token.length === 1 && ["'", '"', "`", "["].includes(token))
			throw new Error("READONLY_SQL_UNTERMINATED_QUOTE");
		tokens.push(token.toUpperCase());
		index = SQL_TOKEN.lastIndex;
	}
	return tokens;
}

function mutationToken(tokens: string[]): string | undefined {
	return tokens.find(
		(token, i) =>
			(MUTATING_TOKENS.has(token) && !(token === "REPLACE" && tokens[i + 1] === "(")) ||
			(token === "END" && (i === 0 || tokens[i - 1] === ";")),
	);
}

function readonlyPragma(tokens: string[]): boolean {
	const shape = READ_ONLY_PRAGMAS.get(tokens[1]);
	if (!shape) return false;
	if (tokens.length === 2) return shape !== "name";
	if (shape === "none" || tokens.length !== 5 || tokens[2] !== "(" || tokens[4] !== ")")
		return false;
	return SQL_NAME.test(tokens[3]) || (shape === "check" && /^[0-9]+$/.test(tokens[3]));
}

export function isSqlMutation(query: string): boolean {
	const tokens = scanSql(query);
	if (tokens[tokens.length - 1] === ";") tokens.pop();
	return (
		Boolean(mutationToken(tokens)) ||
		tokens.includes(";") ||
		(tokens[0] === "PRAGMA" && !readonlyPragma(tokens))
	);
}

export function validateReadonlySql(value: unknown): string {
	const sql = String(value ?? "").trim();
	if (!sql) throw new Error("READONLY_SQL_REQUIRED");
	if (sql.length > MAX_SQL_LENGTH) throw new Error("READONLY_SQL_TOO_LONG");
	const tokens = scanSql(sql);
	if (tokens[tokens.length - 1] === ";") tokens.pop();
	if (tokens.includes(";")) throw new Error("READONLY_SQL_MULTIPLE_STATEMENTS_REJECTED");
	const first = tokens[0];
	if (!first) throw new Error("READONLY_SQL_REQUIRED");

	if (first === "PRAGMA") {
		if (!readonlyPragma(tokens))
			throw new Error(`READONLY_SQL_PRAGMA_REJECTED:${tokens[1] || "UNKNOWN"}`);
		return sql;
	}
	const mutation = mutationToken(tokens);
	if (mutation) throw new Error(`READONLY_SQL_MUTATION_REJECTED:${mutation}`);
	if (first === "EXPLAIN") {
		const explained = tokens[1] === "QUERY" && tokens[2] === "PLAN" ? tokens[3] : tokens[1];
		if (explained !== "SELECT" && explained !== "WITH")
			throw new Error("READONLY_SQL_EXPLAIN_REJECTED");
		return sql;
	}
	if (first !== "SELECT" && first !== "WITH") throw new Error("READONLY_SQL_STATEMENT_REJECTED");
	if (first === "WITH" && !tokens.includes("SELECT"))
		throw new Error("READONLY_SQL_CTE_REJECTED");
	return sql;
}

export function isSqlExplain(statement: string): boolean {
	SQL_TRIVIA.lastIndex = 0;
	SQL_TRIVIA.exec(statement);
	return /^EXPLAIN\b/i.test(statement.slice(SQL_TRIVIA.lastIndex));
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
