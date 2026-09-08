import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

import { handleInboxCapture } from "../src/index.ts";
import type { SccDurableObject, SccRepository } from "../src/scc-sqlite.ts";

const T0 = "2026-08-01T12:00:00.000Z";
const T1 = "2026-08-02T12:00:01.000Z";
const T5 = "2026-08-05T12:00:01.000Z";
const T8 = "2026-08-10T12:00:01.000Z";

async function withRepository<T>(
	name: string,
	callback: (repository: SccRepository, state: DurableObjectState) => T | Promise<T>,
): Promise<T> {
	const stub = env.SCC_SQLITE.getByName(`inbox-${name}`);
	await stub.fetch("https://scc-sqlite.test/not-exposed");
	return runInDurableObject(stub, (instance: SccDurableObject, state) =>
		callback(instance.repository, state),
	);
}

function capture(
	repository: SccRepository,
	mutationId: string,
	text: string,
	now = T0,
	capturedAt?: string | null,
) {
	return repository.mutateInboxCapture(
		{
			mutation_id: mutationId,
			raw_text: text,
			source: "school-web",
			...(capturedAt === undefined ? {} : { captured_at: capturedAt }),
		},
		() => now,
	);
}

function entryId(result: Record<string, unknown>): string {
	return String((result.entry as Record<string, unknown>).id);
}

function resolve(
	repository: SccRepository,
	mutationId: string,
	ids: string[],
	status: "APPLIED" | "DISMISSED",
	now = T1,
) {
	return repository.mutateInboxResolution(
		{
			mutation_id: mutationId,
			entry_ids: ids,
			status,
			processing_note: "processed by test",
			updated_by: "test",
		},
		() => now,
	);
}

function importPending(repository: SccRepository, mutationId: string, limit = 50, now = T1) {
	return repository.mutateInboxImport(
		{ mutation_id: mutationId, limit, updated_by: "chatgpt-test" },
		() => now,
	);
}

describe("SCC Inbox canonical staging queue", () => {
	it("captures one NEW entry and preserves raw text exactly while rejecting blank input", async () => {
		await withRepository("capture", (repository) => {
			const raw = "  physics finish lab and practice 2 tonight\n";
			const result = capture(repository, "inbox_capture_0001", raw);
			expect(result).toMatchObject({
				authority: "SQLITE",
				changed: true,
				replay: false,
				entry: {
					raw_text: raw,
					source: "school-web",
					status: "NEW",
					created_at: T0,
					received_at: T0,
					captured_at: null,
				},
			});
			expect(repository.count("inbox_entries")).toBe(1);
			expect(() => capture(repository, "inbox_capture_0002", " \n ")).toThrow(
				/raw_text is required/,
			);
			expect(repository.count("inbox_entries")).toBe(1);
		});
	});

	it("stores only sane capture timestamps and safely falls back for invalid metadata", async () => {
		await withRepository("capture-timestamps", (repository) => {
			const timestamped = capture(
				repository,
				"inbox_capture_timestamped",
				"physics worksheet",
				T0,
				"2026-08-01T12:00:00.000Z",
			);
			expect(timestamped.entry).toMatchObject({
				created_at: T0,
				received_at: T0,
				captured_at: "2026-08-01T12:00:00.000Z",
			});

			const malformed = capture(
				repository,
				"inbox_capture_malformed_timestamp",
				"keep raw text",
				T1,
				"not-a-timestamp",
			);
			expect(malformed.entry).toMatchObject({ created_at: T1, captured_at: null });

			const stale = capture(
				repository,
				"inbox_capture_stale_timestamp",
				"also keep raw text",
				T1,
				"2020-01-01T00:00:00.000Z",
			);
			expect(stale.entry).toMatchObject({ created_at: T1, captured_at: null });
		});
	});

	it("reads only NEW entries chronologically and never mutates on read", async () => {
		await withRepository("read", (repository, state) => {
			const later = capture(repository, "inbox_read_later", "later", T1);
			const earlier = capture(repository, "inbox_read_early", "earlier", T0);
			const before = state.storage.sql
				.exec<{ total_changes: number }>("SELECT total_changes() AS total_changes")
				.one().total_changes;
			expect(repository.getInboxEntries()).toEqual({
				entries: [earlier.entry, later.entry], count: 2, has_more: false,
			});
			expect(repository.getInboxEntries()).toEqual({
				entries: [earlier.entry, later.entry], count: 2, has_more: false,
			});
			const after = state.storage.sql
				.exec<{ total_changes: number }>("SELECT total_changes() AS total_changes")
				.one().total_changes;
			expect(after).toBe(before);
 expect(repository.getInboxEntries(1)).toMatchObject({count:1,has_more:true});
			expect(repository.count("inbox_entries")).toBe(2);
		});
	});

	it("atomically imports one or multiple pending captures only on explicit invocation", async () => {
		await withRepository("explicit-import", (repository) => {
			const first = capture(repository, "explicit_import_capture_1", "physics hw", T0);
			const second = capture(repository, "explicit_import_capture_2", "bio vocab", T1);
			expect(repository.getInboxEntries().entries).toHaveLength(2);
			const result = importPending(repository, "explicit_import_batch_1", 100, T5);
			expect(result).toMatchObject({
				changed: true,
				imported_count: 2,
				remaining_count: 0,
				entries: [
					{ id: entryId(first), raw_text: "physics hw", created_at: T0 },
					{ id: entryId(second), raw_text: "bio vocab", created_at: T1 },
				],
			});
			expect(repository.getInboxEntries().entries).toEqual([]);
		});
	});

	it("returns a clean empty explicit import and safely replays the exact consumed batch", async () => {
		await withRepository("import-replay", (repository) => {
			const empty = importPending(repository, "explicit_empty_import", 50);
			expect(empty).toMatchObject({ changed: false, entries: [], imported_count: 0 });
			const created = capture(repository, "explicit_replay_capture", "ask teacher", T1);
			const first = importPending(repository, "explicit_replay_import", 50, T5);
			const replay = importPending(repository, "explicit_replay_import", 50, T8);
			expect(replay).toMatchObject({
				replay: true,
				entries: first.entries,
				imported_count: 1,
			});
			expect((replay.entries as Array<{ id: string }>)[0].id).toBe(entryId(created));
			expect(repository.getInboxEntries().entries).toEqual([]);
		});
	});

	it("never consumes a capture created after the selected import batch", async () => {
		await withRepository("import-race", (repository) => {
			const first = capture(repository, "race_capture_first", "item A", T0);
			const imported = importPending(repository, "race_import_first", 1, T1);
			const second = capture(repository, "race_capture_second", "item B", T5);
			expect(imported).toMatchObject({
				entries: [{ id: entryId(first) }],
				imported_count: 1,
			});
			expect(repository.getInboxEntries().entries).toMatchObject([
				{ id: entryId(second), raw_text: "item B", status: "NEW" },
			]);
		});
	});

	it("rolls back the explicit import when its transaction fails", async () => {
		await withRepository("import-failure", (repository, state) => {
			const created = capture(repository, "failure_capture", "preserve me", T0);
			expect(() =>
				state.storage.transactionSync(() => {
					importPending(repository, "failure_import", 50, T1);
					throw new Error("simulated response construction failure");
				}),
			).toThrow(/simulated/);
			expect(repository.getInboxEntries().entries).toMatchObject([
				{ id: entryId(created), raw_text: "preserve me", status: "NEW" },
			]);
		});
	});

	it.each(["APPLIED", "DISMISSED"] as const)(
		"resolves %s entries out of the active inbox while retaining raw history",
		async (status) => {
			await withRepository(`resolve-${status}`, (repository) => {
				const created = capture(repository, `inbox_${status}_capture`, `raw ${status}`);
				const id = entryId(created);
				const result = resolve(repository, `inbox_${status}_resolve`, [id], status);
				expect(result).toMatchObject({
					changed: true,
					resolved_count: 1,
					entries: [
						{
							id,
							raw_text: `raw ${status}`,
							status,
							processed_at: T1,
							processing_note: "processed by test",
						},
					],
				});
				expect(repository.getInboxEntries().entries).toEqual([]);
				expect(repository.getById("inbox_entries", "id", id)?.raw_text).toBe(
					`raw ${status}`,
				);
			});
		},
	);

	it("retains recent resolved history and purges only expired resolved rows on a later mutation", async () => {
		await withRepository("retention", (repository) => {
			const oldResolved = entryId(
				capture(repository, "inbox_old_capture", "old resolved", T0),
			);
			resolve(repository, "inbox_old_resolve", [oldResolved], "APPLIED", T0);
			const newForever = entryId(capture(repository, "inbox_new_forever", "never purge", T0));
			const recentResolved = entryId(
				capture(repository, "inbox_recent_capture", "recent resolved", T1),
			);
			resolve(repository, "inbox_recent_resolve", [recentResolved], "DISMISSED", T5);

			// A read after expiry remains mutation-free and does not perform cleanup.
			expect(repository.getInboxEntries().entries.map((entry) => entry.id)).toContain(
				newForever,
			);
			expect(repository.getById("inbox_entries", "id", oldResolved)).not.toBeNull();

			const cleanup = capture(repository, "inbox_cleanup_trigger", "cleanup trigger", T8);
			expect(cleanup.purged_entries).toBe(1);
			expect(repository.getById("inbox_entries", "id", oldResolved)).toBeNull();
			expect(repository.getById("inbox_entries", "id", recentResolved)).not.toBeNull();
			expect(repository.getById("inbox_entries", "id", newForever)?.status).toBe("NEW");
		});
	});

	it("replays identical mutations and safely leaves already-resolved entries unchanged", async () => {
		await withRepository("idempotency", (repository) => {
			const first = capture(repository, "inbox_idempotent_capture", "once");
			const replay = capture(repository, "inbox_idempotent_capture", "once", T1);
			expect(replay).toMatchObject({
				entry: first.entry,
				mutation_id: first.mutation_id,
				replay: true,
			});
			expect(repository.count("inbox_entries")).toBe(1);
			const id = entryId(first);
			const applied = resolve(repository, "inbox_idempotent_resolve", [id], "APPLIED");
			const resolveReplay = resolve(
				repository,
				"inbox_idempotent_resolve",
				[id],
				"APPLIED",
				T8,
			);
			expect(resolveReplay).toMatchObject({
				entries: applied.entries,
				mutation_id: applied.mutation_id,
				replay: true,
			});
			const secondResolution = resolve(
				repository,
				"inbox_second_resolution",
				[id],
				"DISMISSED",
				T1,
			);
			expect(secondResolution).toMatchObject({
				changed: false,
				resolved_count: 0,
				already_resolved_count: 1,
				entries: [{ status: "APPLIED", processed_at: T1 }],
			});
		});
	});

	it("does not mutate any pre-existing SCC semantic or source table", async () => {
		await withRepository("isolation", (repository, state) => {
			const protectedTables = [
				"manual_tasks",
				"manual_state",
				"manual_notes",
				"legacy_manual_done",
				"source_context",
				"source_document_context",
				"work_items",
				"work_evidence",
				"reconciliation",
				"collector_state",
			];
			const counts = () =>
				Object.fromEntries(
					protectedTables.map((table) => [
						table,
						state.storage.sql
							.exec<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`)
							.one().count,
					]),
				);
			const before = counts();
			const id = entryId(capture(repository, "inbox_isolated_capture", "calc quiz friday"));
			resolve(repository, "inbox_isolated_resolve", [id], "APPLIED");
			expect(counts()).toEqual(before);
		});
	});

	it("surfaces malformed inbox timestamps through bounded canonical integrity", async () => {
		await withRepository("integrity", (repository, state) => {
			state.storage.sql.exec(
				`INSERT INTO inbox_entries
				 (id, created_at, raw_text, source, status, processed_at, processing_note)
				 VALUES ('inbox:malformed', 'not-a-time', 'raw', 'test', 'NEW', NULL, NULL)`,
			);
			expect(repository.currentIntegrity().inbox).toEqual({
				ok: false,
				available: true,
				malformed_entries: [{ id: "inbox:malformed", status: "NEW" }],
			});
		});
	});

	it("authenticates the public capture route and inserts exactly once", async () => {
		const namespace = env.SCC_SQLITE;
		const captureEnv = {
			SCC_SQLITE: namespace,
			SCC_INBOX_CAPTURE_SECRET: "capture-secret",
		} as any;
		const unauthorized = await handleInboxCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: { authorization: "Bearer wrong", "content-type": "application/json" },
				body: JSON.stringify({ raw_text: "csa packet tonight" }),
			}),
			captureEnv,
		);
		expect(unauthorized.status).toBe(401);
		const empty = await handleInboxCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({ raw_text: "   " }),
			}),
			captureEnv,
		);
		expect(empty.status).toBe(400);
		const invalidTimestamp = await handleInboxCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({ raw_text: "valid", captured_at: 42 }),
			}),
			captureEnv,
		);
		expect(invalidTimestamp.status).toBe(400);

		const mutationId = `inbox_http_${crypto.randomUUID()}`;
		const request = () =>
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({
					raw_text: "csa packet tonight",
					source: "apps-script",
					mutation_id: mutationId,
				}),
			});
		const accepted = await handleInboxCapture(request(), captureEnv);
		expect(accepted.status).toBe(201);
		expect(await accepted.json()).toMatchObject({
			ok: true,
			entry: { raw_text: "csa packet tonight", source: "apps-script", status: "NEW" },
			replay: false,
		});
		const replay = await handleInboxCapture(request(), captureEnv);
		expect(replay.status).toBe(200);
		expect(await replay.json()).toMatchObject({ ok: true, replay: true });

		const capturedAt = new Date(Date.now() - 60_000).toISOString();
		const timestamped = await handleInboxCapture(
			new Request("https://worker.test/inbox/capture", {
				method: "POST",
				headers: {
					authorization: "Bearer capture-secret",
					"content-type": "application/json",
				},
				body: JSON.stringify({
					raw_text: "physics worksheet",
					source: "apple-watch",
					mutation_id: `inbox_http_timestamp_${crypto.randomUUID()}`,
					captured_at: capturedAt,
				}),
			}),
			captureEnv,
		);
		expect(timestamped.status).toBe(201);
		expect(await timestamped.json()).toMatchObject({
			ok: true,
			entry: {
				raw_text: "physics worksheet",
				source: "apple-watch",
				captured_at: capturedAt,
			},
		});
	});
});
