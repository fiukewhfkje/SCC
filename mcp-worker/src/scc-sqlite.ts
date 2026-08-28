export const SCC_SQLITE_SCHEMA_VERSION = 2;

type SqlValue = string | number | ArrayBuffer | null;

export type SccSql = {
	exec<T extends Record<string, SqlValue> = Record<string, SqlValue>>(
		query: string,
		...bindings: SqlValue[]
	): SqlStorageCursor<T>;
};

export type SccSqlStorage = Pick<DurableObjectStorage, "sql" | "transactionSync">;

type Migration = {
	version: number;
	name: string;
	statements: readonly string[];
};

const MIGRATIONS: readonly Migration[] = [
	{
		version: 1,
		name: "create_scc_storage_model",
		statements: [
			`CREATE TABLE courses (
				course_id TEXT PRIMARY KEY,
				institution TEXT NOT NULL DEFAULT '',
				course_code TEXT NOT NULL DEFAULT '',
				course_name TEXT NOT NULL,
				term TEXT NOT NULL DEFAULT '',
				lms TEXT NOT NULL DEFAULT '',
				timezone TEXT NOT NULL,
				active INTEGER NOT NULL CHECK (active IN (0, 1)),
				metadata_json TEXT NOT NULL DEFAULT '{}',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			`CREATE TABLE sources (
				source_id TEXT PRIMARY KEY,
				course_id TEXT REFERENCES courses(course_id),
				source_type TEXT NOT NULL,
				source_title TEXT NOT NULL DEFAULT '',
				owner TEXT NOT NULL CHECK (owner IN ('HOME', 'SCHOOL', 'COLLEGE', 'SYSTEM')),
				origin TEXT NOT NULL DEFAULT '',
				refresh_mode TEXT NOT NULL DEFAULT '',
				last_checked_at TEXT,
				last_imported_at TEXT,
				active INTEGER NOT NULL CHECK (active IN (0, 1)),
				metadata_json TEXT NOT NULL DEFAULT '{}',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			`CREATE TABLE source_context (
				source_context_id TEXT PRIMARY KEY,
				source_ref TEXT NOT NULL UNIQUE,
				source_id TEXT REFERENCES sources(source_id),
				course_id TEXT REFERENCES courses(course_id),
				section_id TEXT NOT NULL,
				course_name TEXT NOT NULL DEFAULT '',
				context_date TEXT NOT NULL,
				source_title TEXT NOT NULL DEFAULT '',
				source_locator TEXT NOT NULL DEFAULT '',
				context_text TEXT NOT NULL DEFAULT '',
				owner TEXT NOT NULL CHECK (owner IN ('HOME', 'SCHOOL')),
				origin TEXT NOT NULL DEFAULT '',
				observed_at TEXT,
				last_success_at TEXT,
				active INTEGER NOT NULL CHECK (active IN (0, 1)),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				UNIQUE (owner, section_id, context_date)
			)`,
			`CREATE TABLE work_items (
				work_id TEXT PRIMARY KEY,
				course_id TEXT NOT NULL REFERENCES courses(course_id),
				title TEXT NOT NULL,
				work_type TEXT NOT NULL DEFAULT '',
				requirement TEXT NOT NULL DEFAULT '',
				due_mode TEXT NOT NULL DEFAULT '',
				due_at TEXT,
				late_until TEXT,
				canonical_status TEXT NOT NULL,
				primary_source_id TEXT REFERENCES sources(source_id),
				notes TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			`CREATE TABLE work_evidence (
				evidence_id TEXT PRIMARY KEY,
				work_id TEXT REFERENCES work_items(work_id),
				course_id TEXT NOT NULL REFERENCES courses(course_id),
				source_id TEXT NOT NULL REFERENCES sources(source_id),
				source_item_id TEXT NOT NULL,
				observed_title TEXT NOT NULL DEFAULT '',
				observed_due_at TEXT,
				source_anchor TEXT NOT NULL DEFAULT '',
				source_text TEXT NOT NULL DEFAULT '',
				observed_at TEXT NOT NULL,
				active INTEGER NOT NULL CHECK (active IN (0, 1)),
				UNIQUE (source_id, source_item_id)
			)`,
			`CREATE TABLE manual_state (
				work_id TEXT PRIMARY KEY REFERENCES work_items(work_id),
				status TEXT NOT NULL CHECK (status IN ('DONE', 'NOT_DONE')),
				status_set_at TEXT NOT NULL,
				due_override_at TEXT,
				requirement_override TEXT,
				title_override TEXT,
				manual_note TEXT NOT NULL DEFAULT '',
				updated_at TEXT NOT NULL,
				updated_by TEXT NOT NULL
			)`,
			`CREATE TABLE manual_notes (
				source_ref TEXT PRIMARY KEY,
				source_context_id TEXT REFERENCES source_context(source_context_id),
				note TEXT NOT NULL,
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				updated_by TEXT NOT NULL
			)`,
			`CREATE TABLE reconciliation (
				issue_id TEXT PRIMARY KEY,
				course_id TEXT REFERENCES courses(course_id),
				work_id TEXT REFERENCES work_items(work_id),
				source_id TEXT REFERENCES sources(source_id),
				source_item_id TEXT,
				issue_type TEXT NOT NULL,
				severity TEXT NOT NULL,
				details TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL CHECK (status IN ('OPEN', 'RESOLVED')),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				resolved_at TEXT
			)`,
			`CREATE TABLE source_health (
				health_id TEXT PRIMARY KEY,
				source_id TEXT REFERENCES sources(source_id),
				owner TEXT NOT NULL CHECK (owner IN ('HOME', 'SCHOOL', 'COLLEGE', 'SYSTEM')),
				section_id TEXT NOT NULL DEFAULT '',
				status TEXT NOT NULL,
				warning_code TEXT NOT NULL DEFAULT '',
				last_attempt_at TEXT,
				last_success_at TEXT,
				last_error TEXT NOT NULL DEFAULT '',
				last_known_good_at TEXT,
				has_last_known_good INTEGER NOT NULL CHECK (has_last_known_good IN (0, 1)),
				ttl_seconds INTEGER,
				refresh_after_at TEXT,
				metadata_json TEXT NOT NULL DEFAULT '{}',
				updated_at TEXT NOT NULL
			)`,
			`CREATE TABLE system_state (
				state_key TEXT PRIMARY KEY,
				state_value TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			`CREATE TABLE legacy_manual_done (
				item_key TEXT PRIMARY KEY,
				done INTEGER NOT NULL CHECK (done IN (0, 1)),
				marked_at TEXT,
				note TEXT NOT NULL DEFAULT '',
				course_name TEXT NOT NULL DEFAULT '',
				title TEXT NOT NULL DEFAULT '',
				updated_at TEXT NOT NULL
			)`,
		],
	},
	{
		version: 2,
		name: "add_context_and_work_indexes",
		statements: [
			"CREATE INDEX source_context_window ON source_context (course_id, context_date, active)",
			"CREATE INDEX work_items_course_due ON work_items (course_id, due_at, canonical_status)",
			"CREATE INDEX work_evidence_work_active ON work_evidence (work_id, active)",
			"CREATE INDEX reconciliation_status_work ON reconciliation (status, work_id)",
			"CREATE INDEX source_health_source ON source_health (source_id)",
		],
	},
];

function requiredText(value: string, field: string): string {
	if (!value) throw new Error(`${field} is required`);
	return value;
}

function isoTimestamp(value: string | null | undefined, field: string): string | null {
	if (value == null || value === "") return null;
	if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
		throw new Error(`${field} must be an ISO-8601 timestamp`);
	}
	return value;
}

function bool(value: boolean): number {
	return value ? 1 : 0;
}

function one<T extends Record<string, SqlValue>>(cursor: SqlStorageCursor<T>): T | null {
	return cursor.toArray()[0] ?? null;
}

export function applySccMigrations(
	storage: SccSqlStorage,
	targetVersion = SCC_SQLITE_SCHEMA_VERSION,
	now = () => new Date().toISOString(),
): number {
	if (
		!Number.isInteger(targetVersion) ||
		targetVersion < 0 ||
		targetVersion > SCC_SQLITE_SCHEMA_VERSION
	) {
		throw new Error(`Unsupported SCC schema target version: ${targetVersion}`);
	}
	storage.sql.exec(`CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
		version INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE,
		applied_at TEXT NOT NULL
	)`);
	const applied = new Set(
		storage.sql
			.exec<{ version: number }>("SELECT version FROM _sql_schema_migrations")
			.toArray()
			.map((row) => Number(row.version)),
	);
	for (const migration of MIGRATIONS) {
		if (migration.version > targetVersion || applied.has(migration.version)) continue;
		storage.transactionSync(() => {
			for (const statement of migration.statements) storage.sql.exec(statement);
			const appliedAt = now();
			storage.sql.exec(
				"INSERT INTO _sql_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
				migration.version,
				migration.name,
				appliedAt,
			);
			storage.sql.exec(
				`INSERT INTO system_state (state_key, state_value, updated_at)
				 VALUES ('schema_version', ?, ?)
				 ON CONFLICT(state_key) DO UPDATE SET state_value = excluded.state_value, updated_at = excluded.updated_at`,
				String(migration.version),
				appliedAt,
			);
		});
	}
	return Number(
		one(
			storage.sql.exec<{ version: number }>(
				"SELECT COALESCE(MAX(version), 0) AS version FROM _sql_schema_migrations",
			),
		)?.version ?? 0,
	);
}

export type CourseRecord = {
	course_id: string;
	institution?: string;
	course_code?: string;
	course_name: string;
	term?: string;
	lms?: string;
	timezone: string;
	active: boolean;
	metadata_json?: string;
	created_at: string;
	updated_at: string;
};

export type SourceRecord = {
	source_id: string;
	course_id?: string | null;
	source_type: string;
	source_title?: string;
	owner: "HOME" | "SCHOOL" | "COLLEGE" | "SYSTEM";
	origin?: string;
	refresh_mode?: string;
	last_checked_at?: string | null;
	last_imported_at?: string | null;
	active: boolean;
	metadata_json?: string;
	created_at: string;
	updated_at: string;
};

export type WorkItemRecord = {
	work_id: string;
	course_id: string;
	title: string;
	work_type?: string;
	requirement?: string;
	due_mode?: string;
	due_at?: string | null;
	late_until?: string | null;
	canonical_status: string;
	primary_source_id?: string | null;
	notes?: string;
	created_at: string;
	updated_at: string;
};

export type SourceContextRecord = {
	source_context_id: string;
	source_ref: string;
	source_id?: string | null;
	course_id?: string | null;
	section_id: string;
	course_name?: string;
	context_date: string;
	source_title?: string;
	source_locator?: string;
	context_text?: string;
	owner: "HOME" | "SCHOOL";
	origin?: string;
	observed_at?: string | null;
	last_success_at?: string | null;
	active: boolean;
	created_at: string;
	updated_at: string;
};

export type WorkEvidenceRecord = {
	evidence_id: string;
	work_id?: string | null;
	course_id: string;
	source_id: string;
	source_item_id: string;
	observed_title?: string;
	observed_due_at?: string | null;
	source_anchor?: string;
	source_text?: string;
	observed_at: string;
	active: boolean;
};

export class SccRepository {
	private readonly sql: SccSql;

	constructor(sql: SccSql) {
		this.sql = sql;
	}

	schemaInfo() {
		const migrations = this.sql
			.exec<{ version: number; name: string; applied_at: string }>(
				"SELECT version, name, applied_at FROM _sql_schema_migrations ORDER BY version",
			)
			.toArray();
		return { version: Number(migrations[migrations.length - 1]?.version ?? 0), migrations };
	}

	insertCourse(course: CourseRecord): void {
		this.sql.exec(
			`INSERT INTO courses
			 (course_id, institution, course_code, course_name, term, lms, timezone, active, metadata_json, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			requiredText(course.course_id, "course_id"),
			course.institution ?? "",
			course.course_code ?? "",
			requiredText(course.course_name, "course_name"),
			course.term ?? "",
			course.lms ?? "",
			requiredText(course.timezone, "timezone"),
			bool(course.active),
			course.metadata_json ?? "{}",
			isoTimestamp(course.created_at, "created_at"),
			isoTimestamp(course.updated_at, "updated_at"),
		);
	}

	insertSource(source: SourceRecord): void {
		this.sql.exec(
			`INSERT INTO sources
			 (source_id, course_id, source_type, source_title, owner, origin, refresh_mode, last_checked_at,
			  last_imported_at, active, metadata_json, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			requiredText(source.source_id, "source_id"),
			source.course_id ?? null,
			requiredText(source.source_type, "source_type"),
			source.source_title ?? "",
			source.owner,
			source.origin ?? "",
			source.refresh_mode ?? "",
			isoTimestamp(source.last_checked_at, "last_checked_at"),
			isoTimestamp(source.last_imported_at, "last_imported_at"),
			bool(source.active),
			source.metadata_json ?? "{}",
			isoTimestamp(source.created_at, "created_at"),
			isoTimestamp(source.updated_at, "updated_at"),
		);
	}

	insertSourceContext(context: SourceContextRecord): void {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(context.context_date)) {
			throw new Error("context_date must be YYYY-MM-DD");
		}
		this.sql.exec(
			`INSERT INTO source_context
			 (source_context_id, source_ref, source_id, course_id, section_id, course_name, context_date,
			  source_title, source_locator, context_text, owner, origin, observed_at, last_success_at,
			  active, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			requiredText(context.source_context_id, "source_context_id"),
			requiredText(context.source_ref, "source_ref"),
			context.source_id ?? null,
			context.course_id ?? null,
			requiredText(context.section_id, "section_id"),
			context.course_name ?? "",
			context.context_date,
			context.source_title ?? "",
			context.source_locator ?? "",
			context.context_text ?? "",
			context.owner,
			context.origin ?? "",
			isoTimestamp(context.observed_at, "observed_at"),
			isoTimestamp(context.last_success_at, "last_success_at"),
			bool(context.active),
			isoTimestamp(context.created_at, "created_at"),
			isoTimestamp(context.updated_at, "updated_at"),
		);
	}

	insertWorkItem(item: WorkItemRecord): void {
		this.sql.exec(
			`INSERT INTO work_items
			 (work_id, course_id, title, work_type, requirement, due_mode, due_at, late_until,
			  canonical_status, primary_source_id, notes, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			requiredText(item.work_id, "work_id"),
			requiredText(item.course_id, "course_id"),
			requiredText(item.title, "title"),
			item.work_type ?? "",
			item.requirement ?? "",
			item.due_mode ?? "",
			isoTimestamp(item.due_at, "due_at"),
			isoTimestamp(item.late_until, "late_until"),
			requiredText(item.canonical_status, "canonical_status"),
			item.primary_source_id ?? null,
			item.notes ?? "",
			isoTimestamp(item.created_at, "created_at"),
			isoTimestamp(item.updated_at, "updated_at"),
		);
	}

	insertWorkEvidence(evidence: WorkEvidenceRecord): void {
		this.sql.exec(
			`INSERT INTO work_evidence
			 (evidence_id, work_id, course_id, source_id, source_item_id, observed_title, observed_due_at,
			  source_anchor, source_text, observed_at, active)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			requiredText(evidence.evidence_id, "evidence_id"),
			evidence.work_id ?? null,
			requiredText(evidence.course_id, "course_id"),
			requiredText(evidence.source_id, "source_id"),
			requiredText(evidence.source_item_id, "source_item_id"),
			evidence.observed_title ?? "",
			isoTimestamp(evidence.observed_due_at, "observed_due_at"),
			evidence.source_anchor ?? "",
			evidence.source_text ?? "",
			isoTimestamp(evidence.observed_at, "observed_at"),
			bool(evidence.active),
		);
	}

	setManualState(input: {
		work_id: string;
		status: "DONE" | "NOT_DONE";
		status_set_at: string;
		due_override_at?: string | null;
		requirement_override?: string | null;
		title_override?: string | null;
		manual_note?: string;
		updated_at: string;
		updated_by: string;
	}): void {
		this.sql.exec(
			`INSERT INTO manual_state
			 (work_id, status, status_set_at, due_override_at, requirement_override, title_override, manual_note, updated_at, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(work_id) DO UPDATE SET status = excluded.status, status_set_at = excluded.status_set_at,
			 due_override_at = excluded.due_override_at, requirement_override = excluded.requirement_override,
			 title_override = excluded.title_override, manual_note = excluded.manual_note,
			 updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
			input.work_id,
			input.status,
			isoTimestamp(input.status_set_at, "status_set_at"),
			isoTimestamp(input.due_override_at, "due_override_at"),
			input.requirement_override ?? null,
			input.title_override ?? null,
			input.manual_note ?? "",
			isoTimestamp(input.updated_at, "updated_at"),
			input.updated_by,
		);
	}

	setManualNote(input: {
		source_ref: string;
		source_context_id?: string | null;
		note: string;
		created_at: string;
		updated_at: string;
		updated_by: string;
	}): void {
		this.sql.exec(
			`INSERT INTO manual_notes (source_ref, source_context_id, note, created_at, updated_at, updated_by)
			 VALUES (?, ?, ?, ?, ?, ?)
			 ON CONFLICT(source_ref) DO UPDATE SET source_context_id = excluded.source_context_id,
			 note = excluded.note, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
			input.source_ref,
			input.source_context_id ?? null,
			input.note,
			isoTimestamp(input.created_at, "created_at"),
			isoTimestamp(input.updated_at, "updated_at"),
			input.updated_by,
		);
	}

	putReconciliation(input: {
		issue_id: string;
		course_id?: string | null;
		work_id?: string | null;
		source_id?: string | null;
		source_item_id?: string | null;
		issue_type: string;
		severity: string;
		details?: string;
		status: "OPEN" | "RESOLVED";
		created_at: string;
		updated_at: string;
		resolved_at?: string | null;
	}): void {
		this.sql.exec(
			`INSERT INTO reconciliation
			 (issue_id, course_id, work_id, source_id, source_item_id, issue_type, severity, details,
			  status, created_at, updated_at, resolved_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(issue_id) DO UPDATE SET details = excluded.details, status = excluded.status,
			 updated_at = excluded.updated_at, resolved_at = excluded.resolved_at`,
			input.issue_id,
			input.course_id ?? null,
			input.work_id ?? null,
			input.source_id ?? null,
			input.source_item_id ?? null,
			input.issue_type,
			input.severity,
			input.details ?? "",
			input.status,
			isoTimestamp(input.created_at, "created_at"),
			isoTimestamp(input.updated_at, "updated_at"),
			isoTimestamp(input.resolved_at, "resolved_at"),
		);
	}

	putSourceHealth(input: {
		health_id: string;
		source_id?: string | null;
		owner: "HOME" | "SCHOOL" | "COLLEGE" | "SYSTEM";
		section_id?: string;
		status: string;
		warning_code?: string;
		last_attempt_at?: string | null;
		last_success_at?: string | null;
		last_error?: string;
		last_known_good_at?: string | null;
		has_last_known_good: boolean;
		ttl_seconds?: number | null;
		refresh_after_at?: string | null;
		metadata_json?: string;
		updated_at: string;
	}): void {
		this.sql.exec(
			`INSERT INTO source_health
			 (health_id, source_id, owner, section_id, status, warning_code, last_attempt_at, last_success_at,
			  last_error, last_known_good_at, has_last_known_good, ttl_seconds, refresh_after_at, metadata_json, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(health_id) DO UPDATE SET status = excluded.status, warning_code = excluded.warning_code,
			 last_attempt_at = excluded.last_attempt_at, last_success_at = excluded.last_success_at,
			 last_error = excluded.last_error, last_known_good_at = excluded.last_known_good_at,
			 has_last_known_good = excluded.has_last_known_good, ttl_seconds = excluded.ttl_seconds,
			 refresh_after_at = excluded.refresh_after_at, metadata_json = excluded.metadata_json,
			 updated_at = excluded.updated_at`,
			input.health_id,
			input.source_id ?? null,
			input.owner,
			input.section_id ?? "",
			input.status,
			input.warning_code ?? "",
			isoTimestamp(input.last_attempt_at, "last_attempt_at"),
			isoTimestamp(input.last_success_at, "last_success_at"),
			input.last_error ?? "",
			isoTimestamp(input.last_known_good_at, "last_known_good_at"),
			bool(input.has_last_known_good),
			input.ttl_seconds ?? null,
			isoTimestamp(input.refresh_after_at, "refresh_after_at"),
			input.metadata_json ?? "{}",
			isoTimestamp(input.updated_at, "updated_at"),
		);
	}

	setLegacyManualDone(input: {
		item_key: string;
		done: boolean;
		marked_at?: string | null;
		note?: string;
		course_name?: string;
		title?: string;
		updated_at: string;
	}): void {
		this.sql.exec(
			`INSERT INTO legacy_manual_done (item_key, done, marked_at, note, course_name, title, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(item_key) DO UPDATE SET done = excluded.done, marked_at = excluded.marked_at,
			 note = excluded.note, course_name = excluded.course_name, title = excluded.title,
			 updated_at = excluded.updated_at`,
			input.item_key,
			bool(input.done),
			isoTimestamp(input.marked_at, "marked_at"),
			input.note ?? "",
			input.course_name ?? "",
			input.title ?? "",
			isoTimestamp(input.updated_at, "updated_at"),
		);
	}

	markMissingEvidenceInactive(
		sourceId: string,
		observedSourceItemIds: readonly string[],
	): number {
		const activeBefore = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM work_evidence WHERE source_id = ? AND active = 1",
					sourceId,
				),
			)?.count ?? 0,
		);
		if (!observedSourceItemIds.length) {
			this.sql.exec("UPDATE work_evidence SET active = 0 WHERE source_id = ?", sourceId);
		} else {
			const placeholders = observedSourceItemIds.map(() => "?").join(", ");
			this.sql.exec(
				`UPDATE work_evidence SET active = 0 WHERE source_id = ? AND source_item_id NOT IN (${placeholders})`,
				sourceId,
				...observedSourceItemIds,
			);
		}
		const activeAfter = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM work_evidence WHERE source_id = ? AND active = 1",
					sourceId,
				),
			)?.count ?? 0,
		);
		return activeBefore - activeAfter;
	}

	getById<T extends Record<string, SqlValue>>(
		table:
			| "courses"
			| "sources"
			| "source_context"
			| "work_items"
			| "work_evidence"
			| "manual_state"
			| "manual_notes"
			| "reconciliation"
			| "source_health"
			| "legacy_manual_done",
		idColumn: string,
		id: string,
	): T | null {
		const allowedIdColumns = new Set([
			"course_id",
			"source_id",
			"source_context_id",
			"work_id",
			"evidence_id",
			"source_ref",
			"issue_id",
			"health_id",
			"item_key",
		]);
		if (!allowedIdColumns.has(idColumn)) throw new Error("Unsupported ID column");
		return one(this.sql.exec<T>(`SELECT * FROM ${table} WHERE ${idColumn} = ?`, id));
	}

	count(
		table:
			| "work_items"
			| "work_evidence"
			| "manual_state"
			| "manual_notes"
			| "reconciliation"
			| "source_health"
			| "legacy_manual_done",
	): number {
		return Number(
			one(this.sql.exec<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`))
				?.count ?? 0,
		);
	}
}

export class SccDurableObject {
	readonly repository: SccRepository;

	constructor(ctx: DurableObjectState, _env: Env) {
		this.repository = new SccRepository(ctx.storage.sql);
		ctx.blockConcurrencyWhile(async () => {
			applySccMigrations(ctx.storage);
		});
	}

	schemaInfo() {
		return this.repository.schemaInfo();
	}

	async fetch(): Promise<Response> {
		return new Response("Not found", { status: 404 });
	}
}
