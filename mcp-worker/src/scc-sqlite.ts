import { payloadProfile } from "./performance.ts";
import { buildPlanningResponse } from "./planning-selection.ts";
import {
	classificationValues,
	suggestsAssessment,
	assessmentClock as classificationClock,
} from "./assessment-workflow.ts";
import { assessmentLifecycle, trustedCourseAssessment } from "./assessment-policy.ts";
import { planningContext, planningCalendarDate, resolvedAssignment } from "./planning-context.ts";
import { canonicalCompletionKey, schoologyCompletionIdentities } from "./manual-done.ts";
import { buildSqliteGoogleContext, explicitlySyntheticEvidence } from "./phase4-shadow.ts";
import { signedAppsScriptRequest, type AppsScriptClientEnv } from "./apps-script-client.ts";
import { CoursePlanImporter, type CoursePlanProposal } from "./course-plan-import.ts";
import { CollectorIngestor } from "./collectors/ingestion.ts";
import type { CollectorResult } from "./collectors/result.ts";
import { WriteBudgetGuard, type WriteBudgetImportance } from "./write-budget.ts";
import type { SqliteDiagnosticSnapshot } from "./diagnostics.ts";
import { mechanicalWorkTitleKey } from "./work-identity.ts";
import {
	assertReadonlySqlPlan,
	readonlyQueryRowLimit,
	validateReadonlySql,
} from "./readonly-sql.ts";
import {
	parseSourceDocumentStructureJson,
	parseSourceStructureJson,
	serializeSourceStructure,
} from "./source-structure.ts";

export const SCC_SQLITE_SCHEMA_VERSION = 19;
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

export type SccManualMutationOperation =
	| "link_equivalence"
	| "mark_done"
	| "unmark_done"
	| "set_manual_note"
	| "set_work_status"
	| "set_assessment_classification"
	| "claim_assessment_prompt"
	| "resolve_blackboard_due_conflict";

export type SccManualMutationRequest = {
	mutation_id: string;
	operation: SccManualMutationOperation;
	input: JsonRecord;
	updated_by: string;
};

export type ManualTaskMutationOperation =
	| "create_manual_task"
	| "create_todo"
	| "update_manual_task"
	| "set_manual_task_status"
	| "delete_manual_task";

export type ManualTaskScope = "SCHOOL" | "GENERAL";

export type ManualTaskMutationRequest = {
	mutation_id: string;
	operation: ManualTaskMutationOperation;
	input: JsonRecord;
	updated_by: string;
};

export type CaptureMutationRequest = {
	mutation_id: string;
	raw_text: string;
	source: string;
	captured_at?: string | null;
};

export type SccCoursePlanMutationRequest = {
	mutation_id: string;
	proposal: CoursePlanProposal;
	preview_token: string;
	expected_version?: number;
	updated_by: string;
};

export type ImportFidelityRepairPlan = {
	version: 1;
	duplicate_groups: Array<{
		course_id: string;
		normalized_title: string;
		due_date: string;
		target_work_id: string;
		redundant_work_ids: string[];
		evidence_ids: string[];
		manual_state_work_ids: string[];
		reconciliation_issue_ids: string[];
	}>;
	synthetic_evidence_ids: string[];
	synthetic_work_ids: string[];
	blockers: Array<{ code: string; work_ids: string[] }>;
};

type CanonicalMutationApplied = {
	changed: boolean;
	applicationRows: number;
	entityKey: string;
	domain: string;
	recordKey: string;
	priorEntityVersion: number;
	result: JsonRecord;
	outboxInput: JsonRecord;
};

type CompletionProvenanceMode = "DIRECT" | "INHERITED" | "CLEAR";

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
	readonly databaseSize?: number;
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
	{
		version: 3,
		name: "add_sqlite_manual_authority",
		statements: [
			`CREATE TABLE mutation_receipts (
				mutation_id TEXT PRIMARY KEY,
				request_hash TEXT NOT NULL,
				operation TEXT NOT NULL,
				result_json TEXT NOT NULL,
				committed_at TEXT NOT NULL,
				generation INTEGER NOT NULL
			)`,
			`CREATE TABLE manual_entity_versions (
				entity_key TEXT PRIMARY KEY,
				domain TEXT NOT NULL,
				record_key TEXT NOT NULL,
				entity_version INTEGER NOT NULL,
				generation INTEGER NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			`CREATE TABLE google_mirror_outbox (
				generation INTEGER PRIMARY KEY,
				mutation_id TEXT NOT NULL UNIQUE REFERENCES mutation_receipts(mutation_id),
				operation TEXT NOT NULL,
				entity_key TEXT NOT NULL,
				payload_json TEXT NOT NULL,
				status TEXT NOT NULL CHECK (status IN ('PENDING', 'FAILED')),
				attempts INTEGER NOT NULL DEFAULT 0,
				next_attempt_at TEXT NOT NULL,
				last_error TEXT NOT NULL DEFAULT '',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			"CREATE INDEX mutation_receipts_committed ON mutation_receipts (committed_at)",
			"CREATE INDEX google_mirror_outbox_due ON google_mirror_outbox (next_attempt_at, generation)",
		],
	},
	{
		version: 4,
		name: "add_assessment_semantics",
		statements: [
			"ALTER TABLE work_items ADD COLUMN assessment_date TEXT CHECK (assessment_date IS NULL OR assessment_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')",
			"ALTER TABLE work_items ADD COLUMN available_from TEXT",
			"ALTER TABLE work_items ADD COLUMN available_until TEXT",
			"ALTER TABLE work_evidence ADD COLUMN observed_assessment_date TEXT CHECK (observed_assessment_date IS NULL OR observed_assessment_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')",
			"ALTER TABLE work_evidence ADD COLUMN observed_available_from TEXT",
			"ALTER TABLE work_evidence ADD COLUMN observed_available_until TEXT",
			"CREATE INDEX work_items_assessment_date ON work_items (course_id, assessment_date, work_type, canonical_status)",
		],
	},
	{
		version: 5,
		name: "add_collector_observation_state",
		statements: [
			`CREATE TABLE collector_state (
				source_id TEXT PRIMARY KEY REFERENCES sources(source_id) ON DELETE CASCADE,
				provider TEXT NOT NULL,
				last_observed_at TEXT NOT NULL,
				last_complete_at TEXT,
				semantic_fingerprint TEXT,
				item_count INTEGER NOT NULL DEFAULT 0,
				etag TEXT,
				last_modified TEXT,
				retry_after_at TEXT,
				result_json TEXT NOT NULL DEFAULT '',
				updated_at TEXT NOT NULL
			)`,
			"CREATE INDEX collector_state_due ON collector_state (retry_after_at, last_observed_at)",
		],
	},
	{
		version: 6,
		name: "add_fail_closed_write_budget",
		statements: [
			`CREATE TABLE write_budget_state (
				singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
				profile TEXT NOT NULL CHECK (profile IN ('PAID_MIGRATION', 'FREE')),
				period TEXT NOT NULL,
				used_rows INTEGER NOT NULL CHECK (used_rows >= 0),
				initialized_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				last_recovery_at TEXT,
				last_recovery_reason TEXT NOT NULL DEFAULT '',
				last_recovery_actor TEXT NOT NULL DEFAULT ''
			)`,
			`INSERT INTO write_budget_state
			 (singleton, profile, period, used_rows, initialized_at, updated_at)
			 VALUES (1, 'PAID_MIGRATION', strftime('%Y-%m', 'now'), 0,
			 strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
		],
	},
	{
		version: 7,
		name: "add_first_class_manual_tasks",
		statements: [
			`CREATE TABLE manual_tasks (
				task_id TEXT PRIMARY KEY,
				section_id TEXT NOT NULL CHECK (length(trim(section_id)) BETWEEN 1 AND 80),
				course_name TEXT NOT NULL CHECK (length(trim(course_name)) BETWEEN 1 AND 240),
				title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
				due_at TEXT,
				status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DONE', 'DELETED')),
				note TEXT CHECK (note IS NULL OR length(note) <= 2000),
				origin TEXT NOT NULL CHECK (origin = 'USER'),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			"CREATE INDEX manual_tasks_status_due ON manual_tasks (status, due_at)",
			"CREATE INDEX manual_tasks_section_status_due ON manual_tasks (section_id, status, due_at)",
		],
	},
	{
		version: 8,
		name: "retain_teacher_source_history",
		statements: [
			`CREATE TABLE source_context_history (
				history_id TEXT PRIMARY KEY,
				source_context_id TEXT NOT NULL,
				source_ref TEXT NOT NULL,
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
				content_fingerprint TEXT NOT NULL,
				archived_at TEXT NOT NULL,
				created_at TEXT NOT NULL,
				UNIQUE (source_ref, source_locator, content_fingerprint)
			)`,
			"CREATE INDEX source_context_history_window ON source_context_history (section_id, context_date)",
			"CREATE INDEX source_context_history_source_window ON source_context_history (source_id, context_date)",
			`INSERT INTO source_context_history
			 (history_id, source_context_id, source_ref, source_id, course_id, section_id, course_name,
			  context_date, source_title, source_locator, context_text, owner, origin, observed_at,
			  last_success_at, content_fingerprint, archived_at, created_at)
			 SELECT 'history:migrated:' || source_context_id, source_context_id, source_ref, source_id,
			  course_id, section_id, course_name, context_date, source_title, source_locator, context_text,
			  owner, origin, observed_at, last_success_at, 'migrated:' || source_context_id,
			  updated_at, created_at
			 FROM source_context WHERE active = 0`,
			`CREATE TABLE source_context_history_certifications (
				history_id TEXT PRIMARY KEY REFERENCES source_context_history(history_id),
				source_ref TEXT NOT NULL,
				source_locator TEXT NOT NULL,
				context_date TEXT NOT NULL,
				certified_at TEXT NOT NULL
			)`,
			`INSERT INTO source_context_history_certifications
			 (history_id, source_ref, source_locator, context_date, certified_at)
			 SELECT history_id, source_ref, source_locator, context_date, archived_at
			 FROM source_context_history WHERE history_id LIKE 'history:migrated:%'`,
		],
	},
	{
		version: 9,
		name: "preserve_teacher_source_structure",
		statements: [
			"ALTER TABLE source_context ADD COLUMN structure_json TEXT NOT NULL DEFAULT '{}'",
			"ALTER TABLE source_context_history ADD COLUMN structure_json TEXT NOT NULL DEFAULT '{}'",
		],
	},
	{
		version: 10,
		name: "preserve_undated_source_document_context",
		statements: [
			`CREATE TABLE source_document_context (
				source_document_context_id TEXT PRIMARY KEY,
				source_id TEXT NOT NULL UNIQUE REFERENCES sources(source_id),
				course_id TEXT REFERENCES courses(course_id),
				section_id TEXT NOT NULL,
				course_name TEXT NOT NULL DEFAULT '',
				source_title TEXT NOT NULL DEFAULT '',
				source_locator TEXT NOT NULL DEFAULT '',
				context_text TEXT NOT NULL DEFAULT '',
				structure_json TEXT NOT NULL,
				owner TEXT NOT NULL CHECK (owner IN ('HOME', 'SCHOOL')),
				origin TEXT NOT NULL DEFAULT '',
				observed_at TEXT,
				last_success_at TEXT,
				active INTEGER NOT NULL CHECK (active IN (0, 1)),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)`,
			"CREATE INDEX source_document_context_section ON source_document_context (section_id, active)",
			`CREATE TABLE source_document_context_history (
				history_id TEXT PRIMARY KEY,
				source_document_context_id TEXT NOT NULL,
				source_id TEXT REFERENCES sources(source_id),
				course_id TEXT REFERENCES courses(course_id),
				section_id TEXT NOT NULL,
				course_name TEXT NOT NULL DEFAULT '',
				source_title TEXT NOT NULL DEFAULT '',
				source_locator TEXT NOT NULL DEFAULT '',
				context_text TEXT NOT NULL DEFAULT '',
				structure_json TEXT NOT NULL,
				owner TEXT NOT NULL CHECK (owner IN ('HOME', 'SCHOOL')),
				origin TEXT NOT NULL DEFAULT '',
				observed_at TEXT,
				last_success_at TEXT,
				content_fingerprint TEXT NOT NULL,
				archived_at TEXT NOT NULL,
				created_at TEXT NOT NULL,
				UNIQUE (source_id, source_locator, content_fingerprint)
			)`,
			"CREATE INDEX source_document_context_history_source ON source_document_context_history (source_id, archived_at)",
		],
	},
	{
		version: 11,
		name: "add_raw_scc_inbox",
		statements: [
			`CREATE TABLE inbox_entries (
				id TEXT PRIMARY KEY,
				created_at TEXT NOT NULL,
				raw_text TEXT NOT NULL CHECK (length(raw_text) BETWEEN 1 AND 5000),
				source TEXT NOT NULL CHECK (length(trim(source)) BETWEEN 1 AND 80),
				status TEXT NOT NULL CHECK (status IN ('NEW', 'APPLIED', 'DISMISSED')),
				processed_at TEXT,
				processing_note TEXT CHECK (processing_note IS NULL OR length(processing_note) <= 1000),
				CHECK (
					(status = 'NEW' AND processed_at IS NULL) OR
					(status IN ('APPLIED', 'DISMISSED') AND processed_at IS NOT NULL)
				)
			)`,
			"CREATE INDEX inbox_entries_status_created ON inbox_entries (status, created_at, id)",
			"CREATE INDEX inbox_entries_resolved_cleanup ON inbox_entries (processed_at) WHERE status IN ('APPLIED', 'DISMISSED')",
		],
	},
	{
		version: 12,
		name: "add_manual_task_scopes",
		statements: [
			`CREATE TABLE manual_tasks_scoped (
				task_id TEXT PRIMARY KEY,
				task_scope TEXT NOT NULL CHECK (task_scope IN ('SCHOOL', 'GENERAL')),
				section_id TEXT CHECK (section_id IS NULL OR length(trim(section_id)) BETWEEN 1 AND 80),
				course_name TEXT CHECK (course_name IS NULL OR length(trim(course_name)) BETWEEN 1 AND 240),
				title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 500),
				due_at TEXT,
				status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'DONE', 'DELETED')),
				note TEXT CHECK (note IS NULL OR length(note) <= 2000),
				origin TEXT NOT NULL CHECK (origin = 'USER'),
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				CHECK (
					(task_scope = 'SCHOOL' AND section_id IS NOT NULL AND course_name IS NOT NULL) OR
					(task_scope = 'GENERAL' AND section_id IS NULL AND course_name IS NULL)
				)
			)`,
			`INSERT INTO manual_tasks_scoped
				(task_id, task_scope, section_id, course_name, title, due_at, status, note, origin, created_at, updated_at)
			 SELECT task_id, 'SCHOOL', section_id, course_name, title, due_at, status, note, origin,
				created_at, updated_at
			 FROM manual_tasks`,
			"DROP TABLE manual_tasks",
			"ALTER TABLE manual_tasks_scoped RENAME TO manual_tasks",
			"CREATE INDEX manual_tasks_status_due ON manual_tasks (status, due_at)",
			"CREATE INDEX manual_tasks_section_status_due ON manual_tasks (section_id, status, due_at)",
		],
	},
	{
		version: 13,
		name: "add_inbox_capture_timestamp",
		statements: ["ALTER TABLE inbox_entries ADD COLUMN captured_at TEXT"],
	},
	{
		version: 14,
		name: "add_explicit_completion_relationships",
		statements: [
			`CREATE TABLE completion_aliases (alias_key TEXT PRIMARY KEY, item_key TEXT NOT NULL REFERENCES legacy_manual_done(item_key), created_at TEXT NOT NULL, CHECK(alias_key <> item_key))`,
			"CREATE INDEX completion_aliases_target ON completion_aliases(item_key)",
		],
	},
	{
		version: 15,
		name: "direct_general_capture",
		statements: [
			"ALTER TABLE manual_tasks ADD COLUMN capture_id TEXT",
			"ALTER TABLE manual_tasks ADD COLUMN capture_json TEXT",
			"CREATE UNIQUE INDEX manual_tasks_capture_id ON manual_tasks(capture_id) WHERE capture_id IS NOT NULL",
			"ALTER TABLE inbox_entries ADD COLUMN capture_id TEXT",
			"CREATE UNIQUE INDEX legacy_capture_id ON inbox_entries(capture_id) WHERE capture_id IS NOT NULL",
			`UPDATE inbox_entries SET capture_id=(SELECT mutation_id FROM mutation_receipts WHERE operation='capture_inbox_entry' AND json_extract(result_json,'$.entry.id')=inbox_entries.id LIMIT 1)`,
			`INSERT INTO manual_tasks(task_id,task_scope,section_id,course_name,title,due_at,status,note,origin,created_at,updated_at,capture_id,capture_json)
			 SELECT 'capture-legacy:' || id,'GENERAL',NULL,NULL,substr(trim(raw_text),1,500),NULL,'ACTIVE',NULL,'USER',created_at,created_at,
			 COALESCE(capture_id, 'legacy:' || id),
			 json_object('raw_text',raw_text,'source',source,'captured_at',captured_at,'received_at',created_at,'legacy_inbox_id',id)
			 FROM inbox_entries WHERE status='NEW'`,
			`UPDATE inbox_entries SET status='APPLIED',processed_at=COALESCE(processed_at,created_at),processing_note='Migrated exactly once to canonical GENERAL todo (schema 15)' WHERE status='NEW'`,
		],
	},
	{
		version: 16,
		name: "general_todo_activation",
		statements: [
			"ALTER TABLE manual_tasks ADD COLUMN activate_at TEXT CHECK (activate_at IS NULL OR task_scope = 'GENERAL')",
		],
	},
	{
		version: 17,
		name: "durable_completion_provenance",
		statements: [
			`CREATE TABLE completion_provenance (
				identity_key TEXT PRIMARY KEY,
				direct_done INTEGER NOT NULL CHECK (direct_done IN (0, 1)),
				inherited_done INTEGER NOT NULL CHECK (inherited_done IN (0, 1)),
				updated_at TEXT NOT NULL
			)`,
			"CREATE INDEX completion_provenance_updated ON completion_provenance(updated_at)",
			`INSERT INTO completion_provenance(identity_key, direct_done, inherited_done, updated_at)
			 SELECT CASE WHEN item_key GLOB 'section:*:assignment:*'
			 THEN 'schoology:assignment:' || replace(substr(item_key, 9), ':assignment:', ':')
			 ELSE item_key END AS identity_key, MAX(done), 0, MAX(updated_at)
			 FROM legacy_manual_done GROUP BY 1`,
			`INSERT INTO completion_provenance(identity_key, direct_done, inherited_done, updated_at)
			 SELECT 'work:' || work_id, CASE WHEN status = 'DONE' THEN 1 ELSE 0 END, 0, updated_at
			 FROM manual_state WHERE true
			 ON CONFLICT(identity_key) DO UPDATE SET
			 direct_done = MAX(completion_provenance.direct_done, excluded.direct_done),
			 updated_at = CASE WHEN excluded.updated_at > completion_provenance.updated_at
				 THEN excluded.updated_at ELSE completion_provenance.updated_at END`,
		],
	},
	{
		version: 18,
		name: "muse-assessment-acknowledgements",
		statements: [
			`CREATE TABLE assessment_acknowledgements (
	 ack_id TEXT PRIMARY KEY, item_key TEXT NOT NULL, day TEXT NOT NULL,
	 state TEXT NOT NULL CHECK(state IN ('ACKNOWLEDGED','UNDONE')),
	 evidence_json TEXT NOT NULL, completion_guard TEXT NOT NULL,
	 result_json TEXT NOT NULL, updated_at TEXT NOT NULL
	)`,
		],
	},
	{
		version: 19,
		name: "planning_v4_user_classification_and_cutover",
		statements: [
			// The fixed deployment cutover is deliberately not a sliding lookback. Older
			// provider-only dates stay historical until explicit user reopen; refresh does not reset it.
			`INSERT INTO system_state(state_key,state_value,updated_at) VALUES('planning:v4_cutover_date','2026-10-04','2026-10-04T00:00:00Z') ON CONFLICT(state_key) DO NOTHING`,
			`CREATE TABLE assessment_classifications(work_id TEXT PRIMARY KEY REFERENCES work_items(work_id), classification TEXT NOT NULL CHECK(classification IN ('ASSESSMENT','NOT_ASSESSMENT')), assessment_date TEXT, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)`,
			`CREATE TABLE assessment_prompts(work_id TEXT NOT NULL REFERENCES work_items(work_id), assessment_date TEXT NOT NULL, prompted_at TEXT NOT NULL, prompted_by TEXT NOT NULL, PRIMARY KEY(work_id,assessment_date))`,
			// Work without a completion override can carry a note without synthesizing NOT_DONE.
			`CREATE TABLE work_notes(work_id TEXT PRIMARY KEY REFERENCES work_items(work_id), note TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT NOT NULL)`,
		],
	},
];

function requiredText(value: string, field: string): string {
	if (!value) throw new Error(`${field} is required`);
	return value;
}

function boundedText(value: unknown, field: string, maximum: number, required = false): string {
	const text = String(value ?? "").trim();
	if (required && !text) throw new Error(`${field} is required`);
	if (text.length > maximum) throw new Error(`${field} is too long`);
	return text;
}

function optionalVersion(value: unknown): number | null {
	if (value === undefined || value === null || value === "") return null;
	const version = Number(value);
	if (!Number.isInteger(version) || version < 0) throw new Error("expected_version is invalid");
	return version;
}

function normalizeLine(value: unknown, field: string, maximum: number): string {
	return boundedText(value, field, maximum, true).replace(/\s+/g, " ");
}

function normalizedTitle(value: unknown): string {
	return String(value ?? "")
		.normalize("NFKC")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

function lmsHash(value: string): string {
	let hash = 2_166_136_261;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = (hash * 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

function isoTimestamp(value: string | null | undefined, field: string): string | null {
	if (value == null || value === "") return null;
	if (!/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) {
		throw new Error(`${field} must be an ISO-8601 timestamp`);
	}
	return value;
}

function exactIsoTimestamp(value: unknown, field: string): string | null {
	if (value === null) return null;
	const text = String(value ?? "").trim();
	if (
		!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,9})?)?(?:Z|[+-][0-9]{2}:[0-9]{2})$/.test(
			text,
		) ||
		!Number.isFinite(Date.parse(text)) ||
		new Date(`${text.slice(0, 10)}T12:00:00Z`).toISOString().slice(0, 10) !==
			text.slice(0, 10) ||
		Number(text.slice(11, 13)) > 23
	) {
		throw new Error(`${field} must be an exact ISO-8601 timestamp with a timezone`);
	}
	return new Date(text).toISOString();
}

function bool(value: boolean): number {
	return value ? 1 : 0;
}

function one<T extends Record<string, SqlValue>>(cursor: SqlStorageCursor<T>): T | null {
	return cursor.toArray()[0] ?? null;
}

function readonlyResultValue(value: SqlValue): unknown {
	if (!(value instanceof ArrayBuffer)) return value;
	const bytes = new Uint8Array(value);
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return { type: "blob", base64: btoa(binary), byte_length: bytes.byteLength };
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
	let migrationRowsWritten = 0;
	let appliedNewMigration = false;
	migrationRowsWritten += Number(
		storage.sql.exec(`CREATE TABLE IF NOT EXISTS _sql_schema_migrations (
		version INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE,
		applied_at TEXT NOT NULL
	)`).rowsWritten || 0,
	);
	const applied = new Set(
		storage.sql
			.exec<{ version: number }>("SELECT version FROM _sql_schema_migrations")
			.toArray()
			.map((row) => Number(row.version)),
	);
	for (const migration of MIGRATIONS) {
		if (migration.version > targetVersion || applied.has(migration.version)) continue;
		appliedNewMigration = true;
		storage.transactionSync(() => {
			for (const statement of migration.statements)
				migrationRowsWritten += Number(storage.sql.exec(statement).rowsWritten || 0);
			const appliedAt = now();
			migrationRowsWritten += Number(
				storage.sql.exec(
					"INSERT INTO _sql_schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
					migration.version,
					migration.name,
					appliedAt,
				).rowsWritten || 0,
			);
			migrationRowsWritten += Number(
				storage.sql.exec(
					`INSERT INTO system_state (state_key, state_value, updated_at)
				 VALUES ('schema_version', ?, ?)
				 ON CONFLICT(state_key) DO UPDATE SET state_value = excluded.state_value, updated_at = excluded.updated_at`,
					String(migration.version),
					appliedAt,
				).rowsWritten || 0,
			);
		});
	}
	const hasWriteBudget = Boolean(
		one(
			storage.sql.exec<{ name: string }>(
				"SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'write_budget_state'",
			),
		),
	);
	if (appliedNewMigration && hasWriteBudget) {
		const accounting = storage.sql.exec(
			"UPDATE write_budget_state SET used_rows = used_rows + ?, updated_at = ? WHERE singleton = 1",
			migrationRowsWritten + 1,
			now(),
		);
		if (Number(accounting.rowsWritten) !== 1)
			throw new Error("WRITE_BUDGET_BOOTSTRAP_ACCOUNTING_FAILED");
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
	assessment_date?: string | null;
	available_from?: string | null;
	available_until?: string | null;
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
	structure_json?: string;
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
	observed_assessment_date?: string | null;
	observed_available_from?: string | null;
	observed_available_until?: string | null;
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

function jsonRecord(value: unknown): JsonRecord {
	try {
		const parsed = JSON.parse(textValue(value) || "{}");
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as JsonRecord)
			: {};
	} catch {
		return {};
	}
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
			logical_source_key: row.logical_source_key,
			version: row.source_version,
			revision: row.source_revision,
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
			structure_json: "{}",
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
			assessment_date: textValue(row.assessment_date) || null,
			available_from: optionalTimestamp(row.available_from),
			available_until: optionalTimestamp(row.available_until),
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
			observed_assessment_date: textValue(row.observed_assessment_date) || null,
			observed_available_from: optionalTimestamp(row.observed_available_from),
			observed_available_until: optionalTimestamp(row.observed_available_until),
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
		"structure_json",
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
		"assessment_date",
		"available_from",
		"available_until",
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
		"observed_assessment_date",
		"observed_available_from",
		"observed_available_until",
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
	private readonly writeBudget?: WriteBudgetGuard;

	constructor(storage: SccSqlStorage, writeBudget?: WriteBudgetGuard) {
		this.storage = storage;
		this.sql = storage.sql;
		this.writeBudget = writeBudget;
	}

	private budgeted<T>(
		category: string,
		importance: WriteBudgetImportance,
		estimatedRows: number,
		callback: () => T,
		source?: string | null,
	): T {
		if (!this.writeBudget || this.writeBudget.inMutationScope) return callback();
		const guarded = this.writeBudget.runSync(
			{ category, importance, estimatedRows, source },
			callback,
		);
		if (guarded.value && typeof guarded.value === "object" && !Array.isArray(guarded.value))
			return { ...guarded.value, write_budget: guarded.budget } as T;
		return guarded.value;
	}

	backfill(
		snapshot: SccGoogleSnapshot,
		now = () => new Date().toISOString(),
	): Record<string, unknown> {
		if (this.writeBudget && !this.writeBudget.inMutationScope) {
			const rows = Object.values(translateGoogleSnapshot(snapshot)).reduce(
				(total, value) => total + value.length,
				0,
			);
			return this.budgeted(
				"operator_backfill_recovery",
				"RECOVERY",
				Math.min(250_000, rows * 4 + 100),
				() => this.backfill(snapshot, now),
				"google_snapshot",
			);
		}
		if (this.systemStateValue("phase6:write_authority_enabled") === "true")
			throw new Error(
				"Full backfill is blocked while SQLite manual write authority is enabled",
			);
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
				this.seedCompletionProvenance(attemptedAt);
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
	): Record<string, unknown> {
		if (this.writeBudget && !this.writeBudget.inMutationScope) {
			const rows = Object.values(translateGoogleSnapshot(snapshot)).reduce(
				(total, value) => total + value.length,
				0,
			);
			return this.budgeted(
				category === "repair" ? "operator_mirror_repair" : "legacy_snapshot_mirror",
				category === "repair" ? "RECOVERY" : "BACKGROUND",
				Math.min(250_000, rows * 4 + 100),
				() => this.mirror(snapshot, category, now),
				"google_snapshot",
			);
		}
		const attemptedAt = now();
		const safeCategory = requiredText(category, "mirror category");
		const authorityEnabled = this.systemStateValue("phase6:write_authority_enabled") === "true";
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
			if (authorityEnabled) this.overlaySqliteAuthority(dataset);
			const validation = this.storage.transactionSync(() => {
				const changes = this.syncDataset(dataset);
				if (!authorityEnabled) this.seedCompletionProvenance(attemptedAt);
				this.recordMirrorSuccess(safeCategory, snapshot, attemptedAt, "COMPLETED");
				this.putSystemState(
					"mirror:counts_json",
					stableJson(this.datasetCounts(dataset)),
					attemptedAt,
				);
				const validation = this.validateBackfill(snapshot, dataset);
				if (!validation.ok)
					throw new Error(
						`Post-mirror parity validation failed: ${stableJson({
							mismatches: validation.mismatches,
							conflicts_ok: validation.conflicts.ok,
						})}`,
					);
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
	): Record<string, unknown> {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"mirror_failure_bookkeeping",
				"BACKGROUND",
				16,
				() =>
					this.recordMirrorFailure(category, error, attemptedAt, sourceHash, snapshotAt),
				category,
			);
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

	collectorConfigurations() {
		return {
			sources: this.sql
				.exec<SqlRow>("SELECT * FROM sources WHERE active = 1 ORDER BY source_id")
				.toArray(),
			courses: this.sql
				.exec<SqlRow>("SELECT * FROM courses WHERE active = 1 ORDER BY course_id")
				.toArray(),
			state: this.sql
				.exec<SqlRow>(
					"SELECT source_id, provider, last_observed_at, last_complete_at, semantic_fingerprint, item_count, etag, last_modified, retry_after_at, updated_at FROM collector_state ORDER BY source_id",
				)
				.toArray(),
			health: this.sql
				.exec<SqlRow>("SELECT * FROM source_health ORDER BY health_id")
				.toArray(),
		};
	}

	diagnosticSnapshot(
		writeBudget: SqliteDiagnosticSnapshot["write_budget"],
		alarmAt: string | null,
		now = new Date(),
	): SqliteDiagnosticSnapshot {
		const states = this.sql
			.exec<SqlRow>("SELECT * FROM collector_state ORDER BY source_id")
			.toArray()
			.map((row) => {
				const result = jsonRecord(row.result_json);
				const health = jsonRecord(result.health);
				return {
					source_id: row.source_id,
					provider: row.provider,
					last_observed_at: row.last_observed_at,
					last_complete_at: row.last_complete_at,
					item_count: row.item_count,
					retry_after_at: row.retry_after_at,
					updated_at: row.updated_at,
					result_json: stableJson({
						complete: result.complete,
						changed: result.changed,
						observed_at: result.observed_at,
						health: {
							status: health.status,
							fresh_until: health.fresh_until,
							retry_after_seconds: health.retry_after_seconds,
						},
					}),
				};
			});
		const stateRows = this.sql
			.exec<{ state_key: string; state_value: string }>(
				`SELECT state_key, state_value FROM system_state WHERE state_key IN
				 ('phase6:authority_generation', 'phase6:google_generation',
				  'phase6:google_last_success_at', 'phase6:google_last_attempt_at',
				  'phase6:google_last_error', 'scheduler:last_execution_at',
				  'legacy:routine_scheduler_enabled', 'diagnostics:last_semantic_result',
				  'diagnostics:last_application_rows', 'diagnostics:last_sql_rows_written',
				  'diagnostics:last_accounting_rows') ORDER BY state_key`,
			)
			.toArray();
		const systemState = Object.fromEntries(
			stateRows.map((row) => [row.state_key, row.state_value]),
		);
		const reconciliation = one(
			this.sql.exec<{
				unresolved: number;
				resolved: number;
				critical_unresolved: number;
				ambiguous_identity: number;
				source_disappearance: number;
				oldest_unresolved_at: string | null;
			}>(`SELECT
				SUM(CASE WHEN status <> 'RESOLVED' THEN 1 ELSE 0 END) AS unresolved,
				SUM(CASE WHEN status = 'RESOLVED' THEN 1 ELSE 0 END) AS resolved,
				SUM(CASE WHEN status <> 'RESOLVED' AND UPPER(severity) IN ('CRITICAL','ERROR','BLOCKING') THEN 1 ELSE 0 END) AS critical_unresolved,
				SUM(CASE WHEN status <> 'RESOLVED' AND UPPER(issue_type) LIKE '%AMBIGUOUS%' THEN 1 ELSE 0 END) AS ambiguous_identity,
				SUM(CASE WHEN status <> 'RESOLVED' AND UPPER(issue_type) LIKE '%DISAPPEAR%' THEN 1 ELSE 0 END) AS source_disappearance,
				MIN(CASE WHEN status <> 'RESOLVED' THEN created_at END) AS oldest_unresolved_at
			 FROM reconciliation`),
		);
		const outbox = one(
			this.sql.exec<{
				pending: number;
				oldest_pending_at: string | null;
				failed: number;
				max_attempts: number;
				next_attempt_at: string | null;
			}>(`SELECT COUNT(*) AS pending, MIN(created_at) AS oldest_pending_at,
				SUM(CASE WHEN status = 'FAILED' THEN 1 ELSE 0 END) AS failed,
				COALESCE(MAX(attempts), 0) AS max_attempts,
				MIN(next_attempt_at) AS next_attempt_at FROM google_mirror_outbox`),
		);
		return {
			schema: this.schemaInfo(),
			database_bytes: this.sql.databaseSize ?? null,
			counts: this.liveCounts(),
			integrity: this.currentIntegrity(now) as JsonRecord,
			invariants: this.verifyHistoricalConflicts(),
			courses: this.sql
				.exec<SqlRow>(
					"SELECT course_id, course_name, timezone, metadata_json FROM courses WHERE active = 1 AND UPPER(lms) = 'SCHOOLOGY' ORDER BY course_id",
				)
				.toArray(),
			sources: this.sql
				.exec<SqlRow>(
					`SELECT source_id, course_id, source_type, source_title, owner, refresh_mode,
					 last_checked_at, last_imported_at, active,
                     json_object('rotation', json_extract(metadata_json, '$.rotation'), 'source_policy', json_extract(metadata_json, '$.source_policy'), 'file_id', json_extract(metadata_json, '$.file_id'), 'source_url', json_extract(metadata_json, '$.source_url')) AS metadata_json FROM sources ORDER BY source_id`,
				)
				.toArray(),
			source_coverage: this.sql
				.exec<SqlRow>(
					"SELECT source_id, MIN(context_date) AS from_date, MAX(context_date) AS through_date, COUNT(*) AS row_count FROM source_context WHERE active = 1 GROUP BY source_id ORDER BY source_id",
				)
				.toArray(),
			collector_state: states,
			source_health: this.sql
				.exec<SqlRow>(
					`SELECT source_id, owner, section_id, status, warning_code, last_attempt_at,
						 last_success_at, last_error, last_known_good_at, has_last_known_good,
						 ttl_seconds, refresh_after_at, updated_at,
	                    json_object('rotation', json_extract(metadata_json, '$.rotation'), 'collection_status', json_extract(metadata_json, '$.collection_status'), 'bridge_request_diagnostic', json_extract(metadata_json, '$.bridge_request_diagnostic')) AS metadata_json FROM source_health ORDER BY health_id`,
				)
				.toArray(),
			reconciliation: {
				unresolved: Number(reconciliation?.unresolved ?? 0),
				resolved: Number(reconciliation?.resolved ?? 0),
				critical_unresolved: Number(reconciliation?.critical_unresolved ?? 0),
				ambiguous_identity: Number(reconciliation?.ambiguous_identity ?? 0),
				source_disappearance: Number(reconciliation?.source_disappearance ?? 0),
				oldest_unresolved_at: reconciliation?.oldest_unresolved_at ?? null,
			},
			outbox: {
				authority_generation: Number(systemState["phase6:authority_generation"] || 0),
				google_generation: Number(systemState["phase6:google_generation"] || 0),
				google_required_generation: this.googleRequiredGeneration(),
				pending: Number(outbox?.pending ?? 0),
				oldest_pending_at: outbox?.oldest_pending_at ?? null,
				failed: Number(outbox?.failed ?? 0),
				max_attempts: Number(outbox?.max_attempts ?? 0),
				next_attempt_at: outbox?.next_attempt_at ?? null,
				last_success_at: systemState["phase6:google_last_success_at"] || null,
				last_attempt_at: systemState["phase6:google_last_attempt_at"] || null,
				last_error: systemState["phase6:google_last_error"] || "",
			},
			system_state: systemState,
			alarm_at: alarmAt,
			write_budget: writeBudget,
			write_amplification: {
				semantic_result: systemState["diagnostics:last_semantic_result"] || null,
				application_rows: systemState["diagnostics:last_application_rows"]
					? Number(systemState["diagnostics:last_application_rows"])
					: null,
				sql_rows_written: systemState["diagnostics:last_sql_rows_written"]
					? Number(systemState["diagnostics:last_sql_rows_written"])
					: null,
				accounting_rows: systemState["diagnostics:last_accounting_rows"]
					? Number(systemState["diagnostics:last_accounting_rows"])
					: null,
			},
		};
	}

	phase4Context(from: string, to: string, today: string, now = new Date()) {
		return buildSqliteGoogleContext(this.sql, from, to, today, now);
	}

	async planningRead(from: string, to: string, today: string, now = new Date()) {
		const started = performance.now();
		const raw = buildSqliteGoogleContext(this.sql, from, to, today, now, true);
		const buildStart = performance.now();
		const context = buildPlanningResponse(await planningContext(raw.context, false, now));
		return {
			context,
			timing_ms: {
				...raw.timing_ms,
				planning_build: performance.now() - buildStart,
				total_server: performance.now() - started,
			},
			read_metrics: raw.read_metrics,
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

	private overlaySqliteAuthority(dataset: SccBackfillDataset): void {
		for (const table of ["manual_state", "manual_notes", "legacy_manual_done"] as const) {
			const columns = TABLE_COLUMNS[table];
			dataset[table] = this.sql
				.exec<SqlRow>(
					`SELECT ${columns.join(", ")} FROM ${table} ORDER BY ${TABLE_KEYS[table]}`,
				)
				.toArray();
		}
		const protectedConflicts = this.sql
			.exec<{ entity_key: string; record_key: string }>(
				"SELECT entity_key, record_key FROM manual_entity_versions WHERE domain = 'reconciliation'",
			)
			.toArray();
		for (const protection of protectedConflicts) {
			const workId = protection.record_key;
			const issueId = protection.entity_key.replace(/^reconciliation:/, "");
			const work = one(
				this.sql.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.work_items.join(", ")} FROM work_items WHERE work_id = ?`,
					workId,
				),
			);
			if (work) {
				dataset.work_items = dataset.work_items.filter((row) => row.work_id !== workId);
				dataset.work_items.push(work);
				dataset.work_items.sort((left, right) =>
					textValue(left.work_id).localeCompare(textValue(right.work_id)),
				);
			}
			const issue = one(
				this.sql.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.reconciliation.join(", ")} FROM reconciliation WHERE issue_id = ?`,
					issueId,
				),
			);
			if (issue) {
				dataset.reconciliation = dataset.reconciliation.filter(
					(row) => row.issue_id !== issueId,
				);
				dataset.reconciliation.push(issue);
				dataset.reconciliation.sort((left, right) =>
					textValue(left.issue_id).localeCompare(textValue(right.issue_id)),
				);
			}
		}
		const protectedSourceIds = new Set(
			this.sql
				.exec<{ record_key: string }>(
					"SELECT record_key FROM manual_entity_versions WHERE domain = 'course_plan'",
				)
				.toArray()
				.map((row) => row.record_key),
		);
		for (const row of this.sql
			.exec<{ source_id: string }>("SELECT source_id FROM collector_state")
			.toArray())
			protectedSourceIds.add(row.source_id);
		for (const sourceId of protectedSourceIds) {
			const source = one(
				this.sql.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.sources.join(", ")} FROM sources WHERE source_id = ?`,
					sourceId,
				),
			);
			if (!source) continue;
			const courseId = textValue(source.course_id);
			const course = one(
				this.sql.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.courses.join(", ")} FROM courses WHERE course_id = ?`,
					courseId,
				),
			);
			if (course) {
				dataset.courses = dataset.courses.filter((row) => row.course_id !== courseId);
				dataset.courses.push(course);
			}
			dataset.sources = dataset.sources.filter((row) => row.source_id !== sourceId);
			dataset.sources.push(source);
			const planEvidence = this.sql
				.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.work_evidence.join(", ")} FROM work_evidence WHERE source_id = ?`,
					sourceId,
				)
				.toArray();
			const evidenceIds = new Set(planEvidence.map((row) => textValue(row.evidence_id)));
			dataset.work_evidence = dataset.work_evidence
				.filter(
					(row) =>
						textValue(row.source_id) !== sourceId &&
						!evidenceIds.has(textValue(row.evidence_id)),
				)
				.concat(planEvidence);
			const workIds = new Set(
				planEvidence.map((row) => textValue(row.work_id)).filter(Boolean),
			);
			for (const workId of workIds) {
				const work = one(
					this.sql.exec<SqlRow>(
						`SELECT ${TABLE_COLUMNS.work_items.join(", ")} FROM work_items WHERE work_id = ?`,
						workId,
					),
				);
				if (!work) continue;
				dataset.work_items = dataset.work_items.filter((row) => row.work_id !== workId);
				dataset.work_items.push(work);
			}
			const planIssues = this.sql
				.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.reconciliation.join(", ")} FROM reconciliation WHERE source_id = ?`,
					sourceId,
				)
				.toArray();
			dataset.reconciliation = dataset.reconciliation
				.filter((row) => textValue(row.source_id) !== sourceId)
				.concat(planIssues);
			const contexts = this.sql
				.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.source_context.join(", ")} FROM source_context WHERE source_id = ?`,
					sourceId,
				)
				.toArray();
			dataset.source_context = dataset.source_context
				.filter((row) => textValue(row.source_id) !== sourceId)
				.concat(contexts);
			const health = this.sql
				.exec<SqlRow>(
					`SELECT ${TABLE_COLUMNS.source_health.join(", ")} FROM source_health WHERE source_id = ?`,
					sourceId,
				)
				.toArray();
			dataset.source_health = dataset.source_health
				.filter((row) => textValue(row.source_id) !== sourceId)
				.concat(health);
		}
		for (const table of [
			"courses",
			"sources",
			"source_context",
			"source_health",
			"work_items",
			"work_evidence",
			"reconciliation",
		] as const) {
			const key = TABLE_KEYS[table];
			dataset[table].sort((left, right) =>
				textValue(left[key]).localeCompare(textValue(right[key])),
			);
		}
		const resolvedDueWorkIds = new Set(
			dataset.reconciliation
				.filter(
					(row) =>
						textValue(row.issue_type) === "CONFLICTING_DUE_DATE" &&
						textValue(row.status) === "RESOLVED",
				)
				.map((row) => textValue(row.work_id))
				.filter(Boolean),
		);
		const activeDueDatesByWork = new Map<string, Set<string>>();
		for (const row of dataset.work_evidence) {
			const workId = textValue(row.work_id);
			const dueDate = optionalTimestamp(row.observed_due_at)?.slice(0, 10) ?? "";
			if (!workId || !dueDate || Number(row.active) !== 1) continue;
			const dates = activeDueDatesByWork.get(workId) ?? new Set<string>();
			dates.add(dueDate);
			activeDueDatesByWork.set(workId, dates);
		}
		dataset.reconciliation = dataset.reconciliation.filter((row) => {
			const workId = textValue(row.work_id);
			if (
				!textValue(row.issue_id).startsWith("issue:collector:") ||
				textValue(row.issue_type) !== "CONFLICTING_DUE_DATE" ||
				textValue(row.status) === "RESOLVED"
			)
				return true;
			return (
				!resolvedDueWorkIds.has(workId) && (activeDueDatesByWork.get(workId)?.size ?? 0) > 1
			);
		});
	}

	unresolvedReconciliation() {
		return this.sql
			.exec<SqlRow>(
				`SELECT issue_id, course_id, work_id, source_id, source_item_id, issue_type, severity, status
				 FROM reconciliation WHERE status <> 'RESOLVED' ORDER BY created_at, issue_id LIMIT 100`,
			)
			.toArray();
	}

	importFidelityRepairPlan(): ImportFidelityRepairPlan {
		const works = this.sql
			.exec<SqlRow>(
				`SELECT work_id, course_id, title, due_at, canonical_status
				 FROM work_items WHERE canonical_status <> 'ARCHIVED' ORDER BY work_id`,
			)
			.toArray();
		const evidences = this.sql
			.exec<SqlRow>(
				`SELECT evidence_id, work_id, source_item_id, observed_title, source_text, active
				 FROM work_evidence ORDER BY evidence_id`,
			)
			.toArray();
		const manuals = this.sql
			.exec<SqlRow>("SELECT work_id FROM manual_state ORDER BY work_id")
			.toArray();
		const issues = this.sql
			.exec<SqlRow>("SELECT issue_id, work_id, status FROM reconciliation ORDER BY issue_id")
			.toArray();
		const groups = new Map<string, SqlRow[]>();
		for (const work of works) {
			const normalizedTitle = mechanicalWorkTitleKey(work.title);
			if (!normalizedTitle) continue;
			const key = `${textValue(work.course_id)}\u001f${normalizedTitle}\u001f${textValue(
				work.due_at,
			).slice(0, 10)}`;
			groups.set(key, [...(groups.get(key) ?? []), work]);
		}
		const blockers: ImportFidelityRepairPlan["blockers"] = [];
		const duplicateGroups = [...groups.values()]
			.filter((group) => group.length > 1)
			.map((group) => {
				const workIds = group.map((work) => textValue(work.work_id)).sort();
				const targets = workIds.filter((workId) => !workId.startsWith("work:collector:"));
				const redundant = workIds.filter((workId) => workId.startsWith("work:collector:"));
				if (targets.length !== 1 || redundant.length !== 1)
					blockers.push({ code: "DUPLICATE_GROUP_SHAPE_UNSUPPORTED", work_ids: workIds });
				const targetWorkId = targets[0] ?? "";
				const manualStateWorkIds = manuals
					.map((row) => textValue(row.work_id))
					.filter((workId) => workIds.includes(workId));
				if (manualStateWorkIds.includes(targetWorkId) && manualStateWorkIds.length > 1)
					blockers.push({ code: "MANUAL_STATE_CONFLICT", work_ids: workIds });
				const first = group[0];
				return {
					course_id: textValue(first.course_id),
					normalized_title: mechanicalWorkTitleKey(first.title),
					due_date: textValue(first.due_at).slice(0, 10),
					target_work_id: targetWorkId,
					redundant_work_ids: redundant,
					evidence_ids: evidences
						.filter((row) => workIds.includes(textValue(row.work_id)))
						.map((row) => textValue(row.evidence_id)),
					manual_state_work_ids: manualStateWorkIds,
					reconciliation_issue_ids: issues
						.filter((row) => workIds.includes(textValue(row.work_id)))
						.map((row) => textValue(row.issue_id)),
				};
			})
			.sort((left, right) =>
				`${left.course_id}|${left.normalized_title}|${left.due_date}`.localeCompare(
					`${right.course_id}|${right.normalized_title}|${right.due_date}`,
				),
			);
		const syntheticEvidence = evidences.filter(
			(row) => Number(row.active) === 1 && explicitlySyntheticEvidence(row),
		);
		const syntheticEvidenceIds = syntheticEvidence
			.map((row) => textValue(row.evidence_id))
			.sort();
		const syntheticWorkIds = [
			...new Set(syntheticEvidence.map((row) => textValue(row.work_id)).filter(Boolean)),
		].sort();
		for (const workId of syntheticWorkIds) {
			const hasLegitimateActiveEvidence = evidences.some(
				(row) =>
					textValue(row.work_id) === workId &&
					Number(row.active) === 1 &&
					!syntheticEvidenceIds.includes(textValue(row.evidence_id)),
			);
			if (hasLegitimateActiveEvidence)
				blockers.push({
					code: "SYNTHETIC_WORK_HAS_LEGITIMATE_EVIDENCE",
					work_ids: [workId],
				});
			if (manuals.some((row) => textValue(row.work_id) === workId))
				blockers.push({ code: "SYNTHETIC_WORK_HAS_MANUAL_STATE", work_ids: [workId] });
			if (
				issues.some(
					(row) =>
						textValue(row.work_id) === workId && textValue(row.status) !== "RESOLVED",
				)
			)
				blockers.push({
					code: "SYNTHETIC_WORK_HAS_UNRESOLVED_RECONCILIATION",
					work_ids: [workId],
				});
		}
		return {
			version: 1,
			duplicate_groups: duplicateGroups,
			synthetic_evidence_ids: syntheticEvidenceIds,
			synthetic_work_ids: syntheticWorkIds,
			blockers,
		};
	}

	// Bounded compare-and-swap restoration of collector metadata from an operator backup.
	// Full-row preconditions protect concurrent changes; IDs, dates, authority and manual state
	// cannot be supplied as replacements. This shares the existing authenticated repair route.
	restoreBlackboardMetadata(
		rows: Array<{ expected: JsonRecord; restore: JsonRecord }>,
	): Record<string, unknown> {
		if (!Array.isArray(rows) || rows.length < 1 || rows.length > 100)
			throw new Error("INVALID_METADATA_REPAIR_SIZE");
		return this.budgeted(
			"operator_blackboard_metadata_restore",
			"RECOVERY",
			rows.length + 5,
			() =>
				this.storage.transactionSync(() => {
					const ids = new Set<string>();
					let changed = 0;
					for (const row of rows) {
						const expected = row?.expected;
						const restore = row?.restore;
						if (
							!expected ||
							!restore ||
							Object.keys(restore).sort().join(",") !==
								"due_mode,title,updated_at,work_type" ||
							Object.values(restore).some(
								(value) => typeof value !== "string" || value.length > 1000,
							)
						)
							throw new Error("INVALID_METADATA_REPAIR_FIELDS");
						const id = textValue(expected.work_id);
						if (!id || ids.has(id)) throw new Error("INVALID_METADATA_REPAIR_ID");
						ids.add(id);
						const current = this.sql
							.exec<SqlRow>("SELECT * FROM work_items WHERE work_id = ?", id)
							.toArray()[0];
						const source = this.sql
							.exec<SqlRow>(
								"SELECT source_type FROM sources WHERE source_id = ?",
								textValue(current?.primary_source_id),
							)
							.toArray()[0];
						if (!current || source?.source_type !== "BLACKBOARD_ICS")
							throw new Error("INVALID_METADATA_REPAIR_SOURCE");
						if (stableJson(current) === stableJson({ ...expected, ...restore }))
							continue;
						if (stableJson(current) !== stableJson(expected))
							throw new Error("METADATA_REPAIR_PRECONDITION_CHANGED");
						this.sql.exec(
							"UPDATE work_items SET title = ?, work_type = ?, due_mode = ?, updated_at = ? WHERE work_id = ?",
							textValue(restore.title),
							textValue(restore.work_type),
							textValue(restore.due_mode),
							textValue(restore.updated_at),
							id,
						);
						changed++;
					}
					return { ok: true, restored_work_items: changed };
				}),
			"bounded_canonical_repair",
		);
	}

	applyImportFidelityRepair(
		expectedPlan: ImportFidelityRepairPlan,
		now = new Date().toISOString(),
	): Record<string, unknown> {
		const currentPlan = this.importFidelityRepairPlan();
		if (stableJson(currentPlan) !== stableJson(expectedPlan))
			throw new Error("IMPORT_FIDELITY_REPAIR_PLAN_CHANGED");
		if (currentPlan.blockers.length) throw new Error("IMPORT_FIDELITY_REPAIR_BLOCKED");
		if (this.writeBudget && !this.writeBudget.inMutationScope) {
			const estimatedRows = Math.min(
				5_000,
				25 +
					currentPlan.duplicate_groups.reduce(
						(total, group) =>
							total +
							group.evidence_ids.length +
							group.reconciliation_issue_ids.length +
							5,
						0,
					) +
					currentPlan.synthetic_evidence_ids.length * 4,
			);
			return this.budgeted(
				"operator_import_fidelity_repair",
				"RECOVERY",
				estimatedRows,
				() => this.applyImportFidelityRepair(expectedPlan, now),
				"bounded_canonical_repair",
			);
		}
		if (!currentPlan.duplicate_groups.length && !currentPlan.synthetic_evidence_ids.length)
			return {
				ok: true,
				changed: false,
				merged_duplicate_groups: 0,
				quarantined_synthetic_evidence: 0,
				integrity: this.currentIntegrity(new Date(now)),
			};
		const result = this.storage.transactionSync(() => {
			for (const group of currentPlan.duplicate_groups) {
				const targetWorkId = group.target_work_id;
				for (const redundantWorkId of group.redundant_work_ids) {
					const redundantManual = one(
						this.sql.exec<SqlRow>(
							"SELECT work_id FROM manual_state WHERE work_id = ?",
							redundantWorkId,
						),
					);
					if (redundantManual)
						this.sql.exec(
							"UPDATE manual_state SET work_id = ?, updated_at = ? WHERE work_id = ?",
							targetWorkId,
							now,
							redundantWorkId,
						);
					this.sql.exec(
						"UPDATE work_evidence SET work_id = ? WHERE work_id = ?",
						targetWorkId,
						redundantWorkId,
					);
					this.sql.exec(
						"UPDATE reconciliation SET work_id = ?, updated_at = ? WHERE work_id = ?",
						targetWorkId,
						now,
						redundantWorkId,
					);
					const marker = `Bounded import-fidelity repair merged into ${targetWorkId} at ${now}`;
					this.sql.exec(
						`UPDATE work_items SET canonical_status = 'ARCHIVED', updated_at = ?,
						 notes = CASE WHEN notes = '' THEN ? ELSE notes || '\n' || ? END WHERE work_id = ?`,
						now,
						marker,
						marker,
						redundantWorkId,
					);
					this.putReconciliation({
						issue_id: deterministicId("issue:import-fidelity-merge", redundantWorkId),
						course_id: group.course_id,
						work_id: targetWorkId,
						issue_type: "CANONICAL_ALIAS_MERGED",
						severity: "INFO",
						details: stableJson({
							redundant_work_id: redundantWorkId,
							target_work_id: targetWorkId,
						}),
						status: "RESOLVED",
						created_at: now,
						updated_at: now,
						resolved_at: now,
					});
				}
			}
			for (const evidenceId of currentPlan.synthetic_evidence_ids)
				this.sql.exec(
					"UPDATE work_evidence SET active = 0, observed_at = ? WHERE evidence_id = ?",
					now,
					evidenceId,
				);
			for (const workId of currentPlan.synthetic_work_ids) {
				const marker = `Bounded import-fidelity repair quarantined synthetic certification work at ${now}`;
				this.sql.exec(
					`UPDATE work_items SET canonical_status = 'ARCHIVED', updated_at = ?,
					 notes = CASE WHEN notes = '' THEN ? ELSE notes || '\n' || ? END WHERE work_id = ?`,
					now,
					marker,
					marker,
					workId,
				);
			}
			const summary = {
				merged_duplicate_groups: currentPlan.duplicate_groups.length,
				archived_redundant_work: currentPlan.duplicate_groups.reduce(
					(total, group) => total + group.redundant_work_ids.length,
					0,
				),
				quarantined_synthetic_evidence: currentPlan.synthetic_evidence_ids.length,
				archived_synthetic_work: currentPlan.synthetic_work_ids.length,
			};
			this.putSystemState("repair:import_fidelity:last_result", stableJson(summary), now);
			this.putSystemState("repair:import_fidelity:last_completed_at", now, now);
			return summary;
		});
		return {
			ok: true,
			changed: true,
			...result,
			integrity: this.currentIntegrity(new Date(now)),
		};
	}

	currentIntegrity(now = new Date()) {
		const context = this.phase4Context(
			now.toISOString().slice(0, 10),
			now.toISOString().slice(0, 10),
			now.toISOString().slice(0, 10),
			now,
		).context;
		const importedIntegrity = (context.college as JsonRecord).integrity as JsonRecord;
		const manualTasks = this.manualTaskIntegrity();
		const sourceHistory = this.sourceHistoryIntegrity();
		const sourceStructure = this.sourceStructureIntegrity();
		const inbox = this.inboxIntegrity();
		return {
			...importedIntegrity,
			ok:
				importedIntegrity.ok === true &&
				manualTasks.ok &&
				sourceHistory.ok &&
				sourceStructure.ok &&
				inbox.ok,
			manual_tasks: manualTasks,
			source_history: sourceHistory,
			source_structure: sourceStructure,
			inbox,
		};
	}

	private inboxIntegrity() {
		const available = Boolean(
			one(
				this.sql.exec<{ name: string }>(
					"SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'inbox_entries'",
				),
			),
		);
		if (!available) return { ok: true, available: false, malformed_entries: [] };
		const invalidState = this.sql
			.exec<SqlRow>(
				`SELECT id, status FROM inbox_entries
				 WHERE status NOT IN ('NEW', 'APPLIED', 'DISMISSED')
				    OR (status = 'NEW' AND processed_at IS NOT NULL)
				    OR (status IN ('APPLIED', 'DISMISSED') AND processed_at IS NULL)
				 ORDER BY id LIMIT 100`,
			)
			.toArray();
		const invalidTimestamps = this.sql
			.exec<SqlRow>(
				"SELECT id, status, created_at, captured_at, processed_at FROM inbox_entries ORDER BY id LIMIT 1000",
			)
			.toArray()
			.filter(
				(row) =>
					!Number.isFinite(Date.parse(textValue(row.created_at))) ||
					(row.captured_at !== null &&
						!Number.isFinite(Date.parse(textValue(row.captured_at)))) ||
					(row.processed_at !== null &&
						!Number.isFinite(Date.parse(textValue(row.processed_at)))),
			);
		return {
			ok: invalidState.length === 0 && invalidTimestamps.length === 0,
			available: true,
			malformed_entries: [...invalidState, ...invalidTimestamps]
				.slice(0, 100)
				.map((row) => ({ id: textValue(row.id), status: textValue(row.status) })),
		};
	}

	private sourceStructureIntegrity() {
		const invalid = (table: "source_context" | "source_context_history", id: string) =>
			this.sql
				.exec<SqlRow>(
					`SELECT ${id}, source_ref, structure_json FROM ${table} ORDER BY ${id}`,
				)
				.toArray()
				.filter((row) => !parseSourceStructureJson(row.structure_json).valid)
				.slice(0, 100)
				.map((row) => ({
					[id]: textValue(row[id]),
					source_ref: textValue(row.source_ref),
				}));
		const invalidCurrent = invalid("source_context", "source_context_id");
		const invalidHistory = invalid("source_context_history", "history_id");
		const invalidDocument = (
			table: "source_document_context" | "source_document_context_history",
			id: string,
		) =>
			this.sql
				.exec<SqlRow>(
					`SELECT ${id}, source_id, structure_json FROM ${table} ORDER BY ${id}`,
				)
				.toArray()
				.filter((row) => !parseSourceDocumentStructureJson(row.structure_json).valid)
				.slice(0, 100)
				.map((row) => ({
					[id]: textValue(row[id]),
					source_id: textValue(row.source_id),
				}));
		const invalidDocumentCurrent = invalidDocument(
			"source_document_context",
			"source_document_context_id",
		);
		const invalidDocumentHistory = invalidDocument(
			"source_document_context_history",
			"history_id",
		);
		return {
			ok:
				invalidCurrent.length === 0 &&
				invalidHistory.length === 0 &&
				invalidDocumentCurrent.length === 0 &&
				invalidDocumentHistory.length === 0,
			invalid_current: invalidCurrent,
			invalid_history: invalidHistory,
			invalid_document_current: invalidDocumentCurrent,
			invalid_document_history: invalidDocumentHistory,
		};
	}

	private sourceHistoryIntegrity() {
		const orphanedSources = this.sql
			.exec<SqlRow>(
				`SELECT history.history_id, history.source_id FROM source_context_history history
				 LEFT JOIN sources source ON source.source_id = history.source_id
				 WHERE history.source_id IS NOT NULL AND source.source_id IS NULL
				 ORDER BY history.history_id LIMIT 100`,
			)
			.toArray();
		const orphanedCourses = this.sql
			.exec<SqlRow>(
				`SELECT history.history_id, history.course_id FROM source_context_history history
				 LEFT JOIN courses course ON course.course_id = history.course_id
				 WHERE history.course_id IS NOT NULL AND course.course_id IS NULL
				 ORDER BY history.history_id LIMIT 100`,
			)
			.toArray();
		const invalidCertifications = this.sql
			.exec<SqlRow>(
				`SELECT certification.history_id, certification.source_ref,
				 certification.source_locator, certification.context_date
				 FROM source_context_history_certifications certification
				 LEFT JOIN source_context_history history ON history.history_id = certification.history_id
				 WHERE history.history_id IS NULL OR history.source_ref <> certification.source_ref
				  OR history.source_locator <> certification.source_locator
				  OR history.context_date <> certification.context_date
				 ORDER BY certification.history_id LIMIT 100`,
			)
			.toArray();
		const total = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM source_context_history",
				),
			)?.count ?? 0,
		);
		const certified = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM source_context_history_certifications",
				),
			)?.count ?? 0,
		);
		return {
			ok:
				orphanedSources.length === 0 &&
				orphanedCourses.length === 0 &&
				invalidCertifications.length === 0,
			total,
			migration_certified: certified,
			orphaned_sources: orphanedSources,
			orphaned_courses: orphanedCourses,
			invalid_migration_certifications: invalidCertifications,
		};
	}

	private manualTaskIntegrity() {
		const tasks = this.sql
			.exec<SqlRow>("SELECT * FROM manual_tasks ORDER BY task_id")
			.toArray();
		const validSections = new Set(
			this.sql
				.exec<SqlRow>(
					"SELECT metadata_json FROM courses WHERE active = 1 AND UPPER(lms) = 'SCHOOLOGY'",
				)
				.toArray()
				.map((row) => textValue(jsonRecord(row.metadata_json).section_id).trim())
				.filter(Boolean),
		);
		const orphanCounts = new Map<string, number>();
		const malformedTasks: Array<{ task_id: string; fields: string[] }> = [];
		for (const task of tasks) {
			const status = textValue(task.status);
			const taskScope = textValue(task.task_scope);
			const sectionId = textValue(task.section_id);
			const fields: string[] = [];
			if (taskScope !== "SCHOOL" && taskScope !== "GENERAL") fields.push("task_scope");
			if (taskScope === "SCHOOL") {
				if (task.section_id === null || !sectionId) fields.push("section_id");
				else if (status !== "DELETED" && !validSections.has(sectionId))
					orphanCounts.set(sectionId, (orphanCounts.get(sectionId) ?? 0) + 1);
				if (task.course_name === null || !textValue(task.course_name).trim())
					fields.push("course_name");
			} else if (taskScope === "GENERAL") {
				if (task.section_id !== null) fields.push("section_id");
				if (task.course_name !== null) fields.push("course_name");
			}
			const dueAt = task.due_at === null ? "" : textValue(task.due_at);
			if (dueAt && !Number.isFinite(Date.parse(dueAt))) fields.push("due_at");
			if (!Number.isFinite(Date.parse(textValue(task.created_at)))) fields.push("created_at");
			if (!Number.isFinite(Date.parse(textValue(task.updated_at)))) fields.push("updated_at");
			if (fields.length) malformedTasks.push({ task_id: textValue(task.task_id), fields });
		}
		const orphanedSections = [...orphanCounts]
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([section_id, task_count]) => ({ section_id, task_count }));
		return {
			ok: orphanedSections.length === 0 && malformedTasks.length === 0,
			total: tasks.length,
			active: tasks.filter((task) => textValue(task.status) === "ACTIVE").length,
			done: tasks.filter((task) => textValue(task.status) === "DONE").length,
			deleted: tasks.filter((task) => textValue(task.status) === "DELETED").length,
			orphaned_sections: orphanedSections,
			malformed_tasks: malformedTasks,
		};
	}

	integrityDiagnostics() {
		const courses = this.sql
			.exec<SqlRow>("SELECT course_id, lms, metadata_json FROM courses ORDER BY course_id")
			.toArray();
		const courseIds = new Set(courses.map((row) => textValue(row.course_id)));
		return {
			courses,
			invalid_work_courses: this.sql
				.exec<SqlRow>(
					"SELECT work_id, course_id, primary_source_id FROM work_items ORDER BY work_id",
				)
				.toArray()
				.filter((row) => !courseIds.has(textValue(row.course_id))),
			conflicting_due_claims: this.sql
				.exec<SqlRow>(
					`SELECT e.work_id, w.title, e.source_id, e.source_item_id, e.observed_due_at
					 FROM work_evidence e JOIN work_items w ON w.work_id = e.work_id
					 WHERE e.active = 1 AND e.observed_due_at IS NOT NULL
					 ORDER BY e.work_id, e.observed_due_at`,
				)
				.toArray(),
		};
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
			const expected = [...translated[table]].sort((left, right) =>
				textValue(left[key]).localeCompare(textValue(right[key])),
			);
			const where = table === "system_state" ? " WHERE state_key LIKE 'google:%'" : "";
			const actual = this.sql
				.exec<SqlRow>(`SELECT ${columns.join(", ")} FROM ${table}${where} ORDER BY ${key}`)
				.toArray()
				.sort((left, right) => textValue(left[key]).localeCompare(textValue(right[key])));
			if (stableJson(actual) !== stableJson(expected)) {
				const firstDifference = actual.findIndex(
					(row, index) => stableJson(row) !== stableJson(expected[index] ?? null),
				);
				const actualRow = actual[firstDifference] ?? {};
				const expectedRow = expected[firstDifference] ?? {};
				const differingColumns = columns.filter(
					(column) => stableJson(actualRow[column]) !== stableJson(expectedRow[column]),
				);
				mismatches.push({
					table,
					expected_count: expected.length,
					actual_count: actual.length,
					first_difference: firstDifference,
					key_matches: textValue(actualRow[key]) === textValue(expectedRow[key]),
					differing_columns: differingColumns,
					value_shapes: Object.fromEntries(
						differingColumns.map((column) => [
							column,
							{
								expected:
									expectedRow[column] === null
										? "null"
										: typeof expectedRow[column],
								actual:
									actualRow[column] === null ? "null" : typeof actualRow[column],
							},
						]),
					),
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
		output.manual_tasks = Number(
			one(this.sql.exec<{ count: number }>("SELECT COUNT(*) AS count FROM manual_tasks"))
				?.count ?? 0,
		);
		output.active_manual_tasks = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM manual_tasks WHERE status = 'ACTIVE'",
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

	queryDatabaseReadonly(sqlInput: unknown, maxRowsInput?: unknown) {
		const statement = validateReadonlySql(sqlInput);
		const maxRows = readonlyQueryRowLimit(maxRowsInput);
		const started = performance.now();
		if (!/^\s*EXPLAIN\b/i.test(statement)) {
			const plan = this.sql.exec<SqlRow>(`EXPLAIN ${statement}`).toArray();
			assertReadonlySqlPlan(plan);
		}
		const cursor = this.sql.exec<SqlRow>(statement);
		const columns = [...cursor.columnNames];
		const rows: Record<string, unknown>[] = [];
		let truncated = false;
		for (const row of cursor) {
			if (rows.length >= maxRows) {
				truncated = true;
				break;
			}
			rows.push(
				Object.fromEntries(
					Object.entries(row).map(([column, value]) => [
						column,
						readonlyResultValue(value),
					]),
				),
			);
		}
		if (Number(cursor.rowsWritten) !== 0)
			throw new Error("READONLY_SQL_DATABASE_WRITE_REJECTED");
		return {
			columns,
			rows,
			row_count: rows.length,
			truncated,
			max_rows: maxRows,
			rows_read: Number(cursor.rowsRead),
			timing_ms: performance.now() - started,
		};
	}

	insertCourse(course: CourseRecord): void {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_course_mutation",
				"ESSENTIAL",
				4,
				() => this.insertCourse(course),
				course.course_id,
			);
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
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_source_mutation",
				"ESSENTIAL",
				4,
				() => this.insertSource(source),
				source.source_id,
			);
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
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_source_context_mutation",
				"ESSENTIAL",
				5,
				() => this.insertSourceContext(context),
				context.source_id,
			);
		if (!/^\d{4}-\d{2}-\d{2}$/.test(context.context_date)) {
			throw new Error("context_date must be YYYY-MM-DD");
		}
		this.sql.exec(
			`INSERT INTO source_context
				 (source_context_id, source_ref, source_id, course_id, section_id, course_name, context_date,
				  source_title, source_locator, context_text, structure_json, owner, origin, observed_at,
				  last_success_at, active, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
			serializeSourceStructure(
				context.structure_json === undefined ? {} : JSON.parse(context.structure_json),
			),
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
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_work_item_mutation",
				"ESSENTIAL",
				5,
				() => this.insertWorkItem(item),
				item.primary_source_id,
			);
		this.sql.exec(
			`INSERT INTO work_items
			 (work_id, course_id, title, work_type, requirement, due_mode, due_at, late_until,
			  assessment_date, available_from, available_until, canonical_status, primary_source_id,
			  notes, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			requiredText(item.work_id, "work_id"),
			requiredText(item.course_id, "course_id"),
			requiredText(item.title, "title"),
			item.work_type ?? "",
			item.requirement ?? "",
			item.due_mode ?? "",
			isoTimestamp(item.due_at, "due_at"),
			isoTimestamp(item.late_until, "late_until"),
			item.assessment_date ?? null,
			isoTimestamp(item.available_from, "available_from"),
			isoTimestamp(item.available_until, "available_until"),
			requiredText(item.canonical_status, "canonical_status"),
			item.primary_source_id ?? null,
			item.notes ?? "",
			isoTimestamp(item.created_at, "created_at"),
			isoTimestamp(item.updated_at, "updated_at"),
		);
	}

	insertWorkEvidence(evidence: WorkEvidenceRecord): void {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_work_evidence_mutation",
				"ESSENTIAL",
				5,
				() => this.insertWorkEvidence(evidence),
				evidence.source_id,
			);
		this.sql.exec(
			`INSERT INTO work_evidence
			 (evidence_id, work_id, course_id, source_id, source_item_id, observed_title, observed_due_at,
			  observed_assessment_date, observed_available_from, observed_available_until,
			  source_anchor, source_text, observed_at, active)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			requiredText(evidence.evidence_id, "evidence_id"),
			evidence.work_id ?? null,
			requiredText(evidence.course_id, "course_id"),
			requiredText(evidence.source_id, "source_id"),
			requiredText(evidence.source_item_id, "source_item_id"),
			evidence.observed_title ?? "",
			isoTimestamp(evidence.observed_due_at, "observed_due_at"),
			evidence.observed_assessment_date ?? null,
			isoTimestamp(evidence.observed_available_from, "observed_available_from"),
			isoTimestamp(evidence.observed_available_until, "observed_available_until"),
			evidence.source_anchor ?? "",
			evidence.source_text ?? "",
			isoTimestamp(evidence.observed_at, "observed_at"),
			bool(evidence.active),
		);
	}

	private completionProvenanceRows(): Array<{
		identity_key: string;
		direct_done: number;
		inherited_done: number;
		updated_at: string;
	}> {
		try {
			return this.sql
				.exec<{
					identity_key: string;
					direct_done: number;
					inherited_done: number;
					updated_at: string;
				}>(
					"SELECT identity_key,direct_done,inherited_done,updated_at FROM completion_provenance",
				)
				.toArray();
		} catch (error) {
			if (
				error instanceof Error &&
				/no such table.*completion_provenance/i.test(error.message)
			)
				return [];
			throw error;
		}
	}

	private setCompletionProvenance(
		identityKey: string,
		mode: CompletionProvenanceMode,
		done: boolean,
		updatedAt: string,
	): void {
		const key = canonicalCompletionKey(String(identityKey).trim());
		if (!key) return;
		try {
			const prior = one(
				this.sql.exec<{
					direct_done: number;
					inherited_done: number;
					updated_at: string;
				}>(
					"SELECT direct_done,inherited_done,updated_at FROM completion_provenance WHERE identity_key=?",
					key,
				),
			);
			let directDone = Number(prior?.direct_done ?? 0);
			let inheritedDone = Number(prior?.inherited_done ?? 0);
			if (mode === "DIRECT") {
				directDone = done ? 1 : 0;
				inheritedDone = 0;
			} else if (mode === "INHERITED") {
				inheritedDone = done ? 1 : 0;
			} else {
				inheritedDone = 0;
			}
			if (!prior)
				this.sql.exec(
					"INSERT INTO completion_provenance(identity_key,direct_done,inherited_done,updated_at) VALUES (?,?,?,?)",
					key,
					directDone,
					inheritedDone,
					updatedAt,
				);
			else if (
				Number(prior.direct_done) !== directDone ||
				Number(prior.inherited_done) !== inheritedDone
			)
				this.sql.exec(
					"UPDATE completion_provenance SET direct_done=?,inherited_done=?,updated_at=? WHERE identity_key=?",
					directDone,
					inheritedDone,
					updatedAt,
					key,
				);
		} catch (error) {
			if (
				error instanceof Error &&
				/completion_provenance/.test(error.message) &&
				/no such table/i.test(error.message)
			)
				return;
			throw error;
		}
	}

	private seedCompletionProvenance(updatedAt: string): void {
		try {
			this.sql.exec("DELETE FROM completion_provenance");
		} catch (error) {
			if (
				error instanceof Error &&
				/completion_provenance/.test(error.message) &&
				/no such table/i.test(error.message)
			)
				return;
			throw error;
		}
		for (const row of this.sql
			.exec<SqlRow>("SELECT item_key,done,updated_at FROM legacy_manual_done")
			.toArray())
			if (Number(row.done) === 1)
				this.setCompletionProvenance(
					textValue(row.item_key),
					"DIRECT",
					true,
					textValue(row.updated_at) || updatedAt,
				);
		for (const row of this.sql
			.exec<SqlRow>("SELECT work_id,status,updated_at FROM manual_state")
			.toArray())
			if (textValue(row.status) === "DONE")
				this.setCompletionProvenance(
					`work:${textValue(row.work_id)}`,
					"DIRECT",
					true,
					textValue(row.updated_at) || updatedAt,
				);
	}

	setManualState(
		input: {
			work_id: string;
			status: "DONE" | "NOT_DONE";
			status_set_at: string;
			due_override_at?: string | null;
			requirement_override?: string | null;
			title_override?: string | null;
			manual_note?: string;
			updated_at: string;
			updated_by: string;
		},
		completionProvenance: CompletionProvenanceMode = "DIRECT",
	): void {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_manual_state_mutation",
				"ESSENTIAL",
				4,
				() => this.setManualState(input, completionProvenance),
				input.work_id,
			);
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
		this.setCompletionProvenance(
			`work:${input.work_id}`,
			completionProvenance,
			input.status === "DONE",
			input.updated_at,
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
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_manual_note_mutation",
				"ESSENTIAL",
				4,
				() => this.setManualNote(input),
				input.source_ref,
			);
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
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_reconciliation_mutation",
				"ESSENTIAL",
				5,
				() => this.putReconciliation(input),
				input.source_id,
			);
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
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_source_health_mutation",
				"BACKGROUND",
				5,
				() => this.putSourceHealth(input),
				input.source_id,
			);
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

	setLegacyManualDone(
		input: {
			item_key: string;
			done: boolean;
			marked_at?: string | null;
			note?: string;
			course_name?: string;
			title?: string;
			updated_at: string;
		},
		completionProvenance: CompletionProvenanceMode = "DIRECT",
	): void {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"direct_legacy_done_mutation",
				"ESSENTIAL",
				4,
				() => this.setLegacyManualDone(input, completionProvenance),
				input.item_key,
			);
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
		this.setCompletionProvenance(
			input.item_key,
			completionProvenance,
			input.done,
			input.updated_at,
		);
	}

	captureTodo(
		request: CaptureMutationRequest & { timezone?: string; due_at?: string },
		now = () => new Date().toISOString(),
	): Record<string, unknown> {
		const captureId = boundedText(request.mutation_id, "mutation_id", 160, true);
		if (!/^[A-Za-z0-9_-]{8,160}$/.test(captureId)) throw new Error("mutation_id is invalid");
		if (
			typeof request.raw_text !== "string" ||
			!request.raw_text.trim() ||
			request.raw_text.length > 5000
		)
			throw new Error("raw_text must contain 1–5000 characters");
		const source = boundedText(request.source, "source", 80, true);
		const timezone =
			request.timezone === undefined
				? null
				: boundedText(request.timezone, "timezone", 80, true);
		if (timezone) new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
		const due =
			request.due_at === undefined ? null : exactIsoTimestamp(request.due_at, "due_at");
		const received = now();
		const captured =
			request.captured_at == null
				? null
				: exactIsoTimestamp(request.captured_at, "captured_at");
		const metadata = {
			raw_text: request.raw_text,
			source,
			captured_at: captured,
			timezone,
			due_at: due,
		};
		const sameSource = (prior: unknown) =>
			prior === source ||
			(prior === "chromebook-apps-script" && source === "CHROMEBOOK") ||
			(prior === "apple-watch" && source === "WATCHOS");
		const existing = one(
			this.sql.exec<SqlRow>("SELECT * FROM manual_tasks WHERE capture_id = ?", captureId),
		);
		if (existing) {
			const prior = jsonRecord(existing.capture_json);
			if (
				prior.raw_text !== metadata.raw_text ||
				!sameSource(prior.source) ||
				(prior.captured_at ?? null) !== captured ||
				(!prior.legacy_inbox_id && (prior.timezone ?? null) !== timezone) ||
				(prior.due_at ?? null) !== due
			)
				throw new Error("Idempotency conflict: capture ID reused with different content");
			return {
				task: this.manualTaskResult(existing),
				mutation_id: captureId,
				changed: false,
				replay: true,
				entity_version: this.entityVersion(`manual_task:${existing.task_id}`, null),
			};
		}
		// An old already-processed receipt must never create another task after rollout.
		const archived = one(
			this.sql.exec<SqlRow>("SELECT * FROM inbox_entries WHERE capture_id = ?", captureId),
		);
		if (archived) {
			if (
				archived.raw_text !== request.raw_text ||
				!sameSource(archived.source) ||
				(archived.captured_at ?? null) !== captured
			)
				throw new Error(
					"Idempotency conflict: legacy capture ID reused with different content",
				);
			return {
				mutation_id: captureId,
				replay: true,
				changed: false,
				legacy_processed: true,
				entry: { id: archived.id, created_at: archived.created_at },
			};
		}
		const oldReceipt = one(
			this.sql.exec<SqlRow>(
				"SELECT result_json FROM mutation_receipts WHERE mutation_id = ? AND operation='capture_inbox_entry'",
				captureId,
			),
		);
		if (oldReceipt) {
			const saved = jsonRecord(oldReceipt.result_json),
				entry = saved.entry as JsonRecord | undefined;
			if (
				!entry ||
				entry.raw_text !== request.raw_text ||
				!sameSource(entry.source) ||
				(entry.captured_at ?? null) !== captured
			)
				throw new Error(
					"Idempotency conflict: legacy capture ID reused with different content",
				);
			return { ...saved, replay: true, legacy_processed: true };
		}
		const commit = () =>
			this.commitCanonicalMutation(
				captureId,
				"capture_todo",
				stableJson(metadata),
				received,
				() => {
					const taskId = `capture:${captureId}`;
					this.sql.exec(
						`INSERT INTO manual_tasks(task_id,task_scope,title,status,origin,created_at,updated_at,capture_id,capture_json,due_at)
			 VALUES (?,'GENERAL',?,'ACTIVE','USER',?,?,?,?,?)`,
						taskId,
						request.raw_text.trim().slice(0, 500),
						received,
						received,
						captureId,
						stableJson({ ...metadata, received_at: received }),
						due,
					);
					const task = one(
						this.sql.exec<SqlRow>("SELECT * FROM manual_tasks WHERE task_id=?", taskId),
					)!;
					return {
						changed: true,
						applicationRows: 1,
						entityKey: `manual_task:${taskId}`,
						domain: "manual_tasks",
						recordKey: taskId,
						priorEntityVersion: 0,
						result: { task: this.manualTaskResult(task) },
						outboxInput: {},
					};
				},
				{},
				{
					enqueueGoogleOutbox: false,
					generationStateKey: "manual_tasks:authority_generation",
				},
			);
		// Replay checks above are read-only; reserve only when creating a new capture.
		return this.budgeted("direct_capture", "ESSENTIAL", 32, commit, request.source);
	}

	mutateManual(
		request: SccManualMutationRequest,
		now = () => new Date().toISOString(),
		testHooks: { failAfterCanonicalWrite?: boolean } = {},
	): Record<string, unknown> {
		const mutationId = boundedText(request.mutation_id, "mutation_id", 160, true);
		if (!/^[A-Za-z0-9_-]{8,160}$/.test(mutationId)) throw new Error("mutation_id is invalid");
		const operation = request.operation;
		if (
			!new Set<SccManualMutationOperation>([
				"link_equivalence",
				"mark_done",
				"unmark_done",
				"set_manual_note",
				"set_work_status",
				"set_assessment_classification",
				"claim_assessment_prompt",
				"resolve_blackboard_due_conflict",
			]).has(operation)
		)
			throw new Error("unsupported manual mutation operation");
		if (!request.input || typeof request.input !== "object" || Array.isArray(request.input))
			throw new Error("manual mutation input is invalid");
		const input = request.input;
		const updatedBy = boundedText(request.updated_by || "chatgpt", "updated_by", 120, true);
		const requestHash = stableJson({ operation, input, updated_by: updatedBy });
		// Exact receipt replay is read-only, including write-budget accounting.
		const replay = this.mutationReplay(mutationId, requestHash);
		if (replay) return replay;
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"manual_canonical_mutation",
				"ESSENTIAL",
				256 +
					(["mark_done", "unmark_done", "set_work_status"].includes(request.operation)
						? 120
						: 0) +
					(Array.isArray(request.input?.linked_item_keys)
						? request.input.linked_item_keys.length * 3
						: 0),
				() => this.mutateManual(request, now, testHooks),
				request.operation,
			);
		const committedAt = now();
		return this.commitCanonicalMutation(
			mutationId,
			operation,
			requestHash,
			committedAt,
			() => {
				const aliasesBefore = this.equivalenceAliases();
				const applied = this.applyCompletionMutation(
					operation,
					input,
					updatedBy,
					committedAt,
				);
				this.projectManualCompletion(applied, committedAt);
				this.addEquivalenceReceipt(
					applied.result,
					aliasesBefore,
					input.equivalence_titles as JsonRecord | undefined,
				);
				return {
					...applied,
					outboxInput:
						operation === "mark_done" || operation === "unmark_done"
							? { ...input, item_key: applied.result.item_key }
							: input,
				};
			},
			testHooks,
			{
				enqueueGoogleOutbox:
					![
						"link_equivalence",
						"set_assessment_classification",
						"claim_assessment_prompt",
					].includes(operation) &&
					!(
						operation === "set_manual_note" &&
						input.work_id &&
						!one(
							this.sql.exec(
								"SELECT work_id FROM manual_state WHERE work_id=?",
								String(input.work_id),
							),
						)
					),
			},
		);
	}

	private resolveHighSchoolSection(sectionId: string): {
		section_id: string;
		course_name: string;
	} {
		const matches = this.sql
			.exec<SqlRow>(
				"SELECT course_name, metadata_json FROM courses WHERE active = 1 AND UPPER(lms) = 'SCHOOLOGY' ORDER BY course_id",
			)
			.toArray()
			.filter(
				(row) => textValue(jsonRecord(row.metadata_json).section_id).trim() === sectionId,
			);
		if (matches.length !== 1) throw new Error("Unknown or inactive high-school section_id.");
		return {
			section_id: sectionId,
			course_name: boundedText(matches[0].course_name, "course_name", 240, true),
		};
	}

	private manualTaskResult(row: SqlRow, now = new Date().toISOString()): JsonRecord {
		return {
			task_id: textValue(row.task_id),
			task_scope: textValue(row.task_scope),
			section_id: row.section_id === null ? null : textValue(row.section_id),
			course_name: row.course_name === null ? null : textValue(row.course_name),
			title: textValue(row.title),
			due_at: row.due_at === null ? null : textValue(row.due_at),
			status:
				row.status === "ACTIVE" && row.activate_at && String(row.activate_at) > now
					? "PENDING"
					: textValue(row.status),
			...(row.activate_at ? { activate_at: row.activate_at, stored_status: row.status } : {}),
			note: row.note === null ? null : textValue(row.note),
			origin: textValue(row.origin),
			...(row.capture_json ? { capture: jsonRecord(row.capture_json) } : {}),
			created_at: textValue(row.created_at),
			updated_at: textValue(row.updated_at),
		};
	}

	mutateManualTask(
		request: ManualTaskMutationRequest,
		now = () => new Date().toISOString(),
		testHooks: { failAfterCanonicalWrite?: boolean } = {},
	): Record<string, unknown> {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"manual_task_canonical_mutation",
				"ESSENTIAL",
				32,
				() => this.mutateManualTask(request, now, testHooks),
				request.operation,
			);
		const mutationId = boundedText(request.mutation_id, "mutation_id", 160, true);
		if (!/^[A-Za-z0-9_-]{8,160}$/.test(mutationId)) throw new Error("mutation_id is invalid");
		const operation = request.operation;
		if (
			!new Set<ManualTaskMutationOperation>([
				"create_manual_task",
				"create_todo",
				"update_manual_task",
				"set_manual_task_status",
				"delete_manual_task",
			]).has(operation)
		)
			throw new Error("unsupported manual task mutation operation");
		if (!request.input || typeof request.input !== "object" || Array.isArray(request.input))
			throw new Error("manual task mutation input is invalid");
		const updatedBy = boundedText(request.updated_by || "chatgpt", "updated_by", 120, true);
		const requestHash = stableJson({ operation, input: request.input, updated_by: updatedBy });
		const committedAt = now();
		return this.commitCanonicalMutation(
			mutationId,
			operation,
			requestHash,
			committedAt,
			() => {
				const key = `manual:${request.input.task_id}`;
				const aliases =
					operation === "set_manual_task_status" ? this.equivalenceAliases() : [];
				const root = aliases.find((row) => row.alias_key === key)?.item_key ?? key;
				const members = new Set([
					root,
					...aliases.filter((row) => row.item_key === root).map((row) => row.alias_key),
				]);
				const claims =
					operation === "set_manual_task_status" ? this.completionProvenanceRows() : [];
				const linked = aliases.some((row) => [row.alias_key, row.item_key].includes(key));
				const hasClaim = claims.some((row) => row.identity_key === key);
				if (
					operation === "set_manual_task_status" &&
					request.input.status !== "DONE" &&
					claims.some(
						(row) =>
							(row.identity_key === key && Number(row.inherited_done) === 1) ||
							(row.identity_key !== key &&
								members.has(row.identity_key) &&
								Number(row.direct_done) === 1),
					)
				)
					throw new Error(
						"TASK_COMPLETED_THROUGH_EQUIVALENCE: correct/unlink the equivalence before reopening this task",
					);
				const applied = this.applyManualTaskMutation(operation, request.input, committedAt);
				if (operation === "set_manual_task_status" && (linked || hasClaim)) {
					const completion = this.applyCompletionMutation(
						request.input.status === "DONE" ? "mark_done" : "unmark_done",
						{ item_key: key },
						updatedBy,
						committedAt,
					);
					this.projectManualCompletion(completion, committedAt);
					applied.changed ||= completion.changed;
					applied.applicationRows += completion.applicationRows;
					applied.result.completion = completion.result;
				}
				return { ...applied, outboxInput: {} };
			},
			testHooks,
			{
				enqueueGoogleOutbox: false,
				generationStateKey: "manual_tasks:authority_generation",
			},
		);
	}

	private commitCanonicalMutation(
		mutationId: string,
		operation: string,
		requestHash: string,
		committedAt: string,
		apply: () => CanonicalMutationApplied,
		testHooks: { failAfterCanonicalWrite?: boolean } = {},
		options: {
			enqueueGoogleOutbox?: boolean;
			generationStateKey?: string;
		} = {},
	): Record<string, unknown> {
		return this.storage.transactionSync(() => {
			const enqueueGoogleOutbox = options.enqueueGoogleOutbox !== false;
			const generationStateKey = options.generationStateKey || "phase6:authority_generation";
			const authorityWasEnabled =
				enqueueGoogleOutbox &&
				this.systemStateValue("phase6:write_authority_enabled") === "true";
			const replay = this.mutationReplay(mutationId, requestHash);
			if (replay) return replay;

			const applied = apply();
			if (applied.changed && enqueueGoogleOutbox) {
				const pendingOutbox = Number(
					one(
						this.sql.exec<{ count: number }>(
							"SELECT COUNT(*) AS count FROM google_mirror_outbox",
						),
					)?.count ?? 0,
				);
				if (pendingOutbox >= 1000) throw new Error("GOOGLE_MIRROR_BACKPRESSURE");
			}
			if (testHooks.failAfterCanonicalWrite)
				throw new Error("INJECTED_FAILURE_AFTER_CANONICAL_WRITE");
			if (enqueueGoogleOutbox && !authorityWasEnabled)
				this.putSystemState("phase6:write_authority_enabled", "true", committedAt);
			const retentionCutoff = new Date(
				Date.parse(committedAt) - 30 * 86_400_000,
			).toISOString();
			const expiredReceiptIds = this.sql
				.exec<{ mutation_id: string }>(
					`SELECT mutation_id FROM mutation_receipts WHERE committed_at < ?
					 AND mutation_id NOT IN (SELECT mutation_id FROM google_mirror_outbox)
					 ORDER BY committed_at LIMIT 25`,
					retentionCutoff,
				)
				.toArray()
				.map((row) => row.mutation_id);
			for (const expiredMutationId of expiredReceiptIds)
				this.sql.exec(
					"DELETE FROM mutation_receipts WHERE mutation_id = ?",
					expiredMutationId,
				);
			const priorGeneration = Number(this.systemStateValue(generationStateKey) || 0);
			const generation = applied.changed ? priorGeneration + 1 : priorGeneration;
			const entityVersion = applied.changed
				? applied.priorEntityVersion + 1
				: applied.priorEntityVersion;
			const result = {
				...applied.result,
				authority: "SQLITE",
				changed: applied.changed,
				mutation_id: mutationId,
				generation,
				entity_version: entityVersion,
				replay: false,
				writes: {
					application_rows: applied.applicationRows,
					metadata_rows:
						(applied.changed ? (enqueueGoogleOutbox ? 4 : 3) : 1) +
						Number(enqueueGoogleOutbox && !authorityWasEnabled) +
						expiredReceiptIds.length,
					estimated_rows:
						applied.applicationRows +
						(applied.changed ? (enqueueGoogleOutbox ? 4 : 3) : 1) +
						Number(enqueueGoogleOutbox && !authorityWasEnabled) +
						expiredReceiptIds.length,
					receipt_cleanup_rows: expiredReceiptIds.length,
				},
			};

			if (applied.changed) {
				this.sql.exec(
					`INSERT INTO manual_entity_versions
					 (entity_key, domain, record_key, entity_version, generation, updated_at)
					 VALUES (?, ?, ?, ?, ?, ?)
					 ON CONFLICT(entity_key) DO UPDATE SET domain = excluded.domain,
					 record_key = excluded.record_key, entity_version = excluded.entity_version,
					 generation = excluded.generation, updated_at = excluded.updated_at`,
					applied.entityKey,
					applied.domain,
					applied.recordKey,
					entityVersion,
					generation,
					committedAt,
				);
				this.putSystemState(generationStateKey, String(generation), committedAt);
			}

			this.sql.exec(
				`INSERT INTO mutation_receipts
				 (mutation_id, request_hash, operation, result_json, committed_at, generation)
				 VALUES (?, ?, ?, ?, ?, ?)`,
				mutationId,
				requestHash,
				operation,
				stableJson(result),
				committedAt,
				generation,
			);
			if (applied.changed && enqueueGoogleOutbox) {
				this.sql.exec(
					`INSERT INTO google_mirror_outbox
					 (generation, mutation_id, operation, entity_key, payload_json, status, attempts,
					  next_attempt_at, last_error, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?, 'PENDING', 0, ?, '', ?, ?)`,
					generation,
					mutationId,
					operation,
					applied.entityKey,
					stableJson({
						mutation_id: mutationId,
						generation,
						entity_key: applied.entityKey,
						operation,
						input: applied.outboxInput,
					}),
					committedAt,
					committedAt,
					committedAt,
				);
			}

			return result;
		});
	}

	async mutateCoursePlan(
		request: SccCoursePlanMutationRequest,
		now = () => new Date().toISOString(),
		testHooks: { failAfterCanonicalWrite?: boolean; failAfterApplicationWrites?: number } = {},
	): Promise<Record<string, unknown>> {
		const mutationId = boundedText(request.mutation_id, "mutation_id", 160, true);
		if (!/^[A-Za-z0-9_-]{8,160}$/.test(mutationId)) throw new Error("mutation_id is invalid");
		const updatedBy = boundedText(request.updated_by || "chatgpt", "updated_by", 120, true);
		const committedAt = now();
		const requestHash = stableJson({
			operation: "import_course_plan",
			proposal: request.proposal,
			preview_token: request.preview_token,
			expected_version: request.expected_version ?? null,
			updated_by: updatedBy,
		});
		const replay = this.mutationReplay(mutationId, requestHash);
		if (replay) return replay;
		const importer = new CoursePlanImporter(this.storage, this.writeBudget);
		const plan = await importer.prepareCommit(
			request.proposal,
			request.preview_token,
			committedAt,
		);
		const entityKey = `course_plan:${plan.preview.course_id}:${plan.preview.source_id}`;
		return this.budgeted(
			"course_plan_canonical_commit",
			"ESSENTIAL",
			Math.min(250_000, 96 + plan.workRows.length * 12),
			() =>
				this.commitCanonicalMutation(
					mutationId,
					"import_course_plan",
					requestHash,
					committedAt,
					() => {
						const priorEntityVersion = this.entityVersion(
							entityKey,
							optionalVersion(request.expected_version),
						);
						const committed = importer.applyPreparedCommit(
							plan,
							committedAt,
							testHooks.failAfterApplicationWrites,
						);
						const applicationRows = committed.changes.application_rows_written;
						return {
							changed: applicationRows > 0,
							applicationRows,
							entityKey,
							domain: "course_plan",
							recordKey: plan.preview.source_id,
							priorEntityVersion,
							result: committed,
							outboxInput: {
								course_id: plan.preview.course_id,
								source_id: plan.preview.source_id,
							},
						};
					},
					{ failAfterCanonicalWrite: testHooks.failAfterCanonicalWrite },
				),
			plan.preview.source_id,
		);
	}

	private mutationReplay(
		mutationId: string,
		requestHash: string,
	): Record<string, unknown> | null {
		const prior = one(
			this.sql.exec<{ request_hash: string; result_json: string }>(
				"SELECT request_hash, result_json FROM mutation_receipts WHERE mutation_id = ?",
				mutationId,
			),
		);
		if (!prior) return null;
		if (prior.request_hash !== requestHash) throw new Error("IDEMPOTENCY_CONFLICT");
		const receipt = JSON.parse(prior.result_json);
		return {
			...receipt,
			changed: false,
			...(Array.isArray(receipt.new_equivalence_links)
				? {
						new_equivalence_links: [],
						disclosure_required: false,
						disclosure_instruction: null,
						...(receipt.already_existed !== undefined ? { already_existed: true } : {}),
					}
				: {}),
			replay: true,
			writes: { application_rows: 0, metadata_rows: 0, estimated_rows: 0 },
		};
	}

	private completionIdentities() {
		// Rare completion writes consult exact provider links already in SQLite. No provider call.
		const events = this.sql
			.exec<SqlRow>(
				`SELECT json_extract(item.value, '$.content') AS content
			 FROM collector_state, json_each(collector_state.result_json, '$.items') AS item
			 WHERE collector_state.provider = 'SCHOOLOGY'
			 AND json_extract(item.value, '$.kind') = 'SCHOOLOGY_EVENT'
			 AND json_extract(item.value, '$.content.type') = 'assignment'`,
			)
			.toArray()
			.map((row) => jsonRecord(row.content));
		const retained = this.sql
			.exec<SqlRow>(
				`SELECT e.source_item_id, e.source_text, c.metadata_json FROM work_evidence e JOIN courses c ON c.course_id=e.course_id WHERE e.source_item_id LIKE 'schoology:event:%'`,
			)
			.toArray()
			.map((row) => {
				const parsed = jsonRecord(row.source_text);
				return {
					...(parsed.provider_facts
						? jsonRecord(JSON.stringify(parsed.provider_facts))
						: parsed),
					section_id: jsonRecord(row.metadata_json).section_id,
					event_id: String(row.source_item_id).slice("schoology:event:".length),
				};
			});
		return schoologyCompletionIdentities([...retained, ...events]);
	}

	private equivalenceAliases() {
		return this.sql
			.exec<{ alias_key: string; item_key: string }>(
				"SELECT alias_key,item_key FROM completion_aliases ORDER BY alias_key",
			)
			.toArray();
	}

	private equivalenceMember(key: string) {
		const claims = this.completionProvenanceRows().filter(
			(row) =>
				this.completionIdentities().canonical(row.identity_key) ===
				this.completionIdentities().canonical(key),
		);
		const direct = claims.some((row) => Number(row.direct_done) === 1);
		const inherited = claims.some((row) => Number(row.inherited_done) === 1);
		const row = key.startsWith("work:")
			? one(
					this.sql.exec<SqlRow>(
						"SELECT title FROM work_items WHERE work_id=?",
						key.slice(5),
					),
				)
			: key.startsWith("manual:")
				? one(
						this.sql.exec<SqlRow>(
							"SELECT title FROM manual_tasks WHERE task_id=?",
							key.slice(7),
						),
					)
				: (one(
						this.sql.exec<SqlRow>(
							"SELECT title FROM legacy_manual_done WHERE item_key=?",
							key,
						),
					) ??
					one(
						this.sql.exec<SqlRow>(
							"SELECT observed_title AS title FROM work_evidence WHERE source_item_id=? LIMIT 1",
							key,
						),
					));
		return {
			identity_key: key,
			title: textValue(row?.title) || key,
			source_type: key.startsWith("manual:")
				? "MANUAL_TASK"
				: key.startsWith("work:")
					? "CANONICAL_WORK"
					: key.startsWith("source:")
						? "TEACHER_SOURCE"
						: "PROVIDER_ITEM",
			direct_done: direct,
			inherited_done: inherited,
			completion_effect: direct
				? "DIRECT_DONE"
				: inherited
					? "INHERITED_DONE"
					: "LINKED_ONLY",
		};
	}

	private addEquivalenceReceipt(
		result: JsonRecord,
		before: ReturnType<SccRepository["equivalenceAliases"]>,
		titles?: JsonRecord,
	) {
		const member = (key: string) => ({
			...this.equivalenceMember(key),
			...(typeof titles?.[key] === "string" ? { title: titles[key] } : {}),
		});
		const after = this.equivalenceAliases();
		const root = (key: string, aliases: typeof before) =>
			aliases.find((row) => row.alias_key === key)?.item_key ?? key;
		const added = after.filter(
			(row) => root(row.alias_key, before) !== root(row.item_key, before),
		);
		result.new_equivalence_links = added.map((row) => ({
			from: member(row.item_key),
			to: member(row.alias_key),
			newly_created: true,
		}));
		result.disclosure_required = added.length > 0;
		result.disclosure_instruction = added.length
			? "MUST immediately disclose each newly linked representation to the user."
			: null;
		const keys = result.equivalence_item_keys ?? result.cleared_equivalence_item_keys;
		const affected = Array.isArray(result.cleared_equivalence_item_keys)
			? result.cleared_equivalence_item_keys
			: keys;
		result.equivalence_members = Array.isArray(affected)
			? affected.map((key) => member(String(key)))
			: [];
	}

	// Project completion onto manual tasks without altering capture text, association,
	// IDs, activation, or capture metadata. Deleted tasks are never resurrected.
	private projectManualCompletion(
		applied: ReturnType<SccRepository["applyManualMutation"]>,
		now: string,
	) {
		const keys = applied.result.cleared_equivalence_item_keys ??
			applied.result.equivalence_item_keys ?? [
				applied.result.requested_item_key ?? applied.result.item_key,
			];
		for (const key of Array.isArray(keys) ? keys : []) {
			if (typeof key !== "string" || !key.startsWith("manual:")) continue;
			const member = this.equivalenceMember(key);
			const status = member.direct_done || member.inherited_done ? "DONE" : "ACTIVE";
			const taskId = key.slice(7);
			const changed = this.sql.exec(
				"UPDATE manual_tasks SET status=?,updated_at=? WHERE task_id=? AND status <> 'DELETED' AND status<>?",
				status,
				now,
				taskId,
				status,
			).rowsWritten;
			if (!changed) continue;
			applied.changed = true;
			applied.applicationRows += changed + 1;
			this.sql.exec(
				`INSERT INTO manual_entity_versions(entity_key,domain,record_key,entity_version,generation,updated_at)
			 VALUES (?,'manual_tasks',?,1,0,?) ON CONFLICT(entity_key) DO UPDATE SET entity_version=entity_version+1,updated_at=excluded.updated_at`,
				`manual_task:${taskId}`,
				taskId,
				now,
			);
		}
	}

	private applyEquivalenceLink(
		input: JsonRecord,
		updatedBy: string,
		now: string,
	): ReturnType<SccRepository["applyManualMutation"]> {
		if (
			!Array.isArray(input.item_keys) ||
			input.item_keys.length < 2 ||
			input.item_keys.length > 20
		)
			throw new Error("item_keys requires 2 to 20 exact identities");
		const identity = this.completionIdentities();
		const requested = [
			...new Set(
				input.item_keys.map((key) =>
					identity.canonical(boundedText(key, "item_key", 240, true)),
				),
			),
		];
		if (requested.length < 2) throw new Error("At least two distinct identities are required");
		const aliases = this.equivalenceAliases();
		const rootOf = (key: string) =>
			aliases.find((row) => identity.canonical(row.alias_key) === key)?.item_key ?? key;
		const roots = new Set(requested.map(rootOf));
		const keys = new Set([
			...requested,
			...roots,
			...aliases.filter((row) => roots.has(row.item_key)).map((row) => row.alias_key),
		]);
		const evidence = this.sql
			.exec<SqlRow>("SELECT work_id,source_item_id FROM work_evidence")
			.toArray();
		let grew = true;
		while (grew) {
			const size = keys.size;
			for (const row of evidence) {
				const provider = identity.canonical(textValue(row.source_item_id));
				const owners = new Set(
					evidence
						.filter(
							(candidate) =>
								identity.canonical(textValue(candidate.source_item_id)) ===
								provider,
						)
						.map((candidate) => candidate.work_id),
				);
				if (owners.size !== 1 || !/^schoology:(assignment|event):/.test(provider)) continue;
				const work = `work:${row.work_id}`;
				if (keys.has(work) || keys.has(provider)) {
					keys.add(work);
					keys.add(provider);
				}
			}
			for (const key of [...keys]) {
				const root = rootOf(key);
				keys.add(root);
				for (const alias of aliases) if (alias.item_key === root) keys.add(alias.alias_key);
			}
			grew = keys.size !== size;
		}
		// Exact provider evidence may identify a canonical work, but shared teacher
		// rows are never expanded into assignments.
		for (const key of [...keys]) {
			if (key.startsWith("work:")) {
				if (
					!one(
						this.sql.exec(
							"SELECT work_id FROM work_items WHERE work_id=?",
							key.slice(5),
						),
					)
				)
					throw new Error("Unknown work_id");
			} else if (key.startsWith("manual:")) {
				const task = one(
					this.sql.exec<SqlRow>(
						"SELECT status FROM manual_tasks WHERE task_id=?",
						key.slice(7),
					),
				);
				if (!task || task.status === "DELETED")
					throw new Error("Unknown or deleted manual task");
				if (
					task.status === "DONE" &&
					!this.completionProvenanceRows().some((row) => row.identity_key === key)
				)
					this.setCompletionProvenance(key, "DIRECT", true, now);
			}
		}
		if (keys.size > 80 || [...keys].filter((key) => key.startsWith("work:")).length > 20)
			throw new Error("Equivalence group exceeds bounded mutation size");
		const root = rootOf(requested[0]);
		const entityKey = `legacy_manual_done:${root}`;
		const priorEntityVersion = this.entityVersion(
			entityKey,
			optionalVersion(input.expected_version),
		);
		let applicationRows = 0;
		for (const key of keys) {
			if (
				!one(this.sql.exec("SELECT item_key FROM legacy_manual_done WHERE item_key=?", key))
			) {
				this.setLegacyManualDone(
					{
						item_key: key,
						done: false,
						title: textValue((input.titles as JsonRecord | undefined)?.[key]),
						marked_at: now,
						updated_at: now,
					},
					"INHERITED",
				);
				applicationRows++;
			}
		}
		for (const key of keys) {
			if (key === root) continue;
			if (aliases.some((row) => row.alias_key === key && row.item_key === root)) continue;
			this.sql.exec(
				"INSERT INTO completion_aliases(alias_key,item_key,created_at) VALUES (?,?,?) ON CONFLICT(alias_key) DO UPDATE SET item_key=excluded.item_key",
				key,
				root,
				now,
			);
			applicationRows++;
		}
		const anyDone = [...keys].some((key) => this.equivalenceMember(key).direct_done);
		for (const key of keys) {
			this.setCompletionProvenance(
				key,
				"INHERITED",
				anyDone && !this.equivalenceMember(key).direct_done,
				now,
			);
			applicationRows += this.sql.exec(
				"UPDATE legacy_manual_done SET done=?,updated_at=? WHERE item_key=? AND done<>?",
				Number(anyDone),
				now,
				key,
				Number(anyDone),
			).rowsWritten;
			if (key.startsWith("work:")) {
				const change = this.applyManualMutation(
					"set_work_status",
					{ work_id: key.slice(5), status: anyDone ? "DONE" : "NOT_DONE" },
					updatedBy,
					now,
					"INHERITED",
				);
				applicationRows += change.applicationRows;
				if (change.changed) {
					this.sql.exec(
						`INSERT INTO manual_entity_versions(entity_key,domain,record_key,entity_version,generation,updated_at)
					 VALUES (?,?,?,?,?,?) ON CONFLICT(entity_key) DO UPDATE SET entity_version=excluded.entity_version,generation=excluded.generation,updated_at=excluded.updated_at`,
						change.entityKey,
						change.domain,
						change.recordKey,
						change.priorEntityVersion + 1,
						Number(this.systemStateValue("phase6:authority_generation") || 0) + 1,
						now,
					);
					applicationRows++;
				}
			}
		}
		return {
			changed: applicationRows > 0,
			applicationRows,
			entityKey,
			domain: "legacy_manual_done",
			recordKey: root,
			priorEntityVersion,
			result: {
				equivalence_group_id: root,
				equivalence_item_keys: [...keys],
				already_existed: roots.size === 1,
			},
		};
	}

	// Equivalence is an explicit identity fact in completion_aliases. Source evidence
	// only maps exact provider IDs to canonical work; titles never participate.
	private applyCompletionMutation(
		operation: SccManualMutationOperation,
		input: JsonRecord,
		updatedBy: string,
		now: string,
	) {
		if (operation === "link_equivalence")
			return this.applyEquivalenceLink(input, updatedBy, now);
		if (!["mark_done", "unmark_done", "set_work_status"].includes(operation))
			return this.applyManualMutation(operation, input, updatedBy, now);
		const identity = this.completionIdentities();
		const evidence = this.sql
			.exec<SqlRow>("SELECT work_id,source_item_id FROM work_evidence")
			.toArray();
		const ownersByKey = new Map<string, Set<string>>();
		for (const row of evidence) {
			if (!row.work_id || !row.source_item_id) continue;
			const key = identity.canonical(textValue(row.source_item_id));
			const owners = ownersByKey.get(key) ?? new Set<string>();
			owners.add(textValue(row.work_id));
			ownersByKey.set(key, owners);
		}
		const isWorkIdentity = (key: string) =>
			ownersByKey.get(key)?.size === 1 || /^schoology:(assignment|event):/.test(key);
		const workKeys = (id: string) => [
			`work:${id}`,
			...evidence
				.filter((row) => row.work_id === id)
				.map((row) => identity.canonical(textValue(row.source_item_id)))
				.filter((key) => Boolean(key) && isWorkIdentity(key)),
		];
		const aliases = this.sql
			.exec<{ alias_key: string; item_key: string }>(
				"SELECT alias_key,item_key FROM completion_aliases",
			)
			.toArray();
		const legacyKeys = this.sql
			.exec<{ item_key: string }>("SELECT item_key FROM legacy_manual_done")
			.toArray();
		const physicalRoot = new Map(
			legacyKeys.map((row) => [identity.canonical(row.item_key), row.item_key]),
		);
		const rootOf = (key: string) =>
			aliases.find((row) => identity.canonical(row.alias_key) === identity.canonical(key))
				?.item_key ??
			physicalRoot.get(identity.canonical(key)) ??
			key;
		const clear = input.clear_equivalence === true;
		if (input.clear_equivalence !== undefined && typeof input.clear_equivalence !== "boolean")
			throw new Error("clear_equivalence must be boolean");
		if (clear && (operation === "mark_done" || input.status === "DONE"))
			throw new Error("clear_equivalence requires NOT_DONE/undo");
		const canonical = operation === "set_work_status";
		const explicitWorks = input.linked_work_ids ?? [];
		const explicitItems = input.linked_item_keys ?? [];
		if (
			!Array.isArray(explicitWorks) ||
			!Array.isArray(explicitItems) ||
			explicitWorks.length + explicitItems.length > 20
		)
			throw new Error("At most 20 explicit equivalences are allowed");
		if (clear && (explicitWorks.length || explicitItems.length))
			throw new Error("Cannot link and clear equivalence together");
		for (const id of explicitWorks) {
			boundedText(id, "linked_work_id", 240, true);
			if (!one(this.sql.exec("SELECT work_id FROM work_items WHERE work_id=?", String(id))))
				throw new Error("Unknown linked_work_id");
		}
		const primaryKeys = canonical
			? workKeys(String(input.work_id))
			: identity.variants(String(input.item_key));
		if (canonical && input.status !== "DONE" && (explicitWorks.length || explicitItems.length))
			throw new Error("New equivalence links require DONE; undo retains existing links");
		const explicitKeys = [
			...explicitItems.map((key) => boundedText(key, "linked_item_key", 240, true)),
			...explicitWorks.flatMap((id) => workKeys(String(id))),
		];
		const existingRoot = [...primaryKeys, ...explicitKeys]
			.map(rootOf)
			.find(
				(key) =>
					aliases.some((row) => row.item_key === key) ||
					one(
						this.sql.exec(
							"SELECT item_key FROM legacy_manual_done WHERE item_key=?",
							key,
						),
					),
			);
		const root = existingRoot ?? primaryKeys[0];
		const linkedAlready = primaryKeys.some((key) =>
			aliases.some(
				(row) =>
					identity.canonical(row.alias_key) === identity.canonical(key) ||
					row.item_key === key,
			),
		);
		const needsGroup = linkedAlready || explicitKeys.length > 0;
		const provenanceBefore = this.completionProvenanceRows();
		const provenanceBeforeClear = clear ? provenanceBefore : [];
		const directBeforeClear = (key: string) =>
			provenanceBeforeClear.some(
				(row) =>
					Number(row.direct_done) === 1 &&
					identity.canonical(textValue(row.identity_key)) === identity.canonical(key),
			);
		const directWorkBeforeClear = (id: string) => workKeys(id).some(directBeforeClear);
		const preserveDirect = clear;
		const initialProvenance: CompletionProvenanceMode = preserveDirect
			? "CLEAR"
			: canonical || !linkedAlready
				? "DIRECT"
				: "INHERITED";

		const applied = this.applyManualMutation(
			preserveDirect && !canonical
				? directBeforeClear(root)
					? "mark_done"
					: "unmark_done"
				: operation,
			canonical
				? {
						...input,
						...(preserveDirect
							? {
									status: directWorkBeforeClear(String(input.work_id))
										? "DONE"
										: "NOT_DONE",
								}
							: {}),
					}
				: {
						...input,
						...(preserveDirect
							? {
									item_key: root,
									title: undefined,
									course_name: undefined,
									note: undefined,
								}
							: {}),
						...(explicitWorks.length ? { linked_item_keys: explicitKeys } : {}),
					},
			updatedBy,
			now,
			initialProvenance,
		);
		let applicationRows = applied.applicationRows;
		let changed = applied.changed;
		const recordSecondary = (change: ReturnType<SccRepository["applyManualMutation"]>) => {
			applicationRows += change.applicationRows;
			changed ||= change.changed;
			if (change.changed && change.entityKey !== applied.entityKey) {
				this.sql.exec(
					`INSERT INTO manual_entity_versions(entity_key,domain,record_key,entity_version,generation,updated_at)
				 VALUES (?,?,?,?,?,?) ON CONFLICT(entity_key) DO UPDATE SET entity_version=excluded.entity_version,generation=excluded.generation,updated_at=excluded.updated_at`,
					change.entityKey,
					change.domain,
					change.recordKey,
					change.priorEntityVersion + 1,
					Number(this.systemStateValue("phase6:authority_generation") || 0) + 1,
					now,
				);
				applicationRows++;
			}
		};
		let groupRoot = canonical ? root : String(applied.result.item_key);
		if (canonical && needsGroup) {
			const primaryWork = one(
				this.sql.exec<SqlRow>(
					"SELECT w.title,c.course_name FROM work_items w JOIN courses c ON c.course_id=w.course_id WHERE w.work_id=?",
					String(input.work_id),
				),
			);
			const keys = [...new Set([...primaryKeys, ...explicitKeys])].filter(
				(key) => key !== groupRoot,
			);
			// Canonical explicit linking can join independently existing ledgers. Keep
			// their physical rows and receipts, move only identity relationships.
			let mergedRows = 0;
			if (explicitKeys.length)
				for (const candidateRoot of new Set(keys.map(rootOf))) {
					if (
						candidateRoot === groupRoot ||
						!legacyKeys.some((row) => row.item_key === candidateRoot)
					)
						continue;
					mergedRows += this.sql.exec(
						"UPDATE completion_aliases SET item_key=? WHERE item_key=?",
						groupRoot,
						candidateRoot,
					).rowsWritten;
					this.sql.exec(
						"INSERT INTO completion_aliases(alias_key,item_key,created_at) VALUES (?,?,?)",
						candidateRoot,
						groupRoot,
						now,
					);
					mergedRows++;
				}
			applicationRows += mergedRows;
			changed ||= mergedRows > 0;
			const transition = this.applyManualMutation(
				(preserveDirect ? directBeforeClear(groupRoot) : input.status === "DONE")
					? "mark_done"
					: "unmark_done",
				{
					item_key: groupRoot,
					...(!existingRoot
						? { title: primaryWork?.title, course_name: primaryWork?.course_name }
						: {}),
					...(input.status === "DONE" ? { linked_item_keys: keys } : {}),
				},
				updatedBy,
				now,
				preserveDirect ? "CLEAR" : "INHERITED",
			);
			recordSecondary({ ...transition, changed: transition.changed || mergedRows > 0 });
			groupRoot = String(transition.result.item_key);
		}
		const linkedKeys = this.sql
			.exec<{ alias_key: string }>(
				"SELECT alias_key FROM completion_aliases WHERE item_key=? ORDER BY alias_key",
				groupRoot,
			)
			.toArray()
			.map((row) => row.alias_key);
		const groupKeys = new Set([groupRoot, ...linkedKeys].map(identity.canonical));
		const workIds = new Set<string>();
		for (const key of groupKeys)
			if (
				key.startsWith("work:") &&
				one(this.sql.exec("SELECT work_id FROM work_items WHERE work_id=?", key.slice(5)))
			)
				workIds.add(key.slice(5));
		for (const row of evidence)
			if (
				row.work_id &&
				isWorkIdentity(identity.canonical(textValue(row.source_item_id))) &&
				groupKeys.has(identity.canonical(textValue(row.source_item_id)))
			)
				workIds.add(textValue(row.work_id));
		if (workIds.size > 20 || linkedKeys.length > 80)
			throw new Error("Equivalence group exceeds bounded mutation size");
		const status =
			operation === "mark_done" || (canonical && input.status === "DONE")
				? "DONE"
				: "NOT_DONE";
		for (const workId of workIds) {
			if (canonical && workId === input.work_id) continue;
			recordSecondary(
				this.applyManualMutation(
					"set_work_status",
					{
						work_id: workId,
						status: preserveDirect && directWorkBeforeClear(workId) ? "DONE" : status,
					},
					updatedBy,
					now,
					preserveDirect ? "CLEAR" : "INHERITED",
				),
			);
		}
		// Physical completion rows project direct and inherited claims. Unlink removes
		// inherited claims only; timestamp ordering never establishes causality.
		const directKey = identity.canonical(
			canonical ? `work:${input.work_id}` : String(input.item_key),
		);
		const claimKeys = new Set([
			...groupKeys,
			directKey,
			...[...workIds].map((id) => `work:${id}`),
		]);
		// Retained provider event keys may predate the canonical assignment key.
		// Update their claims too, so ordinary undo cannot leave a latent direct DONE.
		for (const row of provenanceBefore)
			if (claimKeys.has(identity.canonical(row.identity_key)))
				claimKeys.add(row.identity_key);
		if (clear && linkedKeys.length) {
			this.sql.exec("DELETE FROM completion_aliases WHERE item_key=?", groupRoot);
			applicationRows += linkedKeys.length;
			changed = true;
		}
		for (const key of linkedKeys) {
			const prior = one(
				this.sql.exec<SqlRow>("SELECT * FROM legacy_manual_done WHERE item_key=?", key),
			);
			const done = preserveDirect ? directBeforeClear(key) : status === "DONE";
			// A directly completed alias needs its own ledger after unlink.
			if (!prior && !(preserveDirect && done && !key.startsWith("work:"))) continue;
			if (prior && Number(prior.done) === Number(done)) continue;
			const entityKey = `legacy_manual_done:${key}`;
			const priorEntityVersion = this.entityVersion(entityKey, null);
			this.setLegacyManualDone(
				{
					item_key: key,
					done,
					marked_at: now,
					note: textValue(prior?.note),
					course_name: textValue(prior?.course_name),
					title: textValue(prior?.title),
					updated_at: now,
				},
				preserveDirect ? "CLEAR" : "INHERITED",
			);
			recordSecondary({
				changed: true,
				applicationRows: 1,
				entityKey,
				domain: "legacy_manual_done",
				recordKey: key,
				priorEntityVersion,
				result: {},
			});
		}
		for (const key of claimKeys) {
			this.setCompletionProvenance(
				key,
				preserveDirect
					? "CLEAR"
					: status === "NOT_DONE" || identity.canonical(key) === directKey
						? "DIRECT"
						: "INHERITED",
				status === "DONE",
				now,
			);
		}
		// Explicitly completing an already inherited DONE still changes causality.
		const previousClaims = new Map(
			provenanceBefore.map((row) => [
				row.identity_key,
				`${row.direct_done}:${row.inherited_done}`,
			]),
		);
		const provenanceChanges = this.completionProvenanceRows().filter(
			(row) =>
				previousClaims.get(row.identity_key) !== `${row.direct_done}:${row.inherited_done}`,
		).length;
		changed ||= provenanceChanges > 0;
		applicationRows += provenanceChanges;

		return {
			...applied,
			changed,
			applicationRows,
			result: {
				...applied.result,
				...(linkedKeys.length || explicitKeys.length || clear
					? {
							equivalence_item_keys: clear ? [] : [groupRoot, ...linkedKeys],
							linked_work_ids: clear ? [] : [...workIds].sort(),
							affected_work_items: [...workIds].sort().map((workId) => ({
								work_id: workId,
								title: one(
									this.sql.exec<SqlRow>(
										"SELECT title FROM work_items WHERE work_id=?",
										workId,
									),
								)?.title,
								status:
									preserveDirect && directWorkBeforeClear(workId)
										? "DONE"
										: status,
							})),
							completion_status: preserveDirect
								? canonical
									? applied.result.status
									: applied.result.done
										? "DONE"
										: "NOT_DONE"
								: status,
							...(clear
								? {
										linked_item_keys: [],
										cleared_equivalence_item_keys: [groupRoot, ...linkedKeys],
										preserved_independent_done: preserveDirect
											? [...claimKeys].filter(directBeforeClear).sort()
											: [],
									}
								: {}),
						}
					: {}),
			},
		};
	}

	private applyManualMutation(
		operation: SccManualMutationOperation,
		input: JsonRecord,
		updatedBy: string,
		now: string,
		completionProvenance: CompletionProvenanceMode = "DIRECT",
	): {
		changed: boolean;
		applicationRows: number;
		entityKey: string;
		domain: string;
		recordKey: string;
		priorEntityVersion: number;
		result: JsonRecord;
	} {
		if (operation === "mark_done" || operation === "unmark_done") {
			const requestedKey = boundedText(input.item_key, "item_key", 240, true);
			const identity = this.completionIdentities();
			const variants = identity.variants(requestedKey);
			const placeholders = variants.map(() => "?").join(",");
			const linked = one(
				this.sql.exec<{ item_key: string }>(
					`SELECT item_key FROM completion_aliases WHERE alias_key IN (${placeholders}) ORDER BY alias_key LIMIT 1`,
					...variants,
				),
			);
			const existing = one(
				this.sql.exec<{ item_key: string }>(
					`SELECT item_key FROM legacy_manual_done WHERE item_key IN (${placeholders}) ORDER BY marked_at DESC, item_key DESC LIMIT 1`,
					...variants,
				),
			);
			const itemKey =
				linked?.item_key ?? existing?.item_key ?? identity.canonical(requestedKey);
			// Routing completion through a group's ledger must not copy the requesting
			// member's descriptive metadata onto a different identity.
			if (identity.canonical(requestedKey) !== identity.canonical(itemKey)) {
				input = { ...input, title: undefined, course_name: undefined, note: undefined };
			}
			const aliases = input.linked_item_keys === undefined ? [] : input.linked_item_keys;
			if (
				!Array.isArray(aliases) ||
				aliases.length > 80 ||
				(operation !== "mark_done" && aliases.length)
			)
				throw new Error(
					"linked_item_keys requires mark_done and at most 20 explicit identities",
				);
			const newAliases: string[] = [];
			for (const raw of new Set(aliases)) {
				const alias = canonicalCompletionKey(
					boundedText(raw, "linked_item_key", 240, true),
				);
				if (newAliases.includes(alias)) continue;
				const aliasVariants = identity.variants(alias);
				const aliasPlaceholders = aliasVariants.map(() => "?").join(",");
				if (identity.canonical(alias) === identity.canonical(itemKey)) continue;
				const existing = one(
					this.sql.exec<{ item_key: string }>(
						`SELECT item_key FROM completion_aliases WHERE alias_key IN (${aliasPlaceholders}) LIMIT 1`,
						...aliasVariants,
					),
				);
				if (existing?.item_key === itemKey) continue;
				if (
					existing ||
					one(
						this.sql.exec(
							`SELECT item_key FROM legacy_manual_done WHERE item_key IN (${aliasPlaceholders}) LIMIT 1`,
							...aliasVariants,
						),
					)
				)
					throw new Error(
						"COMPLETION_LINK_CONFLICT: identity already has independent state; do not merge implicitly",
					);
				newAliases.push(alias);
			}
			// Persist exact provider counterparts in the existing alias table so ordinary
			// cache rotation cannot discard identity learned during this transition.
			const providerAliases = [
				...new Set([...variants, ...aliases.map((key) => identity.canonical(String(key)))]),
			].filter((key) => canonicalCompletionKey(key) !== canonicalCompletionKey(itemKey));
			if (providerAliases.length > 40)
				throw new Error("Too many provider completion relationships");
			for (const key of providerAliases) {
				const alias = canonicalCompletionKey(key);
				if (newAliases.includes(alias)) continue;
				const linked = one(
					this.sql.exec<{ item_key: string }>(
						"SELECT item_key FROM completion_aliases WHERE alias_key = ?",
						alias,
					),
				);
				if (linked?.item_key === itemKey) continue;
				if (linked)
					throw new Error(
						"COMPLETION_LINK_CONFLICT: provider identity has independent linked state",
					);
				// Historical physical rows retain their own receipts; latest explicit
				// transition is selected above, as with legacy/current assignment keys.
				if (
					one(
						this.sql.exec(
							"SELECT item_key FROM legacy_manual_done WHERE item_key = ?",
							alias,
						),
					)
				)
					continue;
				newAliases.push(alias);
			}
			const entityKey = `legacy_manual_done:${itemKey}`;
			const priorVersion = this.entityVersion(
				entityKey,
				optionalVersion(input.expected_version),
			);
			const prior = one(
				this.sql.exec<SqlRow>(
					"SELECT * FROM legacy_manual_done WHERE item_key = ?",
					itemKey,
				),
			);
			const done = operation === "mark_done";
			const note =
				input.note === undefined
					? textValue(prior?.note)
					: boundedText(input.note, "note", 1000);
			const courseName =
				input.course_name === undefined
					? textValue(prior?.course_name)
					: boundedText(input.course_name, "course_name", 240);
			const title =
				input.title === undefined
					? textValue(prior?.title)
					: boundedText(input.title, "title", 500);
			const changed =
				newAliases.length > 0 ||
				!prior ||
				Number(prior.done) !== bool(done) ||
				textValue(prior.note) !== note ||
				textValue(prior.course_name) !== courseName ||
				textValue(prior.title) !== title;
			const markedAt = changed ? now : textValue(prior?.marked_at);
			const requestedRestoreMarkedAt =
				operation === "unmark_done" && input.restore_marked_at !== undefined
					? isoTimestamp(String(input.restore_marked_at), "restore_marked_at")
					: null;
			if (requestedRestoreMarkedAt && !itemKey.startsWith("benchmark:"))
				throw new Error("restore_marked_at is restricted to benchmark records");
			const nextMarkedAt = requestedRestoreMarkedAt || markedAt;
			if (changed)
				this.setLegacyManualDone(
					{
						item_key: itemKey,
						done,
						marked_at: nextMarkedAt,
						note,
						course_name: courseName,
						title,
						updated_at: now,
					},
					completionProvenance,
				);
			for (const alias of newAliases)
				this.sql.exec(
					"INSERT INTO completion_aliases(alias_key,item_key,created_at) VALUES (?,?,?)",
					alias,
					itemKey,
					now,
				);
			const linkedKeys = this.sql
				.exec<{ alias_key: string }>(
					"SELECT alias_key FROM completion_aliases WHERE item_key = ? ORDER BY alias_key",
					itemKey,
				)
				.toArray()
				.map((row) => row.alias_key);
			return {
				changed,
				applicationRows: (changed ? 1 : 0) + newAliases.length,
				entityKey,
				domain: "legacy_manual_done",
				recordKey: itemKey,
				priorEntityVersion: priorVersion,
				result: {
					item_key: itemKey,
					requested_item_key: requestedKey,
					linked_item_keys: linkedKeys,
					done,
					marked_at: nextMarkedAt,
					note,
					course_name: courseName,
					title,
					row_action: prior ? "updated" : "appended",
				},
			};
		}

		if (
			operation === "set_assessment_classification" ||
			operation === "claim_assessment_prompt"
		) {
			const workId = boundedText(input.work_id, "work_id", 240, true);
			const work = one(
				this.sql.exec<SqlRow>("SELECT * FROM work_items WHERE work_id=?", workId),
			);
			if (!work) throw new Error("Unknown work_id");
			const entityKey = `assessment_classification:${workId}`;
			const priorVersion = this.entityVersion(
				entityKey,
				optionalVersion(input.expected_version),
			);
			const prior = one(
				this.sql.exec<SqlRow>(
					"SELECT * FROM assessment_classifications WHERE work_id=?",
					workId,
				),
			);
			if (operation === "claim_assessment_prompt") {
				const date = boundedText(input.assessment_date, "assessment_date", 10, true);
				const clock = classificationClock(new Date(now));
				const raw = buildSqliteGoogleContext(
					this.sql,
					clock.day,
					clock.day,
					clock.day,
					new Date(now),
					true,
				).context;
				// No completion writes: this atomically claims only notification metadata.
				const candidateWork = [
					...(raw.school_work as JsonRecord[]),
					...((raw.college as JsonRecord).work_items as JsonRecord[]),
				].find((w) => w.work_id === workId);
				const title = candidateWork?.title ?? work.title;
				const state = one(
					this.sql.exec<SqlRow>("SELECT * FROM manual_state WHERE work_id=?", workId),
				);
				const identities = this.completionIdentities();
				const keys = new Set(
					((candidateWork?.provider_keys as string[]) ?? []).map((key) =>
						identities.canonical(key),
					),
				);
				const transitions = (raw.manual_done as JsonRecord[])
					.filter((row) => keys.has(identities.canonical(String(row.item_key))))
					.sort((a, b) => String(b.marked_at).localeCompare(String(a.marked_at)));
				const overlay = state ? { done: state.status === "DONE" } : transitions[0];
				const provider =
					((candidateWork?.provider_assignments as JsonRecord[]) ?? [])[0] ?? {};
				const lifecycle = assessmentLifecycle(
					resolvedAssignment(
						{
							...provider,
							trusted_assessment: trustedCourseAssessment(candidateWork ?? work),
							title,
							work_id: workId,
							requirement: candidateWork?.requirement,
						},
						overlay,
					),
					String(candidateWork?.section_id ?? ""),
					clock.day,
					date,
				);
				if (
					prior ||
					!suggestsAssessment(title) ||
					date !== clock.day ||
					clock.hour >= 15 ||
					(planningCalendarDate(candidateWork?.due_at ?? work.due_at) ||
						String(work.assessment_date ?? "")) !== date ||
					lifecycle.assessment_kind ||
					lifecycle.completion_state === "DONE" ||
					overlay ||
					lifecycle.requirement === "OPTIONAL"
				)
					throw new Error("ASSESSMENT_PROMPT_NOT_ELIGIBLE");
				const claimed = one(
					this.sql.exec(
						"SELECT work_id FROM assessment_prompts WHERE work_id=? AND assessment_date=?",
						workId,
						date,
					),
				);
				if (!claimed)
					this.sql.exec(
						"INSERT INTO assessment_prompts VALUES(?,?,?,?)",
						workId,
						date,
						now,
						updatedBy,
					);
				return {
					changed: !claimed,
					applicationRows: claimed ? 0 : 1,
					entityKey,
					domain: "assessment_prompts",
					recordKey: workId,
					priorEntityVersion: priorVersion,
					result: { work_id: workId, assessment_date: date, should_ask: !claimed },
				};
			}
			const classification = boundedText(input.classification, "classification", 30, true);
			if (
				!classificationValues.includes(
					classification as (typeof classificationValues)[number],
				)
			)
				throw new Error("Invalid classification");
			const date =
				classification === "ASSESSMENT"
					? boundedText(
							input.assessment_date ??
								work.assessment_date ??
								String(work.due_at ?? "").slice(0, 10),
							"assessment_date",
							10,
							true,
						)
					: null;
			if (
				date &&
				(!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
					new Date(`${date}T12:00:00Z`).toISOString().slice(0, 10) !== date)
			)
				throw new Error("Invalid assessment_date");
			const changed =
				classification === "UNCLASSIFIED"
					? Boolean(
							prior ||
							one(
								this.sql.exec(
									"SELECT work_id FROM assessment_prompts WHERE work_id=?",
									workId,
								),
							),
						)
					: prior?.classification !== classification || prior?.assessment_date !== date;
			if (changed) {
				if (classification === "UNCLASSIFIED") {
					this.sql.exec("DELETE FROM assessment_classifications WHERE work_id=?", workId);
					this.sql.exec("DELETE FROM assessment_prompts WHERE work_id=?", workId);
				} else
					this.sql.exec(
						`INSERT INTO assessment_classifications VALUES(?,?,?,?,?) ON CONFLICT(work_id) DO UPDATE SET classification=excluded.classification,assessment_date=excluded.assessment_date,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
						workId,
						classification,
						date,
						now,
						updatedBy,
					);
			}
			return {
				changed,
				applicationRows: changed ? 1 : 0,
				entityKey,
				domain: "assessment_classifications",
				recordKey: workId,
				priorEntityVersion: priorVersion,
				result: {
					work_id: workId,
					classification,
					assessment_date: date,
					previous_classification: prior?.classification ?? "UNCLASSIFIED",
				},
			};
		}
		if (operation === "set_manual_note" && input.work_id) {
			if (input.source_ref) throw new Error("Pass exactly one of work_id or source_ref");
			const workId = boundedText(input.work_id, "work_id", 240, true);
			if (!one(this.sql.exec("SELECT work_id FROM work_items WHERE work_id=?", workId)))
				throw new Error("Unknown work_id");
			const note = input.note === null ? "" : normalizeLine(input.note, "note", 1000);
			const state = one(
				this.sql.exec<SqlRow>("SELECT * FROM manual_state WHERE work_id=?", workId),
			);
			const annotation = one(
				this.sql.exec<SqlRow>("SELECT * FROM work_notes WHERE work_id=?", workId),
			);
			const priorNote = textValue(annotation?.note ?? state?.manual_note);
			const entityKey = state ? `manual_state:${workId}` : `work_note:${workId}`;
			const priorVersion = this.entityVersion(
				entityKey,
				optionalVersion(input.expected_version),
			);
			const changed = priorNote !== note;
			if (changed) {
				if (state)
					this.sql.exec(
						"UPDATE manual_state SET manual_note=?,updated_at=?,updated_by=? WHERE work_id=?",
						note,
						now,
						updatedBy,
						workId,
					);
				if (state || !note) this.sql.exec("DELETE FROM work_notes WHERE work_id=?", workId);
				else
					this.sql.exec(
						`INSERT INTO work_notes VALUES(?,?,?,?) ON CONFLICT(work_id) DO UPDATE SET note=excluded.note,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,
						workId,
						note,
						now,
						updatedBy,
					);
			}
			return {
				changed,
				applicationRows: changed ? 1 : 0,
				entityKey,
				domain: state ? "manual_state" : "work_notes",
				recordKey: workId,
				priorEntityVersion: priorVersion,
				result: {
					work_id: workId,
					previous_note: priorNote || null,
					manual_note: note || null,
				},
			};
		}

		if (operation === "set_manual_note") {
			const sourceRef = boundedText(input.source_ref, "source_ref", 200, true);
			// Keep the empty row so the existing outbox can mirror a cleared cell.
			const note = input.note === null ? "" : normalizeLine(input.note, "note", 1000);
			const source = one(
				this.sql.exec<{ source_context_id: string }>(
					"SELECT source_context_id FROM source_context WHERE source_ref = ? AND active = 1",
					sourceRef,
				),
			);
			if (!source) throw new Error("Unknown source_ref. Refresh context and try again.");
			const entityKey = `manual_note:${sourceRef}`;
			const priorVersion = this.entityVersion(
				entityKey,
				optionalVersion(input.expected_version),
			);
			const prior = one(
				this.sql.exec<SqlRow>("SELECT * FROM manual_notes WHERE source_ref = ?", sourceRef),
			);
			const priorNote = textValue(prior?.note);
			const changed = note !== priorNote;
			if (changed)
				this.setManualNote({
					source_ref: sourceRef,
					source_context_id: source.source_context_id,
					note,
					created_at: textValue(prior?.created_at) || now,
					updated_at: now,
					updated_by: updatedBy,
				});
			return {
				changed,
				applicationRows: changed ? 1 : 0,
				entityKey,
				domain: "manual_notes",
				recordKey: sourceRef,
				priorEntityVersion: priorVersion,
				result: {
					source_ref: sourceRef,
					previous_note: priorNote || null,
					manual_note: note || null,
				},
			};
		}

		if (operation === "set_work_status") {
			const workId = boundedText(input.work_id, "work_id", 240, true);
			const status = boundedText(input.status, "status", 20, true);
			if (status !== "DONE" && status !== "NOT_DONE") throw new Error("status is invalid");
			if (
				!one(
					this.sql.exec<{ work_id: string }>(
						"SELECT work_id FROM work_items WHERE work_id = ?",
						workId,
					),
				)
			)
				throw new Error("Unknown work_id.");
			const entityKey = `manual_state:${workId}`;
			const priorVersion = this.entityVersion(
				entityKey,
				optionalVersion(input.expected_version),
			);
			const prior = one(
				this.sql.exec<SqlRow>("SELECT * FROM manual_state WHERE work_id = ?", workId),
			);
			const priorStatus = textValue(prior?.status) || "NOT_DONE";
			// A newer compatibility transition or exact provider counterpart may have
			// changed the effective state since this WorkItem's own override was stored.
			const identity = this.completionIdentities();
			const keys = new Set(
				this.sql
					.exec<SqlRow>(
						"SELECT source_item_id FROM work_evidence WHERE work_id = ?",
						workId,
					)
					.toArray()
					.map((row) => identity.canonical(textValue(row.source_item_id))),
			);
			const transitions = this.sql
				.exec<SqlRow>(
					"SELECT e.source_item_id, m.status, m.status_set_at FROM work_evidence e JOIN manual_state m ON m.work_id=e.work_id",
				)
				.toArray()
				.filter((row) => keys.has(identity.canonical(textValue(row.source_item_id))))
				.map((row) => ({ status: row.status, at: textValue(row.status_set_at) }));
			for (const row of this.sql
				.exec<SqlRow>("SELECT item_key,done,marked_at FROM legacy_manual_done")
				.toArray())
				if (keys.has(identity.canonical(textValue(row.item_key))))
					transitions.push({
						status: Number(row.done) === 1 ? "DONE" : "NOT_DONE",
						at: textValue(row.marked_at),
					});
			transitions.sort((a, b) => b.at.localeCompare(a.at));
			const effectiveStatus = transitions[0]?.status ?? priorStatus;
			const dueOverride = isoTimestamp(
				input.due_override_at === undefined
					? textValue(prior?.due_override_at) || null
					: input.due_override_at === null
						? null
						: String(input.due_override_at),
				"due_override_at",
			);
			const requirement = boundedText(
				input.requirement_override === undefined
					? prior?.requirement_override
					: input.requirement_override,
				"requirement_override",
				40,
			);
			if (
				requirement &&
				!new Set(["REQUIRED", "OPTIONAL", "CONDITIONAL", "CATCH_UP"]).has(requirement)
			)
				throw new Error("requirement_override is invalid");
			const titleOverride = boundedText(
				input.title_override === undefined ? prior?.title_override : input.title_override,
				"title_override",
				500,
			);
			const annotation = one(
				this.sql.exec<SqlRow>("SELECT note FROM work_notes WHERE work_id=?", workId),
			);
			const manualNote = textValue(annotation?.note ?? prior?.manual_note);
			const changed =
				!prior ||
				priorStatus !== status ||
				effectiveStatus !== status ||
				textValue(prior.due_override_at) !== (dueOverride || "") ||
				textValue(prior.requirement_override) !== requirement ||
				textValue(prior.title_override) !== titleOverride ||
				textValue(prior.manual_note) !== manualNote;
			const statusSetAt =
				changed && (priorStatus !== status || effectiveStatus !== status)
					? now
					: textValue(prior?.status_set_at);
			if (changed)
				this.setManualState(
					{
						work_id: workId,
						status: status as "DONE" | "NOT_DONE",
						status_set_at: statusSetAt || now,
						due_override_at: dueOverride,
						requirement_override: requirement || null,
						title_override: titleOverride || null,
						manual_note: manualNote,
						updated_at: now,
						updated_by: updatedBy,
					},
					completionProvenance,
				);
			if (changed && annotation)
				this.sql.exec("DELETE FROM work_notes WHERE work_id=?", workId);
			const manualState = {
				work_id: workId,
				status,
				status_set_at: statusSetAt,
				due_override_at: dueOverride || "",
				requirement_override: requirement,
				title_override: titleOverride,
				manual_note: manualNote,
				updated_at: changed ? now : textValue(prior?.updated_at),
				updated_by: changed ? updatedBy : textValue(prior?.updated_by),
			};
			return {
				changed,
				applicationRows: changed ? 1 : 0,
				entityKey,
				domain: "manual_state",
				recordKey: workId,
				priorEntityVersion: priorVersion,
				result: { operation, work_id: workId, status, manual_state: manualState },
			};
		}

		const courseId = boundedText(input.course_id, "course_id", 180, true);
		const title = boundedText(input.title, "title", 500, true);
		const expectedPdfDue = isoTimestamp(
			String(input.expected_pdf_due_at || ""),
			"expected_pdf_due_at",
		);
		const expectedBlackboardDue = isoTimestamp(
			String(input.expected_blackboard_due_at || ""),
			"expected_blackboard_due_at",
		);
		if (
			!expectedPdfDue ||
			!expectedBlackboardDue ||
			expectedPdfDue.slice(0, 10) === expectedBlackboardDue.slice(0, 10)
		)
			throw new Error("Expected due dates must conflict.");
		if (
			!one(
				this.sql.exec<{ course_id: string }>(
					"SELECT course_id FROM courses WHERE course_id = ? AND active = 1",
					courseId,
				),
			)
		)
			throw new Error("Unknown or inactive LMS course.");
		const matches = this.sql
			.exec<SqlRow>(
				"SELECT * FROM work_items WHERE course_id = ? AND canonical_status <> 'ARCHIVED'",
				courseId,
			)
			.toArray()
			.filter((row) => normalizedTitle(row.title) === normalizedTitle(title));
		if (matches.length !== 1)
			throw new Error("Conflict title did not identify exactly one active WorkItem.");
		const work = matches[0];
		const workId = textValue(work.work_id);
		const evidence = this.sql
			.exec<SqlRow>(
				`SELECT e.*, s.source_type, s.active AS source_active
				 FROM work_evidence e JOIN sources s ON s.source_id = e.source_id
				 WHERE e.work_id = ? AND e.active = 1`,
				workId,
			)
			.toArray();
		const blackboard = evidence.filter(
			(row) =>
				Number(row.source_active) === 1 &&
				textValue(row.source_type).toUpperCase() === "BLACKBOARD_ICS" &&
				textValue(row.observed_due_at) === expectedBlackboardDue,
		);
		const pdf = evidence.filter(
			(row) =>
				Number(row.source_active) === 1 &&
				textValue(row.source_type).toUpperCase() === "COURSE_PLAN_PDF" &&
				textValue(row.observed_due_at) === expectedPdfDue,
		);
		if (blackboard.length !== 1)
			throw new Error("Expected exactly one active Blackboard ICS due-date claim.");
		if (!pdf.length)
			throw new Error("Expected active course-plan PDF due-date evidence was not found.");
		const issueId = `issue:${lmsHash(
			[courseId, workId, "", "", "CONFLICTING_DUE_DATE"].join("\n"),
		)}`;
		const issue = one(
			this.sql.exec<SqlRow>(
				"SELECT * FROM reconciliation WHERE issue_id = ? AND work_id = ? AND issue_type = 'CONFLICTING_DUE_DATE'",
				issueId,
				workId,
			),
		);
		if (!issue)
			throw new Error(
				"Corresponding CONFLICTING_DUE_DATE reconciliation record was not found.",
			);
		const entityKey = `reconciliation:${issueId}`;
		const priorVersion = this.entityVersion(entityKey, optionalVersion(input.expected_version));
		const sourceId = textValue(blackboard[0].source_id);
		const workChanged =
			textValue(work.due_mode) !== "DUE" ||
			textValue(work.due_at) !== expectedBlackboardDue ||
			textValue(work.primary_source_id) !== sourceId;
		const claims = evidence
			.filter((row) => textValue(row.observed_due_at))
			.map((row) => ({
				source_id: textValue(row.source_id),
				source_type: textValue(row.source_type).toUpperCase() || "SOURCE",
				due_at: textValue(row.observed_due_at),
			}))
			.sort(
				(left, right) =>
					left.source_type.localeCompare(right.source_type) ||
					left.source_id.localeCompare(right.source_id) ||
					left.due_at.localeCompare(right.due_at),
			);
		const fingerprint = lmsHash(
			claims
				.map((claim) => [claim.source_type, claim.source_id, claim.due_at].join("|"))
				.join("\n"),
		);
		const resolutionDetails = boundedText(
			`Active evidence contains conflicting due dates: ${claims
				.map((claim) => `${claim.source_type} claims ${claim.due_at}`)
				.join(
					"; ",
				)}. [SCC_DUE_RESOLUTION:${fingerprint}] Resolution: live Blackboard ICS was selected as the authoritative current planning date; course-plan PDF evidence is preserved for auditability.`,
			"resolution_details",
			1200,
		);
		const issueChanged =
			textValue(issue.status) !== "RESOLVED" ||
			textValue(issue.details) !== resolutionDetails;
		const changed = workChanged || issueChanged;
		if (workChanged)
			this.sql.exec(
				"UPDATE work_items SET due_mode = 'DUE', due_at = ?, primary_source_id = ?, updated_at = ? WHERE work_id = ?",
				expectedBlackboardDue,
				sourceId,
				now,
				workId,
			);
		if (issueChanged)
			this.sql.exec(
				"UPDATE reconciliation SET details = ?, status = 'RESOLVED', resolved_at = ?, updated_at = ? WHERE issue_id = ?",
				resolutionDetails,
				textValue(issue.status) === "RESOLVED" && textValue(issue.resolved_at)
					? textValue(issue.resolved_at)
					: now,
				now,
				issueId,
			);
		return {
			changed,
			applicationRows: Number(workChanged) + Number(issueChanged),
			entityKey,
			domain: "reconciliation",
			recordKey: workId,
			priorEntityVersion: priorVersion,
			result: {
				operation,
				course_id: courseId,
				work_id: workId,
				title: textValue(work.title),
				canonical_due_at: expectedBlackboardDue,
				authoritative_source_id: sourceId,
				preserved_evidence: evidence.map((row) => ({
					evidence_id: textValue(row.evidence_id),
					source_id: textValue(row.source_id),
					source_type: textValue(row.source_type),
					observed_due_at: textValue(row.observed_due_at),
				})),
				reconciliation_issue_id: issueId,
				reconciliation_status: "RESOLVED",
				manual_state_touched: false,
				legacy_manual_done_touched: false,
			},
		};
	}

	private applyManualTaskMutation(
		operation: ManualTaskMutationOperation,
		input: JsonRecord,
		now: string,
	): {
		changed: boolean;
		applicationRows: number;
		entityKey: string;
		domain: string;
		recordKey: string;
		priorEntityVersion: number;
		result: JsonRecord;
	} {
		const supplied = (field: string) => Object.prototype.hasOwnProperty.call(input, field);
		if (operation === "create_manual_task" || operation === "create_todo") {
			const schoolTask = operation === "create_manual_task";
			if (supplied("task_scope")) throw new Error("task_scope is fixed by the creation tool");
			if (schoolTask && supplied("course_name"))
				throw new Error("course_name is derived from section_id");
			if (!schoolTask && (supplied("section_id") || supplied("course_name")))
				throw new Error("GENERAL todos cannot be associated with a school course");
			const course = schoolTask
				? this.resolveHighSchoolSection(
						boundedText(input.section_id, "section_id", 80, true),
					)
				: null;
			const title = normalizeLine(input.title, "title", 500);
			const dueAt =
				input.due_at === undefined || input.due_at === null
					? null
					: exactIsoTimestamp(input.due_at, "due_at");
			const note =
				input.note === undefined || input.note === null
					? null
					: boundedText(input.note, "note", 2000) || null;
			const activateAt =
				input.activate_at == null
					? null
					: exactIsoTimestamp(input.activate_at, "activate_at");
			const requestedStatus = input.status ?? "ACTIVE";
			if (schoolTask && (supplied("activate_at") || supplied("status")))
				throw new Error("Activation is GENERAL only");
			if (requestedStatus !== "ACTIVE" && requestedStatus !== "PENDING")
				throw new Error("status must be ACTIVE or PENDING");
			if (requestedStatus === "PENDING" && !activateAt)
				throw new Error("PENDING requires activate_at");
			const taskId = `manual-task:${crypto.randomUUID()}`;
			const entityKey = `manual_task:${taskId}`;
			const priorEntityVersion = this.entityVersion(
				entityKey,
				optionalVersion(input.expected_version),
			);
			this.sql.exec(
				`INSERT INTO manual_tasks
				 (task_id, task_scope, section_id, course_name, title, due_at, status, note, origin, created_at, updated_at, activate_at)
				 VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, 'USER', ?, ?, ?)`,
				taskId,
				schoolTask ? "SCHOOL" : "GENERAL",
				course?.section_id ?? null,
				course?.course_name ?? null,
				title,
				dueAt,
				note,
				now,
				now,
				activateAt,
			);
			const task = one(
				this.sql.exec<SqlRow>("SELECT * FROM manual_tasks WHERE task_id = ?", taskId),
			);
			if (!task) throw new Error("Manual task create did not persist");
			return {
				changed: true,
				applicationRows: 1,
				entityKey,
				domain: "manual_tasks",
				recordKey: taskId,
				priorEntityVersion,
				result: {
					task: this.manualTaskResult(task, now),
					downstream_mirror_required: false,
					generation_scope: "MANUAL_TASKS",
				},
			};
		}

		const taskId = boundedText(input.task_id, "task_id", 200, true);
		const prior = one(
			this.sql.exec<SqlRow>("SELECT * FROM manual_tasks WHERE task_id = ?", taskId),
		);
		if (!prior) throw new Error("Unknown manual task_id.");
		const taskScope = textValue(prior.task_scope);
		if (taskScope !== "SCHOOL" && taskScope !== "GENERAL")
			throw new Error("Malformed manual task task_scope.");
		if (
			(taskScope === "GENERAL" &&
				(prior.section_id !== null || prior.course_name !== null)) ||
			(taskScope === "SCHOOL" && (prior.section_id === null || prior.course_name === null))
		)
			throw new Error("Malformed manual task scope/association.");
		const entityKey = `manual_task:${taskId}`;
		const priorEntityVersion = this.entityVersion(
			entityKey,
			optionalVersion(input.expected_version),
		);
		let sectionId: string | null =
			prior.section_id === null ? null : textValue(prior.section_id);
		let courseName: string | null =
			prior.course_name === null ? null : textValue(prior.course_name);
		let title = textValue(prior.title);
		let dueAt = prior.due_at === null ? null : textValue(prior.due_at);
		let note = prior.note === null ? null : textValue(prior.note);
		let status = textValue(prior.status);
		let activateAt = prior.activate_at == null ? null : textValue(prior.activate_at);
		if (supplied("activate_at")) {
			if (taskScope !== "GENERAL") throw new Error("Activation is GENERAL only");
			activateAt =
				input.activate_at === null
					? null
					: exactIsoTimestamp(input.activate_at, "activate_at");
		}

		if (operation === "update_manual_task") {
			if (supplied("task_scope")) throw new Error("task_scope cannot be changed");
			if (supplied("course_name")) throw new Error("course_name cannot be changed directly");
			if (taskScope === "GENERAL" && supplied("section_id"))
				throw new Error("GENERAL todos cannot acquire a school course");
			if (!["title", "due_at", "note", "section_id", "activate_at"].some(supplied))
				throw new Error("update_manual_task requires at least one supplied patch field");
			if (supplied("section_id")) {
				sectionId = boundedText(input.section_id, "section_id", 80, true);
				const course = this.resolveHighSchoolSection(sectionId);
				courseName = course.course_name;
			}
			if (supplied("title")) title = normalizeLine(input.title, "title", 500);
			if (supplied("due_at"))
				dueAt = input.due_at === null ? null : exactIsoTimestamp(input.due_at, "due_at");
			if (supplied("note"))
				note = input.note === null ? null : boundedText(input.note, "note", 2000) || null;
		} else if (operation === "set_manual_task_status") {
			status = boundedText(input.status, "status", 20, true);
			if (!["ACTIVE", "PENDING", "DONE"].includes(status))
				throw new Error("status must be ACTIVE, PENDING or DONE");
			if (status === "PENDING") {
				if (taskScope !== "GENERAL" || !activateAt)
					throw new Error("PENDING requires GENERAL and activate_at");
				status = "ACTIVE";
			} else if (status === "ACTIVE") {
				if (supplied("activate_at") && activateAt)
					throw new Error("Use PENDING to schedule activation; ACTIVE activates now");
				activateAt = null;
			}
		} else {
			status = "DELETED";
		}

		const changed =
			activateAt !== (prior.activate_at == null ? null : textValue(prior.activate_at)) ||
			sectionId !== (prior.section_id === null ? null : textValue(prior.section_id)) ||
			courseName !== (prior.course_name === null ? null : textValue(prior.course_name)) ||
			title !== textValue(prior.title) ||
			dueAt !== (prior.due_at === null ? null : textValue(prior.due_at)) ||
			note !== (prior.note === null ? null : textValue(prior.note)) ||
			status !== textValue(prior.status);
		if (changed)
			this.sql.exec(
				`UPDATE manual_tasks SET section_id = ?, course_name = ?, title = ?, due_at = ?,
				 note = ?, status = ?, updated_at = ?, activate_at = ? WHERE task_id = ?`,
				sectionId,
				courseName,
				title,
				dueAt,
				note,
				status,
				now,
				activateAt,
				taskId,
			);
		const task = one(
			this.sql.exec<SqlRow>("SELECT * FROM manual_tasks WHERE task_id = ?", taskId),
		);
		if (!task) throw new Error("Manual task update did not persist");
		return {
			changed,
			applicationRows: changed ? 1 : 0,
			entityKey,
			domain: "manual_tasks",
			recordKey: taskId,
			priorEntityVersion,
			result: {
				task: this.manualTaskResult(task, now),
				downstream_mirror_required: false,
				generation_scope: "MANUAL_TASKS",
			},
		};
	}

	private entityVersion(entityKey: string, expected: number | null): number {
		const current = Number(
			one(
				this.sql.exec<{ entity_version: number }>(
					"SELECT entity_version FROM manual_entity_versions WHERE entity_key = ?",
					entityKey,
				),
			)?.entity_version ?? 0,
		);
		if (expected !== null && expected !== current) throw new Error("STALE_VERSION");
		return current;
	}

	pendingGoogleOutbox(limit = 4, now = new Date().toISOString()) {
		const safeLimit = Math.max(1, Math.min(20, Math.floor(limit)));
		return {
			ok: true,
			entries: this.sql
				.exec<SqlRow>(
					`SELECT generation, mutation_id, operation, entity_key, payload_json, status, attempts,
					 next_attempt_at, created_at FROM google_mirror_outbox
					 WHERE next_attempt_at <= ? ORDER BY generation LIMIT ?`,
					now,
					safeLimit,
				)
				.toArray()
				.map((row) => ({ ...row, payload: this.currentGoogleDelivery(row) })),
		};
	}

	private currentGoogleDelivery(entry: SqlRow): JsonRecord {
		const entityKey = textValue(entry.entity_key);
		const version = one(
			this.sql.exec<{
				domain: string;
				record_key: string;
				generation: number;
			}>(
				"SELECT domain, record_key, generation FROM manual_entity_versions WHERE entity_key = ?",
				entityKey,
			),
		);
		if (!version) throw new Error("Manual outbox entity version is missing");
		let operation = textValue(entry.operation);
		let state: JsonRecord;
		if (version.domain === "legacy_manual_done") {
			const row = one(
				this.sql.exec<SqlRow>(
					"SELECT * FROM legacy_manual_done WHERE item_key = ?",
					version.record_key,
				),
			);
			if (!row) throw new Error("ManualDone outbox state is missing");
			operation = Number(row.done) === 1 ? "mark_done" : "unmark_done";
			state = { ...row, done: Number(row.done) === 1 };
		} else if (version.domain === "manual_notes") {
			const row = one(
				this.sql.exec<SqlRow>(
					"SELECT * FROM manual_notes WHERE source_ref = ?",
					version.record_key,
				),
			);
			if (!row) throw new Error("ManualNote outbox state is missing");
			state = row;
		} else if (version.domain === "manual_state") {
			const row = one(
				this.sql.exec<SqlRow>(
					"SELECT * FROM manual_state WHERE work_id = ?",
					version.record_key,
				),
			);
			if (!row) throw new Error("ManualState outbox state is missing");
			state = row;
		} else if (version.domain === "course_plan") {
			state = this.coursePlanGoogleState(version.record_key);
		} else {
			const issueId = entityKey.replace(/^reconciliation:/, "");
			const issue = one(
				this.sql.exec<SqlRow>("SELECT * FROM reconciliation WHERE issue_id = ?", issueId),
			);
			const work = one(
				this.sql.exec<SqlRow>(
					"SELECT * FROM work_items WHERE work_id = ?",
					version.record_key,
				),
			);
			if (!issue || !work) throw new Error("Reconciliation outbox state is missing");
			state = { issue, work };
		}
		return {
			mutation_id: textValue(entry.mutation_id),
			generation: Number(version.generation),
			entity_key: entityKey,
			domain: version.domain,
			operation,
			state,
		};
	}

	private coursePlanGoogleState(sourceId: string): JsonRecord {
		const source = one(
			this.sql.exec<SqlRow>("SELECT * FROM sources WHERE source_id = ?", sourceId),
		);
		if (!source || textValue(source.source_type).toUpperCase() !== "COURSE_PLAN_PDF") {
			throw new Error("Course-plan outbox source is missing");
		}
		const course = one(
			this.sql.exec<SqlRow>("SELECT * FROM courses WHERE course_id = ?", source.course_id),
		);
		if (!course) throw new Error("Course-plan outbox course is missing");
		const metadata = jsonRecord(source.metadata_json);
		const evidences = this.sql
			.exec<SqlRow>(
				"SELECT * FROM work_evidence WHERE source_id = ? ORDER BY evidence_id",
				sourceId,
			)
			.toArray();
		const workIds = [
			...new Set(evidences.map((row) => textValue(row.work_id)).filter(Boolean)),
		];
		const works = workIds
			.map((workId) =>
				one(this.sql.exec<SqlRow>("SELECT * FROM work_items WHERE work_id = ?", workId)),
			)
			.filter((row): row is SqlRow => Boolean(row));
		const issues = this.sql
			.exec<SqlRow>(
				"SELECT * FROM reconciliation WHERE source_id = ? ORDER BY issue_id",
				sourceId,
			)
			.toArray();
		return {
			course: {
				course_id: course.course_id,
				institution: course.institution,
				course_code: course.course_code,
				course_name: course.course_name,
				term: course.term,
				lms: course.lms,
				lms_course_id: jsonRecord(course.metadata_json).lms_course_id ?? "",
				timezone: course.timezone,
				active: Number(course.active) === 1,
				notes: jsonRecord(course.metadata_json).notes ?? "",
				created_at: course.created_at,
				updated_at: course.updated_at,
			},
			source: {
				source_id: source.source_id,
				course_id: source.course_id,
				source_type: source.source_type,
				source_name: source.source_title,
				source_url: "",
				source_locator: metadata.source_locator ?? "",
				refresh_mode: source.refresh_mode,
				imported_at: source.last_imported_at,
				last_checked_at: source.last_checked_at,
				active: Number(source.active) === 1,
				notes: metadata.notes ?? "",
				logical_source_key: metadata.logical_source_key ?? "",
				source_version: metadata.version ?? "",
				source_revision: metadata.revision ?? "",
			},
			work_items: works,
			work_evidence: evidences.map(({ source_type: _sourceType, ...row }) => row),
			reconciliation: issues,
		};
	}

	ackGoogleOutbox(
		generation: number,
		deliveredGeneration = generation,
		entityKey = "",
		now = new Date().toISOString(),
	): Record<string, unknown> {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"google_outbox_ack",
				"BACKGROUND",
				16,
				() => this.ackGoogleOutbox(generation, deliveredGeneration, entityKey, now),
				entityKey,
			);
		if (!Number.isInteger(generation) || generation < 1)
			throw new Error("outbox generation is invalid");
		if (!Number.isInteger(deliveredGeneration) || deliveredGeneration < generation)
			throw new Error("delivered outbox generation is invalid");
		let deletedEntries = 0;
		this.storage.transactionSync(() => {
			const queued = one(
				this.sql.exec<{ entity_key: string }>(
					"SELECT entity_key FROM google_mirror_outbox WHERE generation = ?",
					generation,
				),
			);
			if (!queued) return;
			if (entityKey && queued.entity_key !== entityKey)
				throw new Error("outbox acknowledgement entity mismatch");
			const currentGeneration = Number(
				one(
					this.sql.exec<{ generation: number }>(
						"SELECT generation FROM manual_entity_versions WHERE entity_key = ?",
						queued.entity_key,
					),
				)?.generation ?? 0,
			);
			if (deliveredGeneration > currentGeneration)
				throw new Error("outbox acknowledgement generation exceeds canonical state");
			deletedEntries = Number(
				one(
					this.sql.exec<{ count: number }>(
						entityKey
							? "SELECT COUNT(*) AS count FROM google_mirror_outbox WHERE entity_key = ? AND generation <= ?"
							: "SELECT COUNT(*) AS count FROM google_mirror_outbox WHERE generation = ?",
						...(entityKey ? [entityKey, deliveredGeneration] : [generation]),
					),
				)?.count ?? 0,
			);
			if (entityKey)
				this.sql.exec(
					"DELETE FROM google_mirror_outbox WHERE entity_key = ? AND generation <= ?",
					entityKey,
					deliveredGeneration,
				);
			else this.sql.exec("DELETE FROM google_mirror_outbox WHERE generation = ?", generation);
			const priorGoogleGeneration = Number(
				this.systemStateValue("phase6:google_generation") || 0,
			);
			this.putSystemState(
				"phase6:google_generation",
				String(Math.max(priorGoogleGeneration, deliveredGeneration)),
				now,
			);
			this.putSystemState("phase6:google_last_success_at", now, now);
			this.putSystemState("phase6:google_last_error", "", now);
		});
		return {
			ok: true,
			generation,
			delivered_generation: deliveredGeneration,
			deleted_entries: deletedEntries,
		};
	}

	failGoogleOutbox(
		generation: number,
		error: string,
		now = new Date().toISOString(),
	): Record<string, unknown> {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"google_outbox_retry_failure",
				"BACKGROUND",
				12,
				() => this.failGoogleOutbox(generation, error, now),
				String(generation),
			);
		if (!Number.isInteger(generation) || generation < 1)
			throw new Error("outbox generation is invalid");
		const row = one(
			this.sql.exec<{ attempts: number }>(
				"SELECT attempts FROM google_mirror_outbox WHERE generation = ?",
				generation,
			),
		);
		if (!row) return { ok: true, generation, missing: true };
		const attempts = Number(row.attempts) + 1;
		const delayMs = Math.min(3_600_000, 30_000 * 2 ** Math.min(attempts - 1, 7));
		const nextAttemptAt = new Date(Date.parse(now) + delayMs).toISOString();
		const safeError = String(error || "Google manual mirror failed")
			.replace(/https?:\/\/\S+/gi, "[redacted-url]")
			.slice(0, 500);
		this.storage.transactionSync(() => {
			this.sql.exec(
				`UPDATE google_mirror_outbox SET status = 'FAILED', attempts = ?, next_attempt_at = ?,
				 last_error = ?, updated_at = ? WHERE generation = ?`,
				attempts,
				nextAttemptAt,
				safeError,
				now,
				generation,
			);
			this.putSystemState("phase6:google_last_error", safeError, now);
			this.putSystemState("phase6:google_last_attempt_at", now, now);
		});
		return { ok: true, generation, attempts, next_attempt_at: nextAttemptAt };
	}

	private googleRequiredGeneration(): number {
		return Math.max(
			Number(this.systemStateValue("phase6:google_generation") || 0),
			Number(
				one(
					this.sql.exec<{ generation: number }>(
						"SELECT COALESCE(MAX(generation), 0) AS generation FROM google_mirror_outbox",
					),
				)?.generation ?? 0,
			),
		);
	}

	phase6Status() {
		const pending = Number(
			one(
				this.sql.exec<{ count: number }>(
					"SELECT COUNT(*) AS count FROM google_mirror_outbox",
				),
			)?.count ?? 0,
		);
		const oldest = one(
			this.sql.exec<{ created_at: string }>(
				"SELECT created_at FROM google_mirror_outbox ORDER BY generation LIMIT 1",
			),
		)?.created_at;
		return {
			ok: true,
			authority_generation: Number(this.systemStateValue("phase6:authority_generation") || 0),
			google_generation: Number(this.systemStateValue("phase6:google_generation") || 0),
			google_required_generation: this.googleRequiredGeneration(),
			pending_outbox: pending,
			oldest_pending_at: oldest || null,
			google_last_error: this.systemStateValue("phase6:google_last_error"),
		};
	}

	nextOutboxAlarmAt(): number | null {
		const value = one(
			this.sql.exec<{ next_attempt_at: string }>(
				"SELECT next_attempt_at FROM google_mirror_outbox ORDER BY next_attempt_at LIMIT 1",
			),
		)?.next_attempt_at;
		return value ? Date.parse(value) : null;
	}

	markMissingEvidenceInactive(
		sourceId: string,
		observedSourceItemIds: readonly string[],
	): number {
		if (this.writeBudget && !this.writeBudget.inMutationScope)
			return this.budgeted(
				"missing_evidence_maintenance",
				"BACKGROUND",
				Math.min(250_000, observedSourceItemIds.length * 2 + 16),
				() => this.markMissingEvidenceInactive(sourceId, observedSourceItemIds),
				sourceId,
			);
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
			| "legacy_manual_done"
			| "manual_tasks",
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
			"task_id",
			"id",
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
			| "legacy_manual_done"
			| "manual_tasks"
			| "inbox_entries"
			| "mutation_receipts"
			| "manual_entity_versions"
			| "google_mirror_outbox",
	): number {
		return Number(
			one(this.sql.exec<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`))
				?.count ?? 0,
		);
	}
}

export class SccDurableObject {
	readonly repository: SccRepository;
	readonly coursePlanImporter: CoursePlanImporter;
	readonly collectorIngestor: CollectorIngestor;
	readonly writeBudget: WriteBudgetGuard;
	private readonly state: DurableObjectState;
	private readonly env: AppsScriptClientEnv;
	private readonly recoverySecret: string;
	private readonly configuredWriteBudgetProfile: string;
	private initialized = false;

	constructor(
		ctx: DurableObjectState,
		env: Env &
			AppsScriptClientEnv & {
				WRITE_BUDGET_PROFILE?: string;
				SCC_WRITE_BUDGET_RECOVERY_SECRET?: string;
			},
	) {
		this.state = ctx;
		this.env = env;
		this.recoverySecret = String(env.SCC_WRITE_BUDGET_RECOVERY_SECRET || "");
		this.configuredWriteBudgetProfile = String(env.WRITE_BUDGET_PROFILE || "UNKNOWN");
		this.writeBudget = new WriteBudgetGuard(ctx.storage, env.WRITE_BUDGET_PROFILE);
		this.repository = new SccRepository(this.writeBudget.storage, this.writeBudget);
		this.coursePlanImporter = new CoursePlanImporter(
			this.writeBudget.storage,
			this.writeBudget,
		);
		this.collectorIngestor = new CollectorIngestor(this.writeBudget.storage, this.writeBudget);
	}

	schemaInfo() {
		this.ensureInitialized();
		return this.repository.schemaInfo();
	}

	private ensureInitialized(): void {
		if (this.initialized) return;
		applySccMigrations(this.state.storage);
		this.initialized = true;
	}

	async fetch(request: Request): Promise<Response> {
		const path = new URL(request.url).pathname;
		try {
			if (path === "/diagnostics" && request.method === "GET") {
				const alarm = await this.state.storage.getAlarm();
				let budget: SqliteDiagnosticSnapshot["write_budget"];
				try {
					budget = this.writeBudget.readOnlyStatus();
				} catch (error) {
					budget = {
						profile: this.configuredWriteBudgetProfile,
						period: null,
						used_rows: null,
						warning_limit: null,
						degraded_limit: null,
						hard_limit: null,
						mode: "INVALID",
						state_valid: false,
						error:
							error instanceof Error
								? error.message.slice(0, 500)
								: "WRITE_BUDGET_STATE_INVALID",
					};
				}
				return Response.json(
					this.repository.diagnosticSnapshot(
						budget,
						alarm === null ? null : new Date(alarm).toISOString(),
					),
				);
			}
			this.ensureInitialized();
			if (path === "/query/readonly" && request.method === "POST") {
				const body = await request.json<{ sql?: string; max_rows?: number }>();
				return Response.json(
					this.repository.queryDatabaseReadonly(body.sql, body.max_rows),
				);
			}
			if (path === "/write-budget/status" && request.method === "GET")
				return Response.json({ ok: true, write_budget: this.writeBudget.status() });
			if (path === "/write-budget/account-known" && request.method === "POST") {
				const body = await request.json<{
					category?: string;
					known_rows?: number;
					importance?: "ESSENTIAL" | "BACKGROUND";
				}>();
				const category = String(body.category || "");
				const knownRows = Number(body.known_rows);
				if (
					!/^auth_state_[a-z0-9_]{1,80}$/.test(category) ||
					!Number.isSafeInteger(knownRows) ||
					knownRows < 1 ||
					knownRows > 10_000 ||
					(body.importance !== "ESSENTIAL" && body.importance !== "BACKGROUND")
				)
					throw new Error("WRITE_BUDGET_KNOWN_ACCOUNTING_INVALID");
				const accounted = await this.writeBudget.runKnownWrite(
					{ category, importance: body.importance, source: "SCC_AUTH_STATE" },
					knownRows,
					async () => undefined,
				);
				return Response.json({ ok: true, write_budget: accounted.budget });
			}
			if (path === "/write-budget/recovery" && request.method === "POST") {
				const authorization = request.headers.get("authorization") || "";
				if (!this.recoverySecret || authorization !== `Bearer ${this.recoverySecret}`)
					return new Response("Unauthorized", { status: 401 });
				const body = await request.json<{
					period?: string;
					used_rows?: number;
					reason?: string;
					actor?: string;
				}>();
				return Response.json({
					ok: true,
					write_budget: this.writeBudget.repairState({
						period: String(body.period || ""),
						usedRows: Number(body.used_rows),
						reason: String(body.reason || ""),
						actor: String(body.actor || ""),
					}),
				});
			}
			if (path === "/collectors/config" && request.method === "GET")
				return Response.json({
					...this.repository.collectorConfigurations(),
					write_budget: this.writeBudget.status(),
				});
			if (path === "/collectors/ingest" && request.method === "POST") {
				const body = await request.json<{ result: CollectorResult }>();
				return Response.json(this.collectorIngestor.ingest(body.result));
			}
			if (path === "/course-plan/preview" && request.method === "POST") {
				const body = await request.json<{ proposal: CoursePlanProposal }>();
				return Response.json(await this.coursePlanImporter.preview(body.proposal));
			}
			if (path === "/course-plan/commit" && request.method === "POST") {
				const body = await request.json<SccCoursePlanMutationRequest>();
				const result = await this.repository.mutateCoursePlan(body);
				const scheduledAlarm =
					result.changed === true &&
					result.replay !== true &&
					this.repository.pendingGoogleOutbox(1).entries.length > 0;
				if (scheduledAlarm)
					await this.writeBudget.runKnownWrite(
						{
							category: "course_plan_outbox_alarm",
							importance: "BACKGROUND",
							source: "google_outbox",
						},
						1,
						() => this.state.storage.setAlarm(Date.now()),
					);
				return Response.json({
					ok: true,
					result,
					phase6_status: this.repository.phase6Status(),
					delivery_scheduling: { alarm_rows: scheduledAlarm ? 1 : 0 },
				});
			}
			if (
				[
					"/phase6/mutate",
					"/phase6/completion-mutate",
					"/phase6/completion-mutate-v2",
					"/phase6/completion-mutate-v3",
				].includes(path) &&
				request.method === "POST"
			) {
				const body = await request.json<SccManualMutationRequest>();
				if (
					path !== "/phase6/mutate" &&
					body.operation !== "mark_done" &&
					body.operation !== "unmark_done" &&
					body.operation !== "set_work_status"
				)
					return Response.json(
						{ ok: false, error: "Completion operation required" },
						{ status: 400 },
					);
				const transactionStart = performance.now();
				const result = this.repository.mutateManual(body);
				console.log("SCC_WRITE_PERFORMANCE", {
					operation: body.operation,
					transaction_ms: performance.now() - transactionStart,
					...payloadProfile(result),
				});
				const scheduledAlarm =
					result.changed === true &&
					result.replay !== true &&
					this.repository.pendingGoogleOutbox(1).entries.length > 0;
				if (scheduledAlarm)
					await this.writeBudget.runKnownWrite(
						{
							category: "manual_outbox_alarm",
							importance: "BACKGROUND",
							source: "google_outbox",
						},
						1,
						() => this.state.storage.setAlarm(Date.now()),
					);
				return Response.json({
					ok: true,
					result,
					phase6_status: this.repository.phase6Status(),
					delivery_scheduling: { alarm_rows: scheduledAlarm ? 1 : 0 },
				});
			}
			if (
				["/manual-tasks/mutate", "/manual-tasks/mutate-v2"].includes(path) &&
				request.method === "POST"
			) {
				const body = await request.json<ManualTaskMutationRequest>();
				return Response.json({ ok: true, result: this.repository.mutateManualTask(body) });
			}
			if (
				(path === "/capture/todo" || path === "/inbox/capture") &&
				request.method === "POST"
			) {
				const body = await request.json<CaptureMutationRequest>();
				const result = this.repository.captureTodo(body);
				const task = result.task as JsonRecord | undefined;
				return Response.json({
					ok: true,
					result: {
						...result,
						...(path === "/inbox/capture" && task
							? { entry: { id: task.task_id, created_at: task.created_at } }
							: {}),
					},
				});
			}
			if (path === "/phase6/outbox/next" && request.method === "GET") {
				const limit = Number(new URL(request.url).searchParams.get("limit") || 4);
				return Response.json(this.repository.pendingGoogleOutbox(limit));
			}
			if (path === "/phase6/outbox/ack" && request.method === "POST") {
				const body = await request.json<{
					generation?: number;
					delivered_generation?: number;
					entity_key?: string;
				}>();
				return Response.json(
					this.repository.ackGoogleOutbox(
						Number(body.generation),
						Number(body.delivered_generation ?? body.generation),
						String(body.entity_key || ""),
					),
				);
			}
			if (path === "/phase6/outbox/fail" && request.method === "POST") {
				const body = await request.json<{ generation?: number; error?: string }>();
				return Response.json(
					this.repository.failGoogleOutbox(
						Number(body.generation),
						String(body.error || "Google manual mirror failed"),
					),
				);
			}
			if (path === "/phase6/status" && request.method === "GET")
				return Response.json(this.repository.phase6Status());
			if (path === "/context/planning-v4" && request.method === "POST") {
				const body = await request.json<{ from: string; to: string; today: string }>();
				if (![body.from, body.to, body.today].every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v)))
					throw new Error("Invalid context range");
				return Response.json(
					await this.repository.planningRead(body.from, body.to, body.today),
				);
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
			if (path === "/phase4/integrity" && request.method === "GET")
				return Response.json(this.repository.currentIntegrity());
			if (path === "/operator/import-fidelity-repair/plan" && request.method === "GET")
				return Response.json({
					ok: true,
					plan: this.repository.importFidelityRepairPlan(),
				});
			if (path === "/operator/import-fidelity-repair/apply" && request.method === "POST") {
				const body = await request.json<{
					expected_plan?: ImportFidelityRepairPlan;
					metadata_restorations?: Array<{ expected: JsonRecord; restore: JsonRecord }>;
				}>();
				if (body.metadata_restorations)
					return Response.json(
						this.repository.restoreBlackboardMetadata(body.metadata_restorations),
					);
				if (!body.expected_plan) throw new Error("IMPORT_FIDELITY_REPAIR_PLAN_REQUIRED");
				return Response.json(this.repository.applyImportFidelityRepair(body.expected_plan));
			}
			return new Response("Not found", { status: 404 });
		} catch (error) {
			const message = error instanceof Error ? error.message : "SQLite operation failed";
			let diagnostic: Record<string, unknown> | null = null;
			try {
				const parsed = JSON.parse(message);
				if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
					diagnostic = parsed as Record<string, unknown>;
			} catch {
				// Non-budget errors retain the existing plain diagnostic.
			}
			const code = String(diagnostic?.code || "");
			return Response.json(
				{
					ok: false,
					error: code || message,
					...(diagnostic ?? {}),
				},
				{ status: code.startsWith("WRITE_BUDGET_") ? 429 : 400 },
			);
		}
	}

	async alarm(): Promise<void> {
		this.ensureInitialized();
		const status = this.writeBudget.status();
		if (status.mode === "DEGRADED" || status.mode === "HARD_STOP") {
			console.warn(
				status.mode === "HARD_STOP" ? "WRITE_BUDGET_EXHAUSTED" : "WRITE_BUDGET_DEGRADED",
				{
					...status,
					operation_category: "google_outbox_alarm",
				},
			);
			return;
		}
		const pending = this.repository.pendingGoogleOutbox(4);
		for (const rawEntry of pending.entries) {
			const entry = rawEntry as Record<string, unknown>;
			const generation = Number(entry.generation);
			const payload = entry.payload as Record<string, unknown>;
			try {
				await signedAppsScriptRequest(this.env, "sqlite_manual_apply", {
					method: "POST",
					body: payload,
				});
				this.repository.ackGoogleOutbox(
					generation,
					Number(payload.generation),
					String(payload.entity_key || ""),
				);
				console.log("Phase 6 Durable Object alarm delivered Google manual state", {
					generation,
					delivered_generation: payload.generation,
					operation: payload.operation,
				});
			} catch (error) {
				this.repository.failGoogleOutbox(
					generation,
					error instanceof Error ? error.message : "Google manual mirror failed",
				);
				break;
			}
		}
		const nextAlarm = this.repository.nextOutboxAlarmAt();
		if (nextAlarm !== null)
			await this.writeBudget.runKnownWrite(
				{
					category: "google_outbox_retry_alarm",
					importance: "BACKGROUND",
					source: "google_outbox",
				},
				1,
				() => this.state.storage.setAlarm(Math.max(Date.now(), nextAlarm)),
			);
	}
}
