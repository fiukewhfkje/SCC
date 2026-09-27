import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { buildSystemDiagnostic } from "../src/diagnostics.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

const T0 = "2026-08-29T05:00:00.000Z";
const T1 = "2026-08-29T05:01:00.000Z";
const T2 = "2026-08-29T05:02:00.000Z";
const ITEM = "phase6:benchmark:manual-done";
const COURSE = "college:phase6:au26";
const ICS = "src:phase6:blackboard";
const PDF = "src:phase6:pdf";
const WORK = "work:phase6:conflict";

function lmsHash(value: string): string {
	let hash = 2_166_136_261;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = (hash * 16_777_619) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

function seedCollege(repository: SccRepository): void {
	repository.insertCourse({
		course_id: COURSE,
		institution: "COLLEGE",
		course_code: "TEST 1000",
		course_name: "Phase 6 fixture",
		term: "AU26",
		lms: "BLACKBOARD",
		timezone: "America/New_York",
		active: true,
		created_at: T0,
		updated_at: T0,
	});
	for (const [sourceId, sourceType] of [
		[ICS, "BLACKBOARD_ICS"],
		[PDF, "COURSE_PLAN_PDF"],
	] as const)
		repository.insertSource({
			source_id: sourceId,
			course_id: COURSE,
			source_type: sourceType,
			source_title: sourceType,
			owner: "COLLEGE",
			origin: "FIXTURE",
			refresh_mode: "MANUAL",
			active: true,
			created_at: T0,
			updated_at: T0,
		});
	repository.insertWorkItem({
		work_id: WORK,
		course_id: COURSE,
		title: "Audited assignment",
		work_type: "ASSIGNMENT",
		requirement: "REQUIRED",
		due_mode: "DUE",
		due_at: "2026-09-03T03:59:00.000Z",
		canonical_status: "ACTIVE",
		primary_source_id: PDF,
		created_at: T0,
		updated_at: T0,
	});
}

async function withRepository<T>(
	name: string,
	callback: (repository: SccRepository, state: DurableObjectState) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(name);
	await stub.fetch("https://scc-sqlite.test/not-exposed");
	return runInDurableObject(stub, (instance: SccDurableObject, state) =>
		callback(instance.repository, state),
	);
}

function request(
	mutationId: string,
	operation: "mark_done" | "unmark_done" = "mark_done",
	expectedVersion?: number,
) {
	return {
		mutation_id: mutationId,
		operation,
		updated_by: "phase6-test",
		input: {
			item_key: ITEM,
			note: "bounded fixture",
			course_name: "Fixture course",
			title: "Fixture item",
			...(expectedVersion === undefined ? {} : { expected_version: expectedVersion }),
		},
	} as const;
}

describe("Phase 6 SQLite-first manual writes", () => {
	it("commits canonical state, receipt, version, generation, and outbox atomically", async () => {
		await withRepository("phase6-atomic", (repository) => {
			const result = repository.mutateManual(request("mutation_atomic_0001"), () => T0);
			expect(result).toMatchObject({
				authority: "SQLITE",
				changed: true,
				generation: 1,
				entity_version: 1,
				replay: false,
				writes: { application_rows: 2, metadata_rows: 5, estimated_rows: 7 },
			});
			expect(repository.getById("legacy_manual_done", "item_key", ITEM)?.done).toBe(1);
			expect(repository.count("mutation_receipts")).toBe(1);
			expect(repository.count("manual_entity_versions")).toBe(1);
			expect(repository.count("google_mirror_outbox")).toBe(1);
			expect(repository.phase6Status()).toMatchObject({
				authority_generation: 1,
				google_generation: 0,
				pending_outbox: 1,
			});
		});
	});

	it("keeps diagnose_system healthy after two valid ManualDone writes and one ManualState write", async () => {
		const snapshot = await withRepository("phase6-diagnostic-mutable-counts", (repository) => {
			for (let index = 0; index < 16; index += 1)
				repository.setLegacyManualDone({
					item_key: `migration-certified:${index}`,
					done: true,
					marked_at: T0,
					updated_at: T0,
				});
			repository.insertCourse({
				course_id: COURSE,
				institution: "COLLEGE",
				course_code: "TEST 1000",
				course_name: "Diagnostic fixture",
				term: "AU26",
				lms: "BLACKBOARD",
				timezone: "America/New_York",
				active: true,
				created_at: T0,
				updated_at: T0,
			});
			repository.insertWorkItem({
				work_id: WORK,
				course_id: COURSE,
				title: "Diagnostic status fixture",
				work_type: "ASSIGNMENT",
				requirement: "REQUIRED",
				due_mode: "DUE",
				due_at: "2026-09-03T03:59:00.000Z",
				canonical_status: "ACTIVE",
				primary_source_id: null,
				created_at: T0,
				updated_at: T0,
			});
			for (const [generation, itemKey, mutationId, now] of [
				[1, "valid-completion:one", "diagnostic_manual_done_one", T1],
				[2, "valid-completion:two", "diagnostic_manual_done_two", T2],
			] as const) {
				repository.mutateManual(
					{
						mutation_id: mutationId,
						operation: "mark_done",
						updated_by: "diagnostic-test",
						input: { item_key: itemKey, title: "Valid completion" },
					},
					() => now,
				);
				repository.ackGoogleOutbox(
					generation,
					generation,
					`legacy_manual_done:${itemKey}`,
					now,
				);
			}
			repository.mutateManual(
				{
					mutation_id: "diagnostic_manual_state_one",
					operation: "set_work_status",
					updated_by: "diagnostic-test",
					input: { work_id: WORK, status: "DONE" },
				},
				() => T2,
			);
			repository.ackGoogleOutbox(3, 3, `manual_state:${WORK}`, T2);

			const diagnostic = repository.diagnosticSnapshot(
				{
					profile: "PAID_MIGRATION",
					period: "2026-08",
					used_rows: 100,
					warning_limit: 5_000_000,
					degraded_limit: 10_000_000,
					hard_limit: 20_000_000,
					mode: "NORMAL",
					initialized_at: T0,
					updated_at: T2,
					last_recovery_at: null,
					last_recovery_reason: "",
					last_recovery_actor: "",
					state_valid: true,
				},
				null,
				new Date(T2),
			);
			diagnostic.invariants = { ok: true, items: [] };
			return diagnostic;
		});

		const report = buildSystemDiagnostic({
			now: new Date(T2),
			sqlite: snapshot,
			sqlite_round_trip_ms: 1,
			auth: null,
			runtime: {
				worker_version: "2.0.0",
				build_commit: "test",
				cron: "*/10 * * * *",
				placement: "gcp:us-east4",
				write_budget_profile: "PAID_MIGRATION",
				cold_recovery_enabled: false,
				recovery_endpoint_configured: true,
				school_bridge_configured: true,
				school_bridge_authenticated_relay_configured: true,
				apps_script_configured: true,
				blackboard_configured: true,
				schoology_configured: true,
				home_google_client_configured: true,
				home_google_encryption_configured: true,
			},
		});
		expect(report).toMatchObject({
			overall: { status: "HEALTHY" },
			authority: { counts: { manual_state: 1, legacy_manual_done: 18 } },
			integrity: {
				ok: true,
				migration_baselines: {
					legacy_manual_done: { minimum: 16, actual: 18, satisfied: true },
				},
			},
		});
	});

	it("rolls back every canonical and durability write after an injected transaction failure", async () => {
		await withRepository("phase6-rollback", (repository) => {
			expect(() =>
				repository.mutateManual(request("mutation_rollback_01"), () => T0, {
					failAfterCanonicalWrite: true,
				}),
			).toThrow("INJECTED_FAILURE_AFTER_CANONICAL_WRITE");
			expect(repository.getById("legacy_manual_done", "item_key", ITEM)).toBeNull();
			expect(repository.count("mutation_receipts")).toBe(0);
			expect(repository.count("manual_entity_versions")).toBe(0);
			expect(repository.count("google_mirror_outbox")).toBe(0);
			expect(repository.phase6Status().authority_generation).toBe(0);
		});
	});

	it("replays exact duplicates without churn and rejects an idempotency-key conflict", async () => {
		await withRepository("phase6-idempotency", (repository) => {
			const first = repository.mutateManual(request("mutation_replay_0001"), () => T0);
			const replay = repository.mutateManual(request("mutation_replay_0001"), () => T1);
			expect(replay).toMatchObject({
				mutation_id: first.mutation_id,
				generation: 1,
				entity_version: 1,
				replay: true,
				writes: { application_rows: 0, metadata_rows: 0, estimated_rows: 0 },
			});
			expect(repository.count("mutation_receipts")).toBe(1);
			expect(repository.count("google_mirror_outbox")).toBe(1);
			expect(() =>
				repository.mutateManual(request("mutation_replay_0001", "unmark_done"), () => T2),
			).toThrow("IDEMPOTENCY_CONFLICT");
		});
	});

	it("does not schedule a second alarm for an exact Durable Object replay", async () => {
		const stub = env.SCC_SQLITE.getByName("phase6-replay-alarm");
		const init = {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(request("mutation_replay_alarm")),
		};
		const first = await stub
			.fetch("https://scc-sqlite.test/phase6/mutate", init)
			.then((response) => response.json<Record<string, any>>());
		const replay = await stub
			.fetch("https://scc-sqlite.test/phase6/mutate", init)
			.then((response) => response.json<Record<string, any>>());
		expect(first.delivery_scheduling).toEqual({ alarm_rows: 1 });
		expect(replay.result).toMatchObject({ replay: true, writes: { estimated_rows: 0 } });
		expect(replay.delivery_scheduling).toEqual({ alarm_rows: 0 });
	});

	it("records a no-op receipt without state, version, generation, or downstream churn", async () => {
		await withRepository("phase6-noop", (repository) => {
			repository.mutateManual(request("mutation_noop_base"), () => T0);
			repository.ackGoogleOutbox(1, 1, `legacy_manual_done:${ITEM}`, T1);
			const noOp = repository.mutateManual(request("mutation_noop_next"), () => T2);
			expect(noOp).toMatchObject({
				changed: false,
				generation: 1,
				entity_version: 1,
				writes: { application_rows: 0, metadata_rows: 1, estimated_rows: 1 },
			});
			expect(repository.count("mutation_receipts")).toBe(2);
			expect(repository.count("manual_entity_versions")).toBe(1);
			expect(repository.count("google_mirror_outbox")).toBe(0);
		});
	});

	it("allows exact timestamp restoration only for the dedicated benchmark record", async () => {
		await withRepository("phase6-exact-restore", (repository) => {
			const benchmarkItem = "benchmark:scc-lite-targeted-write";
			repository.setLegacyManualDone({
				item_key: benchmarkItem,
				done: false,
				marked_at: T0,
				updated_at: T0,
			});
			repository.mutateManual(
				{
					mutation_id: "mutation_restore_mark",
					operation: "mark_done",
					updated_by: "test",
					input: { item_key: benchmarkItem },
				},
				() => T1,
			);
			repository.mutateManual(
				{
					mutation_id: "mutation_restore_clear",
					operation: "unmark_done",
					updated_by: "test",
					input: { item_key: benchmarkItem, expected_version: 1, restore_marked_at: T0 },
				},
				() => T2,
			);
			expect(
				repository.getById("legacy_manual_done", "item_key", benchmarkItem),
			).toMatchObject({ done: 0, marked_at: T0 });
			expect(() =>
				repository.mutateManual(
					{
						mutation_id: "mutation_restore_forbidden",
						operation: "unmark_done",
						updated_by: "test",
						input: { item_key: "ordinary:item", restore_marked_at: T0 },
					},
					() => T2,
				),
			).toThrow(/restricted/);
		});
	});

	it("enforces optimistic versions and delivers current state for delayed older work", async () => {
		await withRepository("phase6-ordering", (repository) => {
			repository.mutateManual(request("mutation_order_mark", "mark_done", 0), () => T0);
			expect(() =>
				repository.mutateManual(
					request("mutation_order_stale", "unmark_done", 0),
					() => T1,
				),
			).toThrow("STALE_VERSION");
			repository.mutateManual(request("mutation_order_clear", "unmark_done", 1), () => T2);
			const pending = repository.pendingGoogleOutbox(4, T2).entries;
			expect(pending).toHaveLength(2);
			for (const entry of pending) {
				expect(entry.payload).toMatchObject({
					generation: 2,
					operation: "unmark_done",
					state: { item_key: ITEM, done: false },
				});
			}
			repository.ackGoogleOutbox(1, 2, `legacy_manual_done:${ITEM}`, T2);
			expect(repository.count("google_mirror_outbox")).toBe(0);
			expect(repository.phase6Status()).toMatchObject({
				authority_generation: 2,
				google_generation: 2,
				pending_outbox: 0,
			});
		});
	});

	it("retains a failed delivery with bounded exponential retry metadata", async () => {
		await withRepository("phase6-retry", (repository) => {
			repository.mutateManual(request("mutation_retry_0001"), () => T0);
			const failed = repository.failGoogleOutbox(
				1,
				"provider failed https://secret.example/token",
				T0,
			);
			expect(failed).toMatchObject({
				attempts: 1,
				next_attempt_at: "2026-08-29T05:00:30.000Z",
			});
			expect(repository.pendingGoogleOutbox(4, T0).entries).toHaveLength(0);
			const retry = repository.pendingGoogleOutbox(4, "2026-08-29T05:00:30.000Z").entries;
			expect(retry).toHaveLength(1);
			expect(retry[0]).toMatchObject({ status: "FAILED", attempts: 1 });
			expect(repository.phase6Status().google_last_error).toContain("[redacted-url]");
		});
	});

	it.each(["SCCSRC1", "SCCSRC2"])(
		"preserves %s ManualNote and ManualState domains with bounded, idempotent writes",
		async (version) => {
			await withRepository(`phase6-manual-domains-${version}`, (repository) => {
				seedCollege(repository);
				const sourceRef = `${version}|HOME|phase6|2026-08-29`;
				repository.insertSourceContext({
					source_context_id: "context:phase6",
					source_ref: sourceRef,
					section_id: "phase6",
					course_name: "Fixture",
					context_date: "2026-08-29",
					context_text: "Teacher evidence",
					owner: "HOME",
					origin: "FIXTURE",
					observed_at: T0,
					last_success_at: T0,
					active: true,
					created_at: T0,
					updated_at: T0,
				});
				const note = repository.mutateManual(
					{
						mutation_id: "mutation_note_0001",
						operation: "set_manual_note",
						updated_by: "user",
						input: { source_ref: sourceRef, note: "  Bring   calculator. " },
					},
					() => T1,
				);
				expect(note).toMatchObject({
					changed: true,
					generation: 1,
					writes: { application_rows: 1, estimated_rows: 6 },
				});
				const duplicateLine = repository.mutateManual(
					{
						mutation_id: "mutation_note_0002",
						operation: "set_manual_note",
						updated_by: "user",
						input: { source_ref: sourceRef, note: "Bring calculator." },
					},
					() => T2,
				);
				expect(duplicateLine).toMatchObject({
					changed: false,
					generation: 1,
					writes: { application_rows: 0, metadata_rows: 1, estimated_rows: 1 },
				});
				expect(repository.getById("manual_notes", "source_ref", sourceRef)?.note).toBe(
					"Bring calculator.",
				);
				expect(() =>
					repository.mutateManual(
						{
							mutation_id: "mutation_unknown_note",
							operation: "set_manual_note",
							updated_by: "user",
							input: {
								source_ref: "unknown-opaque-reference",
								note: "Must not be stored",
							},
						},
						() => T2,
					),
				).toThrow("Unknown source_ref");
				expect(
					repository.getById("manual_notes", "source_ref", "unknown-opaque-reference"),
				).toBeNull();

				const status = repository.mutateManual(
					{
						mutation_id: "mutation_status_001",
						operation: "set_work_status",
						updated_by: "user",
						input: {
							work_id: WORK,
							status: "DONE",
							expected_version: 0,
							requirement_override: "OPTIONAL",
							manual_note_append: "Student decision",
						},
					},
					() => T2,
				);
				expect(status).toMatchObject({
					changed: true,
					generation: 2,
					entity_version: 1,
					// The completion projection and its durable provenance are both written.
					writes: { application_rows: 2, metadata_rows: 4, estimated_rows: 6 },
				});
				expect(repository.getById("manual_state", "work_id", WORK)).toMatchObject({
					status: "DONE",
					requirement_override: "OPTIONAL",
					manual_note: "Student decision",
				});
				expect(repository.count("legacy_manual_done")).toBe(0);
			});
		},
	);

	it("resolves an exact active due conflict while preserving evidence and manual domains", async () => {
		await withRepository("phase6-conflict", (repository) => {
			seedCollege(repository);
			const pdfDue = "2026-09-02T03:59:00.000Z";
			const blackboardDue = "2026-09-03T03:59:00.000Z";
			for (const [evidenceId, sourceId, due] of [
				["evidence:phase6:pdf", PDF, pdfDue],
				["evidence:phase6:ics", ICS, blackboardDue],
			] as const)
				repository.insertWorkEvidence({
					evidence_id: evidenceId,
					work_id: WORK,
					course_id: COURSE,
					source_id: sourceId,
					source_item_id: evidenceId,
					observed_title: "Audited assignment",
					observed_due_at: due,
					observed_at: T0,
					active: true,
				});
			const issueId = `issue:${lmsHash(
				[COURSE, WORK, "", "", "CONFLICTING_DUE_DATE"].join("\n"),
			)}`;
			repository.putReconciliation({
				issue_id: issueId,
				course_id: COURSE,
				work_id: WORK,
				issue_type: "CONFLICTING_DUE_DATE",
				severity: "WARN",
				details: "Active conflict",
				status: "OPEN",
				created_at: T0,
				updated_at: T0,
			});
			const result = repository.mutateManual(
				{
					mutation_id: "mutation_conflict_01",
					operation: "resolve_blackboard_due_conflict",
					updated_by: "user",
					input: {
						course_id: COURSE,
						title: "Audited assignment",
						expected_pdf_due_at: pdfDue,
						expected_blackboard_due_at: blackboardDue,
						expected_version: 0,
					},
				},
				() => T1,
			);
			expect(result).toMatchObject({
				changed: true,
				writes: { application_rows: 2, metadata_rows: 5, estimated_rows: 7 },
			});
			expect(repository.getById("work_items", "work_id", WORK)).toMatchObject({
				due_mode: "DUE",
				due_at: blackboardDue,
				primary_source_id: ICS,
			});
			expect(repository.getById("reconciliation", "issue_id", issueId)).toMatchObject({
				status: "RESOLVED",
				resolved_at: T1,
			});
			expect(
				String(repository.getById("reconciliation", "issue_id", issueId)?.details),
			).toContain("[SCC_DUE_RESOLUTION:");
			expect(repository.count("work_evidence")).toBe(2);
			expect(repository.count("manual_state")).toBe(0);
			expect(repository.count("legacy_manual_done")).toBe(0);
		});
	});

	it("recovers a committed obligation through the Durable Object alarm path", async () => {
		const stub = env.SCC_SQLITE.getByName("phase6-alarm-recovery");
		const response = await stub.fetch("https://scc-sqlite.test/phase6/mutate", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(request("mutation_alarm_0001")),
		});
		expect(response.ok).toBe(true);
		await runInDurableObject(stub, async (_instance: SccDurableObject, state) => {
			await state.storage.setAlarm(Date.now() + 10_000);
		});
		expect(await runDurableObjectAlarm(stub)).toBe(true);
		await runInDurableObject(stub, (instance: SccDurableObject, state) => {
			expect(instance.repository.count("google_mirror_outbox")).toBe(1);
			expect(instance.repository.phase6Status().google_last_error).toMatch(
				/configured|bridge/i,
			);
			return expect(state.storage.getAlarm()).resolves.not.toBeNull();
		});
	});
});

it("sink required generation survives delivery while unrelated authority generations advance", async () => {
	await withRepository("phase6-sink-required", (repository) => {
		repository.mutateManual(request("sink_required_mark"), () => T0);
		expect(repository.phase6Status()).toMatchObject({
			google_required_generation: 1,
			google_generation: 0,
			pending_outbox: 1,
		});
		repository.failGoogleOutbox(1, "fixture failure", T0);
		expect(repository.phase6Status()).toMatchObject({
			google_required_generation: 1,
			pending_outbox: 1,
		});
		repository.ackGoogleOutbox(1, 1, `legacy_manual_done:${ITEM}`, T1);
		expect(repository.phase6Status()).toMatchObject({
			google_required_generation: 1,
			google_generation: 1,
			pending_outbox: 0,
		});
		repository.mutateManual(
			{
				mutation_id: "sink_unrelated_link",
				operation: "link_equivalence",
				input: { item_keys: [ITEM, "sink:alias"] },
				updated_by: "test",
			},
			() => T2,
		);
		expect(repository.phase6Status()).toMatchObject({
			authority_generation: 2,
			google_required_generation: 1,
			google_generation: 1,
			pending_outbox: 0,
		});
	});
});
