import { mechanicalWorkTitleKey } from "./work-identity.ts";

type SqlValue = string | number | ArrayBuffer | null;

type Sql = {
	exec<T extends Record<string, SqlValue> = Record<string, SqlValue>>(
		query: string,
		...bindings: SqlValue[]
	): SqlStorageCursor<T>;
};

export type CoursePlanStorage = Pick<DurableObjectStorage, "sql" | "transactionSync">;

export const COURSE_PLAN_WORK_TYPES = [
	"ASSIGNMENT",
	"READING",
	"LAB",
	"DISCUSSION",
	"QUIZ",
	"TEST",
	"MIDTERM",
	"EXAM",
	"FINAL_EXAM",
	"REFLECTION",
	"SUPPORT",
	"OPTIONAL",
	"CATCH_UP",
	"OTHER",
] as const;

export type CoursePlanWorkType = (typeof COURSE_PLAN_WORK_TYPES)[number];

export type CoursePlanProposal = {
	course: {
		course_id: string;
		institution: string;
		course_code: string;
		course_name: string;
		term: string;
		lms: string;
		timezone: string;
	};
	source: {
		logical_source_key: string;
		source_type: "COURSE_PLAN_PDF";
		source_title: string;
		version?: string;
		revision?: string;
		source_locator?: string;
	};
	items: CoursePlanItem[];
	conflict_resolutions?: CoursePlanConflictResolution[];
};

export type CoursePlanItem = {
	source_item_key: string;
	title: string;
	work_type: CoursePlanWorkType;
	requirement: "REQUIRED" | "OPTIONAL" | "CONDITIONAL" | "CATCH_UP";
	due_at?: string;
	assessment_date?: string;
	available_from?: string;
	available_until?: string;
	late_until?: string;
	source_anchor?: string;
	provenance_text?: string;
	notes?: string;
};

export type CoursePlanConflictResolution = {
	source_item_key: string;
	work_id?: string;
	preserve_due_precedence?: boolean;
};

export type PlannedCoursePlanItem = {
	item: CoursePlanItem;
	work_id: string;
	evidence_id: string;
	action: "CREATE" | "UPDATE" | "UNCHANGED";
	matched_by: "SOURCE_ITEM" | "NORMALIZED_TITLE" | "EXPLICIT_RESOLUTION" | "NEW";
	canonical_due_at: string | null;
	canonical_primary_source_id: string;
};

export type CoursePlanConflict = {
	conflict_type: "AMBIGUOUS_IDENTITY" | "DUE_DATE_CONFLICT";
	source_item_key: string;
	message: string;
	candidate_work_ids?: string[];
	claims?: Array<{ source_id: string; source_type: string; due_at: string }>;
};

export type CoursePlanPreview = {
	ok: boolean;
	mode: "preview";
	proposal_hash: string;
	preview_token: string;
	course_id: string;
	source_id: string;
	items: PlannedCoursePlanItem[];
	conflicts: CoursePlanConflict[];
	changes: {
		courses_inserted: number;
		sources_inserted: number;
		sources_updated: number;
		work_items_inserted: number;
		work_items_updated: number;
		evidence_inserted: number;
		evidence_updated: number;
		evidence_deactivated: number;
		reconciliation_upserted: number;
		application_rows_written: number;
	};
};

type DbRow = Record<string, SqlValue>;

export type PreparedCoursePlanCommit = {
	preview: CoursePlanPreview;
	source: DbRow;
	workRows: DbRow[];
	evidenceRows: DbRow[];
	deactivateEvidenceIds: string[];
	reconciliationRows: DbRow[];
};

const WORK_COLUMNS = [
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
] as const;

const EVIDENCE_COLUMNS = [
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
] as const;

function one<T extends DbRow>(cursor: SqlStorageCursor<T>): T | null {
	return cursor.toArray()[0] ?? null;
}

function text(value: unknown): string {
	return value == null ? "" : String(value);
}

function trimRequired(value: unknown, field: string, max: number): string {
	const result = text(value).trim();
	if (!result) throw new Error(`${field} is required`);
	if (result.length > max) throw new Error(`${field} exceeds ${max} characters`);
	return result;
}

function isoTimestamp(value: unknown, field: string): string | null {
	const result = text(value).trim();
	if (!result) return null;
	const match =
		/^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/.exec(
			result,
		);
	if (!match || !Number.isFinite(Date.parse(result))) {
		throw new Error(`${field} must be an ISO-8601 timestamp with an explicit timezone`);
	}
	isoDate(match[1], field);
	return result;
}

function isoDate(value: unknown, field: string): string | null {
	const result = text(value).trim();
	if (!result) return null;
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(result);
	if (!match) throw new Error(`${field} must be YYYY-MM-DD`);
	const date = new Date(`${result}T00:00:00.000Z`);
	if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== result)
		throw new Error(`${field} is not a real date`);
	return result;
}

function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (value && typeof value === "object") {
		return `{${Object.entries(value as Record<string, unknown>)
			.filter(([, child]) => child !== undefined)
			.sort(([left], [right]) => left.localeCompare(right))
			.map(([key, child]) => `${JSON.stringify(key)}:${stableJson(child)}`)
			.join(",")}}`;
	}
	return JSON.stringify(value) ?? "null";
}

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function coursePlanProposalHash(proposal: CoursePlanProposal): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(stableJson(proposal)),
	);
	return base64Url(new Uint8Array(digest));
}

function fnv1a(value: string): string {
	let hash = 2166136261;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

function normalizedTitle(value: string): string {
	return value
		.toLowerCase()
		.replace(/\bchap(?:ter)?\b/g, "ch")
		.replace(/\bfinal examination\b/g, "final exam")
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.replace(/\s+/g, " ");
}

function sameRow(left: DbRow | null, right: DbRow, columns: readonly string[]): boolean {
	if (!left) return false;
	return columns.every((column) => (left[column] ?? null) === (right[column] ?? null));
}

function sourceRank(sourceType: string): number {
	return (
		{ BLACKBOARD_ICS: 4, COURSE_PLAN_PDF: 3, BLACKBOARD_REST: 2 }[sourceType.toUpperCase()] ?? 1
	);
}

function sameInstant(left: string, right: string): boolean {
	return Date.parse(left) === Date.parse(right);
}

function validateProposal(input: CoursePlanProposal): CoursePlanProposal {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		throw new Error("proposal must be an object");
	}
	const course = {
		course_id: trimRequired(input.course?.course_id, "course.course_id", 180),
		institution: trimRequired(input.course?.institution, "course.institution", 240),
		course_code: trimRequired(input.course?.course_code, "course.course_code", 120),
		course_name: trimRequired(input.course?.course_name, "course.course_name", 240),
		term: trimRequired(input.course?.term, "course.term", 80),
		lms: trimRequired(input.course?.lms, "course.lms", 100),
		timezone: trimRequired(input.course?.timezone, "course.timezone", 80),
	};
	if (input.source?.source_type !== "COURSE_PLAN_PDF") {
		throw new Error("source.source_type must be COURSE_PLAN_PDF");
	}
	const source = {
		logical_source_key: trimRequired(
			input.source.logical_source_key,
			"source.logical_source_key",
			180,
		),
		source_type: "COURSE_PLAN_PDF" as const,
		source_title: trimRequired(input.source.source_title, "source.source_title", 300),
		version: text(input.source.version).trim() || undefined,
		revision: text(input.source.revision).trim() || undefined,
		source_locator: text(input.source.source_locator).trim() || undefined,
	};
	if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > 2500) {
		throw new Error("items must contain 1 through 2500 records");
	}
	const keys = new Set<string>();
	const items = input.items.map((item, index) => {
		const sourceItemKey = trimRequired(
			item.source_item_key,
			`items[${index}].source_item_key`,
			200,
		);
		if (keys.has(sourceItemKey)) throw new Error(`duplicate source_item_key: ${sourceItemKey}`);
		keys.add(sourceItemKey);
		if (!COURSE_PLAN_WORK_TYPES.includes(item.work_type)) {
			throw new Error(`items[${index}].work_type is unsupported`);
		}
		if (!["REQUIRED", "OPTIONAL", "CONDITIONAL", "CATCH_UP"].includes(item.requirement)) {
			throw new Error(`items[${index}].requirement is unsupported`);
		}
		const dueAt = isoTimestamp(item.due_at, `items[${index}].due_at`);
		const assessmentDate = isoDate(item.assessment_date, `items[${index}].assessment_date`);
		const availableFrom = isoTimestamp(item.available_from, `items[${index}].available_from`);
		const availableUntil = isoTimestamp(
			item.available_until,
			`items[${index}].available_until`,
		);
		const lateUntil = isoTimestamp(item.late_until, `items[${index}].late_until`);
		if (
			availableFrom &&
			availableUntil &&
			Date.parse(availableFrom) > Date.parse(availableUntil)
		) {
			throw new Error(`items[${index}] availability window is reversed`);
		}
		return {
			source_item_key: sourceItemKey,
			title: trimRequired(item.title, `items[${index}].title`, 500),
			work_type: item.work_type,
			requirement: item.requirement,
			due_at: dueAt ?? undefined,
			assessment_date: assessmentDate ?? undefined,
			available_from: availableFrom ?? undefined,
			available_until: availableUntil ?? undefined,
			late_until: lateUntil ?? undefined,
			source_anchor: text(item.source_anchor).trim().slice(0, 500) || undefined,
			provenance_text: text(item.provenance_text).trim().slice(0, 4000) || undefined,
			notes: text(item.notes).trim().slice(0, 1200) || undefined,
		};
	});
	return {
		course,
		source,
		items,
		conflict_resolutions: Array.isArray(input.conflict_resolutions)
			? input.conflict_resolutions.map((resolution) => ({
					source_item_key: trimRequired(
						resolution.source_item_key,
						"conflict_resolutions.source_item_key",
						200,
					),
					work_id: text(resolution.work_id).trim() || undefined,
					preserve_due_precedence: resolution.preserve_due_precedence === true,
				}))
			: [],
	};
}

function sourceIdFor(proposal: CoursePlanProposal): string {
	return `source:course-plan:${fnv1a(
		`${proposal.course.course_id}|${proposal.source.logical_source_key}`,
	)}`;
}

function proposalMetadata(proposal: CoursePlanProposal): string {
	return stableJson({
		logical_source_key: proposal.source.logical_source_key,
		version: proposal.source.version,
		revision: proposal.source.revision,
		source_locator: proposal.source.source_locator,
	});
}

function issueId(...parts: string[]): string {
	return `issue:course-plan:${fnv1a(parts.join("|"))}`;
}

function appWriteCount(changes: CoursePlanPreview["changes"]): number {
	return (
		changes.courses_inserted +
		changes.sources_inserted +
		changes.sources_updated +
		changes.work_items_inserted +
		changes.work_items_updated +
		changes.evidence_inserted +
		changes.evidence_updated +
		changes.evidence_deactivated +
		changes.reconciliation_upserted
	);
}

export function shouldAutomaticallySurfaceAssessment(
	workType: CoursePlanWorkType,
	assessmentDate: string,
	today: string,
): boolean {
	const assessment = isoDate(assessmentDate, "assessment_date")!;
	const current = isoDate(today, "today")!;
	const days = Math.round(
		(Date.parse(`${assessment}T00:00:00.000Z`) - Date.parse(`${current}T00:00:00.000Z`)) /
			86_400_000,
	);
	const threshold =
		workType === "QUIZ" || workType === "TEST"
			? 14
			: ["MIDTERM", "EXAM", "FINAL_EXAM"].includes(workType)
				? 30
				: -1;
	return days >= 0 && days <= threshold;
}

function indexRow(index: Map<string, DbRow[]>, key: string, row: DbRow): void {
	const rows = index.get(key);
	if (rows) rows.push(row);
	else index.set(key, [row]);
}

function aliasAndDue(title: unknown, dueAt: unknown): string | null {
	const alias = mechanicalWorkTitleKey(title);
	const due = Date.parse(text(dueAt));
	return alias && Number.isFinite(due) ? JSON.stringify([alias, due]) : null;
}

function logicalSourceKey(source: DbRow): unknown {
	try {
		return JSON.parse(text(source.metadata_json))?.logical_source_key;
	} catch {
		return null;
	}
}

export class CoursePlanImporter {
	private readonly sql: Sql;
	private readonly storage: CoursePlanStorage;
	private readonly writeBudget?: import("./write-budget.ts").WriteBudgetGuard;

	constructor(
		storage: CoursePlanStorage,
		writeBudget?: import("./write-budget.ts").WriteBudgetGuard,
	) {
		this.storage = storage;
		this.sql = storage.sql;
		this.writeBudget = writeBudget;
	}

	async preview(
		input: CoursePlanProposal,
		now = new Date().toISOString(),
	): Promise<CoursePlanPreview> {
		return (await this.plan(input, now)).preview;
	}

	async commit(
		input: CoursePlanProposal,
		previewToken: string,
		now = new Date().toISOString(),
		testFailureAfterWrites?: number,
	) {
		const plan = await this.prepareCommit(input, previewToken, now);
		if (this.writeBudget && !this.writeBudget.inMutationScope) {
			return this.writeBudget.runSync(
				{
					category: "course_plan_commit",
					importance: "ESSENTIAL",
					estimatedRows: plan.preview.changes.application_rows_written,
					source: plan.preview.source_id,
				},
				() =>
					this.storage.transactionSync(() =>
						this.applyPreparedCommit(plan, now, testFailureAfterWrites, true),
					),
			).value;
		}
		return this.storage.transactionSync(() =>
			this.applyPreparedCommit(plan, now, testFailureAfterWrites),
		);
	}

	async prepareCommit(
		input: CoursePlanProposal,
		previewToken: string,
		now = new Date().toISOString(),
	): Promise<PreparedCoursePlanCommit> {
		const plan = await this.plan(input, now);
		if (previewToken !== plan.preview.preview_token) {
			throw new Error("preview_token does not match this exact proposal");
		}
		if (plan.preview.conflicts.length) {
			throw new Error(
				"proposal still has unresolved conflicts; preview and resolve them first",
			);
		}
		return plan;
	}

	applyPreparedCommit(
		plan: PreparedCoursePlanCommit,
		now: string,
		testFailureAfterWrites?: number,
		reservationIncludesPlan = false,
	) {
		const existingSource = one(
			this.sql.exec<DbRow>(
				"SELECT * FROM sources WHERE source_id = ?",
				plan.source.source_id,
			),
		);
		this.assertSourceIdentity(
			existingSource,
			plan.source.course_id,
			logicalSourceKey(plan.source),
		);
		if (!reservationIncludesPlan && this.writeBudget?.inMutationScope) {
			const status = this.writeBudget.readOnlyStatus();
			// The enclosing canonical mutation can clean up 25 receipts and write four metadata rows.
			if (
				status.used_rows + plan.preview.changes.application_rows_written + 29 >=
				status.hard_limit
			)
				throw new Error(
					JSON.stringify({
						code: "WRITE_BUDGET_EXHAUSTED",
						reason: "PREFLIGHT_RESERVATION_REACHES_HARD_STOP",
						current_period: status.period,
						usage: status.used_rows,
						active_profile: status.profile,
						hard_limit: status.hard_limit,
						operation_category: "course_plan_canonical_commit",
						source: plan.source.source_id,
					}),
				);
		}
		let writes = 0;
		const execute = (query: string, ...values: SqlValue[]) => {
			this.sql.exec(query, ...values);
			writes += 1;
			if (testFailureAfterWrites && writes >= testFailureAfterWrites) {
				throw new Error("injected course-plan commit failure");
			}
		};
		if (plan.preview.changes.sources_inserted) {
			execute(
				`INSERT INTO sources (source_id, course_id, source_type, source_title, owner, origin, refresh_mode, last_checked_at, last_imported_at, active, metadata_json, created_at, updated_at)
				 VALUES (?, ?, ?, ?, 'COLLEGE', 'CHATGPT_STRUCTURED_IMPORT', 'MANUAL', NULL, ?, 1, ?, ?, ?)`,
				plan.source.source_id,
				plan.source.course_id,
				plan.source.source_type,
				plan.source.source_title,
				plan.source.last_imported_at,
				plan.source.metadata_json,
				plan.source.created_at,
				plan.source.updated_at,
			);
		} else if (plan.preview.changes.sources_updated) {
			execute(
				"UPDATE sources SET source_title = ?, last_imported_at = ?, active = 1, metadata_json = ?, updated_at = ? WHERE source_id = ?",
				plan.source.source_title,
				plan.source.last_imported_at,
				plan.source.metadata_json,
				plan.source.updated_at,
				plan.source.source_id,
			);
		}
		for (const work of plan.workRows) {
			const existing = one(
				this.sql.exec<DbRow>("SELECT * FROM work_items WHERE work_id = ?", work.work_id),
			);
			if (!existing) {
				execute(
					`INSERT INTO work_items (${WORK_COLUMNS.join(", ")}) VALUES (${WORK_COLUMNS.map(() => "?").join(", ")})`,
					...WORK_COLUMNS.map((column) => work[column] as SqlValue),
				);
			} else {
				execute(
					`UPDATE work_items SET ${WORK_COLUMNS.slice(1)
						.map((column) => `${column} = ?`)
						.join(", ")} WHERE work_id = ?`,
					...WORK_COLUMNS.slice(1).map((column) => work[column] as SqlValue),
					work.work_id,
				);
			}
		}
		for (const evidence of plan.evidenceRows) {
			const existing = one(
				this.sql.exec<DbRow>(
					"SELECT * FROM work_evidence WHERE evidence_id = ?",
					evidence.evidence_id,
				),
			);
			if (!existing) {
				execute(
					`INSERT INTO work_evidence (${EVIDENCE_COLUMNS.join(", ")}) VALUES (${EVIDENCE_COLUMNS.map(() => "?").join(", ")})`,
					...EVIDENCE_COLUMNS.map((column) => evidence[column] as SqlValue),
				);
			} else {
				execute(
					`UPDATE work_evidence SET ${EVIDENCE_COLUMNS.slice(1)
						.map((column) => `${column} = ?`)
						.join(", ")} WHERE evidence_id = ?`,
					...EVIDENCE_COLUMNS.slice(1).map((column) => evidence[column] as SqlValue),
					evidence.evidence_id,
				);
			}
		}
		for (const evidenceId of plan.deactivateEvidenceIds) {
			execute(
				"UPDATE work_evidence SET active = 0, observed_at = ? WHERE evidence_id = ? AND active = 1",
				now,
				evidenceId,
			);
		}
		for (const issue of plan.reconciliationRows) {
			execute(
				`INSERT INTO reconciliation (issue_id, course_id, work_id, source_id, source_item_id, issue_type, severity, details, status, created_at, updated_at, resolved_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(issue_id) DO UPDATE SET details = excluded.details, status = excluded.status, updated_at = excluded.updated_at, resolved_at = excluded.resolved_at`,
				...([
					issue.issue_id,
					issue.course_id,
					issue.work_id,
					issue.source_id,
					issue.source_item_id,
					issue.issue_type,
					issue.severity,
					issue.details,
					issue.status,
					issue.created_at,
					issue.updated_at,
					issue.resolved_at,
				] as SqlValue[]),
			);
		}
		return {
			ok: true,
			mode: "commit" as const,
			proposal_hash: plan.preview.proposal_hash,
			course_id: plan.preview.course_id,
			source_id: plan.preview.source_id,
			work_ids: plan.preview.items.map((item) => item.work_id),
			changes: plan.preview.changes,
		};
	}

	private assertSourceIdentity(
		source: DbRow | null,
		courseId: unknown,
		sourceKey: unknown,
	): void {
		if (
			source &&
			(source.course_id !== courseId ||
				source.source_type !== "COURSE_PLAN_PDF" ||
				logicalSourceKey(source) !== sourceKey)
		)
			throw new Error("Logical source identity collides with a different canonical source");
	}

	private async plan(input: CoursePlanProposal, now: string): Promise<PreparedCoursePlanCommit> {
		isoTimestamp(now, "now");
		const proposal = validateProposal(input);
		const proposalHash = await coursePlanProposalHash(proposal);
		const previewToken = `scc-course-plan-v1:${proposalHash}`;
		const existingCourse = one(
			this.sql.exec<DbRow>(
				"SELECT * FROM courses WHERE course_id = ?",
				proposal.course.course_id,
			),
		);
		if (!existingCourse)
			throw new Error("Unknown course_id; configure the canonical course first");
		for (const field of [
			"institution",
			"course_code",
			"course_name",
			"term",
			"lms",
			"timezone",
		] as const) {
			if (text(existingCourse[field]) !== proposal.course[field]) {
				throw new Error(`course.${field} does not match the canonical course`);
			}
		}
		const sourceId = sourceIdFor(proposal);
		const existingSource = one(
			this.sql.exec<DbRow>("SELECT * FROM sources WHERE source_id = ?", sourceId),
		);
		this.assertSourceIdentity(
			existingSource,
			proposal.course.course_id,
			proposal.source.logical_source_key,
		);
		const metadata = proposalMetadata(proposal);
		const sourceSemanticChanged =
			!existingSource ||
			text(existingSource.source_title) !== proposal.source.source_title ||
			text(existingSource.metadata_json) !== metadata ||
			Number(existingSource.active) !== 1;
		const source: DbRow = {
			source_id: sourceId,
			course_id: proposal.course.course_id,
			source_type: "COURSE_PLAN_PDF",
			source_title: proposal.source.source_title,
			last_imported_at: sourceSemanticChanged
				? now
				: (existingSource?.last_imported_at ?? now),
			metadata_json: metadata,
			created_at: existingSource?.created_at ?? now,
			updated_at: sourceSemanticChanged ? now : (existingSource?.updated_at ?? now),
		};
		const works = this.sql
			.exec<DbRow>(
				"SELECT * FROM work_items WHERE course_id = ? ORDER BY work_id",
				proposal.course.course_id,
			)
			.toArray();
		const evidence = this.sql
			.exec<DbRow>(
				`SELECT e.*, s.source_type, s.active AS source_active FROM work_evidence e JOIN sources s ON s.source_id = e.source_id
				 WHERE e.course_id = ? ORDER BY e.evidence_id`,
				proposal.course.course_id,
			)
			.toArray();
		const workById = new Map(works.map((work) => [text(work.work_id), work]));
		const worksByTitle = new Map<string, DbRow[]>();
		const worksByAliasAndDue = new Map<string, DbRow[]>();
		for (const work of works) {
			if (work.canonical_status === "ARCHIVED") continue;
			const title = normalizedTitle(text(work.title));
			const alias = aliasAndDue(work.title, work.due_at);
			if (title) indexRow(worksByTitle, title, work);
			if (alias) indexRow(worksByAliasAndDue, alias, work);
		}
		const evidenceByWorkId = new Map<string, DbRow[]>();
		const evidenceBySourceItem = new Map<string, DbRow>();
		for (const row of evidence) {
			indexRow(evidenceByWorkId, text(row.work_id), row);
			if (row.source_id === sourceId) evidenceBySourceItem.set(text(row.source_item_id), row);
		}
		const resolutionByKey = new Map(
			(proposal.conflict_resolutions ?? []).map((resolution) => [
				resolution.source_item_key,
				resolution,
			]),
		);
		const incomingKeys = new Set(proposal.items.map((item) => item.source_item_key));
		const conflicts: CoursePlanConflict[] = [];
		const plannedItems: PlannedCoursePlanItem[] = [];
		const workRows: DbRow[] = [];
		const evidenceRows: DbRow[] = [];
		const reconciliationRows: DbRow[] = [];
		const claimedWorkIds = new Set<string>();
		let workInserted = 0;
		let workUpdated = 0;
		let evidenceInserted = 0;
		let evidenceUpdated = 0;

		for (const item of proposal.items) {
			const existingEvidence = evidenceBySourceItem.get(item.source_item_key);
			const resolution = resolutionByKey.get(item.source_item_key);
			let work = existingEvidence ? workById.get(text(existingEvidence.work_id)) : undefined;
			let matchedBy: PlannedCoursePlanItem["matched_by"] = "SOURCE_ITEM";
			if (!work && resolution?.work_id) {
				work = workById.get(resolution.work_id);
				if (!work)
					throw new Error(
						`Resolved work_id is not in this course: ${resolution.work_id}`,
					);
				matchedBy = "EXPLICIT_RESOLUTION";
			}
			if (!work) {
				const unclaimed = (candidate: DbRow) =>
					!claimedWorkIds.has(text(candidate.work_id));
				const titleMatches = (worksByTitle.get(normalizedTitle(item.title)) ?? []).filter(
					unclaimed,
				);
				const alias = aliasAndDue(item.title, item.due_at);
				const candidates =
					titleMatches.length || !alias
						? titleMatches
						: (worksByAliasAndDue.get(alias) ?? []).filter(unclaimed);
				if (candidates.length === 1) {
					work = candidates[0];
					matchedBy = "NORMALIZED_TITLE";
				} else if (candidates.length > 1) {
					conflicts.push({
						conflict_type: "AMBIGUOUS_IDENTITY",
						source_item_key: item.source_item_key,
						message:
							"Multiple canonical WorkItems have the same deterministic normalized title; choose an exact work_id.",
						candidate_work_ids: candidates.map((candidate) => text(candidate.work_id)),
					});
					continue;
				}
			}
			let workId: string;
			if (work) workId = text(work.work_id);
			else {
				workId = `work:course-plan:${fnv1a(
					`${proposal.course.course_id}|${proposal.source.logical_source_key}|${item.source_item_key}`,
				)}`;
				matchedBy = "NEW";
			}
			claimedWorkIds.add(workId);
			const otherEvidence = (evidenceByWorkId.get(workId) ?? []).filter(
				(row) =>
					Number(row.active) === 1 &&
					Number(row.source_active) === 1 &&
					text(row.source_id) !== sourceId,
			);
			const otherClaims = otherEvidence
				.filter((row) => text(row.observed_due_at))
				.map((row) => ({
					source_id: text(row.source_id),
					source_type: text(row.source_type),
					due_at: text(row.observed_due_at),
				}));
			const differingClaims = item.due_at
				? otherClaims.filter((claim) => !sameInstant(claim.due_at, item.due_at!))
				: [];
			if (differingClaims.length && !resolution?.preserve_due_precedence) {
				conflicts.push({
					conflict_type: "DUE_DATE_CONFLICT",
					source_item_key: item.source_item_key,
					message:
						"The imported deadline conflicts with active canonical source evidence; explicitly preserve both claims and source precedence.",
					claims: [
						...differingClaims,
						{
							source_id: sourceId,
							source_type: "COURSE_PLAN_PDF",
							due_at: item.due_at!,
						},
					],
				});
				continue;
			}
			const strongestOtherEvidence = [...otherEvidence].sort(
				(left, right) =>
					sourceRank(text(right.source_type)) - sourceRank(text(left.source_type)),
			)[0];
			const preserveOther = Boolean(
				strongestOtherEvidence &&
				sourceRank(text(strongestOtherEvidence.source_type)) >
					sourceRank("COURSE_PLAN_PDF"),
			);
			const canonicalDueAt = preserveOther
				? (otherClaims.find(
						(claim) => claim.source_id === text(strongestOtherEvidence.source_id),
					)?.due_at ??
					(text(work?.due_at) || null))
				: (item.due_at ?? null);
			const primarySourceId = preserveOther
				? text(strongestOtherEvidence.source_id)
				: sourceId;
			const nextWork: DbRow = {
				work_id: workId,
				course_id: proposal.course.course_id,
				title: preserveOther ? text(work?.title) || item.title : item.title,
				work_type: item.work_type,
				requirement: item.requirement,
				due_mode: canonicalDueAt
					? "DUE"
					: item.available_from || item.available_until
						? "WINDOW"
						: "NONE",
				due_at: canonicalDueAt,
				late_until: item.late_until ?? null,
				assessment_date: item.assessment_date ?? null,
				available_from: item.available_from ?? null,
				available_until: item.available_until ?? null,
				canonical_status: "ACTIVE",
				primary_source_id: primarySourceId,
				notes: item.notes ?? text(work?.notes),
				created_at: work?.created_at ?? now,
				updated_at: now,
			};
			const workChanged = !sameRow(
				work ?? null,
				nextWork,
				WORK_COLUMNS.filter((column) => column !== "updated_at"),
			);
			if (workChanged) {
				workRows.push(nextWork);
				if (work) workUpdated += 1;
				else workInserted += 1;
			}
			const evidenceId =
				text(existingEvidence?.evidence_id) ||
				`evidence:course-plan:${fnv1a(`${sourceId}|${item.source_item_key}`)}`;
			const nextEvidence: DbRow = {
				evidence_id: evidenceId,
				work_id: workId,
				course_id: proposal.course.course_id,
				source_id: sourceId,
				source_item_id: item.source_item_key,
				observed_title: item.title,
				observed_due_at: item.due_at ?? null,
				observed_assessment_date: item.assessment_date ?? null,
				observed_available_from: item.available_from ?? null,
				observed_available_until: item.available_until ?? null,
				source_anchor: item.source_anchor ?? "",
				source_text: item.provenance_text ?? "",
				observed_at: now,
				active: 1,
			};
			const evidenceChanged = !sameRow(
				existingEvidence ?? null,
				nextEvidence,
				EVIDENCE_COLUMNS.filter((column) => column !== "observed_at"),
			);
			if (evidenceChanged) {
				evidenceRows.push(nextEvidence);
				if (existingEvidence) evidenceUpdated += 1;
				else evidenceInserted += 1;
			}
			if (differingClaims.length && resolution?.preserve_due_precedence) {
				const id = issueId(proposal.course.course_id, workId, "DUE_DATE_CONFLICT");
				const existingIssue = one(
					this.sql.exec<DbRow>("SELECT * FROM reconciliation WHERE issue_id = ?", id),
				);
				const details = stableJson({
					claims: [
						...differingClaims,
						{
							source_id: sourceId,
							source_type: "COURSE_PLAN_PDF",
							due_at: item.due_at,
						},
					],
					resolution: "PRESERVE_BOTH_USE_PRECEDENCE",
				});
				const issue: DbRow = {
					issue_id: id,
					course_id: proposal.course.course_id,
					work_id: workId,
					source_id: sourceId,
					source_item_id: item.source_item_key,
					issue_type: "CONFLICTING_DUE_DATE",
					severity: "WARN",
					details,
					status: "RESOLVED",
					created_at: existingIssue?.created_at ?? now,
					updated_at: now,
					resolved_at: existingIssue?.resolved_at ?? now,
				};
				if (!sameRow(existingIssue, issue, ["details", "status", "resolved_at"])) {
					reconciliationRows.push(issue);
				}
			}
			plannedItems.push({
				item,
				work_id: workId,
				evidence_id: evidenceId,
				action: !work ? "CREATE" : workChanged || evidenceChanged ? "UPDATE" : "UNCHANGED",
				matched_by: matchedBy,
				canonical_due_at: canonicalDueAt,
				canonical_primary_source_id: primarySourceId,
			});
		}

		const deactivateEvidence = [...evidenceBySourceItem.values()].filter(
			(row) => Number(row.active) === 1 && !incomingKeys.has(text(row.source_item_id)),
		);
		const remainingWorkIds = new Set(plannedItems.map((item) => item.work_id));
		for (const [workId, claims] of evidenceByWorkId) {
			if (
				claims.some(
					(claim) =>
						claim.source_id !== sourceId &&
						Number(claim.active) === 1 &&
						Number(claim.source_active) === 1,
				)
			)
				remainingWorkIds.add(workId);
		}
		const markedMissing = new Set<string>();
		for (const row of deactivateEvidence) {
			const workId = text(row.work_id);
			const linkedWork = workById.get(workId);
			if (
				linkedWork &&
				!remainingWorkIds.has(workId) &&
				!markedMissing.has(workId) &&
				linkedWork.canonical_status !== "ARCHIVED" &&
				linkedWork.canonical_status !== "SOURCE_MISSING"
			) {
				workRows.push({
					...linkedWork,
					canonical_status: "SOURCE_MISSING",
					updated_at: now,
				});
				markedMissing.add(workId);
				workUpdated += 1;
			}
			const id = issueId(
				proposal.course.course_id,
				text(row.work_id),
				text(row.source_item_id),
				"SOURCE_DISAPPEARED",
			);
			const existing = one(
				this.sql.exec<DbRow>("SELECT * FROM reconciliation WHERE issue_id = ?", id),
			);
			if (!existing || text(existing.status) !== "OPEN") {
				reconciliationRows.push({
					issue_id: id,
					course_id: proposal.course.course_id,
					work_id: row.work_id,
					source_id: sourceId,
					source_item_id: row.source_item_id,
					issue_type: "SOURCE_DISAPPEARED",
					severity: "WARN",
					details:
						"The revised course plan omitted this source item. Evidence was retained as inactive and canonical history was not deleted.",
					status: "OPEN",
					created_at: existing?.created_at ?? now,
					updated_at: now,
					resolved_at: null,
				});
			}
		}
		const changes: CoursePlanPreview["changes"] = {
			courses_inserted: 0,
			sources_inserted: existingSource ? 0 : 1,
			sources_updated: existingSource && sourceSemanticChanged ? 1 : 0,
			work_items_inserted: workInserted,
			work_items_updated: workUpdated,
			evidence_inserted: evidenceInserted,
			evidence_updated: evidenceUpdated,
			evidence_deactivated: deactivateEvidence.length,
			reconciliation_upserted: reconciliationRows.length,
			application_rows_written: 0,
		};
		changes.application_rows_written = appWriteCount(changes);
		return {
			preview: {
				ok: conflicts.length === 0,
				mode: "preview",
				proposal_hash: proposalHash,
				preview_token: previewToken,
				course_id: proposal.course.course_id,
				source_id: sourceId,
				items: plannedItems,
				conflicts,
				changes,
			},
			source,
			workRows,
			evidenceRows,
			deactivateEvidenceIds: deactivateEvidence.map((row) => text(row.evidence_id)),
			reconciliationRows,
		};
	}
}
