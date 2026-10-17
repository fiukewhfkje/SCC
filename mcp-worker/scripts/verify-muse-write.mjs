// Explicitly authorized production smoke write. Run verify:contract first.
// Prints only check results and retry IDs, never credentials or planning payloads.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const origin = "https://scc-mcp.example.workers.dev";
const request = process.env.SCC_MUSE_WRITE_CHECK_REQUEST;
assert.ok(
	request?.trim() && request.length <= 1000,
	"Set SCC_MUSE_WRITE_CHECK_REQUEST to the user's actual instruction authorizing a test todo and its cleanup (1–1000 characters).",
);
const token =
	process.env.SCC_AGENT_READ_TOKEN ||
	(() => {
		const credentialPath = path.join(os.homedir(), ".scc-lite", "agent-credentials.json");
		assert.ok(
			fs.existsSync(credentialPath),
			"Bind the existing SCC_AGENT_READ_TOKEN or use the existing private ~/.scc-lite/agent-credentials.json store.",
		);
		const stat = fs.lstatSync(credentialPath);
		assert.ok(stat.isFile() && !stat.isSymbolicLink() && !(stat.mode & 0o077));
		return JSON.parse(fs.readFileSync(credentialPath)).SCC_AGENT_READ_TOKEN;
	})();
assert.ok(typeof token === "string" && token.length >= 43, "Muse credential is unavailable.");
const checkId = process.env.SCC_MUSE_WRITE_CHECK_ID || crypto.randomUUID();
assert.match(checkId, /^[A-Za-z0-9_-]{8,100}$/);
const mutationId = `muse_check_create_${checkId}`;
const title = `SCC Muse write check ${checkId}`;
const authorization = { confirmed: true, request };
const input = { title, mutation_id: mutationId, user_authorization: authorization };
const candidateIndex = process.argv.indexOf("--candidate");
const headers = {
	authorization: `Bearer ${token}`,
	"content-type": "application/json",
};
if (candidateIndex >= 0) {
	const candidate = process.argv[candidateIndex + 1];
	assert.match(candidate ?? "", /^[A-Za-z0-9_-]+$/);
	headers["Cloudflare-Workers-Version-Overrides"] = `scc-lite-mcp="${candidate}"`;
}
// Identical retry bodies preserve mutation IDs if a response is lost.
async function call(tool, body, extraHeaders = {}) {
	for (let attempt = 0; ; attempt++) {
		try {
			const response = await fetch(`${origin}/agent/tools/${tool}`, {
				method: "POST",
				headers: { ...headers, ...extraHeaders },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(30000),
			});
			if (response.status >= 500) throw new Error(`${tool}: HTTP ${response.status}`);
			const result = await response.json();
			return { status: response.status, result };
		} catch {
			if (attempt >= 2)
				throw new Error(`${tool}: no conclusive response after three attempts`);
		}
	}
}
const todos = (result) => result.data?.planning_evidence?.general_todos ?? [];
let taskId;
let createAttempted = false;
console.log(JSON.stringify({ check_id: checkId, create_mutation_id: mutationId }));
try {
	const { user_authorization: _, ...unauthorized } = input;
	for (const [body, extraHeaders, message] of [
		[unauthorized, {}, /user_authorization is required/],
		[input, { "x-scc-execution-mode": "scheduled" }, /Scheduled execution cannot/],
	]) {
		createAttempted = true;
		const { status, result } = await call("create_todo", body, extraHeaders);
		// Retain the exact identity for cleanup if a guard unexpectedly permits a write.
		taskId = result.data?.task?.task_id ?? taskId;
		assert.equal(status, 400, "Expected canonical write rejection");
		assert.equal(result.ok, false);
		assert.ok(result.issues?.some((issue) => message.test(issue.message)));
	}
	const created = await call("create_todo", input);
	taskId = created.result.data?.task?.task_id;
	assert.equal(created.status, 200, "Authorized Muse create_todo must succeed");
	assert.equal(created.result.ok, true);
	assert.equal(created.result.data.task.title, title);
	assert.ok(taskId);
	const context = await call("get_context", { view: "planning" });
	assert.equal(context.status, 200);
	assert.equal(context.result.ok, true);
	assert.ok(
		todos(context.result).some((todo) => todo.task_id === taskId && todo.title === title),
	);
} finally {
	// Recover the exact task after a lost create response; never delete by a fuzzy match.
	if (!taskId && createAttempted) {
		const lookup = await call("query_database_readonly", {
			sql: `SELECT result_json FROM mutation_receipts WHERE mutation_id = '${mutationId}' AND operation = 'create_todo'`,
			max_rows: 1,
		});
		assert.equal(lookup.result.ok, true, "Could not establish whether cleanup is needed");
		const receipt = lookup.result.data.rows[0];
		if (receipt) taskId = JSON.parse(receipt.result_json).task?.task_id;
		assert.ok(!receipt || taskId, "Create receipt did not identify the test todo");
	}
	if (taskId) {
		const removed = await call("delete_manual_task", {
			task_id: taskId,
			mutation_id: `muse_check_delete_${checkId}`,
			user_authorization: authorization,
		});
		assert.equal(
			removed.status,
			200,
			"Test todo cleanup failed; retry with the printed check ID",
		);
		assert.equal(removed.result.ok, true);
		const context = await call("get_context", { view: "planning" });
		assert.equal(context.result.ok, true);
		assert.ok(!todos(context.result).some((todo) => todo.task_id === taskId));
	}
}
console.log(
	JSON.stringify({
		status: "PASS",
		check_id: checkId,
		authorized_create: true,
		visible_in_get_context: true,
		missing_authorization_rejected: true,
		scheduled_write_rejected: true,
		cleanup_verified: true,
	}),
);
