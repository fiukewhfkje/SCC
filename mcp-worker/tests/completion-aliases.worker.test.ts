import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import type { SccDurableObject } from "../src/scc-sqlite.ts";
it("explicit completion aliases share mark/undo, enforce versions, replay and reject conflicting merges", async () => {
	const stub = env.SCC_SQLITE.getByName("completion-alias-roundtrip");
	await stub.fetch("https://test.invalid/not-found");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository;
		const request = {
			mutation_id: "alias_create_001",
			operation: "mark_done" as const,
			input: {
				item_key: "assignment:one",
				title: "Turn and Talk #2",
				linked_item_keys: ["teacher:one", "event:one"],
			},
			updated_by: "test",
		};
		const first = repo.mutateManual(request);
		expect(first.linked_item_keys).toEqual(["event:one", "teacher:one"]);
		expect(repo.mutateManual(request).replay).toBe(true);
		const undone = repo.mutateManual({
			mutation_id: "alias_undo_001",
			operation: "unmark_done",
			input: { item_key: "event:one", expected_version: first.entity_version },
			updated_by: "test",
		});
		expect(undone.item_key).toBe("assignment:one");
		expect(undone.done).toBe(false);
		expect(() =>
			repo.mutateManual({
				mutation_id: "alias_stale_001",
				operation: "mark_done",
				input: { item_key: "teacher:one", expected_version: first.entity_version },
				updated_by: "test",
			}),
		).toThrow();
		expect(() =>
			repo.mutateManual({
				mutation_id: "alias_conflict_01",
				operation: "mark_done",
				input: { item_key: "other", linked_item_keys: ["teacher:one"] },
				updated_by: "test",
			}),
		).toThrow("COMPLETION_LINK_CONFLICT");
		expect(
			state.storage.sql
				.exec("SELECT COUNT(*) AS count FROM legacy_manual_done WHERE item_key='other'")
				.one().count,
		).toBe(0);
		expect(
			state.storage.sql.exec("SELECT COUNT(*) AS count FROM completion_aliases").one().count,
		).toBe(2);
		const outbox = state.storage.sql
			.exec("SELECT payload_json FROM google_mirror_outbox ORDER BY generation DESC LIMIT 1")
			.one();
		expect(String(outbox.payload_json)).toContain("assignment:one");
	});
});

it("legacy provider keys retain their physical row, version and undo compatibility", async () => {
	const stub = env.SCC_SQLITE.getByName("completion-legacy-key-roundtrip");
	await stub.fetch("https://test.invalid/not-found");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const old = "section:csa:assignment:42",
			current = "schoology:assignment:csa:42";
		state.storage.sql.exec(
			"INSERT INTO legacy_manual_done(item_key,done,marked_at,note,course_name,title,updated_at) VALUES (?,1,?,'','CSA','Review',?)",
			old,
			"2026-09-07T00:00:00Z",
			"2026-09-07T00:00:00Z",
		);
		const result = object.repository.mutateManual({
			mutation_id: "legacy_undo_001",
			operation: "unmark_done",
			input: { item_key: current },
			updated_by: "test",
		});
		expect(result.item_key).toBe(old);
		expect(result.done).toBe(false);
		expect(
			state.storage.sql.exec("SELECT COUNT(*) AS count FROM legacy_manual_done").one().count,
		).toBe(1);
		expect(
			state.storage.sql
				.exec("SELECT done FROM legacy_manual_done WHERE item_key=?", old)
				.one().done,
		).toBe(0);
	});
});

it("alias links cannot bypass independent state using a different provider key version", async () => {
	const stub = env.SCC_SQLITE.getByName("completion-alias-provider-variants");
	await stub.fetch("https://test.invalid/not-found");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		state.storage.sql.exec(
			"INSERT INTO legacy_manual_done(item_key,done,marked_at,note,course_name,title,updated_at) VALUES ('section:csa:assignment:42',1,'2026-09-07','','CSA','Review','2026-09-07')",
		);
		expect(() =>
			object.repository.mutateManual({
				mutation_id: "variant_conflict_001",
				operation: "mark_done",
				input: {
					item_key: "source:other",
					linked_item_keys: ["schoology:assignment:csa:42"],
				},
				updated_by: "test",
			}),
		).toThrow("COMPLETION_LINK_CONFLICT");
		const saved = object.repository.mutateManual({
			mutation_id: "variant_link_001",
			operation: "mark_done",
			input: {
				item_key: "source:other",
				linked_item_keys: ["section:csa:assignment:43", "schoology:assignment:csa:43"],
			},
			updated_by: "test",
		});
		expect(saved.linked_item_keys).toEqual(["schoology:assignment:csa:43"]);
		expect(() =>
			object.repository.mutateManual({
				mutation_id: "variant_conflict_002",
				operation: "mark_done",
				input: {
					item_key: "source:third",
					linked_item_keys: ["section:csa:assignment:43"],
				},
				updated_by: "test",
			}),
		).toThrow("COMPLETION_LINK_CONFLICT");
	});
});

it("provider event links preserve legacy state, atomic undo, versions, replay and independent alias conflicts", async () => {
	const stub = env.SCC_SQLITE.getByName("completion-provider-event");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository,
			now = "2026-09-08T00:00:00Z";
		state.storage.sql.exec(
			"INSERT INTO courses(course_id,institution,course_code,course_name,term,lms,timezone,active,created_at,updated_at) VALUES ('csa','School','CSA','CSA','2026','SCHOOLOGY','America/New_York',1,?,?)",
			now,
			now,
		);
		state.storage.sql.exec(
			"INSERT INTO sources(source_id,course_id,source_type,owner,active,created_at,updated_at) VALUES ('provider','csa','SCHOOLOGY_API','HOME',1,?,?)",
			now,
			now,
		);
		state.storage.sql.exec(
			"INSERT INTO collector_state(source_id,provider,last_observed_at,result_json,updated_at) VALUES ('provider','SCHOOLOGY',?,?,?)",
			now,
			JSON.stringify({
				items: [
					{
						kind: "SCHOOLOGY_EVENT",
						content: {
							id: "event",
							assignment_id: "assignment",
							section_id: "csa",
							type: "assignment",
						},
					},
				],
			}),
			now,
		);
		const event = "schoology:event:event",
			assignment = "schoology:assignment:csa:assignment";
		state.storage.sql.exec(
			"INSERT INTO legacy_manual_done(item_key,done,marked_at,note,course_name,title,updated_at) VALUES (?,1,?,'','CSA','AP Classroom',?)",
			event,
			now,
			now,
		);
		const request = {
			mutation_id: "provider_undo_001",
			operation: "unmark_done" as const,
			input: { item_key: assignment },
			updated_by: "test",
		};
		const undo = repo.mutateManual(request);
		expect(undo.item_key).toBe(event);
		expect(undo.done).toBe(false);
		expect(undo.linked_item_keys).toContain(assignment);
		state.storage.sql.exec(
			"UPDATE collector_state SET result_json = ?",
			JSON.stringify({ items: [] }),
		);
		expect(repo.mutateManual(request).replay).toBe(true);
		const mark = repo.mutateManual({
			mutation_id: "provider_mark_001",
			operation: "mark_done",
			input: { item_key: assignment, expected_version: undo.entity_version },
			updated_by: "test",
		});
		expect(mark.item_key).toBe(event);
		expect(mark.done).toBe(true);
		expect(() =>
			repo.mutateManual({
				mutation_id: "provider_conflict_001",
				operation: "mark_done",
				input: { item_key: "independent", linked_item_keys: [assignment] },
				updated_by: "test",
			}),
		).toThrow("COMPLETION_LINK_CONFLICT");
		expect(state.storage.sql.exec("SELECT COUNT(*) AS n FROM legacy_manual_done").one().n).toBe(
			1,
		);
	});
});

it("explicit event aliases retain both exact handles after provider cache rotation", async () => {
	const stub = env.SCC_SQLITE.getByName("completion-provider-explicit");
	await stub.fetch("https://test.invalid/init");
	await runInDurableObject(stub, (object: SccDurableObject, state) => {
		const repo = object.repository,
			now = "2026-09-08T00:00:00Z";
		state.storage.sql.exec(
			"INSERT INTO courses(course_id,institution,course_code,course_name,term,lms,timezone,active,created_at,updated_at) VALUES ('csa','School','CSA','CSA','2026','SCHOOLOGY','America/New_York',1,?,?)",
			now,
			now,
		);
		state.storage.sql.exec(
			"INSERT INTO sources(source_id,course_id,source_type,owner,active,created_at,updated_at) VALUES ('provider','csa','SCHOOLOGY_API','HOME',1,?,?)",
			now,
			now,
		);
		state.storage.sql.exec(
			"INSERT INTO collector_state(source_id,provider,last_observed_at,result_json,updated_at) VALUES ('provider','SCHOOLOGY',?,?,?)",
			now,
			JSON.stringify({
				items: [
					{
						kind: "SCHOOLOGY_EVENT",
						content: {
							id: "event",
							assignment_id: "assignment",
							section_id: "csa",
							type: "assignment",
						},
					},
				],
			}),
			now,
		);
		const event = "schoology:event:event",
			assignment = "schoology:assignment:csa:assignment";
		const done = repo.mutateManual({
			mutation_id: "explicit_provider_01",
			operation: "mark_done",
			input: { item_key: "source:task", linked_item_keys: [event] },
			updated_by: "test",
		});
		expect(done.linked_item_keys).toEqual([assignment, event]);
		state.storage.sql.exec(
			"UPDATE collector_state SET result_json = ?",
			JSON.stringify({ items: [] }),
		);
		for (const [index, key] of [event, assignment].entries()) {
			const undo = repo.mutateManual({
				mutation_id: `explicit_provider_undo_${index}`,
				operation: "unmark_done",
				input: { item_key: key },
				updated_by: "test",
			});
			expect(undo.item_key).toBe("source:task");
			expect(undo.done).toBe(false);
		}
	});
});
