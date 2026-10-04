import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, it } from "vitest";
import { createServer } from "../src/index.ts";
import { invokeCanonicalTool } from "../src/mcp-contract.ts";
import {
	applySccMigrations,
	type SccDurableObject,
	type SccRepository,
} from "../src/scc-sqlite.ts";
const day = "2026-10-05",
	now = `${day}T12:00:00Z`;
async function fixture(name: string, fn: (r: SccRepository, state: DurableObjectState) => unknown) {
	const stub = env.SCC_SQLITE.getByName(`v4-${name}`);
	await stub.fetch("https://test/init");
	return runInDurableObject(stub, (object: SccDurableObject, state) => {
		const r = object.repository;
		r.insertCourse({
			course_id: "schoology:test",
			course_name: "Physics",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			metadata_json: JSON.stringify({ section_id: "test" }),
			created_at: now,
			updated_at: now,
		});
		r.insertWorkItem({
			work_id: "quiz",
			course_id: "schoology:test",
			title: "Newton's Laws Quiz",
			work_type: "ASSIGNMENT",
			requirement: "REQUIRED",
			due_mode: "DUE",
			due_at: `${day}T14:00:00Z`,
			canonical_status: "ACTIVE",
			created_at: now,
			updated_at: now,
		});
		return fn(r, state);
	});
}
const write = (r: SccRepository, id: string, operation: any, input: Record<string, unknown>) =>
	r.mutateManual(
		{ mutation_id: `v4_fixture_${id}`, operation, input, updated_by: "MUSE" },
		() => now,
	) as any;
it("scheduled canonical prompt claim writes only notification metadata and stays once-only", () =>
	fixture("scheduled-prompt-policy", async (r, state) => {
		const server = createServer(
			{
				...env,
				SCC_SQLITE: {
					getByName: () => ({
						fetch: async (_url: string, init: RequestInit) =>
							Response.json({
								ok: true,
								result: r.mutateManual(JSON.parse(String(init.body)), () => now),
							}),
					}),
				} as unknown as DurableObjectNamespace,
			},
			{ sub: "MUSE", scope: "scc:read scc:write", scheduled: true },
		);
		const tables = [
			"work_items",
			"manual_state",
			"legacy_manual_done",
			"completion_aliases",
			"completion_provenance",
			"work_notes",
			"assessment_classifications",
		];
		const snapshot = () =>
			tables.map((table) => state.storage.sql.exec(`SELECT * FROM ${table}`).toArray());
		const before = snapshot();
		try {
			for (const [id, expected] of [
				["first", true],
				["second", false],
			] as const) {
				const result = await invokeCanonicalTool(server, "claim_assessment_prompt", {
					work_id: "quiz",
					assessment_date: day,
					mutation_id: `scheduled_prompt_${id}`,
				});
				expect(result.isError).not.toBe(true);
				expect(result.structuredContent.data?.should_ask).toBe(expected);
			}
			expect(
				state.storage.sql.exec("SELECT * FROM assessment_prompts").toArray(),
			).toHaveLength(1);
			expect(snapshot()).toEqual(before);
			expect(r.pendingGoogleOutbox().entries).toHaveLength(0);
		} finally {
			await server.close();
		}
	}));
it("user YES/NO overrides survive repeated reads, correction and removal; no completion is written", () =>
	fixture("classification", async (r, state) => {
		expect(
			(await r.planningRead(day, day, day, new Date(now))).context.assessment_questions,
		).toHaveLength(1);
		write(r, "yes", "set_assessment_classification", {
			work_id: "quiz",
			classification: "ASSESSMENT",
			assessment_date: day,
		});
		let output = await r.planningRead(day, day, day, new Date(now));
		expect(
			(output.context.planning_evidence as any).courses[0].school_work[0].planning_status,
		).toBe("TODAY");
		write(r, "no", "set_assessment_classification", {
			work_id: "quiz",
			classification: "NOT_ASSESSMENT",
		});
		output = await r.planningRead(day, day, day, new Date(now));
		expect(
			(output.context.planning_evidence as any).courses[0].school_work[0].actionability,
		).toBe("ACTIONABLE");
		expect(output.context.assessment_questions).toHaveLength(0);
		write(r, "remove", "set_assessment_classification", {
			work_id: "quiz",
			classification: "UNCLASSIFIED",
		});
		expect(
			(await r.planningRead(day, day, day, new Date(now))).context.assessment_questions,
		).toHaveLength(1);
		expect(state.storage.sql.exec("SELECT * FROM manual_state").toArray()).toHaveLength(0);
		expect(state.storage.sql.exec("SELECT * FROM legacy_manual_done").toArray()).toHaveLength(
			0,
		);
		expect(r.pendingGoogleOutbox().entries).toHaveLength(0);
	}));
it("morning prompt is atomically once, cutoff preserves unresolved informational question", () =>
	fixture("prompt", async (r, state) => {
		expect(
			write(r, "prompt1", "claim_assessment_prompt", {
				work_id: "quiz",
				assessment_date: day,
			}).should_ask,
		).toBe(true);
		expect(
			write(r, "prompt2", "claim_assessment_prompt", {
				work_id: "quiz",
				assessment_date: day,
			}).should_ask,
		).toBe(false);
		let output = await r.planningRead(day, day, day, new Date(now));
		expect((output.context.assessment_questions as any[])[0].prompt_eligible).toBe(false);
		output = await r.planningRead(day, day, day, new Date(`${day}T19:00:00Z`));
		expect((output.context.assessment_questions as any[])[0].state).toBe("UNRESOLVED");
		expect(
			(output.context.planning_evidence as any).courses[0].school_work[0].actionability,
		).toBe("INFORMATIONAL");
		state.storage.sql.exec(
			"UPDATE work_items SET due_at=?,title=?",
			"2026-10-06T14:00:00Z",
			"Renamed work",
		);
		output = await r.planningRead(day, day, day, new Date(`${day}T19:00:00Z`));
		expect((output.context.assessment_questions as any[])[0]).toMatchObject({
			date: day,
			state: "UNRESOLVED",
			prompt_eligible: false,
		});
		expect(state.storage.sql.exec("SELECT * FROM assessment_prompts").toArray()).toHaveLength(
			1,
		);
	}));
it("work notes replace/clear without changing DONE, status timestamp, provenance or imported text", () =>
	fixture("notes", (r, state) => {
		write(r, "done", "set_work_status", { work_id: "quiz", status: "DONE" });
		const before = state.storage.sql
			.exec("SELECT status,status_set_at FROM manual_state")
			.toArray()[0];
		write(r, "note1", "set_manual_note", {
			work_id: "quiz",
			note: "Already submitted. Download certificate.",
		});
		write(r, "note2", "set_manual_note", { work_id: "quiz", note: "Replacement" });
		const clear = write(r, "clear", "set_manual_note", { work_id: "quiz", note: null });
		expect(clear.previous_note).toBe("Replacement");
		expect(clear.manual_note).toBeNull();
		expect(
			state.storage.sql.exec("SELECT manual_note FROM manual_state").toArray()[0].manual_note,
		).toBe("");
		expect(
			state.storage.sql.exec("SELECT status,status_set_at FROM manual_state").toArray()[0],
		).toEqual(before);
		expect(state.storage.sql.exec("SELECT title FROM work_items").toArray()[0].title).toBe(
			"Newton's Laws Quiz",
		);
	}));
it("note-only work never acquires completion/reopen authority", () =>
	fixture("noteonly", async (r, state) => {
		write(r, "noteonly", "set_manual_note", { work_id: "quiz", note: "Ask teacher" });
		expect(state.storage.sql.exec("SELECT * FROM manual_state").toArray()).toHaveLength(0);
		expect(
			(await r.planningRead(day, day, day, new Date(now))).context.assessment_questions,
		).toHaveLength(1);
		write(r, "noteonlydone", "set_work_status", { work_id: "quiz", status: "DONE" });
		expect(
			state.storage.sql.exec("SELECT manual_note FROM manual_state").toArray()[0].manual_note,
		).toBe("Ask teacher");
		expect(state.storage.sql.exec("SELECT * FROM work_notes").toArray()).toHaveLength(0);
		write(r, "noteonlyclear", "set_manual_note", { work_id: "quiz", note: null });
		expect(state.storage.sql.exec("SELECT * FROM work_notes").toArray()).toHaveLength(0);
	}));
it("migration is additive/idempotent and preserves cutover, manual state and equivalence", () =>
	fixture("migration", (r, state) => {
		write(r, "migratedone", "set_work_status", { work_id: "quiz", status: "DONE" });
		const before = state.storage.sql.exec("SELECT * FROM manual_state").toArray();
		r.setLegacyManualDone({
			item_key: "fixture:original",
			done: true,
			title: "Confirmed work",
			marked_at: now,
			updated_at: now,
		});
		state.storage.sql.exec(
			"INSERT INTO completion_aliases VALUES(?,?,?)",
			"fixture:alias",
			"fixture:original",
			now,
		);
		const links = state.storage.sql.exec("SELECT * FROM completion_aliases").toArray();
		// Exercise an actual 18 -> 19 upgrade with populated authority domains.
		for (const table of ["work_notes", "assessment_prompts", "assessment_classifications"])
			state.storage.sql.exec(`DROP TABLE ${table}`);
		state.storage.sql.exec("DELETE FROM _sql_schema_migrations WHERE version=19");
		state.storage.sql.exec(
			"DELETE FROM system_state WHERE state_key='planning:v4_cutover_date'",
		);
		state.storage.sql.exec(
			"UPDATE system_state SET state_value='18' WHERE state_key='schema_version'",
		);
		expect(applySccMigrations(state.storage)).toBe(19);
		expect(state.storage.sql.exec("SELECT * FROM manual_state").toArray()).toEqual(before);
		expect(state.storage.sql.exec("SELECT * FROM completion_aliases").toArray()).toEqual(links);
		expect(applySccMigrations(state.storage)).toBe(19);
		expect(
			state.storage.sql
				.exec(
					"SELECT state_value FROM system_state WHERE state_key='planning:v4_cutover_date'",
				)
				.toArray()[0].state_value,
		).toBe("2026-10-04");
	}));

it("disappearance preserves required work and an unanswered prompt", () =>
	fixture("disappearance", async (r, state) => {
		r.insertSource({
			source_id: "provider",
			course_id: "schoology:test",
			source_type: "SCHOOLOGY_API",
			owner: "SCHOOL",
			active: true,
			created_at: now,
			updated_at: now,
		});
		r.insertWorkEvidence({
			evidence_id: "e1",
			work_id: "quiz",
			course_id: "schoology:test",
			source_id: "provider",
			source_item_id: "schoology:assignment:test:1",
			observed_title: "Newton's Laws Quiz",
			observed_due_at: `${day}T14:00:00Z`,
			observed_at: now,
			active: true,
		});
		r.putSourceHealth({
			health_id: "h1",
			source_id: "provider",
			owner: "SCHOOL",
			status: "HEALTHY",
			last_success_at: now,
			has_last_known_good: true,
			ttl_seconds: 86400,
			metadata_json: JSON.stringify({ provider: "SCHOOLOGY" }),
			updated_at: now,
		});
		write(r, "disappear_prompt", "claim_assessment_prompt", {
			work_id: "quiz",
			assessment_date: day,
		});
		state.storage.sql.exec("UPDATE work_evidence SET active=0");
		let output = await r.planningRead(day, day, day, new Date(`${day}T19:00:00Z`));
		expect((output.context.assessment_questions as any[])[0].state).toBe("UNRESOLVED");
		write(r, "disappear_no", "set_assessment_classification", {
			work_id: "quiz",
			classification: "NOT_ASSESSMENT",
		});
		output = await r.planningRead(day, day, day, new Date(`${day}T19:00:00Z`));
		expect(
			(output.context.planning_evidence as any).courses[0].school_work[0].completion_state,
		).toBe("NOT_DONE");
		expect(
			(output.context.planning_evidence as any).courses[0].school_work[0].actionability,
		).toBe("ACTIONABLE");
		expect(state.storage.sql.exec("SELECT * FROM manual_state").toArray()).toHaveLength(0);
	}));
