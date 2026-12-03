import { currentness, rotatingPolicy } from "./collectors/rotating-source.ts";
import { courseSourcePolicy, courseCoverage } from "./course-source-policy.ts";
import type { WriteBudgetStatus } from "./write-budget.ts";

export type DiagnosticVerdict = "HEALTHY" | "DEGRADED" | "ACTION_REQUIRED";

type Json = Record<string, unknown>;

export type SqliteDiagnosticSnapshot = {
	database_bytes?: number | null;
	schema: Json;
	counts: Record<string, number>;
	integrity: Json;
	invariants: Json;
	courses?: Json[];
	sources: Json[];
	collector_state: Json[];
	source_health: Json[];
	source_coverage?: Json[];
	reconciliation: {
		unresolved: number;
		resolved: number;
		critical_unresolved: number;
		ambiguous_identity: number;
		source_disappearance: number;
		oldest_unresolved_at: string | null;
	};
	system_state: Record<string, string>;
	alarm_at: string | null;
	write_budget:
		| (WriteBudgetStatus & {
				state_valid?: true;
				configured_period?: string;
				period_rollover_pending?: boolean;
		  })
		| {
				profile: string;
				period: null;
				used_rows: null;
				warning_limit: number | null;
				degraded_limit: number | null;
				hard_limit: number | null;
				mode: "INVALID";
				state_valid: false;
				error: string;
		  };
	write_amplification?: {
		semantic_result: string | null;
		application_rows: number | null;
		sql_rows_written: number | null;
		accounting_rows: number | null;
	};
};

export type RuntimeDiagnosticConfig = {
	worker_version: string;
	build_commit: string | null;
	cron: string;
	placement: string;
	write_budget_profile: string;
	cold_recovery_enabled: boolean;
	recovery_endpoint_configured: boolean;
	school_bridge_configured: boolean;
	school_bridge_authenticated_relay_configured: boolean;
	blackboard_configured: boolean;
	schoology_configured: boolean;
	home_google_client_configured: boolean;
	home_google_encryption_configured: boolean;
};

export type SafeAuthDiagnostic = {
	available: boolean;
	grant_present: boolean | null;
	encrypted_credential_healthy: boolean | null;
	expected_scopes_valid: boolean | null;
	grant_updated_at: string | null;
	error: string | null;
};

export type BuildDiagnosticInput = {
	now?: Date;
	sqlite: SqliteDiagnosticSnapshot | null;
	sqlite_error?: string | null;
	sqlite_round_trip_ms?: number | null;
	auth: SafeAuthDiagnostic | null;
	runtime: RuntimeDiagnosticConfig;
};

const PROVIDERS = [
	"HOME_GOOGLE",
	"SCHOOL_GOOGLE_BRIDGE",
	"SCHOOLOGY",
	"BLACKBOARD_ICS",
	"CANVAS",
] as const;

const LEGACY_MANUAL_DONE_MIGRATION_MINIMUM = 16;

function text(value: unknown): string {
	return typeof value === "string" ? value : value == null ? "" : String(value);
}

const credentialField =
	/(?:^|_)(?:refresh_token|access_token|client_secret|consumer_secret|bridge_secret|vapid(?:_private_key)?|ics_url|feed_url|signing_secret|encryption_key|login_secret|api_key)$/i;
const credentialAssignment =
	/\b(?:refresh_token|access_token|client_secret|consumer_secret|bridge_secret|vapid(?:_private_key)?|ics_url|feed_url|signing_secret|encryption_key|login_secret|api_key|bearer|token|secret)\s*[:=]\s*[^\s,;]+/gi;
const credentialValue =
	/\b(?:Bearer\s+[A-Za-z0-9._~+/-]{12,}|ya29\.[\w-]{12,}|1\/\/[\w-]{12,}|GOCSPX-[\w-]{12,})/gi;

function safeDiagnosticText(value: unknown): string {
	return text(value)
		.replace(/https?:\/\/\S+/gi, "[REDACTED_URL]")
		.replace(credentialAssignment, "[REDACTED_CREDENTIAL]")
		.replace(credentialValue, "[REDACTED_CREDENTIAL]")
		.replace(/[\r\n\t]+/g, " ")
		.slice(0, 500);
}

function number(value: unknown): number {
	const parsed = Number(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

function record(value: unknown): Json {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
}

function parseJson(value: unknown): Json {
	try {
		return record(JSON.parse(text(value) || "{}"));
	} catch {
		return {};
	}
}

function ageSeconds(timestamp: string | null, now: Date): number | null {
	const parsed = timestamp ? Date.parse(timestamp) : Number.NaN;
	return Number.isFinite(parsed)
		? Math.max(0, Math.floor((now.getTime() - parsed) / 1_000))
		: null;
}

function healthEvidenceTime(row: Json): number {
	for (const value of [row.last_attempt_at, row.updated_at, row.last_success_at]) {
		const parsed = Date.parse(text(value));
		if (Number.isFinite(parsed)) return parsed;
	}
	return 0;
}

function statusFromHealth(status: string, stale: boolean, enabled: boolean) {
	if (!enabled) return "EXPECTED_DISABLED";
	if (!status || status === "NOT_RUN") return "NOT_RUN";
	if (stale) return "STALE_DEGRADED";
	if (status === "HEALTHY" || status === "UNCHANGED") return "HEALTHY";
	return "FAILING";
}

function groupByText(rows: Json[], key: string) {
	const groups = new Map<string, Json[]>();
	for (const row of rows) {
		const value = text(row[key]);
		const group = groups.get(value);
		if (group) group.push(row);
		else groups.set(value, [row]);
	}
	return groups;
}

export const HOME_GOOGLE_SCOPE_FINDING =
	"HOME Google grant scopes do not match collection requirements.";

function collectorSections(snapshot: SqliteDiagnosticSnapshot, now: Date) {
	const statesByProvider = groupByText(snapshot.collector_state, "provider");
	const healthBySource = groupByText(snapshot.source_health, "source_id");
	for (const health of healthBySource.values())
		health.sort((left, right) => healthEvidenceTime(right) - healthEvidenceTime(left));
	const coverageBySource = groupByText(snapshot.source_coverage ?? [], "source_id");
	const coursesById = groupByText(snapshot.courses ?? [], "course_id");
	return Object.fromEntries(
		PROVIDERS.map((provider) => {
			if (provider === "CANVAS") {
				return [
					provider.toLowerCase(),
					{
						enabled: false,
						configured: false,
						mode: "DORMANT",
						status: "EXPECTED_DISABLED",
						reason: "Canvas collector exists but is intentionally dormant and unscheduled.",
						sources: [],
					},
				];
			}
			const states = statesByProvider.get(provider) ?? [];
			const stateBySource = groupByText(states, "source_id");
			const configuredSources = snapshot.sources.filter((source) => {
				const owner = text(source.owner).toUpperCase();
				const type = text(source.source_type).toUpperCase();
				return (
					stateBySource.has(text(source.source_id)) ||
					(provider === "HOME_GOOGLE" &&
						owner === "HOME" &&
						["DOC", "SHEET", "GOOGLE_DOC", "GOOGLE_SHEET"].includes(type)) ||
					(provider === "SCHOOL_GOOGLE_BRIDGE" &&
						owner === "SCHOOL" &&
						["DOC", "SHEET", "GOOGLE_DOC", "GOOGLE_SHEET"].includes(type)) ||
					(provider === "BLACKBOARD_ICS" && type === "BLACKBOARD_ICS") ||
					(provider === "SCHOOLOGY" && type === "SCHOOLOGY_API")
				);
			});
			const sourceIds = new Set([
				...states.map((row) => text(row.source_id)),
				...configuredSources.map((row) => text(row.source_id)),
			]);
			if (
				provider === "SCHOOLOGY" &&
				!states.length &&
				healthBySource.has("collector:schoology")
			)
				sourceIds.add("collector:schoology");
			const sourceById = groupByText(configuredSources, "source_id");
			const sources = [...sourceIds].filter(Boolean).map((sourceId) => {
				const source = sourceById.get(sourceId)?.[0] ?? {};
				const state = stateBySource.get(sourceId)?.[0] ?? {};
				const matchingHealth = healthBySource.get(sourceId) ?? [];
				const currentCollectorState = Object.keys(state).length > 0;
				const health =
					(currentCollectorState
						? matchingHealth.find(
								(row) => text(row.last_attempt_at) === text(state.last_observed_at),
							)
						: null) ??
					matchingHealth[0] ??
					{};
				const historicalHealth = currentCollectorState
					? matchingHealth.filter((row) => row !== health)
					: [];
				const result = parseJson(state.result_json);
				const resultHealth = record(result.health);
				const ttl = number(health.ttl_seconds) || null;
				const lastAttempt =
					text(
						currentCollectorState
							? state.last_observed_at || health.last_attempt_at
							: health.last_attempt_at || state.last_observed_at,
					) || null;
				const lastSuccess =
					text(
						currentCollectorState
							? state.last_complete_at || health.last_success_at
							: health.last_success_at || state.last_complete_at,
					) || null;
				const stale = Boolean(
					ttl && (!lastSuccess || (ageSeconds(lastSuccess, now) ?? 0) > ttl),
				);
				// result_json deliberately retains last-known-good content after failed reads.
				// Only telemetry tied to this attempt can override that retained health.
				const currentAttemptHealth =
					text(health.last_attempt_at) === text(state.last_observed_at);
				const healthStatus = text(
					currentCollectorState && !currentAttemptHealth
						? resultHealth.status || health.status
						: health.status || resultHealth.status,
				);
				const changed = result.changed;
				const collectionStatus =
					text(parseJson(health.metadata_json).collection_status) || healthStatus;
				const semanticResult =
					result.complete === false ||
					(currentAttemptHealth &&
						collectionStatus &&
						!["HEALTHY", "UNCHANGED", "FRESH", "OK", "NOT_RUN"].includes(
							collectionStatus,
						))
						? "FAILED"
						: changed === false || healthStatus === "UNCHANGED"
							? "UNCHANGED"
							: changed === true
								? "CHANGED"
								: lastAttempt
									? "UNKNOWN"
									: "NOT_RUN";
				const course = coursesById.get(text(source.course_id))?.[0] ?? {};
				const rotation = {
					...record(parseJson(health.metadata_json).rotation),
					...rotatingPolicy(source, course),
				};
				const rotatingState = currentness(rotation, now);
				const rotationDegraded =
					provider === "SCHOOL_GOOGLE_BRIDGE" &&
					!["VALID", "UPCOMING", "NOT_APPLICABLE"].includes(rotatingState);
				return {
					rotation:
						provider === "SCHOOL_GOOGLE_BRIDGE"
							? {
									...rotation,
									currentness: rotatingState,
									active_identity:
										parseJson(source.metadata_json).rotation ?? null,
									active_coverage: coverageBySource.get(sourceId)?.[0] ?? null,
								}
							: null,
					source_id: sourceId,
					source_name: text(source.source_title) || null,
					source_type: text(source.source_type) || null,
					enabled: number(source.active) === 1 || provider === "SCHOOLOGY",
					mode: "PT10M_NATURAL_SLOT",
					configured_refresh_hint: text(source.refresh_mode) || null,
					status:
						rotationDegraded &&
						["HEALTHY", "UNCHANGED", "DEGRADED"].includes(healthStatus)
							? "STALE_DEGRADED"
							: statusFromHealth(
									healthStatus,
									stale,
									number(source.active) === 1 || provider === "SCHOOLOGY",
								),
					health: healthStatus || "NOT_RUN",
					last_attempt_at: lastAttempt,
					last_success_at: lastSuccess,
					last_error: safeDiagnosticText(health.last_error) || null,
					bridge_request_diagnostic:
						provider === "SCHOOL_GOOGLE_BRIDGE"
							? (parseJson(health.metadata_json).bridge_request_diagnostic ?? null)
							: null,
					last_known_good_available:
						number(health.has_last_known_good) === 1 || lastSuccess !== null,
					ttl_seconds: ttl,
					retry_after_at: text(state.retry_after_at || health.refresh_after_at) || null,
					next_eligible_refresh_at:
						text(state.retry_after_at || health.refresh_after_at) || null,
					semantic_result: semanticResult,
					application_rows_changed: null,
					sql_rows_written: null,
					stale,
					health_evidence: {
						active: {
							role: "ACTIVE",
							source: currentCollectorState ? "COLLECTOR_STATE" : "SOURCE_HEALTH",
							affects_verdict: true,
						},
						historical: historicalHealth.map((row) => ({
							role: "RETIRED_HISTORICAL",
							affects_verdict: false,
							status: text(row.status) || "UNKNOWN",
							last_attempt_at: text(row.last_attempt_at) || null,
							last_success_at: text(row.last_success_at) || null,
							last_error: safeDiagnosticText(row.last_error) || null,
						})),
					},
				};
			});
			const configured =
				configuredSources.length > 0 || states.length > 0 || sources.length > 0;
			const enabled = sources.some((source) => source.enabled === true);
			const failing = sources.some((source) => source.status === "FAILING");
			const stale = sources.some((source) => source.status === "STALE_DEGRADED");
			const ran = sources.some((source) => source.enabled && source.status !== "NOT_RUN");
			return [
				provider.toLowerCase(),
				{
					enabled,
					configured,
					mode: enabled ? "SCHEDULED_TTL" : configured ? "DISABLED" : "NOT_CONFIGURED",
					status: failing
						? "FAILING"
						: stale
							? "STALE_DEGRADED"
							: enabled
								? ran
									? "HEALTHY"
									: "NOT_RUN"
								: configured
									? "EXPECTED_DISABLED"
									: "NOT_CONFIGURED",
					sources,
				},
			];
		}),
	);
}

function secretSafe(report: unknown): void {
	JSON.stringify(report, (key, value) => {
		if (
			(credentialField.test(key) && value != null && value !== "") ||
			(typeof value === "string" &&
				(value.search(credentialAssignment) >= 0 || value.search(credentialValue) >= 0))
		)
			throw new Error("DIAGNOSTIC_SECRET_REDACTION_FAILED");
		return value;
	});
}

export function buildSystemDiagnostic(input: BuildDiagnosticInput): Json {
	const now = input.now ?? new Date();
	const generatedAt = now.toISOString();
	const reasons: string[] = [];
	const warnings: string[] = [];
	const errors: string[] = [];
	let verdict: DiagnosticVerdict = "HEALTHY";
	const degrade = (reason: string) => {
		if (verdict === "HEALTHY") verdict = "DEGRADED";
		if (!reasons.includes(reason)) reasons.push(reason);
	};
	const action = (reason: string) => {
		verdict = "ACTION_REQUIRED";
		if (!reasons.includes(reason)) reasons.push(reason);
	};

	if (!input.sqlite) {
		action("Canonical SQLite authority is unavailable.");
		if (input.sqlite_error) errors.push(safeDiagnosticText(input.sqlite_error));
		const unavailableAuth = input.auth ?? {
			available: false,
			grant_present: null,
			encrypted_credential_healthy: null,
			expected_scopes_valid: null,
			grant_updated_at: null,
			error: "metadata unavailable",
		};
		const unavailable = {
			overall: {
				status: verdict,
				generated_at: generatedAt,
				summary: reasons[0],
				reasons,
				action_required: true,
			},
			authority: {
				reachable: false,
				canonical_read_authority: "SQLITE",
				canonical_write_authority: "SQLITE_PRIMARY",
				error: safeDiagnosticText(input.sqlite_error ?? "unavailable"),
			},
			integrity: { status: "UNKNOWN", reason: "canonical SQLite unavailable" },
			read_path: {
				authority: "SQLITE_PRIMARY",
				automatic_google_fallback_exists: false,
				automatic_google_fallback_enabled: false,
				provider_network_stages_in_healthy_path: [],
			},
			collectors: Object.fromEntries(
				PROVIDERS.map((provider) => [
					provider.toLowerCase(),
					provider === "CANVAS"
						? {
								enabled: false,
								configured: false,
								status: "EXPECTED_DISABLED",
								sources: [],
							}
						: { enabled: null, configured: null, status: "UNKNOWN", sources: [] },
				]),
			),
			school_bridge: {
				configured: input.runtime.school_bridge_configured,
				authenticated_relay_configured:
					input.runtime.school_bridge_authenticated_relay_configured,
				placement: input.runtime.placement,
				direct_school_google_oauth: "INTENTIONALLY_UNUSED",
				live_probe_performed: false,
				status: "UNKNOWN",
			},
			scheduler: {
				cron: input.runtime.cron,
				owner: "CLOUDFLARE_WORKER",
				status: "UNKNOWN",
			},
			write_budget: {
				profile: input.runtime.write_budget_profile,
				mode: "UNKNOWN",
				state_valid: null,
				recovery_endpoint_configured: input.runtime.recovery_endpoint_configured,
			},
			alerts: {
				feature_present: true,
				transport_type: "STRUCTURED_CONSOLE",
				external_push_transport: false,
				diagnostic_alert_emitted: false,
			},
			reconciliation: { status: "UNKNOWN" },
			auth: {
				home_google: unavailableAuth,
				schoology: { configured: input.runtime.schoology_configured, status: "UNKNOWN" },
				school: {
					bridge_auth_configured:
						input.runtime.school_bridge_authenticated_relay_configured,
					direct_oauth: "INTENTIONALLY_UNUSED",
				},
			},
			deployment: {
				worker_version: input.runtime.worker_version,
				build_commit: input.runtime.build_commit,
				breaker_profile: input.runtime.write_budget_profile,
				cron: input.runtime.cron,
				canvas: "EXPECTED_DORMANT",
			},
			performance: {
				diagnostic_sqlite_round_trip_ms: input.sqlite_round_trip_ms ?? null,
				benchmark_performed: false,
			},
			write_amplification: {
				status: "UNKNOWN",
				collector_run_performed: false,
			},
			warnings,
			errors,
		};
		secretSafe(unavailable);
		return unavailable;
	}

	const sqlite = input.sqlite;
	const integrityOk = sqlite.integrity.ok === true;
	const invariantsOk = sqlite.invariants.ok === true;
	const structuralIntegrityFailure =
		number(sqlite.integrity.duplicate_candidates) > 0 ||
		record(sqlite.integrity.source_structure).ok === false ||
		[
			"duplicate_work_ids",
			"duplicate_evidence_ids",
			"orphaned_manual_state",
			"orphaned_evidence",
			"invalid_course_references",
		]
			.map((key) => sqlite.integrity[key])
			.some((value) => Array.isArray(value) && value.length > 0);
	const staleCanonicalSources = Array.isArray(sqlite.integrity.stale_ics_sources)
		? sqlite.integrity.stale_ics_sources.length
		: 0;
	const unlinkedIcsEvents = Array.isArray(sqlite.integrity.unlinked_ics_events)
		? sqlite.integrity.unlinked_ics_events.length
		: 0;
	const dueDateWarnings = number(sqlite.integrity.due_date_warnings);
	const otherUnresolved = sqlite.reconciliation.unresolved - dueDateWarnings;
	if (dueDateWarnings > 0 || number(sqlite.integrity.source_conflicts) > 0)
		warnings.push(
			"Published due dates disagree. Review both source claims in planning context.",
		);
	if (structuralIntegrityFailure) action("Canonical SQLite structural integrity audit failed.");
	else if (!integrityOk && staleCanonicalSources > 0)
		degrade("One or more canonical provider sources are stale.");
	else if (!integrityOk && unlinkedIcsEvents > 0)
		degrade("Canonical provider evidence has unresolved linkage.");
	else if (!integrityOk && otherUnresolved === 0)
		action("Canonical SQLite integrity audit failed for an unknown reason.");
	if (!invariantsOk) action("MM #3/MM #5 historical invariants are not intact.");
	const manualStateCount = sqlite.counts.manual_state ?? 0;
	const legacyManualDoneCount = sqlite.counts.legacy_manual_done ?? 0;
	const legacyManualDoneMigrationBaselineSatisfied =
		legacyManualDoneCount >= LEGACY_MANUAL_DONE_MIGRATION_MINIMUM;
	if (!legacyManualDoneMigrationBaselineSatisfied)
		action("Legacy ManualDone migration baseline is incomplete.");
	if (sqlite.reconciliation.ambiguous_identity > 0)
		action("Ambiguous canonical identity issues are unresolved.");
	if (sqlite.reconciliation.critical_unresolved > 0)
		action("Critical reconciliation issues are unresolved.");
	else if (otherUnresolved > 0) degrade("Noncritical reconciliation issues are unresolved.");

	const budget = sqlite.write_budget;
	if (budget.state_valid === false) action("Write-budget breaker state is invalid.");
	else if (budget.mode === "HARD_STOP") action("Write-budget breaker is at HARD_STOP.");
	else if (budget.mode === "DEGRADED") degrade("Write-budget breaker is degraded.");
	else if (budget.mode === "WARNING") degrade("Write-budget breaker is in warning mode.");

	const collectors = collectorSections(sqlite, now);
	for (const [provider, raw] of Object.entries(collectors)) {
		if (provider === "canvas") continue;
		const section = raw as Json;
		if (["FAILING", "STALE_DEGRADED", "NOT_RUN"].includes(text(section.status)))
			degrade(`${provider} collector is ${text(section.status).toLowerCase()}.`);
	}

	const fallbackViolation = input.runtime.cold_recovery_enabled;
	if (fallbackViolation) action("Unexpected legacy Google authority fallback is enabled.");
	const legacySchedulerConfigured =
		sqlite.system_state["legacy:routine_scheduler_enabled"] === "true";
	if (legacySchedulerConfigured)
		action("Legacy Apps Script routine scheduler ownership is enabled.");
	const amplification = sqlite.write_amplification ?? {
		semantic_result: null,
		application_rows: null,
		sql_rows_written: null,
		accounting_rows: null,
	};
	const suspiciousAmplification =
		amplification.semantic_result === "UNCHANGED" &&
		((amplification.application_rows ?? 0) > 10 ||
			(amplification.sql_rows_written ?? 0) >= 100);
	if (suspiciousAmplification)
		action("Runaway write amplification is present on an unchanged operation.");

	const school = record(collectors.school_google_bridge);
	const schoolSources = Array.isArray(school.sources) ? (school.sources as Json[]) : [];
	const schoolLastKnownGood = schoolSources.some(
		(source) => source.last_known_good_available === true,
	);
	const schoolStatus = text(school.status);
	if ((schoolStatus === "FAILING" || schoolStatus === "STALE_DEGRADED") && schoolLastKnownGood)
		warnings.push(
			"SCHOOL bridge is degraded; last-known-good canonical data remains available.",
		);

	const auth = input.auth ?? {
		available: false,
		grant_present: null,
		encrypted_credential_healthy: null,
		expected_scopes_valid: null,
		grant_updated_at: null,
		error: "metadata unavailable",
	};
	if (
		auth.available &&
		auth.grant_present === true &&
		auth.encrypted_credential_healthy === false
	)
		degrade("HOME Google encrypted credential metadata is invalid.");
	if (record(collectors.home_google).enabled === true && auth.expected_scopes_valid === false)
		degrade(HOME_GOOGLE_SCOPE_FINDING);

	const teacherCoursesBySource = new Map<unknown, Set<unknown>>();
	for (const source of sqlite.sources) {
		if (number(source.active) !== 1 || !["HOME", "SCHOOL"].includes(text(source.owner)))
			continue;
		const courses = teacherCoursesBySource.get(source.source_id) ?? new Set<unknown>();
		courses.add(source.course_id);
		teacherCoursesBySource.set(source.source_id, courses);
	}
	const schoologySources = new Set(
		sqlite.collector_state
			.filter((row) => row.provider === "SCHOOLOGY")
			.map((row) => row.source_id),
	);
	const teacherHealthByCourse = new Map<unknown, { health: Json; time: number }>();
	let schoologyHealth: { health: Json; time: number } | undefined;
	for (const health of sqlite.source_health) {
		const courses = teacherCoursesBySource.get(health.source_id);
		const isSchoology = schoologySources.has(health.source_id);
		if (!courses && !isSchoology) continue;
		const time = healthEvidenceTime(health);
		for (const course of courses ?? [])
			if (time > (teacherHealthByCourse.get(course)?.time ?? -Infinity))
				teacherHealthByCourse.set(course, { health, time });
		if (isSchoology && time > (schoologyHealth?.time ?? -Infinity))
			schoologyHealth = { health, time };
	}
	const overallStatus = verdict as DiagnosticVerdict;
	const schoolAttempts = schoolSources
		.map((source) => text(source.last_attempt_at))
		.filter(Boolean)
		.sort();
	const schoolSuccesses = schoolSources
		.map((source) => text(source.last_success_at))
		.filter(Boolean)
		.sort();

	const report: Json = {
		overall: {
			status: overallStatus,
			generated_at: generatedAt,
			summary:
				overallStatus === "HEALTHY"
					? "Canonical SCC health and safety checks passed."
					: reasons.join(" "),
			reasons,
			action_required: overallStatus === "ACTION_REQUIRED",
		},
		authority: {
			reachable: true,
			canonical_read_authority: "SQLITE",
			canonical_write_authority: "SQLITE_PRIMARY",
			sqlite_round_trip_ms: input.sqlite_round_trip_ms ?? null,
			schema_version: sqlite.schema.version ?? null,
			database_bytes: sqlite.database_bytes ?? null,
			migration_count: Array.isArray(sqlite.schema.migrations)
				? sqlite.schema.migrations.length
				: null,
			counts: {
				work_items: sqlite.counts.work_items ?? 0,
				work_evidence: sqlite.counts.work_evidence ?? 0,
				active_evidence: sqlite.counts.active_work_evidence ?? 0,
				manual_state: sqlite.counts.manual_state ?? 0,
				legacy_manual_done: sqlite.counts.legacy_manual_done ?? 0,
			},
		},
		integrity: {
			...sqlite.integrity,
			historical_invariants: sqlite.invariants,
			authority_count_telemetry: {
				manual_state: {
					actual: manualStateCount,
					mutable: true,
					health_policy: "INFORMATIONAL",
				},
				legacy_manual_done: {
					actual: legacyManualDoneCount,
					mutable: true,
					health_policy: "MIGRATION_MINIMUM",
				},
			},
			migration_baselines: {
				legacy_manual_done: {
					minimum: LEGACY_MANUAL_DONE_MIGRATION_MINIMUM,
					actual: legacyManualDoneCount,
					satisfied: legacyManualDoneMigrationBaselineSatisfied,
				},
			},
		},
		read_path: {
			authority: "SQLITE_PRIMARY",
			automatic_google_fallback_exists: false,
			automatic_google_fallback_enabled: false,
			synchronous_google_calls: false,
			synchronous_apps_script_calls: false,
			synchronous_schoology_calls: false,
			synchronous_blackboard_calls: false,
			provider_network_stages_in_healthy_path: [],
			bounded_sqlite_reachability_ms: input.sqlite_round_trip_ms ?? null,
		},
		collectors,
		school_bridge: {
			configured: input.runtime.school_bridge_configured,
			authenticated_relay_configured:
				input.runtime.school_bridge_authenticated_relay_configured,
			apps_script_deployment_version: null,
			placement: input.runtime.placement,
			placement_preserved: input.runtime.placement === "gcp:us-east4",
			direct_school_google_oauth: "INTENTIONALLY_UNUSED",
			last_attempt_at: schoolAttempts[schoolAttempts.length - 1] ?? null,
			last_success_at: schoolSuccesses[schoolSuccesses.length - 1] ?? null,
			last_error: schoolSources.find((source) => source.last_error)?.last_error ?? null,
			last_known_good_available: schoolLastKnownGood,
			bridge_semantics: "READ_ONLY_PROVIDER_RELAY",
			telemetry_basis: "COLLECTOR_STATE",
			relay: { last_attempt_at: null, last_success_at: null, telemetry_state: "UNAVAILABLE" },
			live_probe_performed: false,
		},
		scheduler: {
			cron: input.runtime.cron,
			owner: "CLOUDFLARE_WORKER",
			last_execution_at: sqlite.system_state["scheduler:last_execution_at"] || null,
			execution_telemetry_state: sqlite.system_state["scheduler:last_execution_at"]
				? "AVAILABLE"
				: "UNAVAILABLE",
			initial_teacher_discovery: {
				enabled: true,
				utc_daily_slot: "12:00-12:09",
				path: "AUTHENTICATED_SCHOOL_SELF_RELAY",
				scope: "COURSES_WITHOUT_TEACHER_SOURCE",
			},
			duplicate_owner_detected: legacySchedulerConfigured,
			collector_slot_seconds: 600,
			provider_ttl_gating: false,
			retry_after_gating: true,
			active_alarm_at: sqlite.alarm_at,
			pending_retry_count: sqlite.collector_state.filter((row) => Boolean(row.retry_after_at))
				.length,
		},
		write_budget: {
			...budget,
			period_type: budget.profile === "FREE" ? "UTC_DAY" : "UTC_MONTH",
			state_valid: budget.state_valid !== false,
			recovery_endpoint_configured: input.runtime.recovery_endpoint_configured,
			usage_growth_assessment:
				"Recent per-operation telemetry is log-only and unavailable to this read-only call.",
		},
		alerts: {
			feature_present: true,
			transport_configured: true,
			transport_type: "STRUCTURED_CONSOLE",
			structured_console_only: true,
			external_push_transport: false,
			delivery_capability: "CONFIGURED_BUT_NO_EXTERNAL_PUSH_TRANSPORT",
			deduplication_event_id_supported: true,
			delivery_depends_on_scc_sqlite_writes: false,
			most_recent_alert: null,
			alert_emitted_by_diagnostic: false,
		},
		course_coverage: (sqlite.courses ?? []).map((course) => {
			const metadata = parseJson(course.metadata_json);
			const section_id = text(metadata.section_id);
			return courseCoverage(
				{
					section_id,
					course_name: text(course.course_name),
					source_policy: courseSourcePolicy(section_id, metadata),
				},
				teacherHealthByCourse.get(course.course_id)?.health,
				schoologyHealth?.health,
				now,
			);
		}),
		reconciliation: sqlite.reconciliation,
		auth: {
			home_google: auth,
			schoology: {
				configured: input.runtime.schoology_configured,
				signing_configuration_healthy: input.runtime.schoology_configured,
				last_provider_error:
					(record(collectors.schoology).sources &&
						(record(collectors.schoology).sources as Json[]).find(
							(source) => source.last_error,
						)?.last_error) ||
					null,
			},
			school: {
				bridge_auth_healthy: input.runtime.school_bridge_authenticated_relay_configured,
				direct_oauth: "INTENTIONALLY_UNUSED",
			},
		},
		deployment: {
			worker_version: input.runtime.worker_version,
			build_commit: input.runtime.build_commit,
			apps_script_version: null,
			breaker_profile: input.runtime.write_budget_profile,
			authority: "SQLITE_PRIMARY",
			cron: input.runtime.cron,
			canvas: "EXPECTED_DORMANT",
			legacy_fallback: fallbackViolation ? "ENABLED_VIOLATION" : "RETIRED",
			phase8a_operational_retirement: !fallbackViolation && !legacySchedulerConfigured,
		},
		performance: {
			diagnostic_sqlite_round_trip_ms: input.sqlite_round_trip_ms ?? null,
			get_context_recent_latency_ms: null,
			provider_stage_timings: null,
			fallback_count: 0,
			benchmark_performed: false,
			slow_path_warnings: [],
		},
		write_amplification: {
			recent_persistent_telemetry_available: amplification.semantic_result !== null,
			last_semantic_result: amplification.semantic_result,
			last_unchanged_application_rows: amplification.application_rows,
			last_unchanged_sql_rows_written: amplification.sql_rows_written,
			last_accounting_rows: amplification.accounting_rows,
			qualified_unchanged_envelope: {
				application_rows: 0,
				sql_rows_written: 3,
				accounting_rows: 2,
			},
			suspicious_write_multiplier: suspiciousAmplification,
			note: "Per-operation write telemetry is emitted to logs and is not persisted; diagnostics did not run a collector to measure it.",
		},
		source_configuration: {
			home_google_client_configured: input.runtime.home_google_client_configured,
			home_google_encryption_configured: input.runtime.home_google_encryption_configured,
			blackboard_configured: input.runtime.blackboard_configured,
			optional_absence_is_not_system_failure: true,
		},
		warnings,
		errors,
	};
	secretSafe(report);
	return report;
}
