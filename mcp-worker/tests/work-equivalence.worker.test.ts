import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import type { SccDurableObject, SccManualMutationOperation } from "../src/scc-sqlite.ts";
import { sourceTaskItemKey } from "../src/manual-done.ts";
import { buildSqliteGoogleContext } from "../src/phase4-shadow.ts";
import { planningContext } from "../src/planning-context.ts";
const start = "2026-09-14T12:00:00.000Z";
for (const undoVia of ["teacher", "canonical"])
	it(`Sugar Packets equivalence is atomic, durable and safely corrected through ${undoVia}`, async () => {
		const stub = env.SCC_SQLITE.getByName(`work-equivalence-${undoVia}`);
		await stub.fetch("https://test.invalid/init");
		await runInDurableObject(stub, async (object: SccDurableObject, state) => {
			const repo = object.repository;
			let n = 0;
			const key = await sourceTaskItemKey({
				section_id: "stats",
				title: "Sugar Packets Lab",
			});
			for (const course of ["stats", "other"])
				repo.insertCourse({
					course_id: course,
					course_name: course,
					lms: "SCHOOLOGY",
					timezone: "America/New_York",
					active: true,
					metadata_json: JSON.stringify({ section_id: course }),
					created_at: start,
					updated_at: start,
				});
			repo.insertSource({
				source_id: "provider",
				course_id: "stats",
				source_type: "SCHOOLOGY_API",
				owner: "HOME",
				active: true,
				created_at: start,
				updated_at: start,
			});
			for (const [id, course, title] of [
				["lab", "stats", "Sugar Packet Lab"],
				["lab2", "stats", "Program #2"],
				["otherlab", "other", "Sugar Packets Lab"],
			])
				repo.insertWorkItem({
					work_id: id,
					course_id: course,
					title,
					canonical_status: "ACTIVE",
					created_at: start,
					updated_at: start,
				});
			repo.insertWorkEvidence({
				evidence_id: "e-lab",
				work_id: "lab",
				course_id: "stats",
				source_id: "provider",
				source_item_id: "schoology:assignment:stats:lab",
				observed_title: "Sugar Packet Lab",
				observed_at: start,
				active: true,
			});
			for (const workId of ["lab", "lab2"]) {
				repo.insertSource({
					source_id: `teacher-${workId}`,
					course_id: "stats",
					source_type: "GOOGLE_DOC",
					owner: "HOME",
					active: true,
					created_at: start,
					updated_at: start,
				});
				repo.insertWorkEvidence({
					evidence_id: `shared-${workId}`,
					work_id: workId,
					course_id: "stats",
					source_id: `teacher-${workId}`,
					source_item_id: "teacher-multi-action-row",
					observed_title: "Program #1 and #2",
					observed_at: start,
					active: true,
				});
			}
			repo.insertSourceContext({
				source_context_id: "teacher",
				source_ref: "teacher",
				source_id: "provider",
				course_id: "stats",
				section_id: "stats",
				course_name: "stats",
				context_date: "2026-09-14",
				context_text: "Sugar Packets Lab\nProgram #2",
				owner: "HOME",
				active: true,
				created_at: start,
				updated_at: start,
			});
			const mutate = (
				operation: SccManualMutationOperation,
				input: Record<string, unknown>,
				id = `equivalence_test_${++n}`,
			) =>
				repo.mutateManual({ mutation_id: id, operation, input, updated_by: "test" }, () =>
					new Date(Date.parse(start) + n * 1000).toISOString(),
				);
			const input = { work_id: "lab", status: "DONE", linked_item_keys: [key] };
			const done = mutate("set_work_status", input, "sugar_completion_01");
			expect(done.linked_work_ids).toEqual(["lab"]);
			const counts = () =>
				state.storage.sql
					.exec(
						"SELECT (SELECT COUNT(*) FROM completion_aliases) a,(SELECT COUNT(*) FROM manual_entity_versions) v,(SELECT COUNT(*) FROM google_mirror_outbox) o",
					)
					.one();
			const priorCounts = counts();
			expect(mutate("set_work_status", input, "sugar_completion_01").replay).toBe(true);
			expect(counts()).toEqual(priorCounts);
			const read = async () =>
				planningContext(
					buildSqliteGoogleContext(
						state.storage.sql,
						"2026-09-13",
						"2026-09-20",
						"2026-09-14",
						new Date(start),
					).context,
				);
			let packet = await read();
			expect(
				packet.planning_evidence.school_work.some(
					(work) => work.work_id === "lab2" && work.completion_state === "NOT_DONE",
				),
			).toBe(true);
			expect(packet.source_context[0].planning_tasks[0].completion_state).toBe("DONE");
			expect(packet.source_context[0].planning_tasks[1].completion_state).toBe("UNKNOWN");
			expect(
				state.storage.sql.exec("SELECT status FROM manual_state WHERE work_id='lab'").one()
					.status,
			).toBe("DONE");
			expect(
				state.storage.sql
					.exec(
						"SELECT COUNT(*) n FROM manual_state WHERE work_id IN ('lab2','otherlab')",
					)
					.one().n,
			).toBe(0);
			const aliases = counts().a;
			if (undoVia === "teacher") mutate("unmark_done", { item_key: key });
			else mutate("set_work_status", { work_id: "lab", status: "NOT_DONE" });
			expect(counts().a).toBe(aliases);
			expect(
				state.storage.sql.exec("SELECT status FROM manual_state WHERE work_id='lab'").one()
					.status,
			).toBe("NOT_DONE");
			packet = await read();
			expect(packet.source_context[0].planning_tasks[0].completion_state).toBe("NOT_DONE");
			expect(packet.source_context[0].planning_tasks[0].actionability).toBe("INFORMATIONAL");
			mutate("mark_done", { item_key: key });
			expect(
				state.storage.sql.exec("SELECT status FROM manual_state WHERE work_id='lab'").one()
					.status,
			).toBe("DONE");
			if (undoVia === "teacher")
				mutate("unmark_done", { item_key: key, clear_equivalence: true });
			else
				mutate("set_work_status", {
					work_id: "lab",
					status: "NOT_DONE",
					clear_equivalence: true,
				});
			expect(counts().a).toBe(0);
			expect(
				state.storage.sql.exec("SELECT status FROM manual_state WHERE work_id='lab'").one()
					.status,
			).toBe("NOT_DONE");
			mutate("mark_done", { item_key: key });
			expect(
				state.storage.sql.exec("SELECT status FROM manual_state WHERE work_id='lab'").one()
					.status,
			).toBe("NOT_DONE");
			expect(
				state.storage.sql
					.exec("SELECT observed_title FROM work_evidence WHERE evidence_id='e-lab'")
					.one().observed_title,
			).toBe("Sugar Packet Lab");
		});
	});
it("links a previously completed teacher identity and another canonical work with rollback on invalid links", async () => {
	const stub = env.SCC_SQLITE.getByName("work-equivalence-existing");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository;
		repo.insertCourse({
			course_id: "c",
			course_name: "Course",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			created_at: start,
			updated_at: start,
		});
		for (const id of ["a", "b"])
			repo.insertWorkItem({
				work_id: id,
				course_id: "c",
				title: "Same title",
				canonical_status: "ACTIVE",
				created_at: start,
				updated_at: start,
			});
		repo.mutateManual({
			mutation_id: "existing_teacher_01",
			operation: "mark_done",
			input: { item_key: "teacher", title: "Sugar Packets Lab" },
			updated_by: "test",
		});
		const request = {
			mutation_id: "existing_link_01",
			operation: "set_work_status" as const,
			input: {
				work_id: "a",
				status: "DONE",
				linked_item_keys: ["teacher"],
				linked_work_ids: ["b"],
			},
			updated_by: "test",
		};
		expect(() =>
			repo.mutateManual(request, undefined, { failAfterCanonicalWrite: true }),
		).toThrow();
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM completion_aliases").one().n).toBe(0);
		const result = repo.mutateManual(request);
		expect(result.linked_work_ids).toEqual(["a", "b"]);
		expect(
			state.storage.sql.exec("SELECT COUNT(*) n FROM manual_state WHERE status='DONE'").one()
				.n,
		).toBe(2);
		expect(() =>
			repo.mutateManual({
				...request,
				mutation_id: "invalid_link_02",
				input: { ...request.input, linked_work_ids: ["missing"] },
			}),
		).toThrow("Unknown linked_work_id");
	});
});

it("canonical explicit linking merges existing ledgers without losing history, and correction clears every inherited DONE", async () => {
	const stub = env.SCC_SQLITE.getByName("equivalence-independent-ledgers");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository;
		repo.insertCourse({
			course_id: "c",
			course_name: "Course",
			lms: "SCHOOLOGY",
			timezone: "America/New_York",
			active: true,
			created_at: start,
			updated_at: start,
		});
		repo.insertWorkItem({
			work_id: "a",
			course_id: "c",
			title: "Sugar Packet Lab",
			canonical_status: "ACTIVE",
			created_at: start,
			updated_at: start,
		});
		const mutate = (
			id: string,
			operation: SccManualMutationOperation,
			input: Record<string, unknown>,
		) => repo.mutateManual({ mutation_id: id, operation, input, updated_by: "test" });
		mutate("independent_work_01", "mark_done", {
			item_key: "work:a",
			title: "Sugar Packet Lab",
		});
		mutate("independent_teacher_01", "mark_done", {
			item_key: "teacher",
			title: "Sugar Packets Lab",
			linked_item_keys: ["teacher-copy"],
		});
		const linked = mutate("independent_join_01", "set_work_status", {
			work_id: "a",
			status: "DONE",
			linked_item_keys: ["teacher"],
		});
		expect(linked.equivalence_item_keys).toEqual(["work:a", "teacher", "teacher-copy"]);
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM legacy_manual_done").one().n).toBe(2);
		mutate("independent_clear_01", "set_work_status", {
			work_id: "a",
			status: "NOT_DONE",
			clear_equivalence: true,
		});
		expect(state.storage.sql.exec("SELECT COUNT(*) n FROM completion_aliases").one().n).toBe(0);
		expect(
			state.storage.sql.exec("SELECT COUNT(*) n FROM legacy_manual_done WHERE done=1").one()
				.n,
		).toBe(0);
		expect(
			state.storage.sql
				.exec("SELECT title FROM legacy_manual_done WHERE item_key='teacher'")
				.one().title,
		).toBe("Sugar Packets Lab");
		mutate("independent_teacher_02", "mark_done", { item_key: "teacher" });
		mutate("independent_join_02", "set_work_status", {
			work_id: "a",
			status: "DONE",
			linked_item_keys: ["teacher"],
		});
		mutate("independent_undo_02", "unmark_done", { item_key: "teacher" });
		expect(
			state.storage.sql.exec("SELECT COUNT(*) n FROM legacy_manual_done WHERE done=1").one()
				.n,
		).toBe(0);
	});
});
