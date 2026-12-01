import { payloadProfile } from "./performance.ts";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import {
	SCC_CONTRACT_REVISION,
	USER_AUTHORIZATION_INSTRUCTIONS,
	schemaFingerprint,
} from "./contract-revision.ts";

import {
	completionState,
	actionability,
	planningStatus,
	selectionMode,
	assessmentKind,
	assessmentBasis,
	resolutionBasis,
	providerType,
	normalizedFields,
	normalizedRecord,
	COLLEGE_INHERITANCE,
} from "./semantic-contract.ts";
const details = z
	.record(z.string(), z.unknown())
	.describe(
		"Extensible forensic/provider-specific fields; best-effort details are not normalized planning authority. Unknown fields must not be used to override planning state.",
	);
const records = z.array(details);
const id = z.string().min(1);
const time = z.string().datetime({ offset: true }).nullable();
export const issueSchema = z.object({
	code: z.string(),
	severity: z.enum(["INFO", "WARNING", "ERROR"]),
	entity_type: z.string(),
	entity_id: z.string().nullable(),
	message: z.string(),
	action_required: z.boolean(),
});
const task = z
	.object({
		task_id: id,
		task_scope: z.enum(["SCHOOL", "GENERAL"]),
		title: z.string(),
		status: z.enum(["ACTIVE", "PENDING", "DONE", "DELETED"]),
		activate_at: time.optional(),
		due_at: time,
		section_id: z.string().nullable(),
		course_name: z.string().nullable(),
		note: z.string().nullable(),
		origin: z.string(),
		created_at: z.string(),
		updated_at: z.string(),
	})
	.passthrough();
const contextTask = task
	.extend({
		completion_state: z.enum(["NOT_DONE", "DONE"]),
		actionability,
		resolution_basis: resolutionBasis,
		selection_mode: selectionMode,
	})
	.describe(
		"First-class user authority. Never suppress ACTIVE tasks based on provider completion or similarity. Selection includes undated ACTIVE tasks, inclusive America/New_York due dates, and all overdue ACTIVE tasks when the window contains today.",
	);
const planningTask = z
	.object({
		item_key: id.nullable(),
		source_task: z
			.object({ section_id: z.string(), title: z.string(), due_date: z.string().optional() })
			.nullable(),
		title: z.string(),
		evidence_text: z.string(),
		completion_state: completionState,
		actionability,
		resolution_basis: resolutionBasis,
		equivalence_group_id: id.optional(),
		equivalent_to: id.optional(),
	})
	.describe(
		"Mechanically identified teacher fragment. Use returned item_key for mark/undo; source_task only when no key exists. COMPLETED is not actionable; AMBIGUOUS requires evidence review. Null identity requires model-defined task identity before mutation.",
	);
const assignment = z
	.object({
		...normalizedFields,
		type: providerType.nullish(),
		item_key: id,
		title: z.string(),
		due_at: time,
		due_date: z.string().nullable(),
		due_local: z
			.string()
			.optional()
			.describe(
				"Offset-free provider clock; timezone UNKNOWN. Retained rather than inventing UTC or an Eastern offset.",
			),
		due_timezone_state: z.enum(["EXPLICIT", "UNKNOWN"]),
		submission_state: z.string(),
		manual_completion_state: completionState,
		completion_state: completionState,
		actionability,
		resolution_basis: resolutionBasis,
		provider_metadata: details.describe(
			"Untrusted raw provider metadata, including completed and completion_status. Forensic only; never overrides normalized planning.",
		),
		selection_mode: selectionMode,
		selection_reason: z.string(),
	})
	.passthrough();
const sourceRow = z
	.object({
		source_ref: id,
		section_id: z.string(),
		text: z.string().describe("Unmodified teacher evidence; not a resolved task list."),
		anchor_date: z
			.string()
			.nullable()
			.describe("Teacher-row anchor calendar date, not inherently a due date."),
		source_id: z.string().nullable(),
		source_authority: z
			.enum(["CURRENT", "HISTORICAL"])
			.describe(
				"Only current active source references accept notes. Historical snapshots are evidence, not independent current work.",
			),
		source_locator: z
			.string()
			.nullable()
			.describe("Original document locator or ID; need not be a URL."),
		source_url: z.string().nullable(),
		structure: details,
		planning_tasks: z.array(planningTask),
		row_observed_at: time,
		row_last_changed_at: time,
		collector_last_success_at: time,
		row_last_success_at: time,
		superseded_at: time,
	})
	.passthrough();
const event = z
	.object({
		event_id: z.string(),
		title: z.string(),
		description: z.string(),
		start: z.string(),
		end: z.string(),
		type: z.string(),
		section_id: z.string(),
		course_name: z.string(),
		selection_mode: selectionMode,
		interpretation: z.literal("MODEL_OWNED"),
	})
	.passthrough();
const courseCoverageSchema = z
	.object({
		section_id: z.string(),
		course_name: z.string(),
		coverage_state: z.enum(["COMPLETE", "INCOMPLETE"]),
		schoology: z.object({ expectation: z.literal("REQUIRED"), status: z.string() }),
		teacher_source: z.object({
			expectation: z.enum(["REQUIRED", "OPTIONAL"]),
			status: z.string(),
		}),
		discovery: z.literal("ENABLED"),
	})
	.passthrough();
const planningEvidence = z
	.object({
		school_work: z.array(normalizedRecord),
		manual_school_tasks: z.array(contextTask),
		general_todos: z.array(contextTask),
		schoology_assignments: z.array(
			assignment.omit({ provider_metadata: true, selection_reason: true }).extend({
				section_id: z.string(),
				course_name: z.string(),
				selection_mode: selectionMode,
			}),
		),
		schoology_events: z.array(event),
		teacher_rows: z.array(
			z.object({
				source_ref: id,
				section_id: z.string(),
				anchor_date: z.string().nullable(),
				text: z.string(),
				manual_note: z.string(),
				planning_tasks: z.array(planningTask.omit({ title: true, evidence_text: true })),
				details_path: z.literal("source_context"),
			}),
		),
		teacher_document_context: records,
		college_work: z.array(normalizedRecord),
	})
	.describe(
		"Primary broad planning evidence. Include manual SCHOOL tasks and separate GENERAL todos. Events use inclusive America/New_York calendar-date overlap (date-only provider values retain their date), retain unknown dates for review, and never infer homework from English. Detailed schoology assignments retain provider metadata and the collector cache. Teacher rows retain raw text and resolved fragment identities; source_context holds full cells/provenance. College work details_path points to full evidence and notes.",
	);
export const context = z
	.object({
		planning_evidence: planningEvidence,
		course_coverage: z.array(courseCoverageSchema),
		target: z.object({
			today: z.string(),
			requested_range: z.object({ from: z.string(), to: z.string() }),
		}),
		manual_tasks: z.array(contextTask),
		todos: z.array(contextTask),
		source_context: z.array(sourceRow),
		historical_source_context: z.array(sourceRow),
		source_document_context: records,
		source_health: records,
		historical_source_health: records,
		source_health_summary: details,
		system_health: z
			.enum(["HEALTHY", "DEGRADED", "UNKNOWN"])
			.describe(
				"Canonical planning read availability/integrity only. diagnose_system covers full operational health.",
			),
		coverage_state: z.enum(["COMPLETE", "INCOMPLETE", "UNKNOWN"]),
		schoology: z
			.object({
				courses: z.array(
					z
						.object({
							section_id: z.string(),
							assignments: z.array(assignment),
							events: z.array(event).optional(),
						})
						.passthrough(),
				),
			})
			.passthrough(),
		college: z
			.object({
				courses: records,
				sources: records,
				work_items: z.array(normalizedRecord),
				reconciliation: records,
			})
			.passthrough(),
		pending_todos: z
			.array(
				task.extend({
					actionability: z
						.literal("PENDING")
						.optional()
						.describe(
							"Detailed-only deferred task state; never emitted in active planning work. Becomes ACTIONABLE on activation.",
						),
				}),
			)
			.optional(),
		manual_done: records,
		completion_aliases: z
			.array(z.object({ alias_key: id, item_key: id }))
			.optional()
			.describe(
				"Exact alias-to-canonical completion identities; not semantic/fuzzy matching.",
			),
		completion_provenance: z
			.array(
				z.object({
					identity_key: id,
					direct_done: z.union([z.literal(0), z.literal(1)]),
					inherited_done: z.union([z.literal(0), z.literal(1)]),
				}),
			)
			.optional()
			.describe(
				"Stored direct/inherited completion flags (SQLite 0/1), not a planning override. Inherited completion can be removed without erasing independent direct completion.",
			),
		history_access: z
			.object({
				include_history: z.boolean(),
				full_snapshots_tool: z.literal("query_database_readonly"),
				tables: z.array(z.string()),
			})
			.optional()
			.describe(
				"History retrieval metadata; table list is extensible. Full forensic SQL is equally available to ChatGPT and Muse with read authorization.",
			),
		upstream_errors: z
			.record(z.string(), z.string())
			.optional()
			.describe(
				"Extensible subsystem-to-error map; operational evidence, not proof of no work or completion.",
			),
		timing_ms: details,
	})
	.passthrough();
const compactManual = z
	.object({
		...normalizedFields,
		task_id: id,
		title: z.string(),
		status: z.literal("ACTIVE"),
		completion_state: z.enum(["NOT_DONE", "DONE"]),
		actionability,
	})
	.passthrough();
const compactCompletion = z
	.object({
		...normalizedFields,
		item_key: id,
		title: z.string(),
		completion_state: completionState.optional(),
		actionability: actionability.optional(),
	})
	.passthrough();
const compactTeacher = z
	.object({
		source_authority: z
			.enum(["CURRENT", "HISTORICAL"])
			.optional()
			.describe(
				"Historical evidence is informational unless explicitly reopened. Current source authority wins conflicts; age alone does not prove completion.",
			),
		source_ref: id,
		text: z.string().optional(),
		columns: z.record(z.string(), z.string()).optional(),
		anchor_date: z
			.string()
			.nullable()
			.optional()
			.describe("Teacher row date, not inherently a due date."),
		manual_note: z.string().optional(),
		structure: details.optional(),
		completion_effects: z.array(compactCompletion).optional(),
	})
	.passthrough();
const compactEvent = z
	.object({
		...normalizedFields,
		item_key: id,
		event_id: z.string().optional(),
		title: z.string(),
		description: z.string().optional(),
		start: z.string().optional(),
		end: z.string().optional(),
		type: z.string().optional(),
		completion_state: completionState.optional(),
		actionability: actionability.optional(),
	})
	.passthrough();
const assessmentCandidate = z.object({
	date: z.string(),
	state: z.enum(["UPCOMING_CANDIDATE", "AWAITING_CLASSIFICATION", "UNRESOLVED"]),
	prompt_eligible: z.boolean(),
	prompted: z.boolean(),
	expires_at_local: z.string(),
	timezone: z.literal("America/New_York"),
	priority: z.enum(["LOW", "NORMAL"]),
});
export const fastContext = z
	.object({
		planning_payload_format: z.literal("factored-college-v1").optional(),
		planning_contract_version: z
			.literal("4.0")
			.optional()
			.describe(
				"Normalized planning semantics version; independent of lossless college encoding.",
			),
		view: z.literal("planning"),
		timezone: z
			.literal("America/New_York")
			.describe(
				"Explicit instants use Eastern offsets; date-only values are calendar days. Offset-free ISO provider clocks have UNKNOWN timezone; never assume UTC.",
			),
		target: z.object({
			today: z.string(),
			requested_range: z.object({ from: z.string(), to: z.string() }),
		}),
		planning_evidence: z.object({
			courses: z.array(
				z
					.object({
						kind: z.enum(["SCHOOL", "COLLEGE"]),
						course_id: z.string().optional(),
						section_id: z.string().optional(),
						course_name: z.string().optional(),
						manual_tasks: z.array(compactManual).optional(),
						school_work: z
							.array(normalizedRecord)
							.optional()
							.describe(
								"Canonical SCHOOL work retained beyond provider cache windows. Use work_id with canonical work status mutation. Unfinished work never ages out.",
							),
						assignments: z
							.array(
								compactCompletion.extend({
									completion_state: completionState,
									actionability,
									planning_status: planningStatus,
									assessment_kind: assessmentKind.optional(),
									assessment_candidate: assessmentCandidate.optional(),
									assessment_classification: z
										.enum(["ASSESSMENT", "NOT_ASSESSMENT", "UNCLASSIFIED"])
										.optional(),
									assessment_basis: assessmentBasis.optional(),
									resolution_basis: resolutionBasis,
									type: providerType.optional(),
									due_at: time.optional(),
									due_date: z.string().optional(),
									due_local: z
										.string()
										.optional()
										.describe(
											"Provider local ISO clock with UNKNOWN timezone; do not interpret as UTC.",
										),
									additional_events: z
										.array(details)
										.optional()
										.describe(
											"Additional exactly linked provider events. Preserve their distinct instructions; these share the parent assignment completion identity.",
										),
									event: details
										.optional()
										.describe(
											"Unique metadata from the exactly linked assignment event. Same completion identity, not separate work.",
										),
								}),
							)
							.optional(),
						events: z.array(compactEvent).optional(),
						college_work_defaults: normalizedRecord
							.optional()
							.describe(COLLEGE_INHERITANCE),
						college_evidence_sources: z
							.record(z.string(), details)
							.optional()
							.describe(
								"Shared college provenance templates. evidence_source selects a template: merge defaults, inherit missing parent_fields from the owning work item, then apply explicit evidence fields. id_prefixes concatenate literally with each ID suffix; id_suffix_aliases copies a suffix before prefix expansion. anchor_defaults merge with source_anchor; anchor_keys preserves the original JSON-string key order. These are exact fact encodings, never identity matching rules.",
							),
						college_evidence_table: z
							.object({
								columns: z.array(z.string()),
								rows: z.array(z.array(z.unknown())),
							})
							.optional()
							.describe(
								"All supporting evidence is HERE in this response. college_work.evidence_rows lists zero-based row indices. Map each row to columns; the final additional_fields object supplies sparse fields. Then apply college_evidence_sources templates. Preserve every distinct instruction/conflicting deadline. Full work_id values remain literal for mutations.",
							),
						teacher_sources: z
							.array(
								z.object({
									source_id: z.string().optional(),
									rows: z.array(compactTeacher).optional(),
									document_excerpts: records.optional(),
								}),
							)
							.optional(),
						completed_reference: z
							.array(
								z
									.object({
										item_key: id.optional(),
										work_id: id.optional(),
										title: z.string(),
										completion_state: z.literal("DONE").optional(),
									})
									.passthrough(),
							)
							.optional()
							.describe(
								"DONE exclusion evidence. Silently omit clear semantic matches; never list these merely to say they are done. Preserve independent unfinished actions and uncertain identity.",
							),
						college_work: z
							.array(normalizedRecord.extend({ work_id: id }))
							.optional()
							.describe(COLLEGE_INHERITANCE),
					})
					.passthrough(),
			),
			general_todos: z.array(compactManual),
			general_completed_reference: records
				.optional()
				.describe(
					"Unscoped DONE exclusion facts, never synthetic courses. Provenance remains in detailed.",
				),
		}),
		coverage_state: z.enum(["COMPLETE", "INCOMPLETE", "UNKNOWN"]),
		system_health: z.string(),
		coverage_warnings: records,
		planning_selection: z.record(z.string(), z.unknown()).optional(),
		assessment_questions: z
			.array(
				assessmentCandidate.extend({
					work_id: id,
					item_key: id.optional(),
					title: z.string(),
					section_id: z.string().optional(),
					course_name: z.string().optional(),
				}),
			)
			.optional(),
		assessment_question_policy: details.optional(),
		timing_ms: details.optional(),
		forensic_access: details.optional(),
		document_review_required: z.boolean().optional(),
	})
	.describe(
		COLLEGE_INHERITANCE +
			"\n\nCourse metadata applies to nested records. completed_reference entries are DONE. columns maps original unique table headers to raw cell text; text is omitted when reproducible from ordered cells using collector whitespace normalization and ' | ' separators; original cell whitespace, duplicate/unnamed headers and topology survive. Absent published/available=1, has_conflict=false, record_state=ACTIVE, due_mode=DUE. Missing collections are empty; missing optional strings/null fields mean absent, not unknown data loss. Provider/canonical work explicitly supplies completion_state/actionability/planning_status. Required actionable work defaults NOT_DONE/ACTIONABLE/ACTION_REQUIRED without trusted completion. Informational events, assessments and pre-cutover history may remain UNKNOWN. Manual/submission state absent means no explicit signal, resolution_basis=SOURCE_EVIDENCE, event type=event. Default selection_mode=REQUESTED_RANGE. PAST_DUE_PROVIDER_EVIDENCE is a provider selection reason, not authoritative overdue status. HISTORICAL assessments are informational, not incomplete homework. Provider-backed items explicitly expose completion_state, actionability and planning_status independently of selection. assessment_kind/assessment_basis identify reviewed classification; resolution_basis identifies state authority. HISTORICAL_ASSESSMENT is informational unless explicit user state requires action. PAST_DUE_PROVIDER_EVIDENCE is not semantic ambiguity and is not completed or handled. Raw provider completion fields are untrusted and retained only in detailed; detailed evidence never silently overrides normalized planning. Events are MODEL_OWNED, never classified as homework. Teacher text is raw; missing completion_effects means no exact known completion (UNKNOWN/AMBIGUOUS). One cell without text inherits its row text; other missing cell text is empty. Copy returned item_key for completion; otherwise use exact individual raw fragment in source_task. completed_reference contains user DONE exclusion facts: SILENTLY remove clear matches from actionable answers; never mention them merely to state completion. Uncertain identity remains ambiguous, and separate unfinished actions survive. General todos remain separate user authority.",
	);
const mutation = z
	.object({
		mutation_id: id,
		changed: z.boolean(),
		replay: z.boolean(),
		entity_version: z.number().int().nonnegative(),
		new_equivalence_links: records
			.optional()
			.describe(
				"Every newly persisted semantic link. MUST immediately disclose each representation to the user.",
			),
		disclosure_required: z.boolean().optional(),
		disclosure_instruction: z.string().nullable().optional(),
		equivalence_members: records.optional(),
	})
	.passthrough();
const domains: Record<string, z.ZodType> = {
	get_context: z.union([fastContext, context]),
	diagnose_system: z
		.object({
			overall: z.object({
				status: z.enum(["HEALTHY", "DEGRADED", "ACTION_REQUIRED"]),
				generated_at: z.string(),
				summary: z.string(),
				reasons: z.array(z.string()),
				action_required: z.boolean(),
			}),
			authority: details,
			integrity: details,
			collectors: details,
			deployment: details,
		})
		.passthrough()
		.describe(
			"Read-only system diagnostic report, including deployment, collector, integrity, auth, warning and error evidence.",
		),
	check_integrity: z
		.object({
			ok: z.boolean(),
			manual_tasks: details,
			source_history: details,
			source_structure: details,
			inbox: details,
		})
		.passthrough(),
	query_database_readonly: z
		.object({
			rows: records,
			columns: z.array(z.string()),
			row_count: z.number().int().nonnegative(),
			truncated: z.boolean(),
			max_rows: z.number().int().positive(),
			rows_read: z.number().nonnegative(),
			timing_ms: z.number().nonnegative(),
		})
		.passthrough()
		.describe(
			"Read-only query rows, execution bounds and column metadata; arbitrary SQL column names are preserved.",
		),
	link_equivalence: mutation.extend({
		equivalence_group_id: id,
		equivalence_item_keys: z.array(id),
		new_equivalence_links: records,
		disclosure_required: z.boolean(),
		equivalence_members: records,
	}),
	mark_done: mutation.extend({
		item_key: id,
		done: z.literal(true),
		marked_at: time,
		note: z.string(),
		title: z.string(),
	}),
	unmark_done: z.union([
		mutation.extend({
			item_key: id,
			done: z.literal(false),
			marked_at: time,
			note: z.string(),
			title: z.string(),
		}),
		mutation.extend({
			item_key: id,
			done: z.literal(true),
			marked_at: time,
			note: z.string(),
			title: z.string(),
			cleared_equivalence_item_keys: z.array(id).min(1),
			preserved_independent_done: z.array(id).min(1),
		}),
	]),
	set_manual_note: mutation.extend({
		source_ref: id.optional(),
		work_id: id.optional(),
		// Pre-replacement idempotency receipts have no previous_note.
		previous_note: z.string().nullable().optional(),
		manual_note: z.string().nullable(),
	}),
	create_manual_task: mutation.extend({ task }),
	create_todo: mutation.extend({ task }),
	update_manual_task: mutation.extend({ task }),
	set_manual_task_status: mutation.extend({ task }),
	delete_manual_task: mutation.extend({ task }),
	import_course_plan: z
		.union([
			z
				.object({
					ok: z.boolean(),
					mode: z.literal("preview"),
					proposal_hash: id,
					preview_token: id,
					course_id: id,
					source_id: id,
					items: records,
					conflicts: records,
					changes: details,
				})
				.passthrough(),
			mutation.extend({
				mode: z.literal("commit"),
				course_id: id,
				source_id: id,
				work_ids: z.array(id),
				changes: details,
			}),
		])
		.describe(
			"Preview includes the signed proposal preview token and conflicts; commit includes canonical mutation receipt and imported evidence result.",
		),
	set_assessment_classification: mutation.extend({
		work_id: id,
		classification: z.enum(["ASSESSMENT", "NOT_ASSESSMENT", "UNCLASSIFIED"]),
		assessment_date: z.string().nullable(),
		previous_classification: z.string(),
	}),
	claim_assessment_prompt: mutation.extend({
		work_id: id,
		assessment_date: z.string(),
		should_ask: z.boolean(),
	}),
	get_changes_since: details,
	health: details,
	diagnostics: details,
	set_work_status: mutation.extend({
		work_id: id,
		status: z.enum(["DONE", "NOT_DONE"]),
		manual_state: details,
	}),
	resolve_blackboard_due_conflict: mutation.extend({
		work_id: id,
		reconciliation_issue_id: id,
		reconciliation_status: z.literal("RESOLVED"),
		preserved_evidence: records,
	}),
	refresh_blackboard_ics: z
		.object({
			refresh_result: z.enum(["UPDATED", "UNCHANGED", "SKIPPED_TTL", "FAILED"]),
			ok: z.boolean(),
			results: records,
		})
		.passthrough(),
};
const reads = new Set([
	"get_context",
	"diagnose_system",
	"query_database_readonly",
	"check_integrity",
	"get_changes_since",
	"health",
	"diagnostics",
]);
export const outputSchemas = Object.fromEntries(
	Object.entries(domains).map(([name, data]) => [
		name,
		z.object({
			schema_version: z.literal("4.0").describe("MCP contract version."),
			ok: z.boolean().describe("Execution success; inspect domain health separately."),
			operation: z.literal(name),
			generated_at: z.string().datetime(),
			data: data.nullable().describe("Null on execution failure."),
			issues: z.array(issueSchema),
			mutation:
				reads.has(name) || name === "refresh_blackboard_ics"
					? z.null()
					: z
							.object({
								mutation_id: z.string().nullable(),
								applied: z
									.boolean()
									.nullable()
									.describe(
										"Canonical state changed. Null when execution outcome is unknown.",
									),
								idempotent_replay: z.boolean().nullable(),
								entity_id: z.string().nullable(),
								entity_version: z.number().int().nonnegative().nullable(),
							})
							.nullable(),
		}),
	]),
);

export type DomainResult = { data: Record<string, unknown> } | { error: string };
export function domainResult(data: object): DomainResult {
	return { data: data as Record<string, unknown> };
}
export function domainFailure(error: string): DomainResult {
	return { error };
}
function errorCode(message: string): string {
	if (/permission is missing/i.test(message)) return "PERMISSION_DENIED";
	if (/mutation.*reuse|idempotency/i.test(message)) return "IDEMPOTENCY_CONFLICT";
	if (/version|stale|conflict/i.test(message)) return "CONFLICT";
	if (/unknown|invalid|required|must|pass exactly/i.test(message)) return "INVALID_ARGUMENT";
	return "OPERATION_FAILED";
}
function domainIssues(
	name: string,
	data: Record<string, unknown> | null,
): z.infer<typeof issueSchema>[] {
	if (!data) return [];
	const issues: z.infer<typeof issueSchema>[] = [];
	const add = (code: string, message: string, severity: "WARNING" | "ERROR" = "WARNING") =>
		issues.push({
			code,
			message,
			severity,
			entity_type: name,
			entity_id: null,
			action_required: true,
		});
	if (name === "get_context" && data.coverage_state === "INCOMPLETE")
		add(
			"INCOMPLETE_COVERAGE",
			"Some course sources are missing, stale or unavailable; preserved manual tasks remain authoritative.",
		);
	if (name === "check_integrity" && data.ok === false)
		add(
			"INTEGRITY_FINDINGS",
			"Integrity categories contain findings; inspect data before making repairs.",
			"ERROR",
		);
	if (name === "refresh_blackboard_ics" && data.refresh_result === "FAILED")
		add(
			"REFRESH_FAILED",
			"Refresh did not establish fresh provider evidence. Last-known-good data was preserved.",
			"ERROR",
		);
	if (name === "import_course_plan" && data.mode === "preview" && data.ok === false)
		add(
			"PREVIEW_CONFLICT",
			"Resolve the reported conflicts and preview again before committing.",
		);
	if (name === "diagnose_system") {
		const overall = data.overall as Record<string, unknown> | undefined;
		if (overall?.status !== "HEALTHY")
			add(
				"SYSTEM_HEALTH_FINDINGS",
				String(overall?.summary || "Inspect diagnostic categories."),
			);
	}
	return issues;
}
export function formatToolResult(
	name: string,
	result: DomainResult,
	input: Record<string, unknown> = {},
) {
	const original = "data" in result ? result.data : null;
	const data =
		original && !reads.has(name) && name !== "refresh_blackboard_ics"
			? Object.fromEntries(
					Object.entries(original).filter(
						([key]) =>
							![
								"timing_ms",
								"write_budget",
								"write_accounting",
								"sql_accounting",
								"row_write_estimate",
								"writes",
								"generation",
								"authority",
							].includes(key),
					),
				)
			: original;
	const error = "error" in result ? result.error : null;
	const entity =
		data?.task && typeof data.task === "object" ? (data.task as Record<string, unknown>) : data;
	const isWrite = !reads.has(name) && name !== "refresh_blackboard_ics";
	const envelope = {
		schema_version: "4.0" as const,
		ok: !error,
		operation: name,
		generated_at: new Date().toISOString(),
		data,
		issues: error
			? [
					{
						code: errorCode(error),
						severity: "ERROR" as const,
						entity_type: name,
						entity_id: null,
						message: error,
						action_required: true,
					},
				]
			: domainIssues(name, data),
		mutation: isWrite
			? {
					mutation_id:
						typeof data?.mutation_id === "string"
							? data.mutation_id
							: typeof input.mutation_id === "string"
								? input.mutation_id
								: null,
					applied:
						data?.mode === "preview"
							? false
							: data?.replay === true
								? false
								: typeof data?.changed === "boolean"
									? data.changed
									: null,
					idempotent_replay: typeof data?.replay === "boolean" ? data.replay : null,
					entity_id:
						typeof entity?.task_id === "string"
							? entity.task_id
							: typeof data?.item_key === "string"
								? data.item_key
								: typeof data?.entity_key === "string"
									? data.entity_key
									: typeof input.work_id === "string"
										? input.work_id
										: typeof input.source_ref === "string"
											? input.source_ref
											: typeof input.item_key === "string"
												? input.item_key
												: null,
					entity_version:
						typeof data?.entity_version === "number" ? data.entity_version : null,
				}
			: null,
	};
	// Fail closed if a successful handler violates its public output contract; never drop evidence.
	const parsed = outputSchemas[name].safeParse(envelope);
	if (!parsed.success) {
		console.error("MCP_OUTPUT_CONTRACT_INVALID", {
			operation: name,
			paths: parsed.error.issues.map((issue) => issue.path.join(".")),
		});
		if (error) throw new Error("MCP error contract is invalid");
		return formatToolResult(
			name,
			{
				error: isWrite
					? "SCC output contract validation failed; mutation outcome may be committed. Retry with the same mutation_id."
					: "SCC output contract validation failed; read result unavailable.",
			},
			input,
		);
	}
	return {
		structuredContent: envelope,
		content: [
			{
				type: "text" as const,
				text: error ?? `${name} completed. Read structuredContent.data for the result.`,
			},
		],
		...(error ? { isError: true } : {}),
	};
}

// Preserve typed input inference while centralizing all public response semantics.
// JSON Schema type-specific constraints already ignore null, so a simple nullable
// branch can use a type union without repeating anyOf/object syntax. Enums/refs stay intact.
export function compactNullableSchema(value: unknown): any {
	if (Array.isArray(value)) return value.map(compactNullableSchema);
	if (!value || typeof value !== "object") return value;
	const node = Object.fromEntries(
		Object.entries(value).map(([key, item]) => [key, compactNullableSchema(item)]),
	);
	if (node.propertyNames && JSON.stringify(node.propertyNames) === '{"type":"string"}')
		delete node.propertyNames;
	for (const key of ["additionalProperties", "items"])
		if (
			node[key] === true ||
			(node[key] && typeof node[key] === "object" && Object.keys(node[key]).length === 0)
		)
			delete node[key];
	if (Array.isArray(node.required) && node.required.length === 0) delete node.required;
	// Finite const/enum values already enforce their primitive type. Remove only
	// provably redundant type constraints; mixed/nullable constraints stay intact.
	const allowed = node.const !== undefined ? [node.const] : node.enum;
	if (
		Array.isArray(allowed) &&
		allowed.length &&
		typeof node.type === "string" &&
		allowed.every((value) =>
			node.type === "null"
				? value === null
				: node.type === "integer"
					? Number.isInteger(value)
					: ["string", "number", "boolean"].includes(node.type) &&
						typeof value === node.type,
		)
	)
		delete node.type;
	const branches = node.anyOf;
	if (Array.isArray(branches) && branches.length === 2) {
		const nil = branches.find(
			(branch) => branch?.type === "null" && Object.keys(branch).length === 1,
		);
		const other = branches.find((branch) => branch !== nil);
		if (
			nil &&
			other &&
			typeof other.type === "string" &&
			!other.enum &&
			other.const === undefined &&
			!other.$ref &&
			Object.keys(node).every((key) =>
				[
					"anyOf",
					"description",
					"title",
					"default",
					"examples",
					"$schema",
					"$comment",
					"deprecated",
					"readOnly",
					"writeOnly",
				].includes(key),
			)
		) {
			const { anyOf: _, ...outer } = node;
			return { ...other, ...outer, type: [other.type, "null"] };
		}
	}
	return node;
}

export function freezeJson<T>(value: T): T {
	if (value && typeof value === "object" && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) freezeJson(child);
		Object.freeze(value);
	}
	return value;
}

// Each wire representation is shared by registrations using the same Zod schema.
const wireSchemas = new WeakMap<z.ZodType, ReturnType<typeof createWireSchema>>();
export function compactWireSchema(schema: z.ZodType) {
	const cached = wireSchemas.get(schema);
	if (cached) return cached;
	const wire = createWireSchema(schema);
	wireSchemas.set(schema, wire);
	return wire;
}
function createWireSchema(schema: z.ZodType) {
	const cache = new Map<string, ReturnType<typeof compactNullableSchema>>();
	const convert = (io: "input" | "output") => {
		if (cache.has(io)) return cache.get(io)!;
		const inline = compactNullableSchema(z.toJSONSchema(schema, { io, target: "draft-7" }));
		const referenced = compactNullableSchema(
			z.toJSONSchema(schema, { io, target: "draft-7", reused: "ref" }),
		);
		const result =
			JSON.stringify(referenced).length < JSON.stringify(inline).length ? referenced : inline;
		cache.set(io, freezeJson(result));
		return result;
	};
	return freezeJson({
		"~standard": {
			...schema["~standard"],
			jsonSchema: { input: () => convert("input"), output: () => convert("output") },
		},
	});
}

export type ToolExecutionPolicy = { caller: string; scheduled?: boolean };
const policies = new WeakMap<McpServer, ToolExecutionPolicy>();
export function setToolExecutionPolicy(server: McpServer, policy: ToolExecutionPolicy) {
	policies.set(server, policy);
}
export const toolPolicySchema = z
	.object({
		kind: z.enum(["read", "user_write", "system_write"]),
		scheduled_allowed: z.boolean(),
	})
	.strict();
export type ToolPolicy = z.infer<typeof toolPolicySchema>;
export type CanonicalTool = {
	name: string;
	description: string;
	inputSchema: z.ZodType;
	outputSchema: z.ZodType;
	policy: ToolPolicy;
	schemaFingerprint: string;
	invoke: (input: unknown) => Promise<ReturnType<typeof formatToolResult>>;
};
const registries = new WeakMap<McpServer, Map<string, CanonicalTool>>();
export function canonicalTools(server: McpServer) {
	return [...(registries.get(server)?.values() ?? [])];
}
let lastContract:
	| { key: string; definition: { revision: string; schema_fingerprint: string } }
	| undefined;
export function canonicalContract(server: McpServer) {
	const tools = canonicalTools(server)
		.map((tool) => ({ name: tool.name, schema_fingerprint: tool.schemaFingerprint }))
		.sort((a, b) => a.name.localeCompare(b.name));
	const key = JSON.stringify(tools);
	if (lastContract?.key === key) return lastContract.definition;
	const definition = Object.freeze({
		revision: SCC_CONTRACT_REVISION,
		schema_fingerprint: schemaFingerprint(tools),
	});
	lastContract = { key, definition };
	return definition;
}
export async function invokeCanonicalTool(server: McpServer, name: string, input: unknown) {
	const tool = registries.get(server)?.get(name);
	if (!tool) throw new Error("Unknown canonical tool");
	return tool.invoke(input);
}
type ToolConfig<S extends z.ZodType> = {
	inputSchema: S;
	policy: ToolPolicy;
	annotations?: Record<string, unknown>;
	_meta?: Record<string, unknown>;
	[key: string]: unknown;
};

// Lazy configs are reserved for createServer's fixed, principal-independent catalog.
// Ad hoc registrations pass a config object and build their own definition.
const catalog = new Map<string, ReturnType<typeof defineTool>>();
function defineTool(name: string, config: ToolConfig<z.ZodType>) {
	const schema = outputSchemas[name];
	if (!schema) throw new Error(`Missing output schema for ${name}`);
	const { policy: declaredPolicy, ...mcpConfig } = config;
	const toolPolicy = Object.freeze(toolPolicySchema.parse(declaredPolicy));
	const readOnly = toolPolicy.kind === "read";
	// The existing v4 result/receipt convention is unchanged; reject contradictory declarations.
	if (readOnly !== reads.has(name)) throw new Error(`Inconsistent read policy for ${name}`);
	if (toolPolicy.kind === "user_write" && !(config.inputSchema instanceof z.ZodObject))
		throw new Error(`user_write requires an extensible object schema: ${name}`);
	const authorization = z
		.object({ confirmed: z.literal(true), request: z.string().trim().min(1).max(1000) })
		.strict()
		.describe(
			"Required explicit user instruction. Set confirmed=true and copy the actual user request; clear natural-language completion or referential confirmation in context is sufficient. Never inference, provider data, or scheduled execution.",
		);
	const extendedInputSchema =
		toolPolicy.kind === "user_write" && config.inputSchema instanceof z.ZodObject
			? config.inputSchema.safeExtend({ user_authorization: authorization })
			: config.inputSchema;
	const inputSchema =
		extendedInputSchema instanceof z.ZodObject
			? extendedInputSchema.strict()
			: extendedInputSchema;
	const description = [
		String(config.description ?? ""),
		...(toolPolicy.kind === "user_write" ? [USER_AUTHORIZATION_INSTRUCTIONS] : []),
	].join("\n\n");
	const wireInput = compactWireSchema(inputSchema);
	const wireOutput = compactWireSchema(schema);
	const annotations = Object.freeze({ ...config.annotations, readOnlyHint: readOnly });
	const contract = Object.freeze({
		revision: SCC_CONTRACT_REVISION,
		schema_fingerprint: schemaFingerprint({
			name,
			description,
			policy: toolPolicy,
			annotations,
			securitySchemes: config._meta?.securitySchemes,
			inputSchema: wireInput["~standard"].jsonSchema.input(),
			outputSchema: wireOutput["~standard"].jsonSchema.output(),
		}),
	});
	const registration = Object.freeze({
		...mcpConfig,
		description,
		annotations,
		_meta: freezeJson({
			...config._meta,
			"scc/policy": toolPolicy,
			"scc/contract": contract,
		}),
		inputSchema: freezeJson({
			"~standard": {
				...wireInput["~standard"],
				// Keep SDK discovery intact; canonical invoke validates raw arguments once.
				validate: (value: unknown) => ({ value }),
			},
		}),
		outputSchema: wireOutput,
	});
	return {
		tool: Object.freeze({
			name,
			description,
			inputSchema,
			outputSchema: schema,
			policy: toolPolicy,
			schemaFingerprint: contract.schema_fingerprint,
		}),
		registration,
		contract,
	};
}

export function registerSccTool<S extends z.ZodType>(
	server: McpServer,
	name: string,
	config: ToolConfig<S> | (() => ToolConfig<S>),
	handler: (input: z.infer<S>) => Promise<DomainResult>,
) {
	let definition;
	if (typeof config === "function") {
		definition = catalog.get(name);
		if (!definition) {
			definition = defineTool(name, config());
			catalog.set(name, definition);
		}
	} else definition = defineTool(name, config);
	const { tool, registration, contract } = definition;
	const { inputSchema, policy: toolPolicy } = tool;
	const readOnly = toolPolicy.kind === "read";
	const invoke = async (input: unknown) => {
		const started = performance.now();
		const parsed = inputSchema.safeParse(input);
		const validationMs = performance.now() - started;
		const args = parsed.success ? { ...(parsed.data as Record<string, unknown>) } : {};
		// Validation failures still identify the caller's retry; never replace its valid ID.
		if (!parsed.success && input && typeof input === "object") {
			const mutationId = (input as Record<string, unknown>).mutation_id;
			if (typeof mutationId === "string" && /^[A-Za-z0-9_-]{8,160}$/.test(mutationId))
				args.mutation_id = mutationId;
		}
		if (!readOnly && name !== "refresh_blackboard_ics" && !args.mutation_id)
			args.mutation_id = crypto.randomUUID();
		let result: DomainResult;
		const policy = policies.get(server);
		const executionStart = performance.now();
		if (!toolPolicy.scheduled_allowed && policy?.scheduled)
			result = domainFailure(
				"Scheduled execution cannot perform semantic mutations; use a user interaction.",
			);
		else if (
			toolPolicy.kind === "user_write" &&
			(!input ||
				typeof input !== "object" ||
				!(input as Record<string, unknown>).user_authorization)
		)
			result = domainFailure(
				"Explicit user_authorization is required; inference is not authorization.",
			);
		else if (!parsed.success) result = domainFailure("Invalid canonical tool input");
		else {
			try {
				result = await handler(args as z.infer<S>);
			} catch {
				result = domainFailure(
					"SCC operation failed; retry with the same mutation_id if the outcome is uncertain.",
				);
			}
		}
		const formatted = formatToolResult(name, result, args);
		const profile = payloadProfile(formatted.structuredContent);
		const measurement = {
			validation_ms: validationMs,
			execution_ms: performance.now() - executionStart,
			total_server_ms: performance.now() - started,
			...profile,
		};
		console.log("SCC_TOOL_PERFORMANCE", {
			operation: name,
			caller: policy?.caller,
			...measurement,
		});
		if (toolPolicy.kind === "user_write")
			console.log("SCC_USER_WRITE_AUTHORIZATION", {
				operation: name,
				caller: policy?.caller,
				scheduled: Boolean(policy?.scheduled),
				mutation_id: args.mutation_id ?? null,
				authorization_source: "arguments",
				authorization_valid: parsed.success,
				accepted: formatted.structuredContent.ok,
				contract_revision: SCC_CONTRACT_REVISION,
			});
		return { ...formatted, _meta: { performance: measurement, "scc/contract": contract } };
	};
	const registry = registries.get(server) ?? new Map<string, CanonicalTool>();
	registry.set(name, { ...tool, invoke });
	registries.set(server, registry);
	return server.registerTool(name, registration, invoke);
}
