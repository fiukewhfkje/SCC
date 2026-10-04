import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { it, expect } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/index.ts";
import type { SccDurableObject } from "../src/scc-sqlite.ts";

// These exercise real MCP serialization and SQLite, not a backend language classifier.
// The client/model resolves the exact target and copies the actual user's statement.
for (const caller of ["CHATGPT", "MUSE"]) {
	for (const [index, request] of [
		"Barron's is done",
		"mark Barron's done",
		"that one's done",
		"ok do it",
		"Mark the Barron’s review book check done in SCC.",
	].entries()) {
		it(`${caller} accepts contextual authorization ${JSON.stringify(request)} and preserves exact retry`, async () => {
			const stub = env.SCC_SQLITE.getByName(`authorization-${caller}-${index}`);
			await stub.fetch("https://test/init");
			const workId = "fixture:barrons",
				mutationId = `barrons_${caller}_${index}_20261004`;
			await runInDurableObject(stub, (object: SccDurableObject) => {
				const r = object.repository,
					now = new Date().toISOString();
				r.insertCourse({
					course_id: "schoology:csa",
					course_name: "AP CSA",
					lms: "SCHOOLOGY",
					timezone: "America/New_York",
					active: true,
					created_at: now,
					updated_at: now,
				});
				r.insertWorkItem({
					work_id: workId,
					course_id: "schoology:csa",
					title: "AP CSA Barron's Review Book Check",
					work_type: "ASSIGNMENT",
					requirement: "REQUIRED",
					due_mode: "DUE",
					canonical_status: "ACTIVE",
					created_at: now,
					updated_at: now,
				});
			});
			let accesses = 0;
			const config = {
				...env,
				SCC_SQLITE: {
					getByName: () => {
						accesses++;
						return stub;
					},
				} as unknown as DurableObjectNamespace,
			};
			const server = createServer(config, { sub: caller, scope: "scc:read scc:write" });
			const scheduled = createServer(config, {
				sub: caller,
				scope: "scc:read scc:write",
				scheduled: true,
			});
			const client = new Client({ name: "authorization-fixture", version: "1" });
			const timer = new Client({ name: "scheduled-fixture", version: "1" });
			const [a, b] = InMemoryTransport.createLinkedPair(),
				[c, d] = InMemoryTransport.createLinkedPair();
			const args = {
				work_id: workId,
				status: "DONE",
				mutation_id: mutationId,
				user_authorization: { confirmed: true, request },
			};
			try {
				await server.connect(a);
				await client.connect(b);
				await scheduled.connect(c);
				await timer.connect(d);
				const { user_authorization: _, ...unauthorized } = args;
				const denied = await client.callTool({
					name: "set_work_status",
					arguments: unauthorized,
				});
				expect(denied.isError).toBe(true);
				expect(JSON.stringify(denied)).toContain("user_authorization");
				const blocked = await timer.callTool({ name: "set_work_status", arguments: args });
				expect(blocked.isError).toBe(true);
				expect(JSON.stringify(blocked)).toContain("Scheduled execution cannot");
				expect(accesses).toBe(0);
				const call = () => client.callTool({ name: "set_work_status", arguments: args });
				const done = await call();
				expect(done.isError, JSON.stringify(done)).not.toBe(true);
				expect((done.structuredContent as any).mutation.applied).toBe(true);
				const replay = await call();
				expect((replay.structuredContent as any).mutation.idempotent_replay).toBe(true);
				expect((replay.structuredContent as any).mutation.applied).toBe(false);
				const conflict = await client.callTool({
					name: "set_work_status",
					arguments: { ...args, status: "NOT_DONE" },
				});
				expect(conflict.isError).toBe(true);
				expect(JSON.stringify(conflict)).toContain("IDEMPOTENCY_CONFLICT");
				await runInDurableObject(stub, (object: SccDurableObject, state) => {
					expect(
						object.repository.getById("manual_state", "work_id", workId)?.status,
					).toBe("DONE");
					const receipts = state.storage.sql
						.exec<{ request_hash: string }>(
							"SELECT request_hash FROM mutation_receipts",
						)
						.toArray();
					expect(receipts).toHaveLength(1);
					expect(JSON.parse(receipts[0].request_hash).input.user_authorization).toEqual(
						args.user_authorization,
					);
				});
			} finally {
				await client.close();
				await timer.close();
				await server.close();
				await scheduled.close();
			}
		});
	}
}
