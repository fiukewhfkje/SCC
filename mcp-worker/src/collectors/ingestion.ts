import { isExactTimestamp } from "../timestamp.ts";
import {
	createBlackboardScopeResolver,
	trustedBlackboardWorks,
	trustedBlackboardUids,
} from "../blackboard-scope.ts";
import { canonicalGoogleUrl, currentness } from "./rotating-source.ts";
import { deadlineSet, dueResolutionMarker, type DueClaim } from "../due-conflicts.ts";
import type { SccSqlStorage } from "../scc-sqlite.ts";
import { WriteBudgetGuard, type WriteBudgetReport } from "../write-budget.ts";
import { exactNormalizedWorkTitle, mechanicalWorkTitleKey } from "../work-identity.ts";
import {
	stableJson,
	type CollectorItem,
	type CollectorProvider,
	type CollectorResult,
} from "./result.ts";
import { parseStructuralDate } from "./google-structure.ts";
import {
	combineSourceStructures,
	normalizeSourceDocumentStructure,
	normalizeSourceStructure,
	serializeSourceDocumentStructure,
	serializeSourceStructure,
	type SingularSourceStructure,
	type SourceDocumentStructure,
} from "../source-structure.ts";

type SqlValue = string | number | ArrayBuffer | null;
type SqlRow = Record<string, SqlValue>;

export type CollectorIngestionStatus = "APPLIED" | "UNCHANGED" | "HEALTH_ONLY" | "STALE_REJECTED";

export type CollectorIngestionResult = {
	ok: true;
	status: CollectorIngestionStatus;
	source_id: string;
	observed_at: string;
	application_rows_written: number;
	observability_rows_written: number;
	created_work_items: number;
	updated_work_items: number;
	upserted_evidence: number;
	inactivated_evidence: number;
	upserted_context: number;
	inactivated_context: number;
	upserted_document_context: number;
	inactivated_document_context: number;
	upserted_reconciliation: number;
	write_budget?: WriteBudgetReport;
};

type WorkObservation = {
	item: CollectorItem;
	courseId: string | null;
	title: string;
	dueAt: string | null;
	workType: string;
	anchor: string;
	text: string;
};

type ContextUnit = { date: string; text: string; structure?: SingularSourceStructure };
type DocumentContextUnit = { text: string; structure: SourceDocumentStructure };

function one<T extends SqlRow>(cursor: SqlStorageCursor<T>): T | null {
	return cursor.toArray()[0] ?? null;
}

function text(value: unknown): string {
	return value == null ? "" : String(value).trim();
}

function record(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function json(value: unknown): Record<string, unknown> {
	try {
		return record(JSON.parse(text(value) || "{}"));
	} catch {
		return {};
	}
}

function iso(value: unknown): string | null {
	const candidate = text(value);
	if (!candidate || !Number.isFinite(Date.parse(candidate))) return null;
	return new Date(candidate).toISOString();
}

function dueDate(value: unknown): string {
	return iso(value)?.slice(0, 10) ?? "";
}

function normalizedTitle(value: unknown): string {
	return exactNormalizedWorkTitle(value);
}

function deterministicId(prefix: string, ...parts: unknown[]): string {
	return `${prefix}:${parts.map((part) => encodeURIComponent(text(part))).join(":")}`;
}

function compactHash(value: string, seed: number): string {
	let hash = seed >>> 0;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

function contextHistoryFingerprint(row: SqlRow): string {
	const value = stableJson({
		source_ref: text(row.source_ref),
		source_id: text(row.source_id),
		section_id: text(row.section_id),
		context_date: text(row.context_date),
		source_title: text(row.source_title),
		source_locator: text(row.source_locator),
		context_text: text(row.context_text),
		structure_json: text(row.structure_json) || "{}",
		owner: text(row.owner),
		origin: text(row.origin),
	});
	return `${compactHash(value, 2_166_136_261)}${compactHash(value, 3_332_666_593)}`;
}

function ownerFor(provider: CollectorProvider): "HOME" | "SCHOOL" | "COLLEGE" {
	if (provider === "HOME_GOOGLE") return "HOME";
	if (provider === "SCHOOLOGY" || provider === "SCHOOL_GOOGLE_BRIDGE") return "SCHOOL";
	return "COLLEGE";
}

function healthError(result: CollectorResult): string {
	return result.health.errors
		.map((error) => error.code)
		.filter(Boolean)
		.slice(0, 8)
		.join(" | ")
		.slice(0, 500);
}

function healthFailureStatus(value: unknown): number | null {
	return typeof value === "number" && value >= 100 && value <= 599 ? value : null;
}

function bridgeRequestHealthDiagnostic(
	result: CollectorResult,
	prior: SqlRow | null,
	success: boolean,
): Record<string, unknown> | null {
	if (result.source.provider !== "SCHOOL_GOOGLE_BRIDGE") return null;
	const current = record(result.provider_metadata.bridge_request_diagnostic);
	const previous = record(json(prior?.metadata_json).bridge_request_diagnostic);
	if (!Object.keys(current).length && !Object.keys(previous).length) return null;
	const previousStreak = record(previous.failure_streak);
	const previousCount = Number(previousStreak.consecutive_failures);
	const previousFirst = iso(previousStreak.current_streak_first_at);
	const previousLast = iso(previousStreak.last_failure_at);
	const previousCode = text(previousStreak.last_failure_code) || null;
	const previousStatus = healthFailureStatus(previousStreak.last_failure_status);
	if (!success) {
		const consecutiveFailures = previousCount > 0 ? previousCount + 1 : 1;
		return {
			...current,
			failure_streak: {
				consecutive_failures: consecutiveFailures,
				current_streak_first_at:
					consecutiveFailures > 1
						? previousFirst || result.observed_at
						: result.observed_at,
				last_failure_at: result.observed_at,
				last_failure_code: result.health.errors[0]?.code ?? null,
				last_failure_status: result.health.errors[0]?.status ?? null,
			},
		};
	}
	return {
		...current,
		failure_streak: {
			consecutive_failures: 0,
			current_streak_first_at: null,
			last_failure_at: previousLast,
			last_failure_code: previousCode,
			last_failure_status: previousStatus,
		},
	};
}

function dateKey(value: unknown, observedAt: string): string | null {
	return parseStructuralDate(value, observedAt);
}

function contextUnits(item: CollectorItem, observedAt: string): ContextUnit[] {
	if (item.kind === "GOOGLE_SOURCE_PARAGRAPHS") return [];
	const content = record(item.content);
	const normalizedStructure = normalizeSourceStructure(content.structure);
	const structure =
		normalizedStructure &&
		"kind" in normalizedStructure &&
		normalizedStructure.kind !== "SOURCE_ITEMS"
			? normalizedStructure
			: undefined;
	const explicitDate = dateKey(content.date, observedAt);
	if (explicitDate) {
		const explicitText = text(content.text || content.context_text);
		return explicitText ? [{ date: explicitDate, text: explicitText, structure }] : [];
	}
	const cells = Array.isArray(content.cells) ? content.cells.map((cell) => text(cell)) : [];
	if (cells.length) {
		const dateIndex = cells.findIndex((cell) => Boolean(dateKey(cell, observedAt)));
		const date = dateIndex >= 0 ? dateKey(cells[dateIndex], observedAt) : null;
		const unitText = cells.filter((cell, index) => index !== dateIndex && cell).join(" | ");
		return date && unitText ? [{ date, text: unitText, structure }] : [];
	}
	const block = text(content.text);
	if (!block) return [];
	const units: ContextUnit[] = [];
	let current: ContextUnit | null = null;
	for (const rawLine of block.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const match =
			/^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b\s*[:\-–—]?\s*(.*)$/.exec(line);
		const parsedDate = match ? dateKey(match[1], observedAt) : null;
		if (parsedDate) {
			if (current?.text) units.push(current);
			current = { date: parsedDate, text: text(match?.[2]) };
		} else if (current) {
			current.text = `${current.text}\n${line}`.trim();
		}
	}
	if (current?.text) units.push(current);
	return units;
}

function documentContextUnit(item: CollectorItem): DocumentContextUnit | null {
	if (item.kind !== "GOOGLE_SOURCE_PARAGRAPHS") return null;
	const content = record(item.content);
	const structure = normalizeSourceDocumentStructure(content.structure);
	const contextText = text(content.text);
	if (!contextText) return null;
	// Text is authoritative; absent, invalid or divergent optional metadata must not discard it.
	const paragraphs =
		structure?.paragraphs.map((paragraph) => paragraph.text).join("\n") === contextText
			? structure
			: { kind: "PARAGRAPHS" as const, paragraphs: [{ index: 0, text: contextText }] };
	return { text: contextText, structure: paragraphs };
}

function workObservation(
	item: CollectorItem,
	provider: CollectorProvider,
	courseId: string | null,
): WorkObservation | null {
	const content = record(item.content);
	if (provider === "BLACKBOARD_ICS" || provider === "CANVAS") {
		const title = text(content.title);
		if (!title) return null;
		return {
			item,
			courseId,
			title,
			dueAt: iso(content.due_at),
			workType:
				provider === "BLACKBOARD_ICS" && item.provider_metadata?.uid_family === "CALENDAR"
					? "EVENT"
					: "ASSIGNMENT",
			anchor:
				provider === "BLACKBOARD_ICS" &&
				Array.isArray(item.provider_metadata?.course_hints) &&
				item.provider_metadata.course_hints.length
					? stableJson({
							original_anchor: text(item.provider_metadata.source_anchor),
							...json(item.provider_metadata.source_anchor),
							course_hints: item.provider_metadata.course_hints,
						})
					: text(item.provider_metadata?.source_anchor),
			text: text(content.description),
		};
	}
	if (provider !== "SCHOOLOGY") return null;
	if (item.kind === "SCHOOLOGY_ASSIGNMENT") {
		const title = text(content.title);
		if (!title) return null;
		return {
			item,
			courseId,
			title,
			dueAt: iso(content.due),
			workType: "ASSIGNMENT",
			anchor: item.item_id,
			text: stableJson(content),
		};
	}
	if (item.kind === "SCHOOLOGY_EVENT") {
		const title = text(content.title);
		if (!title) return null;
		return {
			item,
			courseId,
			title,
			dueAt: iso(content.start),
			workType: "EVENT",
			anchor: item.item_id,
			text: stableJson(content),
		};
	}
	return null;
}

function changed(
	row: SqlRow | null,
	next: Record<string, SqlValue>,
	ignored: string[] = [],
): boolean {
	if (!row) return true;
	return Object.entries(next).some(
		([key, value]) => !ignored.includes(key) && (row[key] ?? null) !== (value ?? null),
	);
}

function appendToIndex<T>(index: Map<string, T[]>, key: string, value: T): void {
	const entries = index.get(key);
	if (entries) entries.push(value);
	else index.set(key, [value]);
}

export class CollectorIngestor {
	private readonly storage: SccSqlStorage;
	private readonly sql: SccSqlStorage["sql"];
	private readonly writeBudget?: WriteBudgetGuard;

	constructor(storage: SccSqlStorage, writeBudget?: WriteBudgetGuard) {
		this.storage = storage;
		this.sql = storage.sql;
		this.writeBudget = writeBudget;
	}

	ingest(result: CollectorResult): CollectorIngestionResult {
		if (result.schema_version !== 1) throw new Error("unsupported_collector_schema_version");
		if (!result.source.source_id || !isExactTimestamp(result.observed_at))
			throw new Error("invalid_collector_result");
		if (!this.writeBudget)
			return this.storage.transactionSync(() => this.ingestTransaction(result));
		const guarded = this.writeBudget.runSync(
			{
				category: "collector_canonical_ingestion",
				importance: "BACKGROUND",
				estimatedRows: this.estimateWrites(result),
				source: `${result.source.provider}:${result.source.source_id}`,
			},
			() => this.storage.transactionSync(() => this.ingestTransaction(result)),
		);
		console.log("SCC_SQLITE_MUTATION", {
			operation_category: "collector_canonical_ingestion",
			provider: result.source.provider,
			source_id: result.source.source_id,
			semantic_changes: guarded.value.application_rows_written,
			canonical_application_writes: guarded.value.application_rows_written,
			actual_sql_rows_written: guarded.budget.actual_sql_rows_written,
			write_budget_usage_before: guarded.budget.usage_before,
			write_budget_usage_after: guarded.budget.usage_after,
			breaker_state: guarded.budget.mode,
			write_budget_profile: guarded.budget.profile,
		});
		return { ...guarded.value, write_budget: guarded.budget };
	}

	private estimateWrites(result: CollectorResult): number {
		if (!result.complete) return 4;
		const sourceId = result.source.source_id;
		if (
			result.source.provider === "HOME_GOOGLE" ||
			result.source.provider === "SCHOOL_GOOGLE_BRIDGE"
		) {
			const dates = new Set<string>();
			for (const item of result.items)
				for (const unit of contextUnits(item, result.observed_at)) dates.add(unit.date);
			const prior = one(
				this.sql.exec<SqlRow>(
					"SELECT COUNT(*) AS count FROM source_context WHERE source_id = ? AND active = 1",
					sourceId,
				),
			);
			return 10 + 2 * (dates.size + Number(prior?.count ?? 0));
		}
		const prior = one(
			this.sql.exec<SqlRow>(
				"SELECT COUNT(*) AS count FROM work_evidence WHERE source_id = ? AND active = 1",
				sourceId,
			),
		);
		const itemCount = result.provider_metadata.conditional_not_modified
			? Number(
					one(
						this.sql.exec<SqlRow>(
							"SELECT CASE WHEN item_count = 0 THEN COALESCE(json_array_length(NULLIF(result_json, ''), '$.items'), 0) ELSE item_count END AS item_count FROM collector_state WHERE source_id = ?",
							sourceId,
						),
					)?.item_count ?? 0,
				)
			: result.items.length;
		return 8 + 4 * itemCount + Number(prior?.count ?? 0);
	}

	private ingestTransaction(result: CollectorResult): CollectorIngestionResult {
		const state = one(
			this.sql.exec<SqlRow>(
				`SELECT last_observed_at, last_complete_at, semantic_fingerprint, item_count, etag, last_modified
				 ${result.provider_metadata.conditional_not_modified ? ", result_json" : ""}
				 FROM collector_state WHERE source_id = ?`,
				result.source.source_id,
			),
		);
		if (state && Date.parse(result.observed_at) <= Date.parse(text(state.last_observed_at))) {
			return this.response(result, "STALE_REJECTED");
		}

		const conditional = result.provider_metadata.conditional_not_modified === true;
		const cachedItems = conditional ? json(state?.result_json).items : null;
		const acceptedSnapshot =
			Boolean(result.semantic_fingerprint) &&
			result.semantic_fingerprint === text(state?.semantic_fingerprint);
		if (conditional && (!acceptedSnapshot || !Array.isArray(cachedItems))) {
			result = {
				...result,
				complete: false,
				semantic_fingerprint: null,
				changed: null,
				health: {
					...result.health,
					status: "STALE_DEGRADED",
					errors: [
						{
							code: "not_modified_without_current_baseline",
							status: 304,
							retryable: true,
						},
					],
				},
			};
		}

		const counters = {
			application: 0,
			observability: 0,
			createdWork: 0,
			updatedWork: 0,
			evidence: 0,
			inactiveEvidence: 0,
			context: 0,
			inactiveContext: 0,
			documentContext: 0,
			inactiveDocumentContext: 0,
			reconciliation: 0,
		};
		const owner = ownerFor(result.source.provider);
		let semanticNoChange = acceptedSnapshot;
		const configuredSource = one(
			this.sql.exec<SqlRow>(
				"SELECT * FROM sources WHERE source_id = ?",
				result.source.source_id,
			),
		);
		const google = ["HOME_GOOGLE", "SCHOOL_GOOGLE_BRIDGE"].includes(result.source.provider);
		if (google && result.complete && result.provider_metadata.file_id) {
			result.provider_metadata.source_url = canonicalGoogleUrl(
				String(result.provider_metadata.file_id),
				result.source.source_type,
			);
			if (
				json(configuredSource?.metadata_json).file_id !==
					result.provider_metadata.file_id ||
				configuredSource?.source_type !== result.source.source_type
			)
				semanticNoChange = false;
		}
		const needsScope =
			!configuredSource ||
			(result.complete && (!semanticNoChange || result.source.provider === "BLACKBOARD_ICS"));
		const courseScopes = needsScope ? this.courseScopes() : new Map<string, string | null>();
		if (!configuredSource)
			this.upsertSource(result, owner, counters, configuredSource, courseScopes);
		if (
			configuredSource &&
			result.complete &&
			semanticNoChange &&
			result.provider_metadata.rotation
		)
			this.upsertSource(result, owner, counters, configuredSource, courseScopes);

		if (result.complete && !semanticNoChange) {
			if (configuredSource)
				this.upsertSource(result, owner, counters, configuredSource, courseScopes);
			if (
				result.source.provider === "HOME_GOOGLE" ||
				result.source.provider === "SCHOOL_GOOGLE_BRIDGE"
			) {
				this.applyContext(result, owner as "HOME" | "SCHOOL", counters);
				this.applyDocumentContext(result, owner as "HOME" | "SCHOOL", counters);
			} else this.applyWork(result, counters, courseScopes);
		}

		// Re-evaluate scope on unchanged feeds too: old broad ingestion must not survive
		// indefinitely behind an ETag. Replay cached observations on 304, never an empty feed.
		if (result.source.provider === "BLACKBOARD_ICS" && result.complete && semanticNoChange) {
			const items = conditional ? (cachedItems as CollectorItem[]) : result.items;
			this.applyWork({ ...result, items }, counters, courseScopes, true);
		}

		if (result.complete) {
			result = {
				...result,
				changed: !semanticNoChange,
				health: {
					...result.health,
					status: semanticNoChange ? "UNCHANGED" : "HEALTHY",
				},
			};
		}

		this.upsertHealth(result, owner, state, counters);
		this.upsertState(
			result,
			state,
			counters,
			result.complete && !semanticNoChange,
			Array.isArray(cachedItems) ? cachedItems.length : null,
		);

		const status: CollectorIngestionStatus = !result.complete
			? "HEALTH_ONLY"
			: semanticNoChange &&
				  (result.source.provider !== "BLACKBOARD_ICS" || counters.application === 0)
				? "UNCHANGED"
				: "APPLIED";
		return this.response(result, status, counters);
	}

	private response(
		result: CollectorResult,
		status: CollectorIngestionStatus,
		counters = {
			application: 0,
			observability: 0,
			createdWork: 0,
			updatedWork: 0,
			evidence: 0,
			inactiveEvidence: 0,
			context: 0,
			inactiveContext: 0,
			documentContext: 0,
			inactiveDocumentContext: 0,
			reconciliation: 0,
		},
	): CollectorIngestionResult {
		return {
			ok: true,
			status,
			source_id: result.source.source_id,
			observed_at: result.observed_at,
			application_rows_written: counters.application,
			observability_rows_written: counters.observability,
			created_work_items: counters.createdWork,
			updated_work_items: counters.updatedWork,
			upserted_evidence: counters.evidence,
			inactivated_evidence: counters.inactiveEvidence,
			upserted_context: counters.context,
			inactivated_context: counters.inactiveContext,
			upserted_document_context: counters.documentContext,
			inactivated_document_context: counters.inactiveDocumentContext,
			upserted_reconciliation: counters.reconciliation,
		};
	}

	private upsertSource(
		result: CollectorResult,
		owner: "HOME" | "SCHOOL" | "COLLEGE",
		counters: { application: number },
		prior: SqlRow | null,
		courseScopes: Map<string, string | null>,
	): void {
		const courseId = text(prior?.course_id) || courseScopes.get(result.source.scope_id);
		const metadata: Record<string, any> = {
			...json(prior?.metadata_json),
			collector_provider: result.source.provider,
			collector_scope_id: result.source.scope_id,
			...result.provider_metadata,
		};
		if (
			["HOME_GOOGLE", "SCHOOL_GOOGLE_BRIDGE"].includes(result.source.provider) &&
			metadata.file_id
		) {
			metadata.source_url = canonicalGoogleUrl(
				String(metadata.file_id),
				result.source.source_type,
			);
			const rotation = metadata.rotation as Record<string, any> | undefined;
			if (rotation?.selected && rotation.selected.file_id !== metadata.file_id)
				metadata.rotation = { ...rotation, selected: null, currentness: "UNKNOWN" };
		}
		const next: Record<string, SqlValue> = {
			source_id: result.source.source_id,
			course_id: courseId || null,
			source_type: result.source.source_type,
			source_title: text(
				result.provider_metadata.name ||
					result.provider_metadata.title ||
					prior?.source_title,
			),
			owner,
			origin: "CLOUDFLARE_COLLECTOR",
			refresh_mode: text(prior?.refresh_mode),
			last_checked_at: result.observed_at,
			last_imported_at: result.observed_at,
			active: 1,
			metadata_json: stableJson(metadata),
			created_at: text(prior?.created_at) || result.observed_at,
			updated_at: result.observed_at,
		};
		if (!changed(prior, next, ["last_checked_at", "last_imported_at", "updated_at"])) return;
		this.sql.exec(
			`INSERT INTO sources (source_id, course_id, source_type, source_title, owner, origin,
			 refresh_mode, last_checked_at, last_imported_at, active, metadata_json, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(source_id) DO UPDATE SET course_id = excluded.course_id,
			 source_type = excluded.source_type, source_title = excluded.source_title, owner = excluded.owner,
			 origin = excluded.origin, last_checked_at = excluded.last_checked_at,
			 last_imported_at = excluded.last_imported_at, active = 1,
			 metadata_json = excluded.metadata_json, updated_at = excluded.updated_at`,
			...Object.values(next),
		);
		counters.application += 1;
	}

	private courseScopes(): Map<string, string | null> {
		const scopes = new Map<string, string | null>();
		for (const course of this.sql
			.exec<SqlRow>("SELECT course_id, metadata_json FROM courses WHERE active = 1")
			.toArray()) {
			const metadata = json(course.metadata_json);
			const courseId = text(course.course_id);
			for (const scope of new Set([text(metadata.section_id), text(metadata.lms_course_id)]))
				if (scope) scopes.set(scope, scopes.has(scope) ? null : courseId);
		}
		return scopes;
	}

	private applyContext(
		result: CollectorResult,
		owner: "HOME" | "SCHOOL",
		counters: {
			application: number;
			context: number;
			inactiveContext: number;
			reconciliation: number;
		},
	): void {
		const source = one(
			this.sql.exec<SqlRow>(
				"SELECT * FROM sources WHERE source_id = ?",
				result.source.source_id,
			),
		);
		const course = source?.course_id
			? one(
					this.sql.exec<SqlRow>(
						"SELECT * FROM courses WHERE course_id = ?",
						source.course_id,
					),
				)
			: null;
		const byDate = new Map<
			string,
			{ texts: string[]; structures: SingularSourceStructure[]; structureKeys: Set<string> }
		>();
		for (const item of result.items) {
			for (const unit of contextUnits(item, result.observed_at)) {
				const values = byDate.get(unit.date) ?? {
					texts: [],
					structures: [],
					structureKeys: new Set<string>(),
				};
				if (!values.texts.includes(unit.text)) values.texts.push(unit.text);
				if (unit.structure) {
					const key = serializeSourceStructure(unit.structure);
					if (!values.structureKeys.has(key)) {
						values.structureKeys.add(key);
						values.structures.push(unit.structure);
					}
				}
				byDate.set(unit.date, values);
			}
		}
		const expected = new Set<string>();
		for (const [date, { texts, structures }] of byDate) {
			const generatedSourceRef = `SCCSRC2|${owner}|${result.source.scope_id}|${date}`;
			const priorByRef = one(
				this.sql.exec<SqlRow>(
					"SELECT * FROM source_context WHERE source_ref = ?",
					generatedSourceRef,
				),
			);
			const prior =
				priorByRef ??
				one(
					this.sql.exec<SqlRow>(
						"SELECT * FROM source_context WHERE owner = ? AND section_id = ? AND context_date = ?",
						owner,
						result.source.scope_id,
						date,
					),
				);
			// Preserve an existing logical row's public reference (and therefore any attached
			// manual note) while adopting it into direct collector ownership in place.
			const sourceRef = text(prior?.source_ref) || generatedSourceRef;
			expected.add(sourceRef);
			const next: Record<string, SqlValue> = {
				source_context_id:
					text(prior?.source_context_id) || deterministicId("context", sourceRef),
				source_ref: sourceRef,
				source_id: result.source.source_id,
				course_id: text(source?.course_id) || null,
				section_id: result.source.scope_id,
				course_name: text(course?.course_name),
				context_date: date,
				source_title: text(source?.source_title),
				source_locator: text(result.provider_metadata.file_id),
				context_text: texts.join("\n"),
				structure_json: serializeSourceStructure(combineSourceStructures(structures)),
				owner,
				origin: "CLOUDFLARE_COLLECTOR",
				observed_at: result.observed_at,
				last_success_at: result.observed_at,
				active: 1,
				created_at: text(prior?.created_at) || result.observed_at,
				updated_at: result.observed_at,
			};
			if (!changed(prior, next, ["observed_at", "last_success_at", "updated_at"])) continue;
			if (prior && Number(prior.active) === 1)
				this.archiveContext(prior, result.observed_at, counters);
			this.sql.exec(
				`INSERT INTO source_context (source_context_id, source_ref, source_id, course_id, section_id,
				 course_name, context_date, source_title, source_locator, context_text, structure_json,
				 owner, origin, observed_at, last_success_at, active, created_at, updated_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(source_ref) DO UPDATE SET source_id = excluded.source_id,
				 course_id = excluded.course_id, course_name = excluded.course_name,
				 source_title = excluded.source_title, source_locator = excluded.source_locator,
				 context_text = excluded.context_text, structure_json = excluded.structure_json,
				 origin = excluded.origin,
				 observed_at = excluded.observed_at, last_success_at = excluded.last_success_at,
				 active = 1, updated_at = excluded.updated_at`,
				...Object.values(next),
			);
			counters.application += 1;
			counters.context += 1;
		}
		const existing = this.sql
			.exec<SqlRow>(
				"SELECT * FROM source_context WHERE source_id = ? AND active = 1",
				result.source.source_id,
			)
			.toArray();
		for (const row of existing) {
			const sourceRef = text(row.source_ref);
			if (expected.has(sourceRef)) continue;
			this.archiveContext(row, result.observed_at, counters);
			this.sql.exec(
				"UPDATE source_context SET active = 0, updated_at = ? WHERE source_ref = ? AND active = 1",
				result.observed_at,
				sourceRef,
			);
			counters.application += 1;
			counters.inactiveContext += 1;
		}
		if (result.disappeared) this.putSourceDisappearance(result, counters);
	}

	private archiveContext(
		row: SqlRow,
		archivedAt: string,
		counters: { application: number },
	): void {
		const fingerprint = contextHistoryFingerprint(row);
		const historyId = deterministicId(
			"history",
			row.source_context_id,
			row.source_locator,
			fingerprint,
		);
		if (
			one(
				this.sql.exec<{ history_id: string }>(
					"SELECT history_id FROM source_context_history WHERE history_id = ?",
					historyId,
				),
			)
		)
			return;
		this.sql.exec(
			`INSERT INTO source_context_history
			 (history_id, source_context_id, source_ref, source_id, course_id, section_id,
			  course_name, context_date, source_title, source_locator, context_text, structure_json,
			  owner, origin, observed_at, last_success_at, content_fingerprint, archived_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			historyId,
			text(row.source_context_id),
			text(row.source_ref),
			text(row.source_id) || null,
			text(row.course_id) || null,
			text(row.section_id),
			text(row.course_name),
			text(row.context_date),
			text(row.source_title),
			text(row.source_locator),
			text(row.context_text),
			text(row.structure_json) || "{}",
			text(row.owner),
			text(row.origin),
			iso(row.observed_at),
			iso(row.last_success_at),
			fingerprint,
			archivedAt,
			text(row.created_at) || archivedAt,
		);
		counters.application += 1;
	}

	private applyDocumentContext(
		result: CollectorResult,
		owner: "HOME" | "SCHOOL",
		counters: {
			application: number;
			documentContext: number;
			inactiveDocumentContext: number;
		},
	): void {
		const source = one(
			this.sql.exec<SqlRow>(
				"SELECT * FROM sources WHERE source_id = ?",
				result.source.source_id,
			),
		);
		const course = source?.course_id
			? one(
					this.sql.exec<SqlRow>(
						"SELECT * FROM courses WHERE course_id = ?",
						source.course_id,
					),
				)
			: null;
		const units = result.items
			.map(documentContextUnit)
			.filter((unit): unit is DocumentContextUnit => unit !== null);
		const prior = one(
			this.sql.exec<SqlRow>(
				"SELECT * FROM source_document_context WHERE source_id = ?",
				result.source.source_id,
			),
		);
		if (!units.length) {
			if (!prior || Number(prior.active) !== 1) return;
			this.archiveDocumentContext(prior, result.observed_at, counters);
			this.sql.exec(
				"UPDATE source_document_context SET active = 0, updated_at = ? WHERE source_id = ? AND active = 1",
				result.observed_at,
				result.source.source_id,
			);
			counters.application += 1;
			counters.inactiveDocumentContext += 1;
			return;
		}
		const paragraphs = units
			.flatMap((unit) => unit.structure.paragraphs)
			.map((paragraph, index) => ({
				index,
				text: paragraph.text,
			}));
		const contextText = paragraphs.map((paragraph) => paragraph.text).join("\n");
		const next: Record<string, SqlValue> = {
			source_document_context_id:
				text(prior?.source_document_context_id) ||
				deterministicId("document-context", result.source.source_id),
			source_id: result.source.source_id,
			course_id: text(source?.course_id) || null,
			section_id: result.source.scope_id,
			course_name: text(course?.course_name),
			source_title: text(source?.source_title),
			source_locator: text(result.provider_metadata.file_id),
			context_text: contextText,
			structure_json: serializeSourceDocumentStructure({ kind: "PARAGRAPHS", paragraphs }),
			owner,
			origin: "CLOUDFLARE_COLLECTOR",
			observed_at: result.observed_at,
			last_success_at: result.observed_at,
			active: 1,
			created_at: text(prior?.created_at) || result.observed_at,
			updated_at: result.observed_at,
		};
		if (!changed(prior, next, ["observed_at", "last_success_at", "updated_at"])) return;
		if (prior && Number(prior.active) === 1)
			this.archiveDocumentContext(prior, result.observed_at, counters);
		this.sql.exec(
			`INSERT INTO source_document_context
			 (source_document_context_id, source_id, course_id, section_id, course_name, source_title,
			  source_locator, context_text, structure_json, owner, origin, observed_at, last_success_at,
			  active, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(source_id) DO UPDATE SET course_id = excluded.course_id,
			 section_id = excluded.section_id, course_name = excluded.course_name,
			 source_title = excluded.source_title, source_locator = excluded.source_locator,
			 context_text = excluded.context_text, structure_json = excluded.structure_json,
			 owner = excluded.owner, origin = excluded.origin, observed_at = excluded.observed_at,
			 last_success_at = excluded.last_success_at, active = 1, updated_at = excluded.updated_at`,
			...Object.values(next),
		);
		counters.application += 1;
		counters.documentContext += 1;
	}

	private archiveDocumentContext(
		row: SqlRow,
		archivedAt: string,
		counters: { application: number },
	): void {
		const value = stableJson({
			source_id: text(row.source_id),
			section_id: text(row.section_id),
			source_title: text(row.source_title),
			source_locator: text(row.source_locator),
			context_text: text(row.context_text),
			structure_json: text(row.structure_json),
			owner: text(row.owner),
			origin: text(row.origin),
		});
		const fingerprint = `${compactHash(value, 2_166_136_261)}${compactHash(value, 3_332_666_593)}`;
		const historyId = deterministicId(
			"document-history",
			row.source_document_context_id,
			row.source_locator,
			fingerprint,
		);
		if (
			one(
				this.sql.exec<{ history_id: string }>(
					"SELECT history_id FROM source_document_context_history WHERE history_id = ?",
					historyId,
				),
			)
		)
			return;
		this.sql.exec(
			`INSERT INTO source_document_context_history
			 (history_id, source_document_context_id, source_id, course_id, section_id, course_name,
			  source_title, source_locator, context_text, structure_json, owner, origin, observed_at,
			  last_success_at, content_fingerprint, archived_at, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			historyId,
			text(row.source_document_context_id),
			text(row.source_id) || null,
			text(row.course_id) || null,
			text(row.section_id),
			text(row.course_name),
			text(row.source_title),
			text(row.source_locator),
			text(row.context_text),
			text(row.structure_json),
			text(row.owner),
			text(row.origin),
			iso(row.observed_at),
			iso(row.last_success_at),
			fingerprint,
			archivedAt,
			text(row.created_at) || archivedAt,
		);
		counters.application += 1;
	}

	private applyWork(
		result: CollectorResult,
		counters: {
			application: number;
			createdWork: number;
			updatedWork: number;
			evidence: number;
			inactiveEvidence: number;
			reconciliation: number;
		},
		courseScopes: Map<string, string | null>,
		scopeReplay = false,
	): void {
		const source = one(
			this.sql.exec<SqlRow>(
				"SELECT * FROM sources WHERE source_id = ?",
				result.source.source_id,
			),
		);
		const blackboard = result.source.provider === "BLACKBOARD_ICS";
		const scopeCourse = blackboard
			? one(
					this.sql.exec<SqlRow>(
						"SELECT * FROM courses WHERE course_id = ?",
						text(source?.course_id),
					),
				)
			: null;
		const sourceId = result.source.source_id;
		const sourceEvidence = this.sql
			.exec<SqlRow>("SELECT * FROM work_evidence WHERE source_id = ?", sourceId)
			.toArray();
		const sourceEvidenceByItemId = new Map(
			sourceEvidence.map((row) => [text(row.source_item_id), row]),
		);
		const workById = new Map<string, SqlRow>();
		const workIndexes = new Map<
			string,
			{
				byNormalizedTitle: Map<string, SqlRow[]>;
				byAliasAndDue: Map<string, SqlRow[]>;
				externalEvidence: SqlRow[];
			}
		>();
		const competingByWorkId = new Map<string, string[]>();
		const resolvedByWorkId = new Map<string, SqlRow[]>();
		const aliasAndDue = (alias: string, due: string | null) => JSON.stringify([alias, due]);
		const indexWork = (index: NonNullable<ReturnType<typeof workIndexes.get>>, row: SqlRow) => {
			const title = normalizedTitle(row.title);
			const alias = mechanicalWorkTitleKey(row.title);
			if (title) appendToIndex(index.byNormalizedTitle, title, row);
			if (alias) appendToIndex(index.byAliasAndDue, aliasAndDue(alias, iso(row.due_at)), row);
		};
		const loadCourse = (courseId: string) => {
			const cached = workIndexes.get(courseId);
			if (cached) return cached;
			const index = {
				byNormalizedTitle: new Map<string, SqlRow[]>(),
				byAliasAndDue: new Map<string, SqlRow[]>(),
				externalEvidence: this.sql
					.exec<SqlRow>(
						`SELECT e.work_id, e.source_id, e.course_id, e.active, e.observed_due_at FROM work_items w
					 CROSS JOIN work_evidence e ON e.work_id = w.work_id
					 WHERE w.course_id = ? AND e.active = 1 AND e.source_id <> ?`,
						courseId,
						sourceId,
					)
					.toArray(),
			};
			workIndexes.set(courseId, index);
			const works = this.sql
				.exec<SqlRow>("SELECT * FROM work_items WHERE course_id = ?", courseId)
				.toArray();
			for (const row of works) {
				workById.set(text(row.work_id), row);
				if (row.canonical_status !== "ARCHIVED") indexWork(index, row);
			}
			for (const row of index.externalEvidence) {
				const due = dueDate(row.observed_due_at);
				if (due) appendToIndex(competingByWorkId, text(row.work_id), due);
			}
			for (const row of this.sql.exec<SqlRow>(
				`SELECT r.* FROM work_items w JOIN reconciliation r ON r.work_id = w.work_id
				 WHERE w.course_id = ? AND r.status = 'RESOLVED' AND r.issue_type = 'CONFLICTING_DUE_DATE'`,
				courseId,
			))
				appendToIndex(resolvedByWorkId, text(row.work_id), row);
			return index;
		};
		const scopedCourseId = text(source?.course_id);
		const scoped = blackboard && scopedCourseId ? loadCourse(scopedCourseId) : null;
		const trusted = scoped?.externalEvidence.length
			? trustedBlackboardWorks(
					[...workById.values()].filter((work) => work.course_id === scopedCourseId),
					scoped.externalEvidence.filter(
						(evidence) => evidence.course_id === scopedCourseId,
					),
					this.sql
						.exec<SqlRow>(
							"SELECT source_id, source_type, active FROM sources WHERE active = 1",
						)
						.toArray(),
				)
			: [];
		const knownUids = blackboard
			? trustedBlackboardUids(trusted, sourceEvidence, sourceId)
			: new Set<string>();

		const resolveScope = createBlackboardScopeResolver(scopeCourse ?? {}, trusted, knownUids);
		const expected = new Set<string>();
		for (const item of result.items) {
			// Retain the cancellation in the snapshot, but withdraw only this source's evidence.
			if (blackboard && item.provider_metadata?.cancelled === true) continue;
			if (
				blackboard &&
				resolveScope({
					...item.content,
					course_hints: item.provider_metadata?.course_hints,
					uid: item.provider_metadata?.uid,
				}) !== "VERIFIED"
			)
				continue;
			const sectionId = text(item.provider_metadata?.section_id || item.content.section_id);
			const courseId = sectionId
				? (courseScopes.get(sectionId) ?? null)
				: text(source?.course_id) || null;
			const observation = workObservation(item, result.source.provider, courseId);
			if (!observation) continue;
			if (!observation.courseId) {
				if (
					sectionId &&
					courseScopes.has(sectionId) &&
					sourceEvidenceByItemId.has(item.item_id)
				)
					expected.add(item.item_id);
				this.putIssue(
					result,
					observation,
					null,
					"UNRESOLVED_SOURCE_SCOPE",
					"WARNING",
					counters,
				);
				continue;
			}
			expected.add(item.item_id);
			const index = loadCourse(observation.courseId);
			const existingEvidence = sourceEvidenceByItemId.get(item.item_id) ?? null;
			const linkedWork = workById.get(text(existingEvidence?.work_id));
			let workId =
				linkedWork?.course_id === observation.courseId ? text(linkedWork.work_id) : "";
			let ambiguity = false;
			const title = normalizedTitle(observation.title);
			const alias = mechanicalWorkTitleKey(observation.title);
			const oldFacts = workId ? json(existingEvidence?.source_text) : {};
			let identityMatch =
				oldFacts.identity_key === alias ? text(oldFacts.identity_match) : "";
			if (!workId) {
				const titleMatches = title ? (index.byNormalizedTitle.get(title) ?? []) : [];
				const aliasDueMatches = alias
					? (index.byAliasAndDue.get(aliasAndDue(alias, observation.dueAt)) ?? [])
					: [];
				const exact = titleMatches.filter((work) => iso(work.due_at) === observation.dueAt);
				if (aliasDueMatches.length === 1) {
					workId = text(aliasDueMatches[0].work_id);
					identityMatch =
						normalizedTitle(aliasDueMatches[0].title) ===
						normalizedTitle(observation.title)
							? "EXACT_TITLE_AND_DUE"
							: "MECHANICAL_ALIAS_AND_DUE";
				} else if (aliasDueMatches.length > 1) ambiguity = true;
				else if (exact.length === 1) workId = text(exact[0].work_id);
				else if (titleMatches.length === 1) workId = text(titleMatches[0].work_id);
				else if (titleMatches.length > 1) ambiguity = true;
			}
			if (!workId) {
				workId = deterministicId("work:collector", sourceId, item.item_id);
				if (existingEvidence?.work_id)
					workId = deterministicId(
						"work:collector",
						sourceId,
						item.item_id,
						observation.courseId,
					);
			}
			let work = workById.get(workId);
			if (!work) {
				this.sql.exec(
					`INSERT INTO work_items (work_id, course_id, title, work_type, requirement, due_mode,
					 due_at, late_until, assessment_date, available_from, available_until, canonical_status,
					 primary_source_id, notes, created_at, updated_at)
					 VALUES (?, ?, ?, ?, 'REQUIRED', ?, ?, NULL, NULL, NULL, NULL, 'ACTIVE', ?, '', ?, ?)`,
					workId,
					observation.courseId,
					observation.title,
					observation.workType,
					observation.dueAt ? "DUE_AT" : "",
					observation.dueAt,
					result.source.source_id,
					result.observed_at,
					result.observed_at,
				);
				counters.application += 1;
				counters.createdWork += 1;
				work = {
					work_id: workId,
					course_id: observation.courseId,
					title: observation.title,
					work_type: observation.workType,
					due_at: observation.dueAt,
					primary_source_id: sourceId,
					canonical_status: "ACTIVE",
					updated_at: result.observed_at,
				};
				workById.set(workId, work);
				indexWork(index, work);
			}
			const deadlines = deadlineSet([
				observation.dueAt,
				...(competingByWorkId.get(workId) ?? []),
				work.primary_source_id !== sourceId ? work.due_at : null,
			]);
			const dueConflict = observation.dueAt !== null && deadlines.length > 1;
			if (
				!scopeReplay &&
				work &&
				text(work.primary_source_id) === result.source.source_id &&
				!dueConflict
			) {
				if (
					text(work.title) !== observation.title ||
					text(work.work_type) !== observation.workType ||
					(iso(work.due_at) ?? null) !== observation.dueAt
				) {
					this.sql.exec(
						"UPDATE work_items SET title = ?, work_type = ?, due_mode = ?, due_at = ?, updated_at = ? WHERE work_id = ?",
						observation.title,
						observation.workType,
						observation.dueAt ? "DUE_AT" : "",
						observation.dueAt,
						result.observed_at,
						workId,
					);
					counters.application += 1;
					const oldTitle = normalizedTitle(work.title);
					const oldAlias = aliasAndDue(
						mechanicalWorkTitleKey(work.title),
						iso(work.due_at),
					);
					const titleEntries = index.byNormalizedTitle.get(oldTitle);
					const aliasEntries = index.byAliasAndDue.get(oldAlias);
					if (titleEntries)
						index.byNormalizedTitle.set(
							oldTitle,
							titleEntries.filter((row) => row !== work),
						);
					if (aliasEntries)
						index.byAliasAndDue.set(
							oldAlias,
							aliasEntries.filter((row) => row !== work),
						);
					Object.assign(work, {
						title: observation.title,
						work_type: observation.workType,
						due_at: observation.dueAt,
						updated_at: result.observed_at,
					});
					if (work.canonical_status !== "ARCHIVED") indexWork(index, work);
					counters.updatedWork += 1;
				}
			}
			const evidenceId =
				text(existingEvidence?.evidence_id) ||
				deterministicId("evidence:collector", result.source.source_id, item.item_id);
			const evidenceText =
				scopeReplay && linkedWork === work && existingEvidence
					? text(existingEvidence.source_text)
					: identityMatch
						? stableJson({
								provider_facts:
									result.source.provider === "SCHOOLOGY"
										? json(observation.text)
										: observation.text,
								identity_match: identityMatch,
								identity_key: mechanicalWorkTitleKey(observation.title),
							})
						: observation.text;
			const nextEvidence: Record<string, SqlValue> = {
				evidence_id: evidenceId,
				work_id: workId,
				course_id: observation.courseId,
				source_id: result.source.source_id,
				source_item_id: item.item_id,
				observed_title: observation.title,
				observed_due_at: observation.dueAt,
				observed_assessment_date: null,
				observed_available_from: null,
				observed_available_until: null,
				source_anchor: observation.anchor,
				source_text: evidenceText,
				observed_at: result.observed_at,
				active: 1,
			};
			if (
				changed(existingEvidence, nextEvidence, [
					"observed_at",
					"observed_assessment_date",
					"observed_available_from",
					"observed_available_until",
				])
			) {
				this.sql.exec(
					`INSERT INTO work_evidence (evidence_id, work_id, course_id, source_id, source_item_id,
					 observed_title, observed_due_at, observed_assessment_date, observed_available_from,
					 observed_available_until, source_anchor, source_text, observed_at, active)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					 ON CONFLICT(source_id, source_item_id) DO UPDATE SET work_id = excluded.work_id,
					 course_id = excluded.course_id, observed_title = excluded.observed_title,
					 observed_due_at = excluded.observed_due_at, source_anchor = excluded.source_anchor,
					 source_text = excluded.source_text, observed_at = excluded.observed_at, active = 1`,
					...Object.values(nextEvidence),
				);
				counters.application += 1;
				counters.evidence += 1;
			}
			if (ambiguity)
				this.putIssue(
					result,
					observation,
					workId,
					"AMBIGUOUS_WORK_IDENTITY",
					"WARNING",
					counters,
				);
			let activeResolutionMarker: string | undefined;
			const resolutionMatches =
				dueConflict &&
				resolvedByWorkId.get(workId)?.some((issue) => {
					const details = json(issue.details);
					const resolvedDeadlines = Array.isArray(details.competing_deadlines)
						? deadlineSet(details.competing_deadlines)
						: Array.isArray(details.claims)
							? deadlineSet(details.claims.map((claim) => record(claim).due_at))
							: [];
					if (resolvedDeadlines.length)
						return stableJson(resolvedDeadlines) === stableJson(deadlines);
					const recorded = text(issue.details).match(
						/\[SCC_DUE_RESOLUTION:[a-f0-9]{8}\]/,
					)?.[0];
					if (recorded) {
						activeResolutionMarker ??= dueResolutionMarker(
							this.sql
								.exec<DueClaim>(
									`SELECT e.source_id, UPPER(s.source_type) AS source_type, e.observed_due_at AS due_at
								 FROM work_evidence e JOIN sources s ON s.source_id = e.source_id
								 WHERE e.work_id = ? AND e.active = 1 AND COALESCE(e.observed_due_at, '') <> ''`,
									workId,
								)
								.toArray(),
						);
						return recorded === activeResolutionMarker;
					}
					// Legacy resolutions without claim details can only cover evidence dated
					// at or before the resolution, with the same observed and canonical dates.
					const resolvedAt = Date.parse(text(issue.resolved_at));
					return (
						Date.parse(text(work.updated_at)) <= resolvedAt &&
						(linkedWork === work && existingEvidence
							? Date.parse(text(existingEvidence.observed_at)) <= resolvedAt &&
								dueDate(existingEvidence.observed_due_at) ===
									dueDate(observation.dueAt)
							: Date.parse(result.observed_at) <= resolvedAt)
					);
				});
			if (dueConflict && !resolutionMatches)
				this.putIssue(
					result,
					observation,
					workId,
					"CONFLICTING_DUE_DATE",
					"WARNING",
					counters,
					deadlines,
				);
		}
		for (const evidence of sourceEvidence) {
			const sourceItemId = text(evidence.source_item_id);
			if (Number(evidence.active) !== 1 || expected.has(sourceItemId)) continue;
			this.sql.exec(
				"UPDATE work_evidence SET active = 0, observed_at = ? WHERE source_id = ? AND source_item_id = ? AND active = 1",
				result.observed_at,
				result.source.source_id,
				sourceItemId,
			);
			counters.application += 1;
			counters.inactiveEvidence += 1;
		}
		if (result.disappeared) this.putSourceDisappearance(result, counters);
	}

	private putIssue(
		result: CollectorResult,
		observation: WorkObservation,
		workId: string | null,
		issueType: string,
		severity: string,
		counters: { application: number; reconciliation: number },
		deadlines?: string[],
	): void {
		let issueId = deterministicId(
			"issue:collector",
			issueType,
			result.source.source_id,
			observation.item.item_id,
			...(deadlines ? [workId, deadlines.join(",")] : []),
		);
		let prior = one(
			this.sql.exec<SqlRow>("SELECT * FROM reconciliation WHERE issue_id = ?", issueId),
		);
		if (deadlines && !prior) {
			const legacyId = deterministicId(
				"issue:collector",
				issueType,
				result.source.source_id,
				observation.item.item_id,
			);
			const legacy = one(
				this.sql.exec<SqlRow>("SELECT * FROM reconciliation WHERE issue_id = ?", legacyId),
			);
			const details = json(legacy?.details);
			if (
				legacy?.work_id === workId &&
				legacy.status === "OPEN" &&
				dueDate(details.due_at) === dueDate(observation.dueAt) &&
				(!details.competing_deadlines ||
					stableJson(details.competing_deadlines) === stableJson(deadlines))
			) {
				issueId = legacyId;
				prior = legacy;
			}
		}

		const details = stableJson({
			provider: result.source.provider,
			title: observation.title,
			due_at: observation.dueAt,
			reason: issueType,
			...(deadlines ? { competing_deadlines: deadlines } : {}),
		});
		if (prior && text(prior.details) === details && text(prior.status) === "OPEN") return;
		this.sql.exec(
			`INSERT INTO reconciliation (issue_id, course_id, work_id, source_id, source_item_id,
			 issue_type, severity, details, status, created_at, updated_at, resolved_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?, ?, NULL)
			 ON CONFLICT(issue_id) DO UPDATE SET course_id = excluded.course_id, work_id = excluded.work_id,
			 details = excluded.details, status = 'OPEN', updated_at = excluded.updated_at, resolved_at = NULL`,
			issueId,
			observation.courseId,
			workId,
			result.source.source_id,
			observation.item.item_id,
			issueType,
			severity,
			details,
			text(prior?.created_at) || result.observed_at,
			result.observed_at,
		);
		counters.application += 1;
		counters.reconciliation += 1;
	}

	private putSourceDisappearance(
		result: CollectorResult,
		counters: { application: number; reconciliation: number },
	): void {
		const issueId = deterministicId(
			"issue:collector",
			"SOURCE_DISAPPEARED",
			result.source.source_id,
		);
		const prior = one(
			this.sql.exec<SqlRow>("SELECT * FROM reconciliation WHERE issue_id = ?", issueId),
		);
		if (prior && text(prior.status) === "OPEN") return;
		this.sql.exec(
			`INSERT INTO reconciliation (issue_id, course_id, work_id, source_id, source_item_id,
			 issue_type, severity, details, status, created_at, updated_at, resolved_at)
			 VALUES (?, NULL, NULL, ?, NULL, 'SOURCE_DISAPPEARED', 'WARNING', ?, 'OPEN', ?, ?, NULL)
			 ON CONFLICT(issue_id) DO UPDATE SET status = 'OPEN', details = excluded.details,
			 updated_at = excluded.updated_at, resolved_at = NULL`,
			issueId,
			result.source.source_id,
			stableJson({ provider: result.source.provider, preserved_history: true }),
			text(prior?.created_at) || result.observed_at,
			result.observed_at,
		);
		counters.application += 1;
		counters.reconciliation += 1;
	}

	private upsertHealth(
		result: CollectorResult,
		owner: "HOME" | "SCHOOL" | "COLLEGE",
		state: SqlRow | null,
		counters: { observability: number },
	): void {
		const healthId = deterministicId("health:collector", result.source.source_id);
		const prior = one(
			this.sql.exec<SqlRow>("SELECT * FROM source_health WHERE health_id = ?", healthId),
		);
		const success = result.complete && ["HEALTHY", "UNCHANGED"].includes(result.health.status);
		const lastSuccess = success ? result.observed_at : text(prior?.last_success_at) || null;
		const rotationState = currentness(
			result.provider_metadata.rotation as Record<string, any> | undefined,
			new Date(result.observed_at),
		);
		const rotationDegraded =
			success && !["VALID", "UPCOMING", "NOT_APPLICABLE"].includes(rotationState);
		const bridgeRequestDiagnostic = bridgeRequestHealthDiagnostic(result, prior, success);
		const bodyAccepted = success && !result.provider_metadata.conditional_not_modified;
		const ttl =
			bodyAccepted && result.health.fresh_until
				? Math.max(
						60,
						Math.round(
							(Date.parse(result.health.fresh_until) -
								Date.parse(result.observed_at)) /
								1_000,
						),
					)
				: Number(prior?.ttl_seconds) || null;
		const retryAfterAt =
			result.health.retry_after_seconds !== null
				? new Date(
						Date.parse(result.observed_at) + result.health.retry_after_seconds * 1_000,
					).toISOString()
				: success && ttl
					? bodyAccepted
						? result.health.fresh_until
						: new Date(Date.parse(result.observed_at) + ttl * 1000).toISOString()
					: (prior?.refresh_after_at ?? null);
		this.sql.exec(
			`INSERT INTO source_health (health_id, source_id, owner, section_id, status, warning_code,
			 last_attempt_at, last_success_at, last_error, last_known_good_at, has_last_known_good,
			 ttl_seconds, refresh_after_at, metadata_json, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(health_id) DO UPDATE SET owner = excluded.owner, section_id = excluded.section_id,
			 status = excluded.status, warning_code = excluded.warning_code,
			 last_attempt_at = excluded.last_attempt_at, last_success_at = excluded.last_success_at,
			 last_error = excluded.last_error, last_known_good_at = excluded.last_known_good_at,
			 has_last_known_good = excluded.has_last_known_good, ttl_seconds = excluded.ttl_seconds,
			 refresh_after_at = excluded.refresh_after_at, metadata_json = excluded.metadata_json,
			 updated_at = excluded.updated_at`,
			healthId,
			result.source.source_id,
			owner,
			result.source.scope_id,
			result.complete ? (rotationDegraded ? "DEGRADED" : result.health.status) : "INCOMPLETE",
			result.health.errors[0]?.code ??
				(rotationDegraded ? `SOURCE_CURRENTNESS_${rotationState}` : ""),
			result.observed_at,
			lastSuccess,
			healthError(result),
			lastSuccess,
			lastSuccess ? 1 : 0,
			ttl,
			retryAfterAt,
			stableJson({
				provider: result.source.provider,
				etag: bodyAccepted ? result.health.etag : (state?.etag ?? null),
				last_modified: bodyAccepted
					? result.health.last_modified
					: (state?.last_modified ?? null),
				prior_complete_at: state?.last_complete_at ?? null,
				structural_diagnostic: result.provider_metadata.structural_diagnostic ?? null,
				...(bridgeRequestDiagnostic
					? { bridge_request_diagnostic: bridgeRequestDiagnostic }
					: {}),
				rotation: result.provider_metadata.rotation ?? null,
				collection_status: result.health.status,
			}),
			result.observed_at,
		);
		counters.observability += 1;
	}

	private upsertState(
		result: CollectorResult,
		state: SqlRow | null,
		counters: { observability: number },
		acceptedSemanticChange: boolean,
		cachedItemCount: number | null,
	): void {
		const lastCompleteAt = result.complete
			? result.observed_at
			: text(state?.last_complete_at) || null;
		const fingerprint = result.complete
			? result.semantic_fingerprint
			: text(state?.semantic_fingerprint) || null;
		const bodyAccepted = result.complete && !result.provider_metadata.conditional_not_modified;
		const itemCount = bodyAccepted
			? result.items.length
			: ((result.complete ? cachedItemCount : null) ?? Number(state?.item_count ?? 0));
		const replaceSnapshot = !state || acceptedSemanticChange;
		const resultJson = result.complete && replaceSnapshot ? stableJson(result) : "";

		this.sql.exec(
			replaceSnapshot
				? `INSERT INTO collector_state (source_id, provider, last_observed_at, last_complete_at,
				 semantic_fingerprint, item_count, etag, last_modified, retry_after_at, updated_at, result_json)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(source_id) DO UPDATE SET provider = excluded.provider,
				 last_observed_at = excluded.last_observed_at, last_complete_at = excluded.last_complete_at,
				 semantic_fingerprint = excluded.semantic_fingerprint, item_count = excluded.item_count,
				 etag = excluded.etag, last_modified = excluded.last_modified,
				 retry_after_at = excluded.retry_after_at, updated_at = excluded.updated_at, result_json = excluded.result_json`
				: `UPDATE collector_state SET provider = ?, last_observed_at = ?, last_complete_at = ?,
				 semantic_fingerprint = ?, item_count = ?, etag = ?, last_modified = ?, retry_after_at = ?,
				 updated_at = ? WHERE source_id = ?`,
			...(replaceSnapshot ? [result.source.source_id] : []),
			result.source.provider,
			result.observed_at,
			lastCompleteAt,
			fingerprint,
			itemCount,
			bodyAccepted ? result.health.etag : (state?.etag ?? null),
			bodyAccepted ? result.health.last_modified : (state?.last_modified ?? null),
			result.health.retry_after_seconds !== null
				? new Date(
						Date.parse(result.observed_at) + result.health.retry_after_seconds * 1_000,
					).toISOString()
				: null,
			result.observed_at,
			replaceSnapshot ? resultJson : result.source.source_id,
		);
		counters.observability += 1;
	}
}
