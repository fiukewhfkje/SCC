import { buildSqliteGoogleContext, compareShadowContexts } from "./phase4-shadow.ts";

export const SCC_SQLITE_SCHEMA_VERSION = 2;
export const SCC_SQLITE_BACKFILL_VERSION = 1;

export type SccMirrorCategory =
	| "home_refresh"
	| "school_refresh"
	| "blackboard_ics"
	| "course_plan_import"
	| "manual_state"
	| "manual_note"
	| "legacy_manual_done"
	| "reconciliation"
	| "repair";

const BACKFILL_EPOCH = "1970-01-01T00:00:00.000Z";

type SqlValue = string | number | ArrayBuffer | null;

type JsonRecord = Record<string, unknown>;
type SqlRow = Record<string, SqlValue>;

export type SccGoogleSnapshot = {
	version: number;
	captured_at: string;
	source_hash: string;
	consistency: "DOUBLE_READ_MATCH";
	data: {
		courses: JsonRecord[];
		source_targets: JsonRecord[];
		source_context: JsonRecord[];
		source_health: JsonRecord[];
		manual_done: JsonRecord[];
		lms_courses: JsonRecord[];
		course_sources: JsonRecord[];
		work_items: JsonRecord[];
		work_evidence: JsonRecord[];
		manual_state: JsonRecord[];
		reconciliation: JsonRecord[];
		system_state: JsonRecord;
	};
};

export const SCC_BACKFILL_TABLES = [
	"manual_notes",
	"manual_state",
	"reconciliation",
	"work_evidence",
	"work_items",
	"source_context",
	"source_health",
	"legacy_manual_done",
	"sources",
	"courses",
] as const;

type BackfillTable = (typeof SCC_BACKFILL_TABLES)[number];

export type SccBackfillDataset = Record<BackfillTable, JsonRecord[]> & {
	system_state: JsonRecord[];
};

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

function textValue(value: unknown): string {
	return value == null ? "" : String(value);
}

function trueValue(value: unknown): boolean {
	if (value === true || value === 1) return true;
	return ["true", "1", "yes", "y", "enabled"].includes(textValue(value).trim().toLowerCase());
}

function timestampOrEpoch(value: unknown): string {
	const text = textValue(value).trim();
	return text && Number.isFinite(Date.parse(text))
		? new Date(text).toISOString()
		: BACKFILL_EPOCH;
}

function optionalTimestamp(value: unknown): string | null {
	const text = textValue(value).trim();
	return text && Number.isFinite(Date.parse(text)) ? new Date(text).toISOString() : null;
}

function deterministicId(prefix: string, ...parts: unknown[]): string {
	return `${prefix}:${parts.map((part) => encodeURIComponent(textValue(part).trim())).join(":")}`;
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (value && typeof value === "object") {
		return `{${Object.entries(value as JsonRecord)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

function statistics(values: number[]) {
	const sorted = [...values].sort((left, right) => left - right);
	const percentile = (fraction: number) => sorted[Math.ceil(fraction * sorted.length) - 1] ?? 0;
	const middle = Math.floor(sorted.length / 2);
	const median =
		sorted.length % 2
			? sorted[middle]
			: ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
	const round = (value: number) => Math.round(value * 1000) / 1000;
	return {
		median: round(median),
		p75: round(percentile(0.75)),
		p95: round(percentile(0.95)),
		min: round(sorted[0] ?? 0),
		max: round(sorted[sorted.length - 1] ?? 0),
	};
}

function withoutEmpty(input: JsonRecord): JsonRecord {
	return Object.fromEntries(
		Object.entries(input).filter(
			([, value]) => value !== "" && value !== null && value !== undefined,
		),
	);
}

function assertSnapshot(snapshot: SccGoogleSnapshot): void {
	if (snapshot.version !== SCC_SQLITE_BACKFILL_VERSION)
		throw new Error(`Unsupported SCC backfill snapshot version: ${snapshot.version}`);
	if (snapshot.consistency !== "DOUBLE_READ_MATCH")
		throw new Error("Google snapshot did not pass consistency validation");
	if (!/^[a-f0-9]{64}$/.test(snapshot.source_hash))
		throw new Error("Invalid source snapshot hash");
	isoTimestamp(snapshot.captured_at, "captured_at");
	for (const key of [
		"courses",
		"source_targets",
		"source_context",
		"source_health",
		"manual_done",
		"lms_courses",
		"course_sources",
		"work_items",
		"work_evidence",
		"manual_state",
		"reconciliation",
	] as const) {
		if (!Array.isArray(snapshot.data?.[key])) throw new Error(`Snapshot ${key} is malformed`);
	}
}

/** Pure deterministic translation from the authoritative Google concepts. */
export function translateGoogleSnapshot(snapshot: SccGoogleSnapshot): SccBackfillDataset {
	assertSnapshot(snapshot);
	const data = snapshot.data;
	const dataset: SccBackfillDataset = {
		courses: [],
		sources: [],
		source_context: [],
		work_items: [],
		work_evidence: [],
		manual_state: [],
		manual_notes: [],
		reconciliation: [],
		source_health: [],
		system_state: [],
		legacy_manual_done: [],
	};
	const courseIdBySection = new Map<string, string>();
	for (const row of data.courses) {
		const sectionId = requiredText(textValue(row.section_id).trim(), "Courses.section_id");
		const courseId =
			textValue(row.course_id).trim() || deterministicId("legacy-course", sectionId);
		courseIdBySection.set(sectionId, courseId);
		dataset.courses.push({
			course_id: courseId,
			institution: "",
			course_code: "",
			course_name: requiredText(textValue(row.course_name).trim(), "Courses.course_name"),
			term: "",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: trueValue(row.enabled) ? 1 : 0,
			metadata_json: stableJson(
				withoutEmpty({
					section_id: sectionId,
					section_title: textValue(row.section_title),
					notes: textValue(row.notes),
				}),
			),
			created_at: BACKFILL_EPOCH,
			updated_at: BACKFILL_EPOCH,
		});
	}
	for (const row of data.lms_courses) {
		const courseId = requiredText(textValue(row.course_id).trim(), "LmsCourses.course_id");
		dataset.courses.push({
			course_id: courseId,
			institution: textValue(row.institution),
			course_code: textValue(row.course_code),
			course_name: requiredText(textValue(row.course_name).trim(), "LmsCourses.course_name"),
			term: textValue(row.term),
			lms: textValue(row.lms),
			timezone: textValue(row.timezone) || "America/New_York",
			active: trueValue(row.active) ? 1 : 0,
			metadata_json: stableJson(
				withoutEmpty({ lms_course_id: row.lms_course_id, notes: row.notes }),
			),
			created_at: timestampOrEpoch(row.created_at),
			updated_at: timestampOrEpoch(row.updated_at || row.created_at),
		});
	}

	const legacySourceIdBySection = new Map<string, string>();
	for (const row of data.source_targets) {
		const sectionId = requiredText(
			textValue(row.section_id).trim(),
			"SourceTargets.section_id",
		);
		const recordedOwner = textValue(row.owner).trim().toUpperCase();
		const owner =
			recordedOwner === "HOME" || recordedOwner === "SCHOOL" ? recordedOwner : "SYSTEM";
		const sourceId = deterministicId("legacy-source", owner, sectionId);
		legacySourceIdBySection.set(`${owner}|${sectionId}`, sourceId);
		const contextTimes = data.source_context
			.filter(
				(context) =>
					textValue(context.owner) === owner &&
					textValue(context.section_id) === sectionId,
			)
			.map((context) => timestampOrEpoch(context.last_success_at))
			.sort();
		const updatedAt = contextTimes[contextTimes.length - 1] ?? BACKFILL_EPOCH;
		dataset.sources.push({
			source_id: sourceId,
			course_id: courseIdBySection.get(sectionId) ?? null,
			source_type: textValue(row.source_type) || "UNCONFIGURED",
			source_title: textValue(row.source_title),
			owner,
			origin: "SourceTargets",
			refresh_mode: "PT1H",
			last_checked_at: null,
			last_imported_at: updatedAt === BACKFILL_EPOCH ? null : updatedAt,
			active: trueValue(row.enabled) && owner !== "SYSTEM" ? 1 : 0,
			metadata_json: stableJson(
				withoutEmpty({
					source_url: row.source_url,
					target_enabled: trueValue(row.enabled),
				}),
			),
			created_at: BACKFILL_EPOCH,
			updated_at: updatedAt,
		});
	}
	for (const row of data.course_sources) {
		const sourceType = textValue(row.source_type).toUpperCase();
		const metadata: JsonRecord = {
			source_locator: row.source_locator,
			notes: row.notes,
		};
		if (sourceType !== "BLACKBOARD_ICS") metadata.source_url = row.source_url;
		dataset.sources.push({
			source_id: requiredText(textValue(row.source_id).trim(), "CourseSources.source_id"),
			course_id: textValue(row.course_id).trim() || null,
			source_type: requiredText(
				textValue(row.source_type).trim(),
				"CourseSources.source_type",
			),
			source_title: textValue(row.source_name),
			owner: "COLLEGE",
			origin: "CourseSources",
			refresh_mode: textValue(row.refresh_mode),
			last_checked_at: optionalTimestamp(row.last_checked_at),
			last_imported_at: optionalTimestamp(row.imported_at),
			active: trueValue(row.active) ? 1 : 0,
			metadata_json: stableJson(withoutEmpty(metadata)),
			created_at: timestampOrEpoch(row.imported_at || row.last_checked_at),
			updated_at: timestampOrEpoch(row.last_checked_at || row.imported_at),
		});
	}

	const contextIdByRef = new Map<string, string>();
	for (const row of data.source_context) {
		const owner = textValue(row.owner).toUpperCase();
		if (owner !== "HOME" && owner !== "SCHOOL") throw new Error("Invalid source context owner");
		const sectionId = requiredText(
			textValue(row.section_id).trim(),
			"source_context.section_id",
		);
		const sourceRef = requiredText(textValue(row.source_ref), "source_context.source_ref");
		const contextId = deterministicId("context", sourceRef);
		contextIdByRef.set(sourceRef, contextId);
		const storedAt = timestampOrEpoch(row.last_success_at);
		dataset.source_context.push({
			source_context_id: contextId,
			source_ref: sourceRef,
			source_id: legacySourceIdBySection.get(`${owner}|${sectionId}`) ?? null,
			course_id: courseIdBySection.get(sectionId) ?? null,
			section_id: sectionId,
			course_name: textValue(row.course_name),
			context_date: requiredText(textValue(row.date), "source_context.date"),
			source_title: textValue(row.source_title),
			source_locator: textValue(row.source_url),
			context_text: textValue(row.text),
			owner,
			origin: owner === "HOME" ? "HomeSourceCache" : "SchoolSourceCache",
			observed_at: optionalTimestamp(row.last_success_at),
			last_success_at: optionalTimestamp(row.last_success_at),
			active: 1,
			created_at: storedAt,
			updated_at: storedAt,
		});
		const note = textValue(row.manual_note);
		if (note) {
			dataset.manual_notes.push({
				source_ref: sourceRef,
				source_context_id: contextId,
				note,
				created_at: storedAt,
				updated_at: storedAt,
				updated_by: "legacy-source-cache",
			});
		}
	}

	for (const row of data.work_items) {
		dataset.work_items.push({
			work_id: textValue(row.work_id),
			course_id: textValue(row.course_id),
			title: textValue(row.title),
			work_type: textValue(row.work_type),
			requirement: textValue(row.requirement),
			due_mode: textValue(row.due_mode),
			due_at: optionalTimestamp(row.due_at),
			late_until: optionalTimestamp(row.late_until),
			canonical_status: textValue(row.canonical_status),
			primary_source_id: textValue(row.primary_source_id) || null,
			notes: textValue(row.notes),
			created_at: timestampOrEpoch(row.created_at),
			updated_at: timestampOrEpoch(row.updated_at),
		});
	}
	for (const row of data.work_evidence) {
		dataset.work_evidence.push({
			evidence_id: textValue(row.evidence_id),
			work_id: textValue(row.work_id) || null,
			course_id: textValue(row.course_id),
			source_id: textValue(row.source_id),
			source_item_id: textValue(row.source_item_id),
			observed_title: textValue(row.observed_title),
			observed_due_at: optionalTimestamp(row.observed_due_at),
			source_anchor: textValue(row.source_anchor),
			source_text: textValue(row.source_text),
			observed_at: timestampOrEpoch(row.observed_at),
			active: trueValue(row.active) ? 1 : 0,
		});
	}
	for (const row of data.manual_state) {
		dataset.manual_state.push({
			work_id: textValue(row.work_id),
			status: textValue(row.status).toUpperCase(),
			status_set_at: timestampOrEpoch(row.status_set_at),
			due_override_at: optionalTimestamp(row.due_override_at),
			requirement_override: textValue(row.requirement_override) || null,
			title_override: textValue(row.title_override) || null,
			manual_note: textValue(row.manual_note),
			updated_at: timestampOrEpoch(row.updated_at),
			updated_by: textValue(row.updated_by),
		});
	}
	for (const row of data.reconciliation) {
		const resolvedAt = optionalTimestamp(row.resolved_at);
		dataset.reconciliation.push({
			issue_id: textValue(row.issue_id),
			course_id: textValue(row.course_id) || null,
			work_id: textValue(row.work_id) || null,
			source_id: textValue(row.source_id) || null,
			source_item_id: textValue(row.source_item_id) || null,
			issue_type: textValue(row.issue_type),
			severity: textValue(row.severity),
			details: textValue(row.details),
			status: textValue(row.status).toUpperCase(),
			created_at: timestampOrEpoch(row.created_at),
			updated_at: resolvedAt ?? timestampOrEpoch(row.created_at),
			resolved_at: resolvedAt,
		});
	}
	for (const row of data.manual_done) {
		dataset.legacy_manual_done.push({
			item_key: textValue(row.item_key),
			done: trueValue(row.done) ? 1 : 0,
			marked_at: optionalTimestamp(row.marked_at),
			note: textValue(row.note),
			course_name: textValue(row.course_name),
			title: textValue(row.title),
			updated_at: timestampOrEpoch(row.marked_at),
		});
	}
	for (const row of data.source_health) {
		const sectionId = textValue(row.section_id);
		const recordedOwner = textValue(
			(row.current_target as JsonRecord | undefined)?.owner,
		).toUpperCase();
		const owner =
			recordedOwner === "HOME" || recordedOwner === "SCHOOL" ? recordedOwner : "SYSTEM";
		const sourceId = legacySourceIdBySection.get(`${owner}|${sectionId}`) ?? null;
		const lastSuccess = optionalTimestamp(row.last_success_at);
		dataset.source_health.push({
			health_id: deterministicId("health", owner, sectionId),
			source_id: sourceId,
			owner,
			section_id: sectionId,
			status: textValue(row.status),
			warning_code: textValue(row.warning_code),
			last_attempt_at: optionalTimestamp(row.last_attempt_at),
			last_success_at: lastSuccess,
			last_error: textValue(row.warning_detail),
			last_known_good_at: lastSuccess,
			has_last_known_good: lastSuccess ? 1 : 0,
			ttl_seconds: Number(data.system_state.refresh_interval_minutes || 60) * 60,
			refresh_after_at: null,
			metadata_json: stableJson(
				withoutEmpty({
					course_name: row.course_name,
					current_target: row.current_target,
					cached_source: row.cached_source,
				}),
			),
			updated_at: timestampOrEpoch(row.last_attempt_at || row.last_success_at),
		});
	}
	const icsSource = data.course_sources.find(
		(row) => textValue(row.source_type).toUpperCase() === "BLACKBOARD_ICS",
	);
	if (icsSource) {
		const lastSuccess = optionalTimestamp(data.system_state.blackboard_ics_last_success_at);
		dataset.source_health.push({
			health_id: deterministicId("health", "BLACKBOARD_ICS", icsSource.source_id),
			source_id: textValue(icsSource.source_id),
			owner: "COLLEGE",
			section_id: "",
			status: textValue(data.system_state.blackboard_ics_status || "NOT_RUN"),
			warning_code: "",
			last_attempt_at: optionalTimestamp(data.system_state.blackboard_ics_last_attempt_at),
			last_success_at: lastSuccess,
			last_error: textValue(data.system_state.blackboard_ics_last_error),
			last_known_good_at: lastSuccess,
			has_last_known_good: lastSuccess ? 1 : 0,
			ttl_seconds: Number(data.system_state.blackboard_ics_ttl_seconds || 14400),
			refresh_after_at: null,
			metadata_json: "{}",
			updated_at: timestampOrEpoch(
				data.system_state.blackboard_ics_last_attempt_at ||
					data.system_state.blackboard_ics_last_success_at,
			),
		});
	}
	for (const [key, value] of Object.entries(data.system_state).sort(([left], [right]) =>
		left.localeCompare(right),
	)) {
		dataset.system_state.push({
			state_key: `google:${key}`,
			state_value: textValue(value),
			updated_at: BACKFILL_EPOCH,
		});
	}

	for (const table of [...SCC_BACKFILL_TABLES, "system_state"] as const) {
		const idKey = TABLE_KEYS[table];
		dataset[table].sort((left, right) =>
			textValue(left[idKey]).localeCompare(textValue(right[idKey])),
		);
		const ids = dataset[table].map((row) => textValue(row[idKey]));
		if (ids.some((id) => !id)) throw new Error(`${table} contains an empty logical ID`);
		if (new Set(ids).size !== ids.length)
			throw new Error(`${table} contains duplicate logical IDs`);
	}
	return dataset;
}

const TABLE_KEYS = {
	courses: "course_id",
	sources: "source_id",
	source_context: "source_context_id",
	work_items: "work_id",
	work_evidence: "evidence_id",
	manual_state: "work_id",
	manual_notes: "source_ref",
	reconciliation: "issue_id",
	source_health: "health_id",
	legacy_manual_done: "item_key",
	system_state: "state_key",
} as const;

const TABLE_COLUMNS: Record<keyof SccBackfillDataset, readonly string[]> = {
	courses: [
		"course_id",
		"institution",
		"course_code",
		"course_name",
		"term",
		"lms",
		"timezone",
		"active",
		"metadata_json",
		"created_at",
		"updated_at",
	],
	sources: [
		"source_id",
		"course_id",
		"source_type",
		"source_title",
		"owner",
		"origin",
		"refresh_mode",
		"last_checked_at",
		"last_imported_at",
		"active",
		"metadata_json",
		"created_at",
		"updated_at",
	],
	source_context: [
		"source_context_id",
		"source_ref",
		"source_id",
		"course_id",
		"section_id",
		"course_name",
		"context_date",
		"source_title",
		"source_locator",
		"context_text",
		"owner",
		"origin",
		"observed_at",
		"last_success_at",
		"active",
		"created_at",
		"updated_at",
	],
	work_items: [
		"work_id",
		"course_id",
		"title",
		"work_type",
		"requirement",
		"due_mode",
		"due_at",
		"late_until",
		"canonical_status",
		"primary_source_id",
		"notes",
		"created_at",
		"updated_at",
	],
	work_evidence: [
		"evidence_id",
		"work_id",
		"course_id",
		"source_id",
		"source_item_id",
		"observed_title",
		"observed_due_at",
		"source_anchor",
		"source_text",
		"observed_at",
		"active",
	],
	manual_state: [
		"work_id",
		"status",
		"status_set_at",
		"due_override_at",
		"requirement_override",
		"title_override",
		"manual_note",
		"updated_at",
		"updated_by",
	],
	manual_notes: [
		"source_ref",
		"source_context_id",
		"note",
		"created_at",
		"updated_at",
		"updated_by",
	],
	reconciliation: [
		"issue_id",
		"course_id",
		"work_id",
		"source_id",
		"source_item_id",
		"issue_type",
		"severity",
		"details",
		"status",
		"created_at",
		"updated_at",
		"resolved_at",
	],
	source_health: [
		"health_id",
		"source_id",
		"owner",
		"section_id",
		"status",
		"warning_code",
		"last_attempt_at",
		"last_success_at",
		"last_error",
		"last_known_good_at",
		"has_last_known_good",
		"ttl_seconds",
		"refresh_after_at",
		"metadata_json",
		"updated_at",
	],
	system_state: ["state_key", "state_value", "updated_at"],
	legacy_manual_done: [
		"item_key",
		"done",
		"marked_at",
		"note",
		"course_name",
		"title",
		"updated_at",
	],
};

const SCC_SYNC_UPSERT_ORDER = [
	"courses",
	"sources",
	"source_context",
	"work_items",
	"work_evidence",
	"manual_state",
	"manual_notes",
	"reconciliation",
	"source_health",
	"legacy_manual_done",
	"system_state",
] as const satisfies readonly (keyof SccBackfillDataset)[];

export type SccMirrorChanges = {
	inserted: number;
	updated: number;
	deleted: number;
	unchanged: number;
};

const MIRROR_METADATA_WRITES = {
	COMPLETED: 15,
	DUPLICATE_NOOP: 14,
	STALE_REJECTED: 6,
	FAILED: 13,
} as const;

export function estimateMirrorRowsWritten(
	changes: Pick<SccMirrorChanges, "inserted" | "updated" | "deleted">,
	status: keyof typeof MIRROR_METADATA_WRITES,
): number {
	return changes.inserted + changes.updated + changes.deleted + MIRROR_METADATA_WRITES[status];
}

export class SccRepository {
	private readonly sql: SccSql;
	private readonly storage: SccSqlStorage;

	constructor(storage: SccSqlStorage) {
		this.storage = storage;
		this.sql = storage.sql;
	}

	backfill(snapshot: SccGoogleSnapshot, now = () => new Date().toISOString()) {
		const dataset = translateGoogleSnapshot(snapshot);
		const attemptedAt = now();
		this.putSystemState("backfill:last_attempt_at", attemptedAt, attemptedAt);
		this.putSystemState("backfill:last_attempt_status", "RUNNING", attemptedAt);
		try {
			this.storage.transactionSync(() => {
				for (const table of SCC_BACKFILL_TABLES) this.sql.exec(`DELETE FROM ${table}`);
				this.sql.exec(
					"DELETE FROM system_state WHERE state_key LIKE 'google:%' OR state_key LIKE 'backfill:%'",
				);
				for (const table of [
					"courses",
					"sources",
					"source_context",
					"work_items",
					"work_evidence",
					"manual_state",
					"manual_notes",
					"reconciliation",
					"source_health",
					"legacy_manual_done",
					"system_state",
				] as const) {
					const columns = TABLE_COLUMNS[table];
					const placeholders = columns.map(() => "?").join(", ");
					for (const row of dataset[table]) {
						this.sql.exec(
							`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`,
							...columns.map(
								(column) =>
									(row[column] === undefined ? null : row[column]) as SqlValue,
							),
						);
					}
				}
				const counts = this.datasetCounts(dataset);
				this.putSystemState(
					"backfill:version",
					String(SCC_SQLITE_BACKFILL_VERSION),
					attemptedAt,
				);
				this.putSystemState(
					"backfill:source_snapshot_hash",
					snapshot.source_hash,
					attemptedAt,
				);
				this.putSystemState(
					"backfill:source_snapshot_at",
					snapshot.captured_at,
					attemptedAt,
				);
				this.putSystemState("backfill:completed_at", attemptedAt, attemptedAt);
				this.putSystemState("backfill:counts_json", stableJson(counts), attemptedAt);
				this.putSystemState("backfill:last_attempt_at", attemptedAt, attemptedAt);
				this.putSystemState("backfill:last_attempt_status", "COMPLETED", attemptedAt);
			});
		} catch (error) {
			this.putSystemState("backfill:last_attempt_status", "FAILED_ROLLED_BACK", attemptedAt);
			throw error;
		}
		return this.validateBackfill(snapshot, dataset);
	}

	mirror(
		snapshot: SccGoogleSnapshot,
		category: SccMirrorCategory,
		now = () => new Date().toISOString(),
	) {
		const attemptedAt = now();
		const safeCategory = requiredText(category, "mirror category");
		assertSnapshot(snapshot);
		const priorSnapshotAt = this.systemStateValue("mirror:last_success_snapshot_at");
		const priorHash = this.systemStateValue("mirror:last_success_hash");
		this.recordMirrorAttempt(
			safeCategory,
			snapshot.source_hash,
			snapshot.captured_at,
			attemptedAt,
		);

		if (priorSnapshotAt && snapshot.captured_at < priorSnapshotAt) {
			this.putSystemState("mirror:last_attempt_status", "STALE_REJECTED", attemptedAt);
			const changes = { inserted: 0, updated: 0, deleted: 0, unchanged: 0 };
			return {
				ok: true,
				accepted: false,
				status: "STALE_REJECTED",
				category: safeCategory,
				source_hash: snapshot.source_hash,
				current_source_hash: priorHash,
				current_snapshot_at: priorSnapshotAt,
				changes,
				estimated_rows_written: estimateMirrorRowsWritten(changes, "STALE_REJECTED"),
			};
		}
		if (priorHash === snapshot.source_hash && safeCategory !== "repair") {
			this.recordMirrorSuccess(safeCategory, snapshot, attemptedAt, "DUPLICATE_NOOP");
			const changes = {
				inserted: 0,
				updated: 0,
				deleted: 0,
				unchanged: this.authoritativeRowCount(),
			};
			return {
				ok: true,
				accepted: true,
				status: "DUPLICATE_NOOP",
				category: safeCategory,
				source_hash: snapshot.source_hash,
				counts: this.liveCounts(),
				changes,
				estimated_rows_written: estimateMirrorRowsWritten(changes, "DUPLICATE_NOOP"),
			};
		}

		try {
			const dataset = translateGoogleSnapshot(snapshot);
			const validation = this.storage.transactionSync(() => {
				const changes = this.syncDataset(dataset);
				this.recordMirrorSuccess(safeCategory, snapshot, attemptedAt, "COMPLETED");
				this.putSystemState(
					"mirror:counts_json",
					stableJson(this.datasetCounts(dataset)),
					attemptedAt,
				);
				const validation = this.validateBackfill(snapshot, dataset);
				if (!validation.ok) throw new Error("Post-mirror parity validation failed");
				return { ...validation, changes };
			});
			return {
				...validation,
				accepted: true,
				status: "COMPLETED",
				category: safeCategory,
				estimated_rows_written: estimateMirrorRowsWritten(validation.changes, "COMPLETED"),
			};
		} catch (error) {
			this.recordMirrorFailure(
				safeCategory,
				error instanceof Error ? error.message : "SQLite mirror failed",
				attemptedAt,
				snapshot.source_hash,
				snapshot.captured_at,
			);
			throw error;
		}
	}

	recordMirrorFailure(
		category: string,
		error: string,
		attemptedAt = new Date().toISOString(),
		sourceHash = "",
		snapshotAt = "",
	) {
		const safeError = String(error || "SQLite mirror failed")
			.replace(/https?:\/\/\S+/gi, "[redacted-url]")
			.slice(0, 500);
		this.storage.transactionSync(() => {
			this.recordMirrorAttempt(category, sourceHash, snapshotAt, attemptedAt);
			this.putSystemState("mirror:last_attempt_status", "FAILED", attemptedAt);
			this.putSystemState("mirror:last_error", safeError, attemptedAt);
			this.putSystemState("mirror:in_sync", "false", attemptedAt);
		});
		return { ok: true, status: "FAILED_RECORDED", category };
	}

	mirrorStatus() {
		const rows = this.sql
			.exec<{ state_key: string; state_value: string; updated_at: string }>(
				"SELECT state_key, state_value, updated_at FROM system_state WHERE state_key LIKE 'mirror:%' ORDER BY state_key",
			)
			.toArray();
		return {
			ok: true,
			mirror: Object.fromEntries(
				rows.map((row) => [row.state_key.slice(7), row.state_value]),
			),
			counts: this.liveCounts(),
		};
	}

	phase4Context(from: string, to: string, today: string, now = new Date()) {
		return buildSqliteGoogleContext(this.sql, from, to, today, now);
	}

	benchmarkPhase4(samples = 50) {
		if (!Number.isInteger(samples) || samples < 1 || samples > 200)
			throw new Error("Benchmark samples must be 1 through 200");
		const retrieval: number[] = [];
		const assembly: number[] = [];
		const evidence: number[] = [];
		const comparator: number[] = [];
		const totals: number[] = [];
		const reference = this.phase4Context(
			"2026-08-20",
			"2026-09-03",
			"2026-08-27",
			new Date("2026-08-27T16:00:00.000Z"),
		);
		for (let index = 0; index < samples; index += 1) {
			const result = this.phase4Context(
				"2026-08-20",
				"2026-09-03",
				"2026-08-27",
				new Date("2026-08-27T16:00:00.000Z"),
			);
			const compared = compareShadowContexts(reference.context, result.context, {
				google_snapshot: reference.snapshot,
				sqlite_snapshot: result.snapshot,
			});
			retrieval.push(result.timing_ms.sqlite_retrieval);
			assembly.push(result.timing_ms.normalization_assembly);
			evidence.push(result.timing_ms.evidence_selection);
			comparator.push(compared.diagnostic.comparator_duration_ms);
			totals.push(
				result.timing_ms.total_sqlite_shadow + compared.diagnostic.comparator_duration_ms,
			);
		}
		return {
			n: samples,
			sqlite_data_retrieval_ms: statistics(retrieval),
			normalization_assembly_ms: statistics(assembly),
			evidence_selection_ms: statistics(evidence),
			comparator_ms: statistics(comparator),
			total_local_sqlite_shadow_ms: statistics(totals),
			measurement:
				"local Durable Object SQLite context and comparator; excludes Google, Schoology, MCP, and network",
		};
	}

	private insertDataset(dataset: SccBackfillDataset): void {
		for (const table of [
			"courses",
			"sources",
			"source_context",
			"work_items",
			"work_evidence",
			"manual_state",
			"manual_notes",
			"reconciliation",
			"source_health",
			"legacy_manual_done",
			"system_state",
		] as const) {
			const columns = TABLE_COLUMNS[table];
			const placeholders = columns.map(() => "?").join(", ");
			for (const row of dataset[table]) {
				this.sql.exec(
					`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})`,
					...columns.map(
						(column) => (row[column] === undefined ? null : row[column]) as SqlValue,
					),
				);
			}
		}
	}

	private syncDataset(dataset: SccBackfillDataset): SccMirrorChanges {
		const changes = { inserted: 0, updated: 0, deleted: 0, unchanged: 0 };
		const existingByTable = new Map<keyof SccBackfillDataset, Map<string, SqlRow>>();
		for (const table of SCC_SYNC_UPSERT_ORDER) {
			const columns = TABLE_COLUMNS[table];
			const key = TABLE_KEYS[table];
			const where = table === "system_state" ? " WHERE state_key LIKE 'google:%'" : "";
			const existing = new Map(
				this.sql
					.exec<SqlRow>(`SELECT ${columns.join(", ")} FROM ${table}${where}`)
					.toArray()
					.map((row) => [textValue(row[key]), row]),
			);
			existingByTable.set(table, existing);
			const placeholders = columns.map(() => "?").join(", ");
			const updateColumns = columns.filter((column) => column !== key);
			const updateClause = updateColumns
				.map((column) => `${column} = excluded.${column}`)
				.join(", ");
			for (const row of dataset[table]) {
				const logicalId = textValue(row[key]);
				const prior = existing.get(logicalId);
				if (prior && stableJson(prior) === stableJson(row)) {
					changes.unchanged += 1;
					continue;
				}
				this.sql.exec(
					`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${placeholders})
					 ON CONFLICT(${key}) DO UPDATE SET ${updateClause}`,
					...columns.map(
						(column) => (row[column] === undefined ? null : row[column]) as SqlValue,
					),
				);
				if (prior) changes.updated += 1;
				else changes.inserted += 1;
			}
		}

		for (const table of [...SCC_BACKFILL_TABLES, "system_state"] as const) {
			const key = TABLE_KEYS[table];
			const expected = new Set(dataset[table].map((row) => textValue(row[key])));
			for (const logicalId of existingByTable.get(table)?.keys() ?? []) {
				if (expected.has(logicalId)) continue;
				this.sql.exec(`DELETE FROM ${table} WHERE ${key} = ?`, logicalId);
				changes.deleted += 1;
			}
		}
		return changes;
	}

	private authoritativeRowCount(): number {
		let count = 0;
		for (const table of SCC_BACKFILL_TABLES) {
			count += Number(
				one(this.sql.exec<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`))
					?.count ?? 0,
			);
		}
		count += Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM system_state WHERE state_key LIKE 'google:%'",
				),
			)?.count ?? 0,
		);
		return count;
	}

	private systemStateValue(key: string): string {
		return String(
			one(
				this.sql.exec<{ state_value: string }>(
					"SELECT state_value FROM system_state WHERE state_key = ?",
					key,
				),
			)?.state_value ?? "",
		);
	}

	private recordMirrorAttempt(
		category: string,
		sourceHash: string,
		snapshotAt: string,
		attemptedAt: string,
	): void {
		this.putSystemState("mirror:last_attempt_at", attemptedAt, attemptedAt);
		this.putSystemState("mirror:last_attempt_category", category, attemptedAt);
		this.putSystemState("mirror:last_attempt_hash", sourceHash, attemptedAt);
		this.putSystemState("mirror:last_attempt_snapshot_at", snapshotAt, attemptedAt);
		this.putSystemState("mirror:last_attempt_status", "RUNNING", attemptedAt);
	}

	private recordMirrorSuccess(
		category: string,
		snapshot: SccGoogleSnapshot,
		attemptedAt: string,
		status: "COMPLETED" | "DUPLICATE_NOOP",
	): void {
		this.putSystemState("mirror:last_attempt_status", status, attemptedAt);
		this.putSystemState("mirror:last_success_at", attemptedAt, attemptedAt);
		this.putSystemState("mirror:last_success_category", category, attemptedAt);
		this.putSystemState("mirror:last_success_hash", snapshot.source_hash, attemptedAt);
		this.putSystemState("mirror:last_success_snapshot_at", snapshot.captured_at, attemptedAt);
		this.putSystemState(
			`mirror:category:${category}:last_success_at`,
			attemptedAt,
			attemptedAt,
		);
		this.putSystemState(
			`mirror:category:${category}:last_success_hash`,
			snapshot.source_hash,
			attemptedAt,
		);
		this.putSystemState("mirror:last_error", "", attemptedAt);
		this.putSystemState("mirror:in_sync", "true", attemptedAt);
	}

	validateBackfill(snapshot: SccGoogleSnapshot, translated = translateGoogleSnapshot(snapshot)) {
		const mismatches: JsonRecord[] = [];
		for (const table of [...SCC_BACKFILL_TABLES, "system_state"] as const) {
			const columns = TABLE_COLUMNS[table];
			const key = TABLE_KEYS[table];
			const expected = translated[table];
			const where = table === "system_state" ? " WHERE state_key LIKE 'google:%'" : "";
			const actual = this.sql
				.exec<SqlRow>(`SELECT ${columns.join(", ")} FROM ${table}${where} ORDER BY ${key}`)
				.toArray()
				.sort((left, right) => textValue(left[key]).localeCompare(textValue(right[key])));
			if (stableJson(actual) !== stableJson(expected)) {
				mismatches.push({
					table,
					expected_count: expected.length,
					actual_count: actual.length,
				});
			}
		}
		const counts = this.liveCounts();
		const conflicts = this.verifyHistoricalConflicts();
		return {
			ok: mismatches.length === 0 && conflicts.ok,
			backfill_version: SCC_SQLITE_BACKFILL_VERSION,
			source_hash: snapshot.source_hash,
			captured_at: snapshot.captured_at,
			counts,
			mismatches,
			stable_work_ids_match: !mismatches.some((row) => row.table === "work_items"),
			evidence_relationships_match: !mismatches.some((row) => row.table === "work_evidence"),
			conflicts,
		};
	}

	private putSystemState(key: string, value: string, updatedAt: string): void {
		this.sql.exec(
			`INSERT INTO system_state (state_key, state_value, updated_at) VALUES (?, ?, ?)
			 ON CONFLICT(state_key) DO UPDATE SET state_value = excluded.state_value, updated_at = excluded.updated_at`,
			key,
			value,
			updatedAt,
		);
	}

	private datasetCounts(dataset: SccBackfillDataset): Record<string, number> {
		return Object.fromEntries(
			Object.entries(dataset).map(([table, rows]) => [table, rows.length]),
		);
	}

	liveCounts() {
		const output: Record<string, number> = {};
		for (const table of [...SCC_BACKFILL_TABLES, "system_state"] as const) {
			output[table] = Number(
				one(this.sql.exec<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`))
					?.count ?? 0,
			);
		}
		output.active_work_items = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM work_items WHERE canonical_status <> 'ARCHIVED'",
				),
			)?.count ?? 0,
		);
		output.active_work_evidence = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM work_evidence WHERE active = 1",
				),
			)?.count ?? 0,
		);
		output.open_reconciliation = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM reconciliation WHERE status = 'OPEN'",
				),
			)?.count ?? 0,
		);
		output.resolved_reconciliation = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM reconciliation WHERE status = 'RESOLVED'",
				),
			)?.count ?? 0,
		);
		return output;
	}

	verifyHistoricalConflicts() {
		const expected = [
			{
				work_id: "work:a02ebb6c:269797aa-22a7-4a7d-b81b-4e01a341d490",
				title: "MM #3 Exam 1 Reflection",
				due_at: "2026-10-26T03:59:00.000Z",
			},
			{
				work_id: "work:1df3dc68:7db4b892-d2d4-41ed-be95-aaa9581a2afb",
				title: "MM #5 Exam 2 Reflection",
				due_at: "2026-12-02T04:59:00.000Z",
			},
		];
		const results = expected.map((item) => {
			const work = one(
				this.sql.exec<SqlRow>(
					"SELECT work_id, title, due_at FROM work_items WHERE work_id = ?",
					item.work_id,
				),
			);
			const evidence = this.sql
				.exec<SqlRow>(
					`SELECT e.evidence_id, e.source_id, s.source_type, e.observed_due_at, e.active
				 FROM work_evidence e JOIN sources s ON s.source_id = e.source_id WHERE e.work_id = ? ORDER BY e.evidence_id`,
					item.work_id,
				)
				.toArray();
			const issues = this.sql
				.exec<SqlRow>(
					"SELECT issue_id, issue_type, status, resolved_at FROM reconciliation WHERE work_id = ? ORDER BY issue_id",
					item.work_id,
				)
				.toArray();
			const sourceTypes = new Set(
				evidence.map((row) => textValue(row.source_type).toUpperCase()),
			);
			const ok =
				work?.work_id === item.work_id &&
				work?.title === item.title &&
				work?.due_at === item.due_at &&
				sourceTypes.has("COURSE_PLAN_PDF") &&
				sourceTypes.has("BLACKBOARD_ICS") &&
				issues.some(
					(row) =>
						row.issue_type === "CONFLICTING_DUE_DATE" &&
						row.status === "RESOLVED" &&
						row.resolved_at,
				);
			return { ...item, ok, work, evidence, reconciliation: issues };
		});
		return { ok: results.every((result) => result.ok), items: results };
	}

	benchmark(samples = 25) {
		if (!Number.isInteger(samples) || samples < 1 || samples > 200)
			throw new Error("Benchmark samples must be 1 through 200");
		const queryTimes: number[] = [];
		const constructionTimes: number[] = [];
		const totals: number[] = [];
		let payloadBytes = 0;
		const queryCount = 10;
		for (let index = 0; index < samples; index++) {
			const started = performance.now();
			const queryStarted = performance.now();
			const rows = {
				courses: this.sql
					.exec<SqlRow>("SELECT * FROM courses WHERE active = 1 ORDER BY course_id")
					.toArray(),
				sources: this.sql
					.exec<SqlRow>("SELECT * FROM sources WHERE active = 1 ORDER BY source_id")
					.toArray(),
				source_context: this.sql
					.exec<SqlRow>(
						"SELECT * FROM source_context WHERE active = 1 AND context_date BETWEEN ? AND ? ORDER BY context_date, course_name",
						"2026-08-20",
						"2026-09-03",
					)
					.toArray(),
				source_health: this.sql
					.exec<SqlRow>("SELECT * FROM source_health ORDER BY health_id")
					.toArray(),
				work_items: this.sql
					.exec<SqlRow>(
						"SELECT * FROM work_items WHERE canonical_status <> 'ARCHIVED' ORDER BY due_at, work_id",
					)
					.toArray(),
				work_evidence: this.sql
					.exec<SqlRow>(
						"SELECT * FROM work_evidence WHERE active = 1 ORDER BY work_id, evidence_id",
					)
					.toArray(),
				manual_state: this.sql
					.exec<SqlRow>("SELECT * FROM manual_state ORDER BY work_id")
					.toArray(),
				manual_notes: this.sql
					.exec<SqlRow>("SELECT * FROM manual_notes ORDER BY source_ref")
					.toArray(),
				manual_done: this.sql
					.exec<SqlRow>("SELECT * FROM legacy_manual_done ORDER BY item_key")
					.toArray(),
				reconciliation: this.sql
					.exec<SqlRow>("SELECT * FROM reconciliation ORDER BY issue_id")
					.toArray(),
			};
			const queryEnded = performance.now();
			const sourceTypeById = new Map(
				rows.sources.map((source) => [
					source.source_id,
					textValue(source.source_type).toUpperCase(),
				]),
			);
			const manualByWork = new Map(
				rows.manual_state.map((manual) => [manual.work_id, manual]),
			);
			const selectedWork: SqlRow[] = [];
			const workCourses = new Set(rows.work_items.map((work) => work.course_id));
			for (const courseId of workCourses) {
				const courseWork = rows.work_items.filter((work) => work.course_id === courseId);
				const inWindow = courseWork.filter(
					(work) =>
						textValue(work.due_at) >= "2026-08-20T00:00:00.000Z" &&
						textValue(work.due_at) < "2026-09-04T00:00:00.000Z",
				);
				selectedWork.push(
					...(inWindow.length
						? inWindow
						: courseWork
								.filter(
									(work) =>
										textValue(work.due_at) >= "2026-08-27T00:00:00.000Z" &&
										manualByWork.get(work.work_id)?.status !== "DONE",
								)
								.slice(0, 3)),
				);
			}
			const constructedWork = selectedWork.map((work) => {
				const evidence = rows.work_evidence.filter(
					(entry) => entry.work_id === work.work_id,
				);
				const dueClaims = new Set(
					evidence.map((entry) => entry.observed_due_at).filter(Boolean),
				);
				const selectedEvidence =
					dueClaims.size > 1
						? evidence
						: [...evidence]
								.sort(
									(left, right) =>
										[
											"BLACKBOARD_ICS",
											"COURSE_PLAN_PDF",
											"BLACKBOARD_REST",
										].indexOf(sourceTypeById.get(left.source_id) ?? "") -
										[
											"BLACKBOARD_ICS",
											"COURSE_PLAN_PDF",
											"BLACKBOARD_REST",
										].indexOf(sourceTypeById.get(right.source_id) ?? ""),
								)
								.slice(0, 1);
				return {
					...work,
					work_id: work.work_id,
					selection_mode: rows.work_items.some(
						(candidate) =>
							candidate.course_id === work.course_id &&
							textValue(candidate.due_at) >= "2026-08-20T00:00:00.000Z" &&
							textValue(candidate.due_at) < "2026-09-04T00:00:00.000Z",
					)
						? "REQUESTED_WINDOW"
						: "NEAREST_UPCOMING",
					evidence: selectedEvidence,
					manual_state: manualByWork.get(work.work_id) ?? null,
				};
			});
			const context = {
				target: {
					today: "2026-08-27",
					requested_range: { from: "2026-08-20", to: "2026-09-03" },
				},
				source_context: rows.source_context.map((row) => ({
					...row,
					manual_note:
						rows.manual_notes.find((note) => note.source_ref === row.source_ref)
							?.note ?? "",
				})),
				source_health: rows.source_health,
				manual_done: rows.manual_done,
				configured_courses: rows.courses.filter((course) => course.lms === "SCHOOLOGY"),
				college: {
					courses: rows.courses.filter((course) => course.lms !== "SCHOOLOGY"),
					sources: rows.sources.filter((source) => source.owner === "COLLEGE"),
					work_items: constructedWork,
					reconciliation: rows.reconciliation.filter((issue) =>
						constructedWork.some((work) => work.work_id === issue.work_id),
					),
				},
			};
			const payload = JSON.stringify(context);
			const ended = performance.now();
			queryTimes.push(queryEnded - queryStarted);
			constructionTimes.push(ended - queryEnded);
			totals.push(ended - started);
			payloadBytes = new TextEncoder().encode(payload).byteLength;
		}
		return {
			n: samples,
			query_count: queryCount,
			payload_bytes: payloadBytes,
			raw_sqlite_query_ms: statistics(queryTimes),
			context_construction_ms: statistics(constructionTimes),
			durable_object_operation_ms: statistics(totals),
			measurement:
				"remote Durable Object storage/context path; excludes MCP, Schoology, network, and Apps Script",
			clock_note:
				"Synchronous stage clocks may remain frozen at 0 ms in the production Workers runtime; use the outer Worker-to-Durable-Object round-trip distribution for remotely measurable operation time.",
		};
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
		this.repository = new SccRepository(ctx.storage);
		ctx.blockConcurrencyWhile(async () => {
			applySccMigrations(ctx.storage);
		});
	}

	schemaInfo() {
		return this.repository.schemaInfo();
	}

	async fetch(request: Request): Promise<Response> {
		const path = new URL(request.url).pathname;
		try {
			if (path === "/phase4/benchmark" && request.method === "POST") {
				const body = await request.json<{ samples?: number }>();
				return Response.json(this.repository.benchmarkPhase4(body.samples ?? 50));
			}
			if (path === "/phase4/context" && request.method === "POST") {
				const body = await request.json<{ from?: string; to?: string; today?: string }>();
				const from = String(body.from || "");
				const to = String(body.to || "");
				const today = String(body.today || "");
				if (![from, to, today].every((value) => /^\d{4}-\d{2}-\d{2}$/.test(value))) {
					throw new Error("Phase 4 context requires YYYY-MM-DD from, to, and today");
				}
				return Response.json(this.repository.phase4Context(from, to, today));
			}
			if (path === "/phase3/mirror" && request.method === "POST") {
				const body = await request.json<{
					category: SccMirrorCategory;
					snapshot: SccGoogleSnapshot;
				}>();
				return Response.json(this.repository.mirror(body.snapshot, body.category));
			}
			if (path === "/phase3/degraded" && request.method === "POST") {
				const body = await request.json<{ category?: string; error?: string }>();
				return Response.json(
					this.repository.recordMirrorFailure(
						String(body.category || "unknown"),
						String(body.error || "SQLite mirror failed"),
					),
				);
			}
			if (path === "/phase3/status" && request.method === "GET") {
				return Response.json(this.repository.mirrorStatus());
			}
			if (path === "/phase2/backfill" && request.method === "POST") {
				const snapshot = await request.json<SccGoogleSnapshot>();
				return Response.json(this.repository.backfill(snapshot));
			}
			if (path === "/phase2/validate" && request.method === "POST") {
				const snapshot = await request.json<SccGoogleSnapshot>();
				return Response.json(this.repository.validateBackfill(snapshot));
			}
			if (path === "/phase2/benchmark" && request.method === "POST") {
				const body = await request.json<{ samples?: number }>();
				return Response.json(this.repository.benchmark(body.samples ?? 25));
			}
			if (path === "/phase2/status" && request.method === "GET") {
				return Response.json({
					schema: this.repository.schemaInfo(),
					counts: this.repository.liveCounts(),
					conflicts: this.repository.verifyHistoricalConflicts(),
				});
			}
			return new Response("Not found", { status: 404 });
		} catch (error) {
			return Response.json(
				{
					ok: false,
					error:
						error instanceof Error ? error.message : "SQLite Phase 2 operation failed",
				},
				{ status: 400 },
			);
		}
	}
}
