/** Allowlisted projection only: never serialize legacy diagnostic text or metadata. */
type Row = Record<string, unknown>;
export type DiagnosticReader = () => Promise<Row>;
const row = (v: unknown): Row =>
	v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
const rows = (v: unknown): Row[] => (Array.isArray(v) ? v.map(row) : []);
const coverage = (v: unknown) => (v === "COMPLETE" || v === "INCOMPLETE" ? v : "UNKNOWN");

export const AGENT_FLOW =
	"For a normal brief, call get_context directly once. Its system_health, coverage_state, per-course coverage and coverage_warnings accompany the planning payload. If healthy and complete enough, produce the homework brief. Call diagnostics only for degraded/incomplete coverage, suspicious warnings, unexpected SCC behavior, or explicit troubleshooting. Standalone health is an optional lightweight health-only sanity probe, not a prerequisite to get_context. For QUIET or isolated QUIET_RECHECK with usable context, give the normal brief without mentioning the backend issue. Notify for unknown, persistent, materially inaccurate context or genuine backend issues, with a concise evidence-backed cause and low-risk fix/pitch for Astra. If cause or fix is uncertain, say so; do not speculate. Follow retry guidance; incomplete coverage never means no work. Never invent deadlines or assignment semantics. Scheduling and polling cadence are entirely client-controlled. Improvement pitches must include the observed problem, proposed change, benefit and regression/security risk; agents must not implement backend changes.";
export const DIAGNOSTICS_DESCRIPTION =
	"Bounded, deterministic, read-only follow-up when get_context shows degraded/incomplete coverage, suspicious warnings or unexpected behavior, or for explicit troubleshooting. Classifies current source coverage and existing integrity/operational signals with safe evidence, QUIET/QUIET_RECHECK/NOTIFY and retry/escalation guidance. No refresh, repairs, SQL, files, incident storage or LLM. Persistence must be established by comparing client-retained checks.";

// Real observed quirk, narrowly matched. Other stale sources are not presumed benign.
export const KNOWN_AGENT_ISSUES = {
	GOOGLE_BRIDGE_SOURCE_CURRENTNESS_STALE: {
		recognition: {
			warning_code: "SOURCE_CURRENTNESS_STALE",
			section_id: "1000000003",
			using_last_known_good: true,
		},
		affected_layer: "upstream_source",
		transient_expected: false,
		summary:
			"AP Calculus BC source currentness is stale; last-known-good evidence remains available.",
		user_impact:
			"Current Calc planning coverage may be incomplete. Stale evidence is not proof of no work.",
		retry_guidance:
			"Retry once at a client-chosen time. If cleared, treat as resolved quietly; if still active, mention incomplete coverage briefly.",
		escalation_guidance:
			"If repeated checks still show this issue, freshness stops advancing, or affected coverage expands, send a developer report. Do not suppress it indefinitely.",
		developer_action_normally_required: false,
		note: "Observed on previous production and bridge candidate on 2026-09-26. Successful collection can coexist with stale document currentness; this is not proof of a transient HTTP failure.",
	},
	GOOGLE_BRIDGE_REDIRECT_HTML_404: {
		affected_layer: "upstream_source",
		transient_expected: true,
		summary:
			"Google ContentService returned redirected HTML 404 after the collector's bounded retry.",
		user_impact: "Last-known-good context remains usable, but source coverage is incomplete.",
		retry_guidance:
			"Keep quiet if this is the only issue and notification is QUIET_RECHECK. Recheck at a client-chosen time; diagnostics does not refresh Google.",
		escalation_guidance:
			"Notify if the failure streak grows, the issue persists across checks, last-known-good data becomes stale/unavailable, or another issue appears. No backend or credential change is justified by this signature alone.",
		developer_action_normally_required: false,
		note: "Recorded in 9c571a9 and f43e2a4; exact redirected HTML 404 signature, never generic HTTP/auth failure.",
	},
} as const;

export async function agentHealth(reader: DiagnosticReader) {
	const data = await reader();
	const degraded =
		data.coverage_state !== "COMPLETE" ||
		rows(data.coverage_warnings).length > 0 ||
		(data.system_health !== undefined && data.system_health !== "HEALTHY");
	return {
		ok: true,
		overall: degraded ? "DEGRADED" : "HEALTHY",
		coverage_state: coverage(data.coverage_state),
		timezone: data.timezone,
		diagnostics_recommended: degraded,
	};
}
const stamp = (v: unknown) =>
	typeof v === "string" &&
	/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(v) &&
	Number.isFinite(Date.parse(v))
		? v
		: null;
const bool = (v: unknown) => (typeof v === "boolean" ? v : null);
async function reference(value: unknown) {
	const bytes = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify(value)),
	);
	return Array.from(new Uint8Array(bytes))
		.map((n) => n.toString(16).padStart(2, "0"))
		.join("")
		.slice(0, 24);
}
function issue(
	issue_id: string,
	affected_layer: string,
	summary: string,
	evidence: Row = {},
	severity = "warning",
) {
	return {
		issue_id,
		severity,
		status: "active",
		known_issue: false,
		transient_expected: null as boolean | null,
		persistence: "UNKNOWN_CLIENT_COMPARISON_REQUIRED",
		affected_layer,
		summary,
		user_impact:
			"SCC evidence may be incomplete or unavailable. Retain last-known context; absence is not completion or no work.",
		retry_guidance:
			"Retain context and cursor. Recheck once if appropriate; avoid repeated immediate retries.",
		escalation_guidance:
			"Report repeated or worsening failures with generated_at, issue_id, evidence and Worker version. Escalate integrity errors immediately.",
		developer_action_normally_required: null as boolean | null,
		evidence,
	};
}

const healthyCollector = (v: unknown) =>
	["HEALTHY", "EXPECTED_DISABLED", "NOT_CONFIGURED"].includes(String(v));
function bridge404(source: Row) {
	const d = row(source.bridge_request_diagnostic),
		streak = row(d.failure_streak);
	return (
		source.enabled === true &&
		source.health === "INCOMPLETE" &&
		source.semantic_result === "FAILED" &&
		row(row(source.health_evidence).active).affects_verdict === true &&
		d.attempt_count === 2 &&
		d.transient_404_retry_occurred === true &&
		d.transient_404_retry_outcome === "FAILED" &&
		d.final_host === "script.googleusercontent.com" &&
		d.final_status === 404 &&
		d.final_response_kind === "HTML" &&
		d.final_redirected === true &&
		streak.last_failure_code === "bridge_http_404" &&
		streak.last_failure_status === 404 &&
		Number.isSafeInteger(streak.consecutive_failures) &&
		Number(streak.consecutive_failures) > 0 &&
		stamp(streak.last_failure_at) !== null &&
		streak.last_failure_at === source.last_attempt_at
	);
}
function knownIssue(id: keyof typeof KNOWN_AGENT_ISSUES, evidence: Row) {
	const definition = KNOWN_AGENT_ISSUES[id];
	const entry = issue(id, definition.affected_layer, definition.summary, evidence);
	// Explicit fields: recognition/internal notes never leave the registry.
	Object.assign(entry, {
		known_issue: true,
		transient_expected: definition.transient_expected,
		summary: definition.summary,
		user_impact: definition.user_impact,
		retry_guidance: definition.retry_guidance,
		escalation_guidance: definition.escalation_guidance,
		developer_action_normally_required: definition.developer_action_normally_required,
	});
	return entry;
}

export async function agentDiagnostics(
	reader: DiagnosticReader,
	diagnosticReader?: DiagnosticReader,
) {
	const [contextResult, systemResult] = await Promise.allSettled([
		reader(),
		diagnosticReader ? diagnosticReader() : Promise.reject(new Error("unavailable")),
	]);
	const context = contextResult.status === "fulfilled" ? contextResult.value : {};
	const system = systemResult.status === "fulfilled" ? systemResult.value : {};
	const issues: ReturnType<typeof issue>[] = [];
	const add = (value: ReturnType<typeof issue>) => issues.push(value);
	if (contextResult.status === "rejected" || row(system.authority).reachable === false)
		add(
			issue(
				"CANONICAL_CONTEXT_UNAVAILABLE",
				"canonical_read",
				"Canonical context could not be read; cause is unclassified.",
				{},
				"error",
			),
		);
	const warnings = rows(context.coverage_warnings);
	const schoolSources = rows(row(row(system.collectors).school_google_bridge).sources);
	const coveredSources = new Set<unknown>();
	for (const warning of warnings.slice(0, 32)) {
		const evidence = {
			scope_ref: await reference([warning.section_id ?? null, warning.course_name ?? null]),
			signal_ref: await reference(warning.warning_code ?? null),
			using_last_known_good: bool(warning.using_last_known_good),
			last_success_at: stamp(warning.last_success_at),
		};
		const known = KNOWN_AGENT_ISSUES.GOOGLE_BRIDGE_SOURCE_CURRENTNESS_STALE;
		const matches = Object.entries(known.recognition).every(
			([key, value]) => warning[key] === value,
		);
		const source = schoolSources.find(
			(source) => source.source_id === `legacy-source:SCHOOL:${warning.section_id}`,
		);
		if (matches) {
			add(
				knownIssue("GOOGLE_BRIDGE_SOURCE_CURRENTNESS_STALE", {
					...evidence,
					affected_scope: "AP Calculus BC",
					warning_code: "SOURCE_CURRENTNESS_STALE",
				}),
			);
			// A stale current document must not hide a simultaneous collection failure.
			if (
				source &&
				source.semantic_result !== "FAILED" &&
				row(source.rotation).currentness === "STALE" &&
				source.stale === false
			)
				coveredSources.add(source.source_id);
		} else if (
			source &&
			bridge404(source) &&
			warning.warning_code === "bridge_http_404" &&
			warning.last_success_at === source.last_success_at
		) {
			// Classified below from active collector evidence; context/diagnostic snapshots must agree.
		} else
			add(
				issue(
					"UNCLASSIFIED_SOURCE_COVERAGE",
					"upstream_source",
					"Source coverage is degraded; cause is unclassified.",
					evidence,
				),
			);
	}

	if (
		coverage(context.coverage_state) !== "COMPLETE" &&
		!warnings.length &&
		contextResult.status === "fulfilled"
	)
		add(
			issue(
				"INCOMPLETE_COVERAGE",
				"source_coverage",
				"Coverage is incomplete or unknown; do not infer no work.",
			),
		);
	if (context.system_health !== undefined && context.system_health !== "HEALTHY")
		add(
			issue(
				"UNCLASSIFIED_CONTEXT_HEALTH",
				"canonical_read",
				"Context health is not healthy; cause is unclassified.",
			),
		);
	const integrity = bool(row(system.integrity).ok);
	if (integrity === false)
		add(
			issue(
				"INTEGRITY_FAILURE",
				"integrity",
				"Existing SCC integrity audit reports a failure.",
				{ integrity_ok: false },
				"error",
			),
		);
	if (systemResult.status === "rejected" || integrity === null)
		add(
			issue(
				"DIAGNOSTIC_CHECK_UNAVAILABLE",
				"diagnostics",
				"Operational or integrity checks are unavailable; health is not established.",
			),
		);
	const explainedReasons = new Set<string>();
	for (const name of [
		"school_google_bridge",
		"home_google",
		"schoology",
		"blackboard_ics",
		"canvas",
	]) {
		const collector = row(row(system.collectors)[name]);
		const sources = rows(collector.sources);
		let failures = 0;
		for (const source of sources.slice(0, 32)) {
			if (
				healthyCollector(source.status) ||
				(source.status === "NOT_RUN" && healthyCollector(collector.status))
			)
				continue;
			failures++;
			if (name === "school_google_bridge" && coveredSources.has(source.source_id)) continue;
			const evidence = {
				subsystem: name,
				scope_ref: await reference(source.source_id ?? null),
				last_success_at: stamp(source.last_success_at),
				last_attempt_at: stamp(source.last_attempt_at),
				using_last_known_good: bool(source.last_known_good_available),
			};
			if (name === "school_google_bridge" && bridge404(source)) {
				const streak = row(row(source.bridge_request_diagnostic).failure_streak);
				const entry = knownIssue("GOOGLE_BRIDGE_REDIRECT_HTML_404", {
					...evidence,
					consecutive_failures: streak.consecutive_failures,
					stale: bool(source.stale),
					final_status: 404,
				});
				if (Number(streak.consecutive_failures) > 1)
					entry.persistence = "PERSISTENT_COLLECTOR_FAILURES";
				add(entry);
			} else
				add(
					issue(
						"COLLECTOR_DEGRADED",
						"upstream_source",
						"An active collector check is not healthy; cause is unclassified.",
						evidence,
					),
				);
		}
		if (sources.length > 32)
			add(
				issue(
					"DIAGNOSTICS_TRUNCATED",
					"diagnostics",
					"Additional collector checks omitted; health is not established.",
					{ subsystem: name },
				),
			);
		if (collector.status === "FAILING" || collector.status === "STALE_DEGRADED") {
			explainedReasons.add(`${name} collector is ${String(collector.status).toLowerCase()}.`);
			if (!failures)
				add(
					issue(
						"COLLECTOR_DEGRADED",
						"upstream_source",
						"Collector summary is degraded without matching source evidence.",
						{ subsystem: name },
					),
				);
		} else if (!healthyCollector(collector.status))
			add(
				issue(
					"DIAGNOSTIC_CHECK_UNAVAILABLE",
					"diagnostics",
					"Collector status is unknown.",
					{ subsystem: name },
				),
			);
	}
	const overall = row(system.overall).status;
	const reasons = row(system.overall).reasons;
	// Only exact existing collector reasons can be accounted for. New/unrecognized reasons stay visible.
	if (
		systemResult.status === "fulfilled" &&
		(overall !== "HEALTHY" || (Array.isArray(reasons) && reasons.length > 0)) &&
		!(
			overall === "DEGRADED" &&
			Array.isArray(reasons) &&
			reasons.length > 0 &&
			reasons.every((reason) => explainedReasons.has(reason))
		)
	)
		add(
			issue(
				"UNCLASSIFIED_SYSTEM_FINDING",
				"runtime",
				"Existing system diagnostic reports degraded or unknown health; no fix is established. A trusted developer can inspect the internal report.",
				{
					system_status: ["DEGRADED", "ACTION_REQUIRED"].includes(String(overall))
						? overall
						: "UNKNOWN",
				},
				overall === "ACTION_REQUIRED" ? "error" : "warning",
			),
		);

	if (warnings.length > 32)
		add(
			issue(
				"DIAGNOSTICS_TRUNCATED",
				"diagnostics",
				"Additional coverage warnings were omitted; request a trusted developer audit.",
				{ omitted_warnings: warnings.length - 32 },
			),
		);
	const version = row(system.deployment).worker_version_id;
	const quietTransient =
		issues.length > 0 &&
		integrity === true &&
		row(system.authority).reachable === true &&
		issues.every(
			(i) =>
				i.known_issue &&
				i.transient_expected === true &&
				i.evidence.consecutive_failures === 1 &&
				i.evidence.stale === false &&
				i.evidence.using_last_known_good === true,
		);
	for (const entry of issues)
		Object.assign(entry, {
			instance_id: await reference([
				entry.issue_id,
				entry.evidence.subsystem ?? null,
				entry.evidence.scope_ref ?? null,
				entry.evidence.signal_ref ?? null,
			]),
		});
	return {
		overall: issues.some((i) => i.severity === "error")
			? "ACTION_REQUIRED"
			: issues.length
				? "DEGRADED"
				: "HEALTHY",
		notification: issues.length === 0 ? "QUIET" : quietTransient ? "QUIET_RECHECK" : "NOTIFY",
		notification_guidance:
			"QUIET_RECHECK: do not bother the user for an isolated recognized transient. If retained checks establish persistence or worsening, notify even if this snapshot says QUIET_RECHECK. NOTIFY: briefly state the degraded scope and a verified fix only; otherwise say no fix is established and provide escalation evidence.",
		generated_at: new Date().toISOString(),
		coverage_state: coverage(context.coverage_state),
		canonical_context_readable: contextResult.status === "fulfilled",
		integrity_ok: integrity,
		worker_version:
			typeof version === "string" && /^[0-9a-f-]{36}$/.test(version) ? version : null,
		issues,
		unknown_issues: issues
			.filter((i) => !i.known_issue)
			.map((i) => ({ issue_id: i.issue_id, scope_ref: i.evidence.scope_ref ?? null })),
		limitations:
			"Current snapshot only; no incident history or caller transport telemetry. Cannot diagnose requests blocked before reaching SCC. Compare retained issue_id and evidence.scope_ref across checks; missing issues resolve only when checks are available and the response is not truncated.",
	};
}
